import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withCheckTurn } from "../src/engine/checkTurn.js";
import { type CodeState, hashCovered, readCode } from "../src/engine/codeHash.js";
import {
  type ExampleRecord,
  loadResults,
  noteAsked,
  resultKey,
  updateResult,
} from "../src/engine/exampleResults.js";
import { changeExample, type ExampleDraft, setManualOnly } from "../src/engine/exampleStore.js";
import type { Example } from "../src/engine/examples.js";
import type { ExampleEvent } from "../src/engine/journal.js";
import { noteCommand } from "../src/engine/knownCommands.js";
import {
  CHECKS_FOLDER,
  queueChangedFiles,
  queueChecks,
  runQueuedChecks,
} from "../src/engine/queuedChecks.js";
import type { WorkbenchSnapshot } from "../src/engine/reconciler.js";
import { startServer } from "../src/server/httpServer.js";
import { examplesOf } from "./support/examples.js";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;
let dir: string;
/** As the test finds it. */
let code: CodeState;

const RAN = ".planlens/ran";
/** A stand-in for a command. It notes that it ran where git does not look. */
const note = (name: string) => `echo ${name} >> ${RAN}; echo right`;
/** What ran since this was asked last. */
const takeRan = (): string[] => {
  const file = path.join(dir, RAN);
  const names = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  rmSync(file, { force: true });
  return names;
};

beforeEach(async () => {
  const node = { id: "core", title: "Core", summary: "", expectedFiles: ["src/**"] };
  project = createProject([{ ...node, verifyCmd: note("core") }]);
  dir = project.dir;
  noteCommand(dir, note("core"));
  code = (await readCode(dir))!;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  const isIdle = () => checkFiles().every((name) => name.startsWith("queue"));
  await expect.poll(isIdle, { timeout: 8_000 }).toBe(true);
  project.remove();
});

const checkFiles = () => {
  const folder = path.join(dir, CHECKS_FOLDER);
  return existsSync(folder) ? readdirSync(folder).filter((name) => name !== ".gitignore") : [];
};
const propose = (name: string, extra: Partial<ExampleDraft> = {}, cwd = dir): Example =>
  examplesOf(dir).propose(
    name,
    { check: { run: note(name), expect: { equals: "right" } }, ...extra },
    cwd,
  );
/** Whoever confirms an example has it run at once. */
const confirm = ({ label }: Example, cwd = dir): Example => {
  const example = examplesOf(dir).confirm(label, cwd);
  noteAsked(cwd, example.current);
  return example;
};
const reword = ({ label }: Example, name: string): ExampleEvent =>
  examplesOf(dir).reword(label, note(name));
/** Stores that this wording passed twice, some hours ago, when only other files were different. */
const passed = (version: ExampleEvent, hoursAgo = 1, extra: Partial<ExampleRecord> = {}) => {
  const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const ownId = hashCovered(code, version.paths);
  noteAsked(dir, version);
  updateResult(dir, resultKey(version), () => ({
    last: { outcome: "passed", at, durationMs: 1, codeId: "before", ownId, output: "" },
    lastPass: { at, codeId: "before" },
    isRepeatable: true,
    ...extra,
  }));
};
const setCode = (value: number) => project.write("src/core.ts", `export const v = ${value};\n`);
type Params = Partial<Parameters<typeof runQueuedChecks>[0]>;
const runRound = (params: Params = {}) => runQueuedChecks({ root: dir, locale: "en", ...params });

it("starts with what is most likely to break, and leaves the rest for the next round", async () => {
  const elsewhere = `${dir}-elsewhere`;
  try {
    project.git("worktree", "add", "-q", elsewhere);
    const onlySrc = { paths: ["src/**"] };
    const onlyPkg = { paths: ["pkg/**"] };
    passed(propose("proposed").current, 9);
    // The code of these two is on another branch. One failed here, and its files are as they were.
    const arrived = confirm(propose("arrived", onlySrc, elsewhere), elsewhere);
    const missing = confirm(propose("missing", onlyPkg, elsewhere), elsewhere);
    const ownId = hashCovered(code, missing.current.paths);
    const failed = { outcome: "failed", at: "", durationMs: 1, ownId, output: "" } as const;
    passed(missing.current, 9, { last: failed, lastPass: undefined });
    const recent = confirm(propose("recent", onlyPkg));
    passed(recent.current, 1);
    // Another title is nothing else to run.
    changeExample(dir, { id: recent.label, base: recent.base, title: "Renamed", source: "agent" });
    const old = confirm(propose("old", onlyPkg));
    passed(old.current, 5);
    passed(reword(old, "old-reworded"), 5);
    passed(confirm(propose("touched", onlySrc)).current, 1);

    setCode(2);
    queueChecks(dir, ["core"]);
    await runRound();
    const later = ["old", "old-reworded", "recent", "proposed"];
    expect(takeRan()).toEqual(["touched", ...later, "arrived", "core"]);

    // Five minutes go by while the second example runs.
    const { now } = Date;
    let isLate = false;
    vi.spyOn(Date, "now").mockImplementation(() => now() + (isLate ? 5 * 60_000 : 0));
    setCode(3);
    queueChecks(dir, ["core"]);
    await runRound({
      onEnd: (_nodeIds, name) => {
        if (name.includes("arrived")) isLate = true;
      },
    });
    expect(takeRan()).toEqual(["touched", "arrived", "core"]);
    expect(checkFiles()).toEqual([]);

    isLate = false;
    queueChangedFiles(dir, []);
    const stop = new AbortController();
    const onStart = (_nodeIds: string[], name: string) => {
      if (name.includes("recent")) stop.abort();
    };
    await runRound({ signal: stop.signal, onStart });
    expect(takeRan()).toEqual(later.slice(0, 2));
    expect(checkFiles()).toHaveLength(1);
    await runRound();
    expect(takeRan()).toEqual(later.slice(2));
    expect(loadResults(dir).get(resultKey(arrived.current))?.lastPass).toBeDefined();
  } finally {
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

it("runs nothing by itself that nobody agreed to, or that does harm", async () => {
  const request = { method: "GET", path: "/" };
  const service = { serve: note("service"), request, expect: { status: 200 } };
  passed(propose("service", { check: service }).current);
  propose("never tried");
  passed(confirm(propose("once")).current, 1, { isRepeatable: false });
  passed(confirm(propose("data")).current, 1, { touches: ["users.db"] });
  // The owner's setting is about the example, whatever it says next.
  const manual = confirm(propose("manual"));
  passed(reword(manual, "manual-reworded"));
  const { base } = examplesOf(dir).find(manual.label);
  setManualOnly(dir, { id: manual.label, base, value: true });
  const agreed = confirm(propose("agreed"));
  passed(agreed.current);
  reword(agreed, "agreed-reworded");

  queueChangedFiles(dir, []);
  await runRound();
  expect(takeRan()).toEqual(["agreed"]);
  project.write("notes.md", "Something else\n");
  expect(project.cli(["verify"]).status).toBe(0);
  expect(takeRan()).toEqual(["agreed"]);
});

it("looks at the examples after an agent that only used the shell", async () => {
  const work = () => {
    setCode(2);
    const command = "sed -i '' s/1/2/ src/core.ts";
    const ran = { tool_name: "Bash", tool_input: { command }, tool_response: { stdout: "" } };
    for (const [action, payload] of [
      ["post-tool", { hook_event_name: "PostToolUse", ...ran }],
      ["stop", { hook_event_name: "Stop" }],
    ] as const) {
      const input = { cwd: dir, session_id: "s", ...payload };
      const { status, stderr } = project.cli(["hook", action, "--target", "claude"], { input });
      expect(status, stderr).toBe(0);
    }
  };
  propose("never tried");
  work();
  expect(checkFiles()).toEqual([]);
  passed(propose("proposed").current);
  work();
  await expect.poll(takeRan, { timeout: 15_000 }).toEqual(["proposed"]);
});

it("is started by the page as well, once for every state of the code", async () => {
  const other = net.createServer();
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  const { port } = other.address() as net.AddressInfo;
  vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(dir, ".registry.json"));
  // Like a build, it writes a file again that then says the same as before.
  const prepare = "touch notes.md";
  project.write("notes.md", "Something new\n");
  const request = { method: "GET", path: "/" };
  const check = { prepare, serve: "true", port, request, expect: { status: 200 } };
  const service = confirm(propose("service", { check }));
  passed(confirm(propose("agreed")).current);
  const lastTry = () => loadResults(dir).get(resultKey(service.current))?.blocked?.at;

  const server = await startServer({
    cwd: dir,
    port: 0,
    autoVerifyQuietMs: 100,
    isBusy: () => false,
  });
  /** Every look at the page asks for the state, and waits for that. */
  const look = () => fetch(`${server.url}/api/state`).then((res) => res.arrayBuffer());
  const newTry = async (since: string | undefined) => {
    await expect.poll(() => look().then(lastTry), { timeout: 15_000 }).not.toBe(since);
    await expect.poll(checkFiles, { timeout: 15_000 }).toEqual([]);
    return lastTry();
  };
  try {
    // While somebody else runs checks it has to wait, but then it comes back to it.
    let finish = () => {};
    const others = withCheckTurn(
      dir,
      "foreground",
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await expect.poll(() => look().then(checkFiles), { timeout: 15_000 }).toContain("queue");
    finish();
    await others;
    const first = await newTry(undefined);
    expect(takeRan()).toEqual(["agreed"]);
    for (let i = 0; i < 5; i += 1) {
      await look();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect([takeRan(), lastTry()]).toEqual([[], first]);

    // Somebody else had the port, so the end of an agent's work is a reason to try again.
    queueChangedFiles(dir, []);
    await runRound();
    const second = lastTry();
    expect([takeRan(), second === first]).toEqual([[], false]);

    project.write("notes.md", "Something else\n");
    await newTry(second);
    expect(takeRan()).toEqual(["agreed"]);
  } finally {
    await server.close();
    other.close();
  }
});

it("promises a new run only on a page that will start one", async () => {
  vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(dir, ".registry.json"));
  setCode(2);
  queueChecks(dir, ["core"]);
  await runRound();
  setCode(3);
  const promises: unknown[] = [];
  for (const readonly of [false, true]) {
    const server = await startServer({ cwd: dir, port: 0, readonly });
    const state = await fetch(`${server.url}/api/state`).then((res) => res.json());
    promises.push((state as WorkbenchSnapshot).nodes[0]!.checks.willRerun);
    await server.close();
  }
  expect(promises).toEqual([true, undefined]);
});
