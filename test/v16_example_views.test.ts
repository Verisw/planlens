import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashCovered, readCode } from "../src/engine/codeHash.js";
import {
  type ExampleRecord,
  type ExampleRun,
  noteAsked,
  recordRun,
  resultKey,
  type Trouble,
  updateResult,
} from "../src/engine/exampleResults.js";
import { runExamples } from "../src/engine/exampleRunner.js";
import {
  changeExample,
  confirmExamples,
  dropExample,
  type ExampleDraft,
  loadExamples,
  proposeExamples,
  setManualOnly,
} from "../src/engine/exampleStore.js";
import { type Example, findExample } from "../src/engine/examples.js";
import { type ExampleView, loadExampleViews } from "../src/engine/exampleViews.js";
import type { ExampleEvent } from "../src/engine/journal.js";
import { loadRules, type RuleDraft, retireRule, setRule } from "../src/engine/ruleStore.js";
import { findRule } from "../src/engine/rules.js";
import { hashStatement } from "../src/engine/schema.js";
import { createProject, type TestProject } from "./support/project.js";

const EN = { locale: "en" } as const;
const QUESTIONS = { "A-1": "Quote every value?", "A-2": "Write a header line?" };

let project: TestProject;
let dir: string;

const milestone = (questions: Partial<typeof QUESTIONS>) => ({
  id: "n1",
  title: "Export orders",
  summary: "",
  expectedFiles: ["src/**"],
  assumptions: Object.entries(questions).map(([id, statement]) => ({
    id,
    statement,
    risk: "high",
  })),
});

beforeEach(() => {
  project = createProject([milestone(QUESTIONS)]);
  dir = project.dir;
});

afterEach(() => project.remove());

const propose = (run: string, extra: Partial<ExampleDraft> = {}, cwd = dir): Example =>
  proposeExamples(cwd, [
    { title: `Runs ${run}`, check: { run, expect: { equals: "1" } }, source: "agent", ...extra },
  ])[0]!.example;
const example = (name: string): Example => findExample(loadExamples(dir).examples, name)!;
const confirm = (name: string): Example =>
  confirmExamples(dir, [{ id: name, base: example(name).base }])[0]!;
const reword = (name: string, run: string, quote?: string): ExampleEvent =>
  changeExample(dir, {
    id: name,
    base: example(name).base,
    source: "agent",
    check: { run, expect: { equals: "1" } },
    ...(quote ? { quote } : {}),
  }).proposal!;

const WRONG = { difference: { kind: "equals", line: 1, expected: "1", actual: "2" } } as const;
/** Stores what a run on the code as it is now would have stored. */
const ran = async (
  versions: ExampleEvent[],
  outcome: Partial<ExampleRun> | "passed",
  extra: Partial<ExampleRecord> = {},
) => {
  const code = (await readCode(dir))!;
  for (const version of versions) {
    noteAsked(dir, version);
    const run: ExampleRun = {
      outcome: "passed",
      at: new Date().toISOString(),
      durationMs: 1,
      codeId: code.id,
      ownId: hashCovered(code, version.paths),
      output: outcome === "passed" ? "1" : "2",
      ...(outcome === "passed" ? {} : { outcome: "failed", ...outcome }),
    };
    updateResult(dir, resultKey(version), (record) => ({
      ...recordRun(record, run, { isAsked: true }),
      ...extra,
    }));
  }
};
const views = async (options: Partial<Parameters<typeof loadExampleViews>[1]> = {}) =>
  Object.fromEntries(
    (await loadExampleViews(dir, { ...EN, ...options })).views.map((view) => [view.label, view]),
  ) as Record<string, ExampleView>;
const pick = <K extends keyof ExampleView>(all: Record<string, ExampleView>, ...keys: K[]) =>
  Object.values(all).map((view) => keys.map((key) => view[key]));

it("costs no look at the code as long as there is no example", async () => {
  expect(await loadExampleViews(dir, EN)).toEqual({ views: [], warnings: [] });
  propose("a");
  const { views: found, code } = await loadExampleViews(dir, EN);
  expect(found).toMatchObject([{ label: "EX-001", state: "not-run", counts: true }]);
  expect(code).toEqual(await readCode(dir));
});

it("tells what is broken and what to do about it", async () => {
  const text = "Money is kept in cents";
  const rule = setRule(dir, { source: "agent", text }, EN).rule;
  const names = ["broke", "reworded", "reworded alone", "reworded wrongly", "rule", "proposed"];
  names.push("bug", "never right");
  const labels = names.map((name) => {
    const { label } = propose(name, name === "rule" ? { rules: ["REQ-001"] } : {});
    return ["proposed", "bug"].includes(name) ? label : confirm(label).label;
  });
  const versionOf = (name: string) => example(labels[names.indexOf(name)]!).current;
  await ran(names.slice(0, 6).map(versionOf), "passed");
  expect(pick(await views(), "isBroken", "advice").flat()).not.toContain(true);

  project.write("src/core.ts", "export const v = 2;\n");
  await ran(names.map(versionOf), WRONG);
  setRule(dir, { source: "agent", id: "REQ-001", base: rule.base, text: `${text}, always` }, EN);
  const said = "Use the new marks";
  await ran([reword("EX-002", "new", said), reword("EX-003", "newer")], "passed");
  await ran([reword("EX-004", "newest", said)], WRONG);
  expect(pick(await views(), "title", "isBroken", "advice")).toEqual([
    ["Runs broke", true, "fix"],
    ["Runs reworded", true, "wording-waits"],
    // An agent that changes the example until it passes gets no way out.
    ["Runs reworded alone", true, "fix"],
    ["Runs reworded wrongly", true, "fix"],
    ["Runs rule", true, "rule-changed"],
    ["Runs proposed", true, "unconfirmed"],
    // A bug that was written down and is not fixed yet: nothing broke.
    ["Runs bug", false, undefined],
    ["Runs never right", true, "fix"],
  ]);

  dropExample(dir, { id: "EX-006", base: example("EX-006").base, source: "agent" });
  dropExample(dir, { id: "EX-005", base: example("EX-005").base, source: "human" });
  const gone = (await views({ all: true }))["EX-005"]!;
  expect([gone.isRetired, gone.state, gone.isBroken]).toEqual([true, "failed", false]);

  // The code went on: the failure is no longer known to be one, the new wording has to run again.
  project.write("src/core.ts", "export const v = 3;\n");
  const later = await views();
  expect(later["EX-001"]).toMatchObject({ state: "changed", lastFailed: true, isBroken: false });
  expect(later["EX-002"]!.proposal).toMatchObject({ state: "changed", quote: said });
});

it("notices when a linked rule says something else, and nothing less", async () => {
  const answer = (id: keyof typeof QUESTIONS, selectedOption: string) => ({
    assumptionId: id,
    nodeId: "n1",
    statementHash: hashStatement(QUESTIONS[id]),
    action: "override",
    selectedOption,
    decidedAt: new Date().toISOString(),
  });
  const decide = (...decisions: object[]) =>
    project.write(".planlens/review.json", {
      blueprintVersion: "1",
      reviewedAt: new Date().toISOString(),
      overallStatus: "approved",
      decisions,
    });
  decide(answer("A-1", "Always"), answer("A-2", "No"));
  const names = ["same", "text", "exception", "scope", "retired", "merged"];
  for (const name of names) setRule(dir, { source: "agent", text: `Rule about ${name}` }, EN);
  const ids = names.map((_, i) => `REQ-00${i + 1}`);
  propose("a", { rules: [...ids, "A-1", "A-2"] });
  const { rules: before } = (await views())["EX-001"]!;
  expect(before.map(({ hasChanged }) => hasChanged)).toEqual(Array(8).fill(false));

  const ruleOf = (id: string) => findRule(loadRules(dir, EN).rules, id)!;
  const change = (id: string, draft: Partial<RuleDraft>) =>
    setRule(dir, { source: "agent", id, base: ruleOf(id).base, ...draft }, EN);
  change("REQ-002", { text: "Rule about another text" });
  change("REQ-003", { notFor: "Tests" });
  change("REQ-004", { title: "Another title", paths: ["src/**"] });
  retireRule(dir, { source: "human", id: "REQ-005", base: ruleOf("REQ-005").base }, EN);
  setRule(
    dir,
    { source: "agent", text: "One for both", from: [`REQ-006@${ruleOf("REQ-006").base}`] },
    EN,
  );
  // The owner decides otherwise, and the next plan no longer asks the second question.
  decide(answer("A-1", "Never"));
  project.write(".planlens/blueprint.json", {
    ...project.json(".planlens/blueprint.json"),
    nodes: [milestone({ "A-1": QUESTIONS["A-1"] })],
  });
  expect(ruleOf("A-1").current.revision).toBe(1);

  const { rules } = (await views())["EX-001"]!;
  expect(rules.map(({ label, hasChanged }) => [label, hasChanged])).toEqual([
    ["REQ-001", false],
    ["REQ-002", true],
    ["REQ-003", true],
    ["REQ-004", false],
    ["REQ-005", true],
    ["REQ-006", true],
    ["A-1", true],
    // Unknown here, as in a worktree with another plan.
    [expect.stringContaining("A-2"), false],
  ]);
});

it("does not count an example of another branch until it passed here", async () => {
  const [feature, other] = [`${dir}-feature`, `${dir}-other`];
  try {
    project.git("worktree", "add", "-q", "-b", "feature", feature);
    project.git("worktree", "add", "-q", "-b", "other", other);
    const { current, base } = propose("a", {}, feature);
    // The owner may have any of them open. What matters is where the code is.
    confirmExamples(other, [{ id: "EX-001", base }]);
    await ran([current], WRONG);
    expect((await views())["EX-001"]).toMatchObject({
      counts: false,
      madeIn: "feature",
      state: "failed",
      isBroken: false,
    });
    await ran([current], "passed");
    const here = (await views())["EX-001"]!;
    expect([here.counts, here.madeIn, here.state]).toEqual([true, undefined, "passed"]);
  } finally {
    for (const folder of [feature, other]) rmSync(folder, { recursive: true, force: true });
  }
});

it("goes by the last result where nobody can tell whether the code changed", async () => {
  // There is no git yet, or it cannot read its own files.
  const spoil = [
    () => rmSync(path.join(dir, ".git"), { recursive: true }),
    () => {
      project.git("init", "-q");
      project.write(".git/index", "no index");
    },
  ];
  for (const [i, change] of spoil.entries()) {
    change();
    project.write("total.txt", "1\n");
    const { label } = propose(`cat total.txt; true ${i}`);
    const item = { example: example(label), version: confirm(label).current };
    const lookAfter = async (outcome: string) => {
      const [result] = await runExamples(dir, [item], { isAsked: true });
      expect(result!.run?.outcome).toBe(outcome);
      return loadExampleViews(dir, EN);
    };
    expect((await lookAfter("passed")).views[i]).toMatchObject({
      state: "passed",
      isBroken: false,
    });
    project.write("total.txt", "2\n");
    const { views: after, gap } = await lookAfter("failed");
    expect(after[i]).toMatchObject({ state: "failed", isUnchecked: true, isBroken: true });
    expect([after[i]!.whyNot, gap]).toEqual(
      i === 0 ? ["no-git", undefined] : [undefined, { reason: expect.any(String), files: [] }],
    );
  }
});

it("names an old build an example may meet, until the owner has confirmed it", async () => {
  project.write(".gitignore", ".planlens/\ndist/\n");
  project.write("dist/cli.js", "");
  const built = { check: { prepare: "make", run: "b", expect: { equals: "1" } } };
  for (const name of ["a", "b", "c"]) propose(name, name === "b" ? built : {});
  confirm("EX-003");
  expect(pick(await views(), "buildFolder")).toEqual([["dist"], [undefined], [undefined]]);
});

it("says whether an example runs by itself, and what keeps it from doing so", async () => {
  const request = { method: "GET", path: "/" };
  const cases: Array<[name: string, isConfirmed: boolean, record: Partial<ExampleRecord>]> = [
    ["confirmed", true, {}],
    ["proven", false, { isRepeatable: true }],
    ["unproven", false, {}],
    ["service", false, { isRepeatable: true }],
    ["manual", true, {}],
    ["local data", true, { touches: ["dev.db"], isRepeatable: false }],
    ["project", true, { writes: ["out.csv"] }],
    ["once", true, { isRepeatable: false }],
    ["gone", true, {}],
  ];
  for (const [name, isConfirmed, record] of cases) {
    const check = { serve: "s", request, expect: { status: 200 } };
    const { label } = propose(name, name === "service" ? { check } : {});
    if (isConfirmed) confirm(label);
    await ran([example(label).current], "passed", record);
  }
  setManualOnly(dir, { id: "EX-005", base: example("EX-005").base, value: true });
  dropExample(dir, { id: "EX-009", base: example("EX-009").base, source: "human" });
  // Nobody has ever run this one on this computer.
  confirm(propose("elsewhere").label);
  expect(Object.keys(await views())).toHaveLength(9);
  expect(pick(await views({ all: true }), "kind", "runsByItself", "whyNot", "files")).toEqual([
    ["command", true, undefined, undefined],
    ["command", true, undefined, undefined],
    ["command", false, "unconfirmed", undefined],
    ["http", false, "unconfirmed", undefined],
    ["command", false, "manual", undefined],
    ["command", false, "touches", ["dev.db"]],
    ["command", false, "writes", ["out.csv"]],
    ["command", false, "not-repeatable", undefined],
    ["command", false, undefined, undefined],
    ["command", false, "never-asked", undefined],
  ]);
});

describe("what a result means, in words", () => {
  it("tells a wrong result from an example that no longer runs, in both languages", async () => {
    const missing: Trouble = { kind: "not-found", detail: "sh: ./export.sh: No such file" };
    const { current } = propose("a");
    await ran([current], { outcome: "cannot-run", trouble: missing });
    const first = (await views())["EX-001"]!;
    expect(first).toMatchObject({ state: "cannot-run", result: { outcome: "cannot-run" } });
    expect(first.result?.explanation).toMatch(/^The command .*: sh: \.\/export\.sh: No such file$/);

    await ran([current], "passed");
    project.write("src/core.ts", "export const v = 2;\n");
    await ran([current], { outcome: "cannot-run", trouble: missing });
    const broken = [await views(), await views({ locale: "zh" })].map((all) => all["EX-001"]!);
    expect(broken.map(({ state }) => state)).toEqual(["failed", "failed"]);
    expect(broken[0]!.result?.explanation).toMatch(/^It no longer runs: .*No such file$/);
    expect(broken[1]!.result?.explanation).toMatch(/^改完以后跑不起来了：.*No such file$/);
  });

  it("shows the bug once it is fixed, and what was in the way until there is a result", async () => {
    const { current } = propose("a");
    const at = (second: number) => new Date(second * 1_000).toISOString();
    const viewAfter = async (outcome: Partial<ExampleRun>) => {
      await ran([current], outcome);
      return (await views())["EX-001"]!;
    };
    const inWay: Trouble = { kind: "port-in-use", detail: "3000" };
    const blocked = { outcome: "cannot-run", trouble: inWay } as const;

    const waiting = await viewAfter({ ...blocked, at: at(1) });
    expect(waiting).toMatchObject({ state: "not-run", blocked: { at: at(1) } });
    expect(waiting.blocked?.explanation).toContain("3000");
    const wrong = await viewAfter({ ...WRONG, at: at(2) });
    expect(wrong).toMatchObject({ state: "failed", result: { at: at(2), output: "2" } });
    expect([wrong.blocked, wrong.caught]).toEqual([undefined, undefined]);
    const again = await viewAfter({ ...blocked, at: at(3) });
    expect(again).toMatchObject({ state: "failed", result: { at: at(2) }, blocked: { at: at(3) } });

    project.write("src/core.ts", "export const v = 2;\n");
    expect(await viewAfter({ outcome: "passed", at: at(4), output: "1" })).toMatchObject({
      state: "passed",
      result: { at: at(4), output: "1" },
      caught: { at: at(2), output: "2", explanation: expect.stringContaining('"1"') },
    });
  });
});
