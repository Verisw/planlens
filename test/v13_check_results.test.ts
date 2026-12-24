import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, utimesSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { interruptChecks } from "../src/engine/checkTurn.js";
import { computeTreeHash } from "../src/engine/codeHash.js";
import { generateHooks, type TerminalName } from "../src/engine/hookInstall.js";
import { mayRunUnattended, noteCommand } from "../src/engine/knownCommands.js";
import { CHECKS_FOLDER, queueChecks, runQueuedChecks } from "../src/engine/queuedChecks.js";
import type { EvidenceRun } from "../src/engine/schema.js";
import { runShell } from "../src/engine/shellCommand.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { createProject, type TestProject } from "./support/project.js";

const CHECK = "node check.cjs";
const RAN = ".planlens/ran.log";

/** Counts its runs in the ignored folder, and does what the test wrote into the two files. */
const SCRIPT = `
const fs = require("node:fs");
const read = (file) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; } };
if (read(".planlens/stubborn")) process.on("SIGTERM", () => {});
fs.writeFileSync(".planlens/pid", String(process.pid));
fs.appendFileSync("${RAN}", "start\\n");
setTimeout(() => {
  fs.appendFileSync("${RAN}", "end\\n");
  console.log("checked");
  process.exit(Number(read(".planlens/exit") || 0));
}, Number(read(".planlens/delay") || 0));
`;

let project: TestProject;

beforeEach(() => {
  project = createProject([
    {
      id: "core",
      title: "Core storage",
      summary: "Persist invoices",
      expectedFiles: ["src/**"],
      verifyCmd: CHECK,
    },
    { id: "export", title: "CSV export", summary: "Export", expectedFiles: ["pkg/**"] },
  ]);
  project.write("check.cjs", SCRIPT);
  project.write("src/core.ts", "export const v = 2;\n");
});

afterEach(async () => {
  await until(() => !isChecking());
  project.remove();
});

const checkFiles = () => {
  const folder = path.join(project.dir, CHECKS_FOLDER);
  return existsSync(folder) ? readdirSync(folder).filter((name) => name !== ".gitignore") : [];
};
const isChecking = () => checkFiles().length > 0;

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Waited 15 seconds in vain");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const isRunning = () => checkFiles().includes("running");

/** Fires an event the way the terminal does: only the hooks that are installed for it run. */
function send(target: TerminalName, event: string, payload: Record<string, unknown>): string[] {
  const entries = (generateHooks(target, { prefix: "planlens" })[event] ?? []) as Array<{
    matcher?: string;
    command?: string;
    hooks?: { command: string }[];
  }>;
  return entries
    .filter(
      ({ matcher }) => !matcher || new RegExp(`^(?:${matcher})$`).test(`${payload.tool_name}`),
    )
    .flatMap((entry) => entry.hooks ?? [{ command: entry.command! }])
    .map(({ command }) => {
      const args = command.replace("planlens ", "").split(" ");
      const result = project.cli([...args, "--lang", "en"], {
        input: { cwd: project.dir, session_id: "s", hook_event_name: event, ...payload },
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim();
    });
}

const count = (word: "start" | "end") => {
  const file = path.join(project.dir, RAN);
  return existsSync(file) ? readFileSync(file, "utf8").split(word).length - 1 : 0;
};
const results = () => {
  const file = path.join(project.dir, ".planlens/evidence.json");
  if (!existsSync(file)) return [];
  return (JSON.parse(readFileSync(file, "utf8")) as { runs: EvidenceRun[] }).runs;
};
const verify = (...args: string[]) => project.cli(["verify", ...args, "--lang", "en"]);
const core = async () =>
  (await loadWorkspaceSnapshot(project.dir)).nodes.find((node) => node.id === "core")!;

describe("which code a result belongs to", () => {
  const isStale = async () => (await core()).evidenceStale;

  it("compares what the files contain, not when they were written", async () => {
    expect(verify("core").status).toBe(0);
    const file = path.join(project.dir, "src/core.ts");
    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later);
    expect(await isStale()).toBe(false);

    // An old date does not hide a change either.
    project.write("src/core.ts", "export const v = 3;\n");
    const earlier = new Date(Date.now() - 3_600_000);
    utimesSync(file, earlier, earlier);
    expect(await isStale()).toBe(true);

    project.write("src/core.ts", "export const v = 2;\n");
    expect(await isStale()).toBe(false);
  });

  it("notices a file that was added, and one that is gone without a trace in git", async () => {
    project.write("src/extra.ts", "export const extra = 1;\n");
    verify("core");
    expect(await isStale()).toBe(false);
    project.write("src/more.ts", "export const more = 1;\n");
    expect(await isStale()).toBe(true);
    verify("core");
    project.git("clean", "-fq", "src/extra.ts");
    expect(await isStale()).toBe(true);
  });

  it("still reads results of earlier versions, which only have a time", async () => {
    const run = { id: "old", nodeId: "core", cmd: CHECK, exitCode: 0, durationMs: 1 };
    const at = (offset: number) => new Date(Date.now() + offset).toISOString();
    const save = (finishedAt: string) =>
      project.write(".planlens/evidence.json", {
        runs: [{ ...run, outputTail: "", finishedAt }],
      });
    save(at(60_000));
    expect(await isStale()).toBe(false);
    save(at(-60_000));
    expect(await isStale()).toBe(true);
  });
});

describe("the fingerprint of all code", () => {
  it("is the same however far the code is on its way into a commit", async () => {
    const before = await computeTreeHash(project.dir);
    expect(before).toMatch(/^[0-9a-f]{40,64}$/);
    project.git("add", "src/core.ts");
    expect(await computeTreeHash(project.dir)).toBe(before);
    project.git("add", "-A");
    project.git("commit", "-qm", "work");
    expect(await computeTreeHash(project.dir)).toBe(before);
    project.write("src/core.ts", "export const v = 9;\n");
    expect(await computeTreeHash(project.dir)).not.toBe(before);
  });

  it("notices an edit of the same length right after git looked at the file", async () => {
    const seen = new Map<string, string | undefined>();
    for (let round = 0; round < 24; round++) {
      const content = `export const v = ${round % 2};\n`;
      project.write("src/core.ts", content);
      project.git("add", "-A");
      project.write(
        "src/core.ts",
        content.replace(/\d/, (digit) => String(Number(digit) + 5)),
      );
      // Crosses into the next second at a different point each round
      await new Promise((resolve) => setTimeout(resolve, 60));
      const hash = await computeTreeHash(project.dir);
      const key = String(round % 2);
      expect(seen.get(key) ?? hash).toBe(hash);
      seen.set(key, hash);
    }
    expect(seen.get("0")).not.toBe(seen.get("1"));
  });

  it("covers ignored files a check can depend on, but not what tools leave behind", async () => {
    project.write(".gitignore", ".planlens/\n.registry.json\n.env\n*.log\nnode_modules/\ndist/\n");
    project.write(".env", "MODE=a\n");
    project.write("pkg/node_modules/.package-lock.json", "{}");
    const before = await computeTreeHash(project.dir);
    project.write("app.log", "noise\n");
    project.write("dist/out.js", "generated\n");
    project.write(".planlens/notes", "own data\n");
    expect(await computeTreeHash(project.dir)).toBe(before);

    project.write(".env", "MODE=b\n");
    const changed = await computeTreeHash(project.dir);
    expect(changed).not.toBe(before);
    project.write("pkg/node_modules/.package-lock.json", '{"a":1}');
    expect(await computeTreeHash(project.dir)).not.toBe(changed);
  });

  it("leaves the index and the object store alone", async () => {
    const state = () => project.git("status", "--porcelain") + project.git("count-objects", "-v");
    const before = state();
    await computeTreeHash(project.dir);
    expect(state()).toBe(before);
  });
});

describe("planlens verify", () => {
  it("runs the milestone's own check, and reuses the pass while no code changed", () => {
    expect(verify("core").stdout).toContain("[PASS]");
    const again = verify("core");
    expect(again.status).toBe(0);
    expect(again.stdout).toContain("reused");
    expect(count("start")).toBe(1);
    expect(results()).toHaveLength(1);

    expect(verify("core", "--force").stdout).not.toContain("reused");
    expect(count("start")).toBe(2);

    // Any file counts: a check may read more than the files of its milestone.
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    expect(verify("core").stdout).not.toContain("reused");
    expect(count("start")).toBe(3);
  });

  it("never reuses a failure or a pass of another command", () => {
    project.write(".planlens/exit", "1");
    expect(verify("core").status).toBe(1);
    expect(verify("core").status).toBe(1);
    expect(count("start")).toBe(2);
    project.write(".planlens/exit", "0");
    expect(verify("core").status).toBe(0);
    expect(verify("--node", "core", "--cmd", "node check.cjs again").stdout).not.toContain(
      "reused",
    );
    expect(count("start")).toBe(4);
  });

  it("does not reuse a pass that is more than a day old", () => {
    verify("core");
    const runs = results();
    runs[0]!.finishedAt = new Date(Date.now() - 25 * 3_600_000).toISOString();
    project.write(".planlens/evidence.json", { runs });
    expect(verify("core").stdout).not.toContain("reused");
  });

  it("shows the command before it runs", () => {
    expect(verify("core").stderr).toContain(`running ${CHECK}`);
  });

  it("says what is missing when the milestone has no check", () => {
    const { status, stdout, stderr } = verify("export");
    expect(status).not.toBe(0);
    expect(stdout + stderr).toContain("--cmd");
  });
});

describe("which commands may run by themselves", () => {
  const report = (command: string) =>
    project.cli(["hook", "post-tool", "--target", "claude"], {
      input: {
        cwd: project.dir,
        session_id: "s",
        hook_event_name: "PostToolUse",
        tool_name: "Bash",
        tool_use_id: `use-${Math.random()}`,
        tool_input: { command },
        tool_response: { stdout: "ok", stderr: "" },
      },
    });

  it.each([
    `cat > notes.md <<'EOF'\n${CHECK}\nEOF`,
    `true || ${CHECK}`,
    `echo hi # ; ${CHECK}`,
    `echo "x; ${CHECK}"`,
    `cd /tmp && ${CHECK}`,
    `${CHECK}.bak`,
  ])("not one that was only mentioned, skipped or run elsewhere: %s", (command) => {
    report(command);
    expect(mayRunUnattended(project.dir, CHECK)).toBe(false);
  });

  it.each([`${CHECK} 2>&1 | tail -5`, `npm run build && ${CHECK}`, `CI=1 ${CHECK}; echo done`])(
    "one that really ran here: %s",
    (command) => {
      report(command);
      expect(mayRunUnattended(project.dir, CHECK)).toBe(true);
    },
  );

  it("keeps the quotes of a command given to planlens run", () => {
    project.cli(["run", "--", "echo", `x; ${CHECK}`]);
    expect(mayRunUnattended(project.dir, CHECK)).toBe(false);
    expect(results().at(-1)!.cmd).toBe(`echo "x; ${CHECK}"`);
    project.cli(["run", "--", ...CHECK.split(" ")]);
    expect(mayRunUnattended(project.dir, CHECK)).toBe(true);
  });
});

describe("checking after the agent stopped", () => {
  const hook = (action: string, target: string, payload: object) => {
    const result = project.cli(["hook", action, "--target", target, "--lang", "en"], {
      input: { cwd: project.dir, session_id: "s", ...payload },
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  };
  const tool = (tool_name: string, tool_input: object, target = "claude") =>
    hook("post-tool", target, {
      hook_event_name: "PostToolUse",
      turn_id: "t",
      tool_name,
      tool_use_id: `use-${Math.random()}`,
      tool_input,
      tool_response: target === "claude" ? { stdout: "ok", stderr: "" } : "ok",
    });
  const edit = () => tool("Edit", { file_path: path.join(project.dir, "src/core.ts") });
  const stop = (extra: object = {}, target = "claude") =>
    hook("stop", target, { hook_event_name: "Stop", ...extra });

  it("fills in the result that a pipe hid, without a word to the agent", async () => {
    edit();
    expect(tool("Bash", { command: `${CHECK} 2>&1 | tail -5` })).toBe("");
    expect(results()).toHaveLength(0);
    expect(stop()).toBe("");
    await until(() => results().length === 1);
    expect(results()[0]).toMatchObject({ nodeId: "core", cmd: CHECK, exitCode: 0 });
    expect((await core()).evidenceStale).toBe(false);
  });

  it("does the same for Codex, which never reports an exit code", async () => {
    const patch = "*** Begin Patch\n*** Update File: src/core.ts\n+x\n*** End Patch";
    tool("apply_patch", { command: patch }, "codex");
    tool("Bash", { command: CHECK }, "codex");
    expect(stop({ turn_id: "t" }, "codex")).toBe("");
    await until(() => results().length === 1);
    expect(results()[0]!.exitCode).toBe(0);
  });

  it("never starts a command by itself that did not run here before", async () => {
    edit();
    expect(mayRunUnattended(project.dir, CHECK)).toBe(false);
    stop();
    await until(() => !isChecking());
    expect(count("start")).toBe(0);
  });

  it("does not repeat a result that still holds", async () => {
    verify("core");
    edit();
    stop({ stop_hook_active: true });
    await until(() => !isChecking());
    expect(count("start")).toBe(1);
  });

  it("starts nothing after a turn that used no tools", async () => {
    verify("core");
    project.write("src/core.ts", "export const v = 5;\n");
    edit();
    stop();
    await until(() => count("end") === 2 && !isChecking());
    project.write("src/core.ts", "export const v = 6;\n");
    stop();
    expect(isChecking()).toBe(false);
  });

  it("makes way when the agent goes on, and catches up at the next stop", async () => {
    verify("core");
    project.write("src/core.ts", "export const v = 5;\n");
    project.write(".planlens/delay", "8000");
    edit();
    stop({ stop_hook_active: true });
    await until(() => count("start") === 2);

    // What it prints would end up in front of the person's own words.
    expect(send("claude", "UserPromptSubmit", { prompt: "One more thing" })).toEqual([""]);
    await until(() => !isRunning());
    project.write(".planlens/delay", "0");
    expect(results()).toHaveLength(1);

    stop({ stop_hook_active: true });
    await until(() => results().length === 2);
    // The first was stopped half way, so it never reached its end.
    expect([count("start"), count("end")]).toEqual([3, 2]);
  });

  it.each([
    ["claude", "UserPromptSubmit"],
    ["codex", "UserPromptSubmit"],
    ["gemini", "BeforeAgent"],
    ["cursor", "beforeSubmitPrompt"],
    ["antigravity", "PreInvocation"],
  ] as const)("makes way in %s when the person writes something", (target, event) => {
    project.write(`${CHECKS_FOLDER}/running`, "another process");
    const answers = send(target, event, { prompt: "One more thing", conversationId: "c" });
    expect(answers).toHaveLength(1);
    expect(isRunning()).toBe(false);
  });

  it("makes way for a check that someone asks for, but not for itself", () => {
    const running = `${CHECKS_FOLDER}/running`;
    project.write(running, "another process");
    verify("core");
    expect(isRunning()).toBe(false);

    project.write(running, "this process");
    process.env.PLANLENS_CHECKING = project.dir;
    try {
      interruptChecks(project.dir);
      expect(isRunning()).toBe(true);
    } finally {
      delete process.env.PLANLENS_CHECKING;
    }
    interruptChecks(project.dir);
    expect(isRunning()).toBe(false);
  });

  it("also checks after Gemini CLI finished", async () => {
    const response = { tool_response: { llmContent: "ok" } };
    const file_path = path.join(project.dir, "src/core.ts");
    send("gemini", "AfterTool", {
      tool_name: "write_file",
      tool_input: { file_path },
      ...response,
    });
    const ran = { tool_name: "run_shell_command", tool_input: { command: `${CHECK} | cat` } };
    send("gemini", "AfterTool", { ...ran, ...response });
    expect(results()).toHaveLength(0);
    expect(send("gemini", "AfterAgent", { prompt: "p", prompt_response: "r" })).toEqual([""]);
    await until(() => results().length === 1);
  });

  it("also checks after Cursor finished, but not after it was aborted", async () => {
    const session = { conversation_id: "c", workspace_roots: [project.dir] };
    const file_path = path.join(project.dir, "src/core.ts");
    send("cursor", "afterFileEdit", { ...session, file_path, edits: [] });
    send("cursor", "afterShellExecution", { ...session, command: `${CHECK} | cat`, output: "ok" });
    expect(send("cursor", "stop", { ...session, status: "aborted" })).toEqual([""]);
    expect(isChecking()).toBe(false);
    expect(send("cursor", "stop", { ...session, status: "completed" })).toEqual([""]);
    await until(() => results().length === 1);
  });

  it("finishes what a killed process left behind", async () => {
    verify("core");
    project.write("src/core.ts", "export const v = 5;\n");
    project.write(`${CHECKS_FOLDER}/queue-left`, '"core"\n');
    stop();
    await until(() => results().length === 2);
  });

  it("remembers a failure that nobody watched, for the note on failed approaches", async () => {
    noteCommand(project.dir, CHECK, 1);
    project.write(".planlens/exit", "1");
    queueChecks(project.dir, ["core"]);
    await runQueuedChecks({ root: project.dir, locale: "en" });
    expect(results()[0]!.exitCode).toBe(1);
    const saved = readdirSync(path.join(project.dir, ".planlens/memory/failures"));
    expect(saved.filter((name) => name.endsWith(".json"))).toHaveLength(1);
  });
});

describe.skipIf(process.platform === "win32")("ending a process that runs a check", () => {
  const isAlive = () => {
    try {
      process.kill(Number(readFileSync(path.join(project.dir, ".planlens/pid"), "utf8")), 0);
      return true;
    } catch {
      return false;
    }
  };
  const start = async (...args: string[]) => {
    noteCommand(project.dir, CHECK, 1);
    project.write(".planlens/delay", "60000");
    const child = spawn(
      process.execPath,
      [path.join(inject("compiledDir"), "cli.js"), ...args, "--project", project.dir],
      {
        cwd: project.dir,
        env: {
          ...process.env,
          PLANLENS_DISPATCH: "",
          PLANLENS_REGISTRY_PATH: path.join(project.dir, ".registry.json"),
        },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    return { child, ended, output: () => output };
  };

  it("ends the check when the terminal is closed, and keeps it queued", async () => {
    queueChecks(project.dir, ["core"]);
    const { child, ended } = await start("hook", "checks");
    await until(() => count("start") === 1);
    child.kill("SIGHUP");
    await ended;
    await until(() => !isAlive());
    expect(checkFiles().map((name) => name.replace(/-.*/, "-"))).toEqual(["queue-"]);
    project.write(".planlens/delay", "0");
    await runQueuedChecks({ root: project.dir, locale: "en" });
    expect(results()).toHaveLength(1);
  });

  it("ends a check that does not listen at the second request", async () => {
    project.write(".planlens/stubborn", "1");
    queueChecks(project.dir, ["core"]);
    const { child, ended } = await start("hook", "checks");
    await until(() => count("start") === 1);
    child.kill("SIGINT");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(isAlive()).toBe(true);
    child.kill("SIGINT");
    await ended;
    await until(() => !isAlive());
    project.write(".planlens/stubborn", "");
    project.write(".planlens/delay", "0");
    await runQueuedChecks({ root: project.dir, locale: "en" });
  });

  it("ends the check that the page started", async () => {
    const { child, ended, output } = await start("open", "--no-open", "--port", "0");
    await until(() => /http:\S+/.test(output()));
    const url = /http:\/\/[^/\s]+/.exec(output())![0];
    void fetch(`${url}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "core" }),
    }).catch(() => undefined);
    await until(() => count("start") === 1);
    child.kill("SIGHUP");
    await ended;
    await until(() => !isAlive());
  });
});

describe("a command that takes too long", () => {
  it.skipIf(process.platform === "win32")("is stopped with everything it started", async () => {
    let output = "";
    const result = await runShell("sleep 30 & echo $!; wait", {
      cwd: project.dir,
      timeoutMs: 300,
      onStdout: (chunk) => {
        output += chunk;
      },
    });
    expect(result).toMatchObject({ exitCode: 124, stopped: "timeout" });
    const pid = Number(output.trim());
    expect(pid).toBeGreaterThan(0);
    expect(() => process.kill(pid, 0)).toThrow();
  });
});

describe("a command that leaves something behind", () => {
  const hasPerl = spawnSync("perl", ["-e", "1"]).status === 0;
  // The parent leaves the group and collects its dead child late, as a busy system does.
  const LATE =
    '$p = fork; exec "true" if !$p; setpgrp(0, 0); select(undef, undef, undef, 0.4); waitpid($p, 0)';

  it.skipIf(!hasPerl)("is over once that is gone, and not while it is ending", async () => {
    let output = "";
    const result = await runShell(`perl -e '${LATE}' > /dev/null 2>&1 & echo $$; sleep 0.2`, {
      cwd: project.dir,
      timeoutMs: 10_000,
      onStdout: (chunk) => {
        output += chunk;
      },
    });
    expect(result).toMatchObject({ exitCode: 0 });
    const group = Number(output.trim());
    expect(group).toBeGreaterThan(0);
    expect(() => process.kill(-group, 0)).toThrow(/ESRCH/);
  });
});
