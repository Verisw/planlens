import { describe, expect, it } from "vitest";
import { generateHooks, mergeHooks } from "../src/engine/hookInstall.js";
import { extractToolActivity } from "../src/engine/hooks.js";
import { startedCommandFromProjectRoot } from "../src/engine/projectRoot.js";
import { isVerificationCommand } from "../src/engine/testCommand.js";

// Payloads below keep the fields of events captured from Gemini CLI 0.74.1, Antigravity 1.6.1
// and Codex 0.177.4.
const ROOT = "/repo";

const gemini = (command: string, fields: string, input: Record<string, unknown> = {}) => ({
  hook_event_name: "AfterTool",
  cwd: ROOT,
  tool_name: "run_shell_command",
  tool_input: { command, ...input },
  tool_response: { llmContent: `<untrusted_context>\n${fields}\n</untrusted_context>` },
});
const antigravity = (CommandLine: string, result: string) => ({
  hookEventName: "PostToolUse",
  cwd: ROOT,
  workspacePaths: [ROOT],
  toolCall: { name: "run_command", args: { CommandLine } },
  result,
  error: "",
});
const codex = (tool_name: string, command: string, tool_response: string, cwd = ROOT) => ({
  hook_event_name: "PostToolUse",
  turn_id: "t1",
  cwd,
  tool_name,
  tool_input: { command },
  tool_response,
});

describe("test results reported by Gemini CLI", () => {
  it("reads the exit code, which is only listed when the command failed", () => {
    expect(
      extractToolActivity(gemini("npm test", "Output: fine\nProcess Group PGID: 1"), ROOT),
    ).toEqual({ kind: "verify", cmd: "npm test", exitCode: 0, outputTail: "fine" });
    expect(
      extractToolActivity(
        gemini("npm test", "Output: boom\nExit Code: 3\nProcess Group PGID: 1"),
        ROOT,
      ),
    ).toEqual({ kind: "verify", cmd: "npm test", exitCode: 3, outputTail: "boom" });
  });

  it("does not take printed text for the result", () => {
    const printed = gemini("npm test", "Output: Exit Code: 3\nall good\nProcess Group PGID: 1");
    expect(extractToolActivity(printed, ROOT)).toMatchObject({ kind: "verify", exitCode: 0 });
  });

  it.each([
    ["runs in the background", gemini("npm test", "Output: x", { is_background: true })],
    ["was moved to the background", gemini("npm test", "Command moved to background (PID: 1).")],
    ["was killed", gemini("npm test", "Output: x\nSignal: 9\nProcess Group PGID: 1")],
    ["could not start", gemini("npm test", "Output: (empty)\nError: spawn ENOENT")],
    [
      "hides its result behind a pipe",
      gemini("npm test | tail -5", "Output: x\nProcess Group PGID: 1"),
    ],
  ])("claims nothing when the command %s", (_case, payload) => {
    expect(extractToolActivity(payload, ROOT)).toMatchObject({ kind: "shell" });
  });

  it("still sees a failure the pipe hides", () => {
    const piped = gemini("npm test | tail -5", "Output: Tests  2 failed | 3 passed");
    expect(extractToolActivity(piped, ROOT)).toMatchObject({ kind: "verify", exitCode: 1 });
  });

  it("names the folder the tool was told to run in", () => {
    const inPkg = gemini("npm test", "Output: ok\nProcess Group PGID: 1", {
      dir_path: "pkg",
    });
    expect(extractToolActivity(inPkg, ROOT)).toMatchObject({ cmd: "cd pkg && npm test" });
    const elsewhere = gemini("npm test", "Output: ok\nProcess Group PGID: 1", {
      dir_path: "../other",
    });
    expect(extractToolActivity(elsewhere, ROOT)).toMatchObject({ kind: "shell" });
  });
});

describe("test results reported by Antigravity", () => {
  it.each([
    [0, "Command exited with code 0.\n\nCommand output:\nok\r\n", "ok"],
    [3, "Command exited with code 3.\n\nCommand output:\nboom\r\n", "boom"],
    [0, "Duration: 6s\nCommand exited with code 0.\n\nCommand output:\nlater\r\n", "later"],
  ])("reads exit code %i from the result text", (exitCode, result, outputTail) => {
    expect(extractToolActivity(antigravity("npm test", result), ROOT)).toEqual({
      kind: "verify",
      cmd: "npm test",
      exitCode,
      outputTail,
    });
  });

  it("only trusts the line above the command's own output", () => {
    const running = antigravity("npm test", "Command output:\nCommand exited with code 0.\n");
    expect(extractToolActivity(running, ROOT)).toMatchObject({ kind: "shell" });
  });

  it("keeps the typed `cd`, because the reported folder never moves", () => {
    const result = "Command exited with code 0.\n\nCommand output:\nok";
    expect(extractToolActivity(antigravity("cd pkg && npm test", result), ROOT)).toMatchObject({
      cmd: "cd pkg && npm test",
    });
    expect(extractToolActivity(antigravity("cd /other && npm test", result), ROOT)).toMatchObject({
      kind: "shell",
    });
  });
});

describe("test results reported by Codex", () => {
  it("records a visible failure but never assumes success, as no exit code is sent", () => {
    expect(extractToolActivity(codex("Bash", "npm test", "Tests  1 failed\n"), ROOT)).toMatchObject(
      { kind: "verify", exitCode: 1 },
    );
    expect(extractToolActivity(codex("Bash", "npm test", "12 passed\n"), ROOT)).toMatchObject({
      kind: "shell",
    });
  });

  it("names the folder the command was started in", () => {
    const payload = codex("Bash", "npm test", "1 failed", "/repo/pkg");
    expect(extractToolActivity(payload, ROOT, "/repo/pkg")).toMatchObject({
      cmd: "cd pkg && npm test",
    });
  });
});

describe("a leading `cd` in a command whose starting folder is known", () => {
  it.each([
    ["cd /repo && npm test", "npm test"],
    ["cd ../lib && npm test", "cd lib && npm test"],
    ["cd ../.. && npm test", null],
    ["cd ~/work && npm test", null],
    ['cd "$DIR" && npm test', null],
  ])("%s", (command, expected) => {
    expect(startedCommandFromProjectRoot(command, "/repo/pkg", ROOT)).toBe(expected);
  });
});

describe("edited files", () => {
  it("lists every file of a Codex patch", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: hello.txt",
      "*** Move to: bye.txt",
      "@@",
      "-hi",
      "+*** Add File: not-a-file.txt",
      "*** Add File: sub/two.txt",
      "+two",
      "*** Delete File: old.txt",
      "*** End Patch",
    ].join("\n");
    expect(extractToolActivity(codex("apply_patch", patch, "Exit code: 0"), ROOT)).toEqual({
      kind: "edit",
      filePaths: ["hello.txt", "bye.txt", "sub/two.txt", "old.txt"],
    });
  });

  it("knows the edit tools of Gemini CLI and Antigravity", () => {
    const replace = {
      hook_event_name: "AfterTool",
      tool_name: "replace",
      tool_input: { file_path: "/repo/src/a.ts" },
    };
    const editFile = { toolCall: { name: "edit_file", args: { Path: "/repo/src/a.ts" } } };
    for (const payload of [replace, editFile]) {
      expect(extractToolActivity(payload, ROOT)).toEqual({
        kind: "edit",
        filePaths: ["src/a.ts"],
      });
    }
  });
});

describe("telling test runs from text that mentions them", () => {
  it.each([
    `planlens memory add "build first; npm test later" --result failed`,
    `planlens check m1 '{"abandoned":["lint && npm test in one line"]}'`,
    `planlens memory add "say \\"no\\"; npm test"`,
    `planlens check m1 <<'EOF'\nslow | npm test\nEOF`,
  ])("is not a test run: %s", (command) => {
    expect(isVerificationCommand(command)).toBe(false);
  });

  it.each([
    `echo "start; now" && npm test`,
    `bash -lc "cd pkg && npm test"`,
    `bash "scripts/smoke_test.sh"`,
    `cat <<EOF > a.txt && npm test\nhi\nEOF`,
  ])("is a test run: %s", (command) => {
    expect(isVerificationCommand(command)).toBe(true);
  });
});

describe("installing hooks again", () => {
  it("brings matchers and timeouts up to date and keeps other people's hooks", () => {
    const theirs = { matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] };
    const generated = generateHooks("gemini", { prefix: "npx planlens" });
    const old = {
      hooks: {
        AfterTool: [{ matcher: "write_file", hooks: generated.AfterTool![0]!.hooks }, theirs],
      },
    };
    const merged = mergeHooks("gemini", old, generated);
    expect(merged.hooks).toMatchObject({ AfterTool: [theirs, generated.AfterTool![0]] });
    expect(generated.AfterTool![0]!.matcher).toContain("replace");
    expect(mergeHooks("gemini", merged, generated)).toEqual(merged);
  });

  it("does not pile up copies when the command is not called planlens", () => {
    const generated = generateHooks("claude", { prefix: "node /opt/tool/cli.js" });
    const once = mergeHooks("claude", {}, generated);
    expect(mergeHooks("claude", once, generated)).toEqual(once);
  });
});
