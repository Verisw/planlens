import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pickOwner } from "../src/engine/attribution.js";
import { listDeadEnds } from "../src/engine/deadEnds.js";
import { FAILURES_FOLDER } from "../src/engine/failedApproach.js";
import { appendJournalEvents, getJournalPath, readJournal } from "../src/engine/journal.js";
import { createProject, type TestProject } from "./support/project.js";

const TEST_CMD = "npx vitest run";
const NODES = [
  {
    id: "core",
    title: "Core storage",
    summary: "Persist invoices",
    expectedFiles: ["src/**"],
    verifyCmd: TEST_CMD,
  },
];

let project: TestProject;

beforeEach(() => {
  project = createProject(NODES);
});

afterEach(() => project.remove());

const codeWith = (name: string) =>
  `${Array.from({ length: 8 }, (_, i) => `export const ${name}${i} = ${name}(${i});`).join("\n")}\n`;

const deadend = (...args: string[]) => project.cli(["deadend", ...args, "--lang", "en"]);
const resume = () => project.cli(["resume", "--lang", "en"]).stdout;
const texts = () => listDeadEnds(project.dir).map((event) => event.text);

/** Reports a test run the way Claude Code does; returns what the agent is told. */
function runTests(session: string, passed: boolean, command = TEST_CMD): string {
  const result = project.cli(["hook", "post-tool", "--target", "claude", "--lang", "en"], {
    input: {
      cwd: project.dir,
      session_id: session,
      hook_event_name: passed ? "PostToolUse" : "PostToolUseFailure",
      tool_name: "Bash",
      tool_use_id: `run-${Math.random()}`,
      tool_input: { command },
      ...(passed
        ? { tool_response: { stdout: "ok", stderr: "", interrupted: false } }
        : { error: "Exit code 1\nAssertionError: expected 1 to be 2" }),
    },
  });
  expect(result.status, result.stderr).toBe(0);
  const text = result.stdout.trim();
  return text ? (JSON.parse(text).hookSpecificOutput?.additionalContext ?? "") : "";
}

function failThenPass(before: string, after: string, between = () => {}): string {
  project.write("src/core.ts", before);
  runTests("s", false);
  between();
  project.write("src/core.ts", after);
  return runTests("s", true);
}

describe("the deadend command", () => {
  it("records an approach once and tells the next session", () => {
    const add = () => deadend("add", "Global cache", "--reason", "Stale reads", "--path", "src/**");
    expect(add().status).toBe(0);
    expect(add().status).toBe(0);
    expect(listDeadEnds(project.dir)).toMatchObject([
      { text: "Global cache", reason: "Stale reads", files: ["src/**"] },
    ]);
    expect(resume()).toContain("Global cache");
    expect(deadend("list").stdout).toContain("Stale reads");
  });

  it.each([
    ["no reason", ["add", "Global cache"], "--reason"],
    ["no approach", ["add", "--reason", "x"], "deadend add"],
    ["an unknown id", ["retract", "nope"], "nope"],
    ["an unknown action", ["remove", "x"], "remove"],
  ])("rejects %s and says what to do", (_name, args, message) => {
    const { status, stdout, stderr } = deadend(...args);
    expect(status).toBe(1);
    expect(stdout + stderr).toContain(message);
    expect(texts()).toEqual([]);
  });

  it("stops sending one that was withdrawn", () => {
    deadend("add", "Global cache", "--reason", "Stale reads");
    const { id } = listDeadEnds(project.dir)[0]!;
    expect(deadend("retract", id, "--reason", "Works since v2").status).toBe(0);
    expect(resume()).not.toContain("Global cache");
    expect(deadend("list").stdout).not.toContain("Global cache");
    expect(deadend("list", "--all").stdout).toContain("Global cache");
  });
});

describe("approaches dropped after a failure", () => {
  it("records what vanished, unconfirmed and without the code", () => {
    project.write("src/core.ts", codeWith("redisCache"));
    runTests("s", false);
    const folder = path.join(project.dir, FAILURES_FOLDER);
    const stored = readdirSync(folder)
      .map((name) => readFileSync(path.join(folder, name), "utf8"))
      .join("");
    expect(stored).toContain("redisCache");
    expect(stored).not.toContain("export const");
    project.write("src/core.ts", codeWith("plainFile"));
    runTests("s", true);
    const found = readJournal(project.dir).entries.map(({ event }) => event);
    expect(found).toMatchObject([
      { unconfirmed: true, source: "system", nodeId: "core", files: ["src/core.ts"] },
    ]);
    expect(found[0]).toMatchObject({
      text: expect.stringContaining("redisCache"),
      reason: expect.stringContaining("AssertionError"),
    });
    expect(resume()).not.toContain("redisCache");
  });

  it("stays silent about a small fix, moved code, or a commit in between", () => {
    failThenPass(codeWith("store"), codeWith("store").replace("store(3)", "store(4)"));
    failThenPass(codeWith("store"), `// moved\n\n${codeWith("store")}`);
    failThenPass(codeWith("redisCache"), codeWith("plainFile"), () => {
      project.git("add", "-A");
      project.git("commit", "-qm", "wip");
    });
    expect(readJournal(project.dir).entries).toEqual([]);
  });

  it("asks about it once per session and blocks nothing", () => {
    const told = failThenPass(codeWith("redisCache"), codeWith("plainFile"));
    expect(told).toContain("deadend confirm");
    expect(told).toContain("redisCache");
    expect(runTests("s", true)).not.toContain("deadend confirm");
  });

  it("tells a run through the command line about what that run found, and no older ones", () => {
    project.write(
      "check.cjs",
      'process.exit(require("fs").readFileSync("src/core.ts", "utf8").includes("redis") ? 1 : 0);\n',
    );
    const run = () => project.cli(["run", "--lang", "en", "--", "node", "check.cjs"]);
    project.write("src/core.ts", codeWith("redisCache"));
    expect(run().status).toBe(1);
    project.write("src/core.ts", codeWith("plainFile"));
    expect(run().stderr).toContain("deadend confirm");
    expect(run().stderr).not.toContain("deadend confirm");
  });

  it("keeps sending a confirmed one after its milestone passed", () => {
    failThenPass(codeWith("redisCache"), codeWith("plainFile"));
    const { id } = readJournal(project.dir).entries[0]!.event;
    const confirm = () => deadend("confirm", id, "--reason", "Redis is not allowed here");
    expect(confirm().status).toBe(0);
    expect(resume()).toContain("Redis is not allowed here");

    const kept = listDeadEnds(project.dir);
    expect(kept).toHaveLength(1);
    expect(deadend("retract", kept[0]!.id).status).toBe(0);
    expect(resume()).not.toContain("redisCache");
    expect(confirm().status).toBe(0);
    expect(resume()).toContain("redisCache");
  });

  it("forgets one that was not an approach", () => {
    failThenPass(codeWith("mongoStore"), codeWith("plainFile"));
    const { id } = readJournal(project.dir).entries[0]!.event;
    expect(deadend("retract", id).status).toBe(0);
    expect(deadend("list", "--all").status).toBe(0);
    expect(resume()).not.toContain("mongoStore");
    expect(texts()).toEqual([]);
  });
});

describe("whose result it is", () => {
  const nodes = [
    { id: "a", expectedFiles: ["src/**"], verifyCmd: "npm run a" },
    { id: "b", expectedFiles: ["src/**", "b/**"], verifyCmd: "npm run b" },
  ] as Parameters<typeof pickOwner>[0];

  it("prefers the named, then the dispatched, then the command, then the files", () => {
    const run = { cmd: "npm run a", changedFiles: ["b/x.ts"] };
    expect(pickOwner(nodes, { ...run, nodeId: "b", dispatchedNodeId: "a" })).toBe("b");
    expect(pickOwner(nodes, { ...run, cmd: "npm run b", dispatchedNodeId: "a" })).toBe("a");
    expect(pickOwner(nodes, run)).toBe("a");
    expect(pickOwner(nodes, { ...run, cmd: "npm test" })).toBe("b");
    expect(pickOwner(nodes, { cmd: "npm test", changedFiles: ["docs/x.md"] })).toBeUndefined();
  });
});

describe("records written by other versions", () => {
  it("skips a kind it does not know and reads the rest", () => {
    appendJournalEvents(project.dir, [
      { kind: "attempt", source: "agent", result: "failed", text: "Old one", files: [] },
    ]);
    const file = getJournalPath(project.dir);
    const unknown = { kind: "check", id: "c1", at: "2026-12-20T00:00:00.000Z", nodeId: "gone" };
    project.write(
      path.relative(project.dir, file),
      `${JSON.stringify(unknown)}\n${readFileSync(file, "utf8")}`,
    );
    const { entries, badLineCount } = readJournal(project.dir);
    expect(entries).toHaveLength(1);
    expect(badLineCount).toBe(0);
    expect(project.cli(["memory", "list", "--lang", "en"]).stdout).toContain("Old one");
  });
});

it("does not mistake its own command for a test run", () => {
  expect(runTests("s", true, `planlens rule set "Always run ${TEST_CMD}"`)).toBe("");
});
