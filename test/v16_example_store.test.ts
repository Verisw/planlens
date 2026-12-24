import { readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { contentIdOf, type ExampleProblem } from "../src/engine/exampleCheck.js";
import {
  type ExampleRun,
  loadResults,
  recordRun,
  resultKey,
  updateResult,
} from "../src/engine/exampleResults.js";
import { runExamples } from "../src/engine/exampleRunner.js";
import {
  changeExample,
  confirmExamples,
  dropExample,
  type ExampleDraft,
  eraseExample,
  loadExamples,
  proposeExamples,
  setManualOnly,
} from "../src/engine/exampleStore.js";
import { type Example, findExample } from "../src/engine/examples.js";
import { loadExampleViews } from "../src/engine/exampleViews.js";
import { appendJournalEvents, getJournalPath, readJournal } from "../src/engine/journal.js";
import { eraseFromRecords, eraseRecord } from "../src/engine/memoryPurge.js";
import { setRule } from "../src/engine/ruleStore.js";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;
let dir: string;

beforeEach(() => {
  project = createProject();
  dir = project.dir;
});

afterEach(() => {
  vi.useRealTimers();
  project.remove();
});

const checkOf = (run: string) => ({ run, expect: { equals: "1" } });
const draft = (run: string, extra: Partial<ExampleDraft> = {}): ExampleDraft => ({
  title: `Runs ${run}`,
  check: checkOf(run),
  source: "agent",
  ...extra,
});
const propose = (...drafts: ExampleDraft[]): Example[] =>
  proposeExamples(dir, drafts).map(({ example }) => example);
const example = (name: string): Example => {
  const found = findExample(loadExamples(dir).examples, name);
  if (!found) throw new Error(`no example ${name}`);
  return found;
};
const confirm = (name: string): Example =>
  confirmExamples(dir, [{ id: name, base: example(name).base }])[0]!;
const change = (name: string, extra: Partial<ExampleDraft> & { quote?: string }): Example =>
  changeExample(dir, { id: name, base: example(name).base, source: "agent", ...extra });
const labels = () => loadExamples(dir).examples.map(({ label }) => label);

const refused = (work: () => unknown): ExampleProblem => {
  const before = readJournal(dir).events.length;
  try {
    work();
  } catch (error) {
    expect(readJournal(dir).events).toHaveLength(before);
    return error as ExampleProblem;
  }
  throw new Error("expected the change to be refused");
};

describe("who decides about an example", () => {
  it("lets an agent propose and only the owner's confirmation put it in force", () => {
    const [first] = propose(draft("a"), draft("b"));
    expect(labels()).toEqual(["EX-001", "EX-002"]);
    expect(first).toMatchObject({
      isConfirmed: false,
      current: { status: "proposed", source: "agent", paths: [] },
    });
    expect(confirm("ex-001")).toMatchObject({ isConfirmed: true, current: { source: "human" } });

    const changed = change("EX-001", { check: checkOf("a2"), quote: "用新的" });
    expect(changed).toMatchObject({
      isConfirmed: true,
      current: { check: checkOf("a") },
      proposal: { title: "Runs a", check: checkOf("a2"), quote: "用新的" },
    });

    const confirmed = confirm("EX-001");
    expect(confirmed).toMatchObject({ isConfirmed: true, current: { check: checkOf("a2") } });
    expect(confirmed.proposal).toBeUndefined();

    // What the owner said asked for the content before, not for this one.
    expect(change("EX-001", { check: checkOf("a3") }).proposal?.quote).toBeUndefined();
    expect(readJournal(dir).badLineCount).toBe(0);
  });

  it("puts what the owner writes in force at once, without what still waits for an answer", () => {
    propose(draft("a"));
    confirm("EX-001");
    change("EX-001", { check: checkOf("a2") });
    expect(change("EX-001", { title: "Exports", source: "human" })).toMatchObject({
      isConfirmed: true,
      current: { title: "Exports", check: checkOf("a") },
      proposal: { check: checkOf("a2") },
    });
    // Writing other content is an answer to the proposal.
    const answered = change("EX-001", { check: checkOf("a3"), source: "human" });
    expect(answered).toMatchObject({ isConfirmed: true, current: { check: checkOf("a3") } });
    expect(answered.proposal).toBeUndefined();
    expect(propose(draft("b", { source: "human" }))[0]).toMatchObject({ isConfirmed: true });
  });

  it("does not take an agent's word for the owner's", () => {
    propose(draft("a"));
    const { current } = confirm("EX-001");
    const claim = { ...current, source: "agent" as const, check: checkOf("a2") };
    for (const status of ["confirmed", "retired"] as const) {
      appendJournalEvents(dir, [{ ...claim, id: `claimed-${status}`, status }]);
      expect(example("EX-001")).toMatchObject({
        isConfirmed: true,
        isRetired: false,
        current: { check: checkOf("a") },
      });
    }
  });

  it("refuses what was decided on an older wording, and writes all or nothing", () => {
    const [first] = propose(draft("a"), draft("b"));
    confirm("EX-002");
    const seen = change("EX-002", { check: checkOf("b2") });
    const moved = change("EX-002", { check: checkOf("b3") });
    const outdated = refused(() =>
      confirmExamples(dir, [
        { id: "EX-001", base: first!.base },
        { id: "EX-002", base: seen.base },
      ]),
    );
    expect(outdated).toMatchObject({ code: "stale-base", example: { base: moved.base } });
    expect(example("EX-001").isConfirmed).toBe(false);
    expect(example("EX-002")).toMatchObject({
      current: { check: checkOf("b") },
      proposal: { check: checkOf("b3") },
    });

    expect(refused(() => confirmExamples(dir, [{ id: "EX-001", base: "" }])).code).toBe(
      "needs-base",
    );
    expect(refused(() => confirmExamples(dir, [{ id: "EX-9", base: "x" }])).detail).toContain(
      "EX-001, EX-002",
    );
    expect(refused(() => propose(draft("c"), draft("d", { rules: ["REQ-9"] }))).code).toBe(
      "unknown-rule",
    );
  });

  it("returns what is there already and refuses changes without effect", () => {
    propose(draft("a"), draft("b"));
    const [again] = proposeExamples(dir, [draft("a", { title: "The same run" })]);
    expect(again).toMatchObject({ isNew: false, example: { label: "EX-001" } });
    dropExample(dir, { id: "EX-002", base: example("EX-002").base, source: "agent" });
    // A number is never given out twice.
    expect(propose(draft("b"))[0]!.label).toBe("EX-003");

    expect(refused(() => change("EX-001", { check: checkOf("a") })).code).toBe("unchanged");
    confirm("EX-001");
    expect(refused(() => confirm("EX-001")).code).toBe("unchanged");
    expect(refused(() => change("EX-001", { title: "Runs a" })).code).toBe("unchanged");
    expect(change("EX-001", { title: "Another title" }).proposal?.title).toBe("Another title");

    // It runs the same, but only the second one says what should come out.
    const request = { method: "GET", path: "/" };
    propose(draft("", { title: "Answers", check: { serve: "x", request, expect: {} } }));
    confirm("EX-004");
    const check = { serve: "x", request, expect: { status: 200 } };
    expect(change("EX-004", { check }).proposal?.check).toEqual(check);
  });

  it("lets an agent withdraw what was only proposed, and the owner everything", () => {
    propose(draft("a"), draft("b"));
    change("EX-001", { check: checkOf("a2") });
    const drop = (name: string, target: Partial<Parameters<typeof dropExample>[1]> = {}) =>
      dropExample(dir, { id: name, base: example(name).base, source: "agent", ...target });
    // Every wording goes, or the one before the last would be back.
    expect(drop("EX-001")).toBeUndefined();
    expect(labels()).toEqual(["EX-002"]);

    confirm("EX-002");
    expect(refused(() => drop("EX-002")).code).toBe("confirmed");
    change("EX-002", { check: checkOf("b2") });
    expect(refused(() => drop("EX-002", { what: "example" })).code).toBe("confirmed");
    const refusedByOwner = drop("EX-002", { source: "human", what: "proposal" });
    expect(refusedByOwner).toMatchObject({ isConfirmed: true, current: { check: checkOf("b") } });
    expect(refusedByOwner!.proposal).toBeUndefined();

    change("EX-002", { check: checkOf("b3") });
    const seen = example("EX-002");
    const retired = drop("EX-002", { source: "human", what: "example", reason: "no longer sold" });
    expect(retired).toMatchObject({ isRetired: true, isConfirmed: false });
    expect(retired!.proposal).toBeUndefined();
    // A page that still shows it must not bring it back.
    const late = refused(() => confirmExamples(dir, [{ id: "EX-002", base: seen.base }]));
    expect(late.code).toBe("stale-base");

    expect(change("EX-002", { check: checkOf("b") })).toMatchObject({
      isRetired: false,
      isConfirmed: false,
      current: { status: "proposed" },
    });
  });

  it("keeps `only when asked` while a proposal waits and after it is confirmed", () => {
    propose(draft("a"));
    confirm("EX-001");
    change("EX-001", { check: checkOf("a2") });
    const set = setManualOnly(dir, { id: "EX-001", base: example("EX-001").base, value: true });
    expect(set).toMatchObject({
      current: { manualOnly: true },
      proposal: { check: checkOf("a2") },
    });
    expect(confirm("EX-001").current).toMatchObject({ check: checkOf("a2"), manualOnly: true });
    const { current } = setManualOnly(dir, {
      id: "EX-001",
      base: example("EX-001").base,
      value: false,
    });
    expect(current.manualOnly).toBeUndefined();
  });
});

describe("what an example is about", () => {
  it("guards the files of its milestone unless it names its own", () => {
    const about = { nodeId: "n1", title: "Export", expectedFiles: ["src/export/**"] };
    const many = Array.from({ length: 31 }, (_, i) => `src/${i}.ts`);
    propose(
      draft("a", { about }),
      draft("b", { about, paths: [] }),
      draft("c", { about: { ...about, expectedFiles: many } }),
    );
    expect(example("EX-001").current).toMatchObject({
      about: { nodeId: "n1", title: "Export" },
      paths: ["src/export/**"],
    });
    expect(example("EX-002").current.paths).toEqual([]);
    // A part of the list would hide changes, the whole project does not.
    expect(example("EX-003").current.paths).toEqual([]);
  });

  it("remembers the rules as they read when it was proposed, and again when it is confirmed", () => {
    const write = (text: string, base?: string) =>
      setRule(
        dir,
        { source: "agent", text, ...(base ? { id: "REQ-001", base } : {}) },
        { locale: "en" },
      ).rule;
    const first = write("Money is kept in cents");
    propose(draft("a", { rules: ["req-001"] }));
    const { ruleId } = first;
    expect(example("EX-001").current.rules).toEqual([{ ruleId, versionId: first.current.id }]);
    const second = write("Money is kept in whole cents", first.base);
    expect(confirm("EX-001").current.rules).toEqual([{ ruleId, versionId: second.current.id }]);
  });
});

describe("erased examples", () => {
  it("are void, and an older wording does not come back", () => {
    propose(draft("a"), draft("run secret-plan now"));
    confirm("EX-001");
    change("EX-001", { check: checkOf("a2") });
    const { current } = confirm("EX-001");

    expect(eraseRecord(dir, current.id)).toBe(true);
    expect(eraseFromRecords(dir, "secret-plan").left.hits).toEqual([]);
    expect(labels()).toEqual([]);
    expect(readJournal(dir).badLineCount).toBe(0);
    expect(readFileSync(getJournalPath(dir), "utf8")).not.toContain("secret-plan");
    expect(propose(draft("c"))[0]!.label).toBe("EX-003");
  });

  it("do not take the confirmed wording with them when only a proposal is erased", () => {
    propose(draft("a"));
    confirm("EX-001");
    change("EX-001", { check: checkOf("run secret-plan now") });
    eraseFromRecords(dir, "secret-plan");
    expect(example("EX-001")).toMatchObject({ isConfirmed: true, current: { title: "Runs a" } });
    expect(example("EX-001").proposal).toBeUndefined();
  });

  it("leave no wording, reason or result behind, and other files that hold the text are named", () => {
    const journal = () => readFileSync(getJournalPath(dir), "utf8");
    const passes = (version: Example["current"]) =>
      updateResult(dir, resultKey(version), (record) =>
        recordRun(record, run("m", { output: "Moonrise 1" }), { isAsked: true }),
      );
    propose(draft("show Moonrise orders"), draft("b"));
    passes(confirm("EX-001").current);
    const quote = "Moonrise wants to see all";
    passes(change("EX-001", { check: checkOf("show all Moonrise orders"), quote }).proposal!);
    const { base } = example("EX-001");
    dropExample(dir, { id: "EX-001", base, source: "agent", reason: "Moonrise is gone" });
    passes(example("EX-002").current);
    project.write(".planlens/review-feedback.md", "- Runs show Moonrise orders");

    const { left, unreadable } = eraseExample(dir, "ex-001");
    expect([left.map((file) => path.basename(file)), unreadable]).toEqual([
      ["review-feedback.md"],
      [],
    ]);
    expect(labels()).toEqual(["EX-002"]);
    expect([...loadResults(dir).keys()]).toEqual([resultKey(example("EX-002").current)]);
    expect(journal()).not.toContain("Moonrise");

    // One that was taken back is not listed any more, but its text is still there.
    dropExample(dir, { id: "EX-002", base: example("EX-002").base, source: "agent" });
    expect(journal()).toContain("Runs b");
    eraseExample(dir, "EX-002");
    expect(journal()).not.toContain("Runs b");
  });
});

it("leaves nothing of an erased example in other worktrees", () => {
  const other = `${dir}-other`;
  try {
    project.git("worktree", "add", "-q", other);
    const [kept, gone] = propose(draft("a"), draft("b")) as [Example, Example];
    for (const cwd of [dir, other]) {
      for (const { current } of [kept, gone]) {
        // Neither the title nor the command is in it, so nothing would have named the file.
        const seen = run("m", { output: "Zhang San, 13800001234" });
        updateResult(cwd, resultKey(current), (record) =>
          recordRun(record, seen, { isAsked: true }),
        );
      }
    }
    expect(eraseExample(dir, gone.label)).toEqual({ left: [], unreadable: [] });
    for (const cwd of [dir, other]) {
      expect([...loadResults(cwd).keys()], cwd).toEqual([resultKey(kept.current)]);
    }
  } finally {
    rmSync(other, { recursive: true, force: true });
  }
});

describe("an example that holds what became a secret later", () => {
  const TOKEN = "dev-token-123";
  const service = (token: string) => ({
    serve: "node server.js",
    request: { method: "GET", path: "/", headers: { Authorization: `Bearer ${token}` } },
    expect: { equals: "3 orders" },
  });

  it("stays, with its results, and only runs or changes once that value is replaced", async () => {
    propose(draft("a", { check: service(TOKEN) }), draft("b"));
    const { current } = confirm("EX-001");
    updateResult(dir, resultKey(current), (record) =>
      recordRun(record, run("m"), { isAsked: true }),
    );
    project.write(".env", `API_TOKEN=${TOKEN}\n`);
    vi.setSystemTime(Date.now() + 60_000);

    const { views } = await loadExampleViews(dir, { locale: "zh" });
    expect(views[0]).toMatchObject({
      label: "EX-001",
      isConfirmed: true,
      state: "cannot-run",
      runsByItself: false,
      result: { explanation: "里面有个值现在是密钥了，请改成 $NAME。" },
    });
    expect(JSON.stringify(views)).not.toContain(TOKEN);
    const [asked] = await runExamples(
      dir,
      [{ example: example("EX-001"), version: example("EX-001").current }],
      { isAsked: true },
    );
    expect(asked!.run).toMatchObject({ outcome: "cannot-run", trouble: { kind: "holds-secret" } });
    // The next result of another example leaves this one's alone.
    updateResult(dir, resultKey(example("EX-002").current), (record) => record);
    expect(loadResults(dir).get(resultKey(current))?.lastPass).toBeDefined();

    // Written again as it is shown, it would run with the mask in place of the value.
    const { base } = example("EX-001");
    const shown = example("EX-001").current.check;
    const attempts = [
      () => change("EX-001", { title: "Another title" }),
      () => change("EX-001", { check: shown, source: "human" }),
      () => setManualOnly(dir, { id: "EX-001", base, value: true }),
    ];
    for (const attempt of attempts) expect(refused(attempt).code).toBe("hidden");
    expect(change("EX-001", { check: service("$API_TOKEN"), source: "human" })).toMatchObject({
      isConfirmed: true,
      current: { check: service("$API_TOKEN") },
    });
  });

  it("can be taken away by the owner", () => {
    propose(draft("a", { check: service(TOKEN) }));
    confirm("EX-001");
    project.write(".env", `API_TOKEN=${TOKEN}\n`);
    vi.setSystemTime(Date.now() + 60_000);
    dropExample(dir, { id: "EX-001", base: example("EX-001").base, source: "human" });
    expect(example("EX-001").isRetired).toBe(true);
  });
});

describe("the journal of examples", () => {
  it("is found once a folder becomes a repository, also for whoever looked before", () => {
    rmSync(path.join(dir, ".git"), { recursive: true });
    propose(draft("a"));
    expect(getJournalPath(dir)).toBe(path.join(dir, ".planlens/memory/journal.jsonl"));
    project.git("init", "-q");
    propose(draft("b"));
    expect(getJournalPath(dir)).toBe(path.join(dir, ".git/planlens/journal.jsonl"));
    expect(labels()).toEqual(["EX-001", "EX-002"]);
  });

  it("is the local file for an agent that may not write inside .git", () => {
    project.write(".git/planlens", "not a folder");
    const [first] = propose(draft("a"));
    expect(confirm("EX-001").isConfirmed).toBe(true);

    // Another worktree cannot see that file, so it gives out the same number.
    rmSync(path.join(dir, ".git/planlens"));
    const { id, at, ...elsewhere } = first!.current;
    const check = checkOf("b");
    const contentId = contentIdOf(check);
    appendJournalEvents(dir, [{ ...elsewhere, exampleId: "example:other", check, contentId }]);
    expect(labels()).toEqual(["EX-001", "EX-001-2"]);
    expect(example("ex-001-2").current.check).toEqual(check);
  });

  it("is left alone when it cannot be read", () => {
    project.write(".git/planlens/journal.jsonl/x", "a folder where the file should be");
    expect(refused(() => propose(draft("a"))).code).toBe("unreadable");
  });
});

const run = (codeId: string, extra: Partial<ExampleRun> = {}): ExampleRun => ({
  outcome: "passed",
  at: new Date().toISOString(),
  durationMs: 5,
  codeId,
  ownId: codeId,
  output: "",
  ...extra,
});

describe("the file with the results", () => {
  const folder = () => path.join(dir, ".planlens/memory");

  it("holds no secret and nothing endless, and git never sees it", () => {
    const secret = "blue-river-morning-tea";
    project.write(".env", `API_KEY=${secret}\n`);
    const [{ current }] = propose(draft("a")) as [Example];
    const actual = `${secret} password=hunter22 ${"x".repeat(100_000)}`;
    const difference = { kind: "contains", expected: "1", actual } as const;
    updateResult(dir, resultKey(current), (record) =>
      recordRun(record, run("m", { outcome: "failed", difference }), { isAsked: true }),
    );
    const written = readFileSync(path.join(folder(), "examples.json"), "utf8");
    expect(written).not.toMatch(/blue-river|hunter22/);
    expect(written.length).toBeLessThan(20_000);
    expect(readFileSync(path.join(folder(), ".gitignore"), "utf8")).toBe("*\n");
    expect(loadResults(dir).get(resultKey(current))?.caught?.outcome).toBe("failed");
  });

  it("forgets examples that are gone, and keeps a copy of a file it cannot read", () => {
    const [first, second] = propose(draft("a"), draft("b")) as [Example, Example];
    const pass = (example: Example) =>
      updateResult(dir, resultKey(example.current), (record) =>
        recordRun(record, run("m"), { isAsked: true }),
      );
    pass(first);
    dropExample(dir, { id: "EX-001", base: first.base, source: "agent" });
    pass(second);
    expect([...loadResults(dir).keys()]).toEqual([resultKey(second.current)]);

    project.write(".planlens/memory/examples.json", "{ broken");
    expect(loadResults(dir).size).toBe(0);
    const copies = () => readdirSync(folder()).filter((name) => name.includes(".corrupt-"));
    expect(copies()).toEqual([]);
    pass(second);
    expect(copies()).toHaveLength(1);
    expect(loadResults(dir).size).toBe(1);
  });
});
