import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendEvidenceRecord } from "../src/engine/hooks.js";
import { appendJournalEvents } from "../src/engine/journal.js";
import { noteCommand } from "../src/engine/knownCommands.js";
import { queueChangedFiles, queueChecks, runQueuedChecks } from "../src/engine/queuedChecks.js";
import type { EvidenceRun } from "../src/engine/schema.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;
afterEach(() => project.remove());

const node = (id: string, verifyCmd?: string) => ({
  id,
  title: id,
  summary: "",
  expectedFiles: [`src/${id}/**`],
  ...(verifyCmd ? { verifyCmd } : {}),
});
const begin = (...ids: string[]) => {
  for (const id of ids) project.write(`src/${id}/index.ts`, "export {};\n");
};
const accept = (...ids: string[]) => {
  const at = new Date().toISOString();
  appendJournalEvents(
    project.dir,
    ids.map((nodeId) => ({
      kind: "signoff",
      source: "human",
      action: "accepted",
      nodeId,
      title: nodeId,
      at,
    })),
  );
  project.write(".planlens/review.json", {
    blueprintVersion: "1",
    reviewedAt: at,
    overallStatus: "approved",
    decisions: [],
    nodeSignoffs: ids.map((nodeId) => ({ nodeId, action: "accepted", updatedAt: at })),
  });
};
/** What a hook stores after an agent ran a test, and whose result it is. */
const ran = async (cmd: string, exitCode: number) => {
  const facts = { cwd: project.dir, durationMs: 0, outputTail: "" };
  const runs = await appendEvidenceRecord({ ...facts, cmd, exitCode });
  return runs.map(({ nodeId }) => nodeId);
};
const levels = async () =>
  (await loadWorkspaceSnapshot(project.dir)).nodes.map(({ checks }) => checks.level);

describe("a test that an agent runs", () => {
  /** Results hold it with the token masked. */
  const LOGIN = `npm test -- login --token=ghp_${"a1B2c3D4e5".repeat(3)}`;

  beforeEach(() => {
    project = createProject([
      node("login", LOGIN),
      node("export", "npm test"),
      node("import", "npm test"),
      node("search"),
    ]);
    begin("login", "export", "search");
    accept("login", "export");
  });

  it("is about the milestones whose check it is, or the open one, but never finished work", async () => {
    expect(await ran(`CI=1 ${LOGIN}`, 0)).toEqual(["login"]);
    // Nobody has begun the import, so there is nothing yet that could pass.
    expect(await ran("npm test", 0)).toEqual(["export"]);
    expect(await ran("npx vitest run test/other.test.ts", 1)).toEqual(["search"]);

    accept("login", "export", "search");
    expect(await ran("npx vitest run test/more.test.ts", 1)).toEqual([undefined]);
    expect(await levels()).toEqual(["self", "self", "not-started", "failed"]);
    // What failed is only answered by the same command.
    expect(await ran("npx vitest run test/other.test.ts", 0)).toEqual(["search"]);
    expect(await levels()).toEqual(["self", "self", "not-started", "self"]);
  });

  it("never pushes the result of a milestone's own check out of the store", async () => {
    await ran(LOGIN, 1);
    const { runs } = project.json<{ runs: EvidenceRun[] }>(".planlens/evidence.json");
    const other = { ...runs[0]!, cmd: "npm run lint", exitCode: 0 };
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...other,
      id: `other-${i}`,
      finishedAt: new Date(Date.now() + i).toISOString(),
    }));
    project.write(".planlens/evidence.json", { runs: [...runs, ...many] });
    await ran("npm test", 0);
    expect((await levels())[0]).toBe("failed");
  });
});

describe("a check that failed because of a file of nobody", () => {
  const CHECK = "node .planlens/check.cjs";
  const LOG = ".planlens/ran.log";
  const util = (text: string) => project.write("shared/util.ts", `export const v = "${text}";\n`);
  const countRuns = () => readFileSync(path.join(project.dir, LOG), "utf8").length;

  beforeEach(async () => {
    project = createProject([node("login", CHECK), node("export", CHECK), node("import", CHECK)]);
    project.write(
      ".planlens/check.cjs",
      `const fs = require("node:fs");
fs.appendFileSync("${LOG}", "x");
// Git does not ignore it, so every run changes the code a little.
fs.writeFileSync("report.txt", String(process.hrtime.bigint()));
process.exit(fs.readFileSync("shared/util.ts", "utf8").includes("broken") ? 1 : 0);`,
    );
    project.write(LOG, "");
    begin("login", "export");
    noteCommand(project.dir, CHECK, 1);
    util("broken");
    await ran(CHECK, 1);
  });

  it("runs again whichever file is mended, once for every milestone that has it", async () => {
    const runAfter = async (text: string, files: string[]) => {
      util(text);
      queueChangedFiles(project.dir, files);
      await runQueuedChecks({ root: project.dir, locale: "en" });
      return [...(await levels()), countRuns()];
    };
    util("mended");
    expect(await levels()).toEqual(["changed", "changed", "not-started"]);
    expect(await runAfter("mended", ["shared/util.ts"])).toEqual([
      "self",
      "self",
      "not-started",
      1,
    ]);
    // Nobody watches, so it takes two failures.
    queueChecks(project.dir, ["login", "export"]);
    for (const id of ["login", "export"]) project.write(`src/${id}/more.ts`, "export {};\n");
    expect(await runAfter("broken", [])).toEqual(["failed", "failed", "not-started", 3]);
    // An agent that edits with shell commands names no file.
    expect(await runAfter("mended", [])).toEqual(["self", "self", "not-started", 4]);
  });

  it("runs again while the page is open, and when somebody asks for one of them", async () => {
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    const options = { cwd: project.dir, port: 0, autoVerifyQuietMs: 50, isBusy: () => false };
    const server = await startServer(options);
    const look = async () => (await fetch(`${server.url}/api/state`)).json();
    try {
      // What failed is no reason to run it again.
      await look();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(countRuns()).toBe(0);
      util("mended");
      await vi.waitUntil(async () => (await look()).nodes[0].checks.level === "self", {
        timeout: 10_000,
        interval: 100,
      });
      expect([await levels(), countRuns()]).toEqual([["self", "self", "not-started"], 1]);
    } finally {
      await server.close();
      vi.unstubAllEnvs();
    }
    util("mended again");
    begin("login", "export");
    project.write("src/export/index.ts", "export const a = 1;\n");
    const { stdout } = project.cli(["verify", "export"]);
    expect(stdout).toContain("targets=[export, login]");
  });
});

describe("work that is on another branch", () => {
  const look = async () => {
    const [{ checks, needsAutoReverify = false }] = (await loadWorkspaceSnapshot(project.dir))
      .nodes;
    return [checks.level, checks.madeIn, needsAutoReverify];
  };
  const commit = (message: string) => {
    project.git("add", "-A");
    project.git("commit", "-qm", message, "--no-verify");
  };
  const write = (text: string) =>
    project.write("src/export/index.ts", `export const v = "${text}";\n`);

  beforeEach(async () => {
    project = createProject([node("export", "npm test")]);
    write("first");
    await ran("npm test", 0);
    accept("export");
    // As with an agent that only starts a branch when it is about to commit.
    project.git("checkout", "-qb", "feat");
  });

  it("does not fail here, and guards again once it is merged", async () => {
    expect(await look()).toEqual(["self", undefined, false]);
    write("second");
    expect(await look()).toEqual(["changed", undefined, true]);
    await ran("npm test", 0);
    commit("export");
    expect(await look()).toEqual(["self", undefined, false]);

    project.git("checkout", "-q", "main");
    // It is tried once, in case that is wrong.
    expect(await look()).toEqual(["elsewhere", "feat", true]);
    expect(await ran("npm test", 1)).toEqual([undefined]);
    const { nodes, attention, summary } = await loadWorkspaceSnapshot(project.dir);
    expect([nodes[0]!.changedSinceAccepted, attention.now]).toEqual([undefined, []]);
    expect(summary.failedOrDriftCount).toBe(0);

    project.git("merge", "-q", "--squash", "feat");
    commit("export, squashed");
    expect(await look()).toEqual(["self", undefined, false]);
    write("broken");
    expect(await look()).toEqual(["changed", undefined, true]);
    await ran("npm test", 1);
    expect(await look()).toEqual(["failed", undefined, false]);
  });

  it("does not wait for a look here while nobody has judged it yet", async () => {
    const stand = async () => {
      const { nodes, attention } = await loadWorkspaceSnapshot(project.dir);
      const [{ humanState, checks }] = nodes;
      return [humanState, checks.level, attention.now.map(({ kind }) => kind)];
    };
    project.remove();
    project = createProject([node("export", "npm test")]);
    write("first");
    await ran("npm test", 0);
    project.git("checkout", "-qb", "feat");
    // Not committed yet, so it came along.
    expect(await stand()).toEqual(["checked", "self", []]);
    await ran("npm test", 0);
    commit("export");
    project.git("checkout", "-q", "main");
    expect(await stand()).toEqual(["waiting", "elsewhere", []]);
    project.git("checkout", "-q", "feat");
    expect(await stand()).toEqual(["checked", "self", []]);
  });

  it("guards a branch that starts from it, although the code changed before anybody looked", async () => {
    commit("export");
    await look();
    write("unchecked");
    commit("more");
    project.git("checkout", "-qb", "next");
    expect(await look()).toEqual(["changed", undefined, true]);
  });

  it("still guards every branch when an older version stored its result without a note", async () => {
    commit("export");
    for (const folder of [".planlens/memory", ".git/planlens"]) {
      rmSync(path.join(project.dir, folder, "passes.json"));
    }
    project.git("checkout", "-q", "main");
    expect(await look()).toEqual(["changed", undefined, true]);
  });
});
