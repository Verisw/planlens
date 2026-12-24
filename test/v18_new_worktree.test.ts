import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { describeBroken, groupBroken, listBroken } from "../src/engine/brokenWork.js";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import { readExampleInput } from "../src/engine/exampleCheck.js";
import { runExamples } from "../src/engine/exampleRunner.js";
import {
  confirmExamples,
  loadExamples,
  proposeExamples,
  setManualOnly,
} from "../src/engine/exampleStore.js";
import { type Example, findExample } from "../src/engine/examples.js";
import { queueChangedFiles, queueChecks, runQueuedChecks } from "../src/engine/queuedChecks.js";
import { formatStatusReport } from "../src/engine/statusReport.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;
let dir: string;
/** A new worktree: git brings neither the package nor `.env` along. */
let other: string;

const CHECK = "node src/total.cjs";
const TOTAL = 'console.log("total " + require("dep")(100));\n';
const NODE = {
  ...{ id: "total", title: "Total", summary: "", expectedFiles: ["src/total.cjs"] },
  verifyCmd: CHECK,
};

const put = (cwd: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), text);
};
const install = (cwd: string) => {
  put(cwd, "node_modules/dep/index.js", "module.exports = (n) => n.toFixed(2);\n");
  put(cwd, "node_modules/.package-lock.json", "{}");
};
/** Agents store examples for their work, and the owner agrees to all of them. */
const store = async (runs: Record<string, string>) => {
  const inputs = Object.entries(runs).map(([run, word], i) => {
    const raw = { title: `Example ${i}`, run, expect: { contains: [word] } };
    return { ...readExampleInput(dir, raw), source: "agent" as const };
  });
  const stored = proposeExamples(dir, inputs).map(({ example }) => example);
  await runExamples(
    dir,
    stored.map((example) => ({ example, version: example.current })),
    { isAsked: true },
  );
  confirmExamples(
    dir,
    loadExamples(dir).examples.map(({ label, base }) => ({ id: label, base })),
  );
};
const commitAndBranch = () => {
  project.git("add", "-A");
  project.git("commit", "-qm", "work", "--no-verify");
  project.git("worktree", "add", "-q", "-b", "task", other);
  const plan = ".planlens/blueprint.json";
  cpSync(path.join(dir, plan), path.join(other, plan), { recursive: true });
};
/** The names of what ran by itself after an agent stopped. */
const stop = async (cwd = other): Promise<string[]> => {
  const ran: string[] = [];
  queueChangedFiles(cwd, []);
  const onStart = (_ids: string[], name: string) => void ran.push(name);
  await runQueuedChecks({ root: cwd, locale: "en", onStart });
  return ran;
};
const statesOf = async (cwd = other) =>
  ((await loadWorkspaceSnapshot(cwd)).examples ?? []).map(({ state }) => state);

beforeEach(() => {
  project = createProject();
  dir = project.dir;
  other = `${dir}-other`;
  project.write(".gitignore", ".planlens/\nnode_modules/\n.env\ndist/\ncoverage/\n.claude/\n");
  project.write("src/total.cjs", TOTAL);
  project.write("src/tax.cjs", 'console.log(require("fs").readFileSync(".env", "utf8"));\n');
  project.write(".env", "TAX=10\n");
  // Everybody has settings of their own, and nothing depends on them.
  project.write(".claude/settings.local.json", "{}");
  project.write("coverage/report.txt", "");
  install(dir);
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(other, { recursive: true, force: true });
  project.remove();
});

it("is not blamed on the code, told once for all, and settled by the installation", async () => {
  const more = [1, 2, 3].map((i) => [`${CHECK} ${i}`, "total 100.00"]);
  await store({ [CHECK]: "total 100.00", "node src/tax.cjs": "TAX", ...Object.fromEntries(more) });
  commitAndBranch();
  put(other, "README.md", "An agent only writes documentation.\n");
  expect(await stop()).toHaveLength(5);

  const snapshot = await loadWorkspaceSnapshot(other);
  const { examples = [], attention } = snapshot;
  expect(new Set(examples.map(({ state }) => state))).toEqual(new Set(["cannot-run"]));
  expect(attention.now).toEqual([]);
  const missing = "node_modules、.env";
  const names = "EX-001、EX-002、EX-003、EX-004 等 5 个";
  const text = `这个工作区里还没有 ${missing}，通过的那边有，所以 ${names}跑不了。装好或拷过来以后会自动再跑。`;
  const groups = groupBroken(listBroken(snapshot), "zh");
  expect(groups.map(({ items }) => items.map((item) => describeBroken(item, "zh")))).toEqual([
    [text],
  ]);
  // The first sentence tells it, so that no other line has to.
  const report = formatStatusReport(snapshot, "zh");
  expect(report.split("\n")[0]).toBe(`这个工作区还缺 ${missing}，装好后会自动再查`);
  expect(report.split(missing)).toHaveLength(2);
  expect(formatStatusReport(snapshot, "en")).toContain("still needs node_modules, .env");
  expect(examples[0]!.blocked?.explanation).toContain(`还没有 ${missing}，通过的那边有。`);
  const { blockers } = await getDeliveryStatus(other, snapshot, "zh");
  expect(blockers.filter((blocker) => blocker.includes("EX-001"))).toEqual([text]);
  // Another try on the same code would say the same.
  expect(await stop()).toEqual([]);
  const asked = project.cli(["verify", "--lang", "zh"], { cwd: other });
  expect([asked.stdout.trim(), asked.status]).toEqual([text, 0]);

  install(other);
  put(other, ".env", "TAX=10\n");
  expect(await stop()).toHaveLength(5);
  expect(new Set(await statesOf())).toEqual(new Set(["passed"]));
  put(other, "src/total.cjs", 'throw new Error("broken");\n');
  await stop();
  expect((await statesOf()).filter((state) => state === "failed")).toHaveLength(4);
});

it("does not call it fine while something the owner agreed to has never run here", async () => {
  await store({ [CHECK]: "total 100.00", "node src/more.cjs": "more" });
  project.write("src/more.cjs", 'console.log("more");\n');
  const say = async (cwd: string) => {
    const snapshot = await loadWorkspaceSnapshot(cwd, { locale: "zh" });
    const [first] = formatStatusReport(snapshot, "zh").split("\n");
    return [snapshot.cards.project.checks.level, first];
  };
  const run = (cwd: string, ...labels: string[]) => {
    const wanted = loadExamples(cwd).examples.filter(({ label }) => labels.includes(label));
    const items = wanted.map((example) => ({ example, version: example.current }));
    return runExamples(cwd, items, { isAsked: true });
  };
  await run(dir, "EX-001", "EX-002");
  expect(await say(dir)).toEqual(["examples", "一切正常"]);

  commitAndBranch();
  install(other);
  put(other, ".env", "TAX=10\n");
  put(other, "src/more.cjs", 'console.log("broken");\n');
  await run(other, "EX-001");
  const { base } = findExample(loadExamples(other).examples, "EX-002")!;
  setManualOnly(other, { id: "EX-002", base, value: true });
  expect(await say(other)).toEqual(["not-run", "没有东西坏着；有 1 处还没用现在的代码查过"]);
  await run(other, "EX-002");
  expect((await say(other))[0]).toBe("failed");

  // Where somebody confirms one it runs at once, so nothing has to flash up until it has.
  const input = readExampleInput(dir, { title: "New", run: "echo new", expect: { equals: "new" } });
  const [{ example }] = proposeExamples(dir, [{ ...input, source: "agent" }]) as [
    { example: Example },
  ];
  confirmExamples(dir, [{ id: example.label, base: example.base }]);
  const passing = "一切正常";
  expect((await say(dir))[1]).toBe(passing);
  vi.setSystemTime(Date.now() + 60 * 60 * 1000);
  expect((await say(dir))[0]).toBe("not-run");
});

it("does not hide a failure behind something nobody needs", async () => {
  project.write("dist/cli.cjs", 'console.log("built");\n');
  await store({ [CHECK]: "total 100.00", "node dist/cli.cjs": "built" });
  // It passes just as well without this file, so nobody has to bring it along.
  rmSync(path.join(dir, ".env"));
  project.write("src/more.cjs", "");
  await stop(dir);
  commitAndBranch();
  install(other);
  put(other, "src/total.cjs", 'throw new Error("broken");\n');
  await stop();
  const { examples = [] } = await loadWorkspaceSnapshot(other);
  expect(examples.map(({ state, lacks }) => [state, lacks])).toEqual([
    ["failed", undefined],
    ["cannot-run", ["dist"]],
  ]);
});

it("is noticed by an open page once it is there, though no code changes with that", async () => {
  vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(dir, ".registry.json"));
  await store({ [CHECK]: "total 100.00" });
  commitAndBranch();
  const server = await startServer({
    cwd: other,
    port: 0,
    autoVerifyQuietMs: 50,
    isBusy: () => false,
  });
  const standsAt = (state: string) =>
    vi.waitUntil(
      async () => {
        const { examples } = await (await fetch(`${server.url}/api/state`)).json();
        return examples[0].state === state;
      },
      { timeout: 15_000, interval: 100 },
    );
  try {
    await standsAt("cannot-run");
    mkdirSync(path.join(other, "node_modules"));
    put(other, ".env", "TAX=10\n");
    await standsAt("failed");
    install(other);
    await standsAt("passed");
  } finally {
    await server.close();
    vi.unstubAllEnvs();
  }
});

/** The owner accepted a milestone whose own check passes, and there is a new worktree. */
const acceptAndBranch = () => {
  const at = new Date().toISOString();
  const review = {
    ...{ blueprintVersion: "1", reviewedAt: at, overallStatus: "approved", decisions: [] },
    nodeSignoffs: [{ nodeId: "total", action: "accepted", updatedAt: at }],
  };
  project.write(".planlens/review.json", review);
  const plan = project.json(".planlens/blueprint.json");
  project.write(".planlens/blueprint.json", { ...plan, nodes: [NODE] });
  expect(project.cli(["verify", "total"]).stdout).toContain("[PASS]");
  commitAndBranch();
  put(other, ".planlens/review.json", JSON.stringify(review));
};

it("runs again once more is installed or set, as long as it never passed here", async () => {
  await store({ [`${CHECK} 1`]: "total 100.00", "node src/tax.cjs": "TAX=10" });
  acceptAndBranch();
  // The installation has only begun, and somebody copied a template.
  mkdirSync(path.join(other, "node_modules/.staging"), { recursive: true });
  put(other, ".env", "TAX=?\n");
  const look = async () => {
    const { nodes, examples = [] } = await loadWorkspaceSnapshot(other);
    return [nodes[0]!.checks.level, ...examples.map(({ state }) => state)];
  };
  queueChecks(other, ["total"]);
  expect(await stop()).toHaveLength(3);
  expect(await look()).toEqual(["failed", "failed", "failed"]);
  expect(await stop()).toEqual([]);

  put(other, "node_modules/dep/index.js", "module.exports = (n) => n.toFixed(2);\n");
  expect(await look()).toEqual(["failed", "failed", "failed"]);
  expect(await stop()).toHaveLength(3);
  expect(await look()).toEqual(["self", "passed", "failed"]);
  put(other, ".env", "TAX=10\n");
  expect(project.cli(["verify"], { cwd: other }).stdout).toContain("[PASS] EX-002");

  // From now on it is the code that fails.
  put(other, "src/total.cjs", 'throw new Error("broken");\n');
  queueChecks(other, ["total"]);
  expect(await stop()).toHaveLength(3);
  put(other, "node_modules/more/index.js", "");
  expect(await stop()).toEqual([]);
});

it("goes for the check of a milestone as well", async () => {
  acceptAndBranch();
  const look = async () => {
    const { nodes, attention, summary } = await loadWorkspaceSnapshot(other);
    const [{ checks, lacks, needsAutoReverify = false }] = nodes as [(typeof nodes)[0]];
    const isCalm = attention.now.length + summary.failedOrDriftCount === 0;
    return [checks.level, lacks, needsAutoReverify, isCalm];
  };
  queueChecks(other, ["total"]);
  expect(await stop()).toEqual([CHECK]);
  expect(await look()).toEqual(["cannot-run", ["node_modules", ".env"], false, true]);
  queueChecks(other, ["total"]);
  expect(await stop()).toEqual([]);
  const asked = project.cli(["verify", "total", "--lang", "zh"], { cwd: other });
  expect(asked.stderr).toContain("这个工作区里还没有 node_modules、.env，通过的那边有。");

  install(other);
  expect((await look())[2]).toBe(true);
  expect(await stop()).toEqual([CHECK]);
  expect(await look()).toEqual(["self", undefined, false, true]);
  put(other, "src/total.cjs", 'throw new Error("broken");\n');
  queueChecks(other, ["total"]);
  await stop();
  expect((await look())[0]).toBe("failed");
});
