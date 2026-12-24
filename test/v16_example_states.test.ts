import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildProjectContextSnapshot,
  defaultProjectContextConfig,
} from "../src/engine/contextManager.js";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import { runExamples } from "../src/engine/exampleRunner.js";
import type { ExampleDraft } from "../src/engine/exampleStore.js";
import type { Example } from "../src/engine/examples.js";
import type { ExampleView } from "../src/engine/exampleViews.js";
import { formatReviewFeedback } from "../src/engine/feedback.js";
import { describeFleetServer } from "../src/engine/fleetRegistry.js";
import { appendEvidenceRecord } from "../src/engine/hooks.js";
import { type CheckLine, checkLineOf, checkLineOfExamples } from "../src/engine/milestoneChecks.js";
import { isFinishedButFailing, type ReconciledNode } from "../src/engine/reconciler.js";
import { buildResumeBrief, renderResume } from "../src/engine/resume.js";
import type { EvidenceRun } from "../src/engine/schema.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { examplesOf } from "./support/examples.js";
import { gitCallsDuring } from "./support/gitCalls.js";
import { createProject, type TestProject } from "./support/project.js";

const CHECK = "npm test";

describe("the check line of a milestone", () => {
  const MILESTONE = { nodeId: "export", title: "Export" };
  const node = (facts: Partial<ReconciledNode> = {}) =>
    ({
      id: "export",
      title: "Export",
      status: "implemented_unverified",
      humanState: "ready_for_review",
      latestEvidence: null,
      evidenceStale: false,
      ...facts,
    }) as ReconciledNode;
  const ran = (exitCode: number, facts: Partial<ReconciledNode> = {}) => ({
    latestEvidence: { cmd: CHECK, exitCode } as EvidenceRun,
    ...facts,
  });
  const example = (label: string, facts: Partial<ExampleView> = {}) =>
    ({
      label,
      about: MILESTONE,
      counts: true,
      isConfirmed: true,
      showsResult: true,
      runsByItself: true,
      state: "passed",
      ...facts,
    }) as ExampleView;
  const line = (level: CheckLine["level"], facts: Partial<CheckLine> = {}): CheckLine => ({
    level,
    passed: 0,
    total: 0,
    ...facts,
  });
  const passes = example("EX-001");
  const fails = example("EX-002", { state: "failed" });
  const stuck = example("EX-003", { state: "cannot-run" });
  const outdated = example("EX-004", { state: "changed" });
  const neverRan = example("EX-005", { state: "not-run" });
  const selfTest = example("EX-009", { showsResult: false });
  const stale = { evidenceStale: true };

  it.each<[string, Partial<ReconciledNode>, ExampleView[], CheckLine]>([
    ["nobody has begun", { status: "not_started" }, [], line("not-started")],
    ["nothing checks it", {}, [], line("none")],
    ["its own check passed", ran(0), [], line("self")],
    ["its own check failed", ran(1), [], line("failed", { culprits: [CHECK] })],
    [
      "its own check failed although its examples pass",
      ran(1),
      [passes],
      line("failed", { passed: 1, total: 1, culprits: [CHECK] }),
    ],
    [
      "an example fails although its own check passed",
      ran(0),
      [passes, fails, stuck, outdated],
      line("failed", { passed: 1, total: 4, culprits: ["EX-002"] }),
    ],
    ["both fail", ran(1), [fails], line("failed", { total: 1, culprits: ["EX-002", CHECK] })],
    [
      "an example cannot run",
      ran(0),
      [passes, stuck, outdated],
      line("cannot-run", { passed: 1, total: 3, culprits: ["EX-003"] }),
    ],
    [
      "the code changed since an example ran",
      ran(0),
      [passes, outdated],
      line("changed", { passed: 1, total: 2, willRerun: true }),
    ],
    [
      "it failed before the code changed, and only runs when somebody asks",
      {},
      [outdated, example("EX-006", { state: "changed", lastFailed: true, runsByItself: false })],
      line("changed", { total: 2, lastFailed: true }),
    ],
    [
      "something was in the way of the new run",
      {},
      [{ ...outdated, blocked: { at: "", explanation: "" } }],
      line("changed", { total: 1 }),
    ],
    [
      "its own check failed last, whatever its examples say",
      ran(1, { ...stale, needsAutoReverify: true }),
      [passes, stuck, { ...outdated, runsByItself: false }],
      line("changed", { passed: 1, total: 3, lastFailed: true, willRerun: true }),
    ],
    [
      "every example passes, and its own check did before the code changed",
      ran(0, { ...stale, needsAutoReverify: true }),
      [passes],
      line("examples", { passed: 1, total: 1 }),
    ],
    [
      "other code changed since they passed",
      {},
      [passes, example("EX-007", { isEarlier: true })],
      line("examples", { passed: 2, total: 2, isEarlier: true }),
    ],
    [
      "not every example has run here",
      ran(0),
      [passes, neverRan],
      line("not-run", { passed: 1, total: 2 }),
    ],
    [
      "an example has never run here, and nobody has begun",
      { status: "not_started" },
      [neverRan],
      line("not-run", { total: 1 }),
    ],
    [
      "an example has never run here, and the code changed since its own check passed",
      ran(0, stale),
      [neverRan],
      line("changed", { total: 1 }),
    ],
    [
      "the owner confirmed an example a moment ago, which runs it",
      ran(0),
      [{ ...neverRan, startsNow: true }],
      line("self", { total: 1 }),
    ],
    [
      "what has never run here is only a proposal, or about another branch",
      {},
      [
        { ...neverRan, isConfirmed: false },
        { ...neverRan, counts: false },
      ],
      line("unconfirmed"),
    ],
    [
      "examples cannot run for want of what this worktree lacks",
      {},
      [
        { ...stuck, lacks: ["node_modules"] },
        { ...stuck, lacks: ["node_modules", ".env"] },
      ],
      line("cannot-run", {
        total: 2,
        culprits: ["EX-003", "EX-003"],
        lacks: ["node_modules", ".env"],
      }),
    ],
    [
      "one of them cannot run for another reason",
      {},
      [stuck, { ...stuck, lacks: ["node_modules"] }],
      line("cannot-run", { total: 2, culprits: ["EX-003", "EX-003"] }),
    ],
    [
      "its own check cannot run for want of what this worktree lacks",
      { lacks: ["node_modules"], verifyCmd: CHECK },
      [],
      line("cannot-run", { culprits: [CHECK], lacks: ["node_modules"] }),
    ],
    [
      "the code changed since its own check failed",
      ran(1, { ...stale, needsAutoReverify: true }),
      [],
      line("changed", { lastFailed: true, willRerun: true }),
    ],
    ["the code changed and nobody will look again", ran(0, stale), [], line("changed")],
    ["only a proposal passes", {}, [example("EX-008", { isConfirmed: false })], line("self")],
    ["only a self-test passes", {}, [selfTest], line("self")],
    [
      "a self-test the owner set up fails",
      ran(0),
      [passes, { ...selfTest, state: "failed" }],
      line("failed", { passed: 1, total: 1, culprits: ["EX-009"] }),
    ],
    [
      "the code changed since the only self-test ran",
      {},
      [{ ...selfTest, state: "changed", lastFailed: true }],
      line("changed", { lastFailed: true, willRerun: true }),
    ],
    [
      "the code changed since a self-test ran, but every example passes",
      {},
      [passes, { ...selfTest, state: "changed" }],
      line("examples", { passed: 1, total: 1 }),
    ],
    [
      "a bug is written down and not fixed yet",
      {},
      [{ ...fails, isConfirmed: false }],
      line("unconfirmed"),
    ],
    [
      "failing examples belong to other branches and milestones",
      ran(0),
      [
        { ...fails, counts: false },
        { ...fails, about: { ...MILESTONE, title: "What had this id before" } },
        { ...fails, about: undefined },
      ],
      line("self"),
    ],
  ])("%s", (_situation, facts, examples, expected) => {
    expect(checkLineOf(node(facts), examples)).toEqual(expected);
  });

  it("follows the same levels for a part of the project that is no milestone", () => {
    const loose = { about: undefined };
    const failed = line("failed", { passed: 1, total: 2, culprits: ["EX-002"] });
    expect(checkLineOfExamples([passes, { ...fails, ...loose }])).toEqual(failed);
    expect(checkLineOfExamples([{ ...passes, ...loose, isConfirmed: false }])).toEqual(
      line("self"),
    );
    const notRun = line("not-run", { passed: 1, total: 2 });
    expect(checkLineOfExamples([passes, { ...neverRan, ...loose }])).toEqual(notRun);
    // Nobody has to start it, and what guards another branch says nothing here.
    expect(checkLineOfExamples([{ ...fails, counts: false }])).toEqual(line("none"));
  });
});

describe("in a real project", () => {
  /** What its examples run. `print` decides what comes out. */
  const PROGRAM = "src/print.cjs";
  const print = (text: string) => project.write(PROGRAM, `console.log("${text}");\n`);
  const CORE = {
    id: "core",
    title: "Core storage",
    summary: "Persist invoices",
    expectedFiles: ["src/**"],
    verifyCmd: "node .planlens/check.cjs",
  };

  let project: TestProject;
  let dir: string;

  beforeEach(() => {
    project = createProject([CORE]);
    dir = project.dir;
    project.write(".planlens/check.cjs", "");
  });

  afterEach(() => project.remove());

  /** An example of the milestone that really runs. */
  const propose = (title: string, extra: Partial<ExampleDraft> = {}, cwd = dir): Example => {
    const check = { run: `node ${PROGRAM} # ${title}`, expect: { equals: "right" } };
    const about = { nodeId: CORE.id, title: CORE.title, expectedFiles: CORE.expectedFiles };
    return examplesOf(dir).propose(title, { check, about, ...extra }, cwd);
  };
  const confirm = (name: string, cwd = dir): Example => examplesOf(dir).confirm(name, cwd);
  const run = (examples: Example[]) =>
    runExamples(
      dir,
      examples.map((example) => ({ example, version: example.current })),
      { isAsked: true },
    );
  /** Without the examples, which naming the milestone would run as well. */
  const ownCheck = (...options: string[]) =>
    project.cli(["verify", "--node", "core", "--cmd", CORE.verifyCmd, ...options]);
  const accept = () =>
    project.write(".planlens/review.json", {
      blueprintVersion: "1",
      reviewedAt: new Date().toISOString(),
      overallStatus: "approved",
      decisions: [],
      nodeSignoffs: [{ nodeId: "core", action: "accepted", updatedAt: new Date().toISOString() }],
    });
  const load = (locale: "zh" | "en" = "en") => loadWorkspaceSnapshot(dir, { locale });
  /** The work so far becomes part of the base, as after a delivery. */
  const deliver = () => {
    project.git("add", "-A");
    project.git("commit", "--no-verify", "-qm", "work");
    const plan = project.json(".planlens/blueprint.json");
    const baseRef = project.git("rev-parse", "HEAD").trim();
    project.write(".planlens/blueprint.json", { ...plan, baseRef });
  };

  describe("a milestone that the owner accepted", () => {
    it("stays accepted when its example breaks, and fails wherever somebody looks", async () => {
      print("right");
      const example = propose("Exports orders");
      confirm("EX-001");
      await run([example]);
      expect(ownCheck().status).toBe(0);
      accept();

      const look = async () => {
        const snapshot = await load();
        const [node] = snapshot.nodes;
        const { blockers } = await getDeliveryStatus(dir, snapshot, "en");
        const entry = { workspaceId: "w", name: "Demo", cwd: dir, port: 1 };
        const { health, acceptedContracts } = buildProjectContextSnapshot({
          cwd: undefined,
          snapshot,
          config: defaultProjectContextConfig(),
        });
        const status = project.cli(["status", "--lang", "en"]);
        const feedback = formatReviewFeedback(snapshot, "en");
        const brief = renderResume(await buildResumeBrief(dir, { locale: "en" }), "en");
        const isNamed = (text: string) => text.includes("Finished Work That Fails Now");
        // Naming the check that passes would send an agent the wrong way.
        expect(`${feedback}${brief}`).not.toContain(CORE.verifyCmd);
        const failsIn = {
          milestone: isFinishedButFailing(node!),
          "a milestone from an older server": isFinishedButFailing({ ...node!, checks: undefined }),
          delivery: blockers.some((text) => /^Finished work fails its check: Core/.test(text)),
          overview: describeFleetServer(entry, snapshot, true).failingCount === 1,
          health: health.issues.some(({ category }) => category === "finished_failing"),
          contract: !acceptedContracts[0]!.fresh,
          feedback: isNamed(feedback),
          brief: isNamed(brief),
          status: status.stdout.includes(
            "  - Finished, but fails now: Core storage (core), EX-001\n",
          ),
          "exit code of status": status.status === 2,
        };
        const placesThat = (fail: boolean) =>
          Object.entries(failsIn).flatMap(([place, fails]) => (fails === fail ? [place] : []));
        const { checks, humanState } = node!;
        return { state: [humanState, snapshot.overallStatus, checks], placesThat };
      };
      const isFine = async () => {
        const { state, placesThat } = await look();
        const passed = { level: "examples", passed: 1, total: 1 };
        expect(state).toEqual(["human_accepted", "approved", passed]);
        expect(placesThat(true)).toEqual([]);
      };
      await isFine();

      print("wrong");
      await run([example]);
      // Its own check still passes, so nothing but the example knows.
      expect(ownCheck().status).toBe(0);
      const { state, placesThat } = await look();
      const failed = { level: "failed", passed: 0, total: 1, culprits: ["EX-001"] };
      expect(state).toEqual(["human_accepted", "changes_requested", failed]);
      expect(placesThat(false)).toEqual([]);

      print("right");
      await run([example]);
      expect(ownCheck().status).toBe(0);
      await isFine();
    });

    it("does not read as not started when it has no check of its own", async () => {
      const stateOf = async () => {
        const [node] = (await load()).nodes;
        return [node!.humanState, node!.checks.level];
      };
      const plan = project.json(".planlens/blueprint.json");
      const nodes = [{ ...CORE, verifyCmd: undefined }];
      project.write(".planlens/blueprint.json", { ...plan, nodes });
      print("right");
      const example = propose("Exports orders");
      confirm("EX-001");
      await run([example]);
      // Everything was part of the base by the time the owner accepted it.
      deliver();
      expect(await stateOf()).toEqual(["waiting", "examples"]);
      accept();
      expect(await stateOf()).toEqual(["human_accepted", "examples"]);
      print("wrong");
      deliver();
      await run([example]);
      expect(await stateOf()).toEqual(["human_accepted", "failed"]);

      const batch = { id: "iter-1", label: "One", nodeIds: ["core"] };
      const iterations = [{ ...batch, deliveredAt: new Date().toISOString() }];
      const delivered = nodes.map((node) => ({ ...node, title: "Renamed", iterationId: "iter-1" }));
      project.write(".planlens/blueprint.json", { ...plan, nodes: delivered, iterations });
      expect(await stateOf()).toEqual(["human_accepted", "none"]);
    });
  });

  describe("examples in the state of a project", () => {
    it("leave a milestone alone while they come from a branch that is not merged here", async () => {
      print("wrong");
      const feature = `${dir}-feature`;
      try {
        project.git("worktree", "add", "-q", "-b", "feature", feature);
        propose("Exports orders", {}, feature);
        confirm("EX-001", feature);
        const snapshot = await load();
        expect(snapshot.examples).toMatchObject([{ label: "EX-001", counts: false }]);
        expect(snapshot.nodes[0]!.checks).toEqual({ level: "not-run", passed: 0, total: 0 });
        const { blockers, examplesToRun } = await getDeliveryStatus(dir, snapshot, "en");
        expect([blockers.join().includes("EX-001"), examplesToRun]).toEqual([false, []]);
      } finally {
        rmSync(feature, { recursive: true, force: true });
      }
    });

    it("hold up a delivery when the owner confirmed them and they fail or did not run", async () => {
      print("right");
      const names = ["fails", "outdated", "missing", "elsewhere", "proposed"];
      const examples = names.map((name) =>
        propose(name, name === "elsewhere" ? { paths: ["pkg/**"] } : {}),
      );
      const cannotRun = { run: "./gone.sh", expect: { equals: "right" } };
      examples.push(propose("cannot run", { check: cannotRun }));
      for (const { label } of examples) if (label !== "EX-005") confirm(label);
      await run(examples.filter((_, i) => names[i] !== "missing"));
      print("wrong");
      await run([examples[0]!, examples[4]!, examples[5]!]);

      const status = async (locale: "zh" | "en") =>
        getDeliveryStatus(dir, await load(locale), locale);
      const { blockers, examplesToRun } = await status("zh");
      expect(blockers).toEqual(
        expect.arrayContaining([
          "确认过的例子没过：EX-001 fails。改好后运行 `planlens verify EX-001`。",
          "确认过的例子现在看不出好坏：EX-006 cannot run。改好后运行 `planlens verify EX-006`。",
          // A pass on earlier code counts as well: what is delivered is the code as it is now.
          "有 3 条例子还没用现在的代码跑过：EX-002、EX-003、EX-004。",
        ]),
      );
      expect(examplesToRun).toEqual([1, 2, 3].map((i) => examples[i]!.exampleId));
      expect((await status("en")).blockers).toEqual(
        expect.arrayContaining([
          "Confirmed examples fail: EX-001 fails. Run `planlens verify EX-001` after the fix.",
          "Confirmed examples show nothing now: EX-006 cannot run. Run `planlens verify EX-006` after the fix.",
          "3 example(s) have not run on the code as it is now: EX-002, EX-003, EX-004.",
        ]),
      );

      print("right");
      await run(examples.slice(0, 5));
      const later = await status("zh");
      expect(later.examplesToRun).toEqual([examples[5]!.exampleId]);
      expect(later.blockers.filter((text) => text.includes("EX-"))).toHaveLength(1);
    });
  });

  describe("a result from when none of the milestone's files were listed as changed", () => {
    const isStale = async () => (await load()).nodes[0]!.evidenceStale;

    it.each<[string, () => unknown]>([
      ["planlens verify", () => project.cli(["verify", "core"])],
      [
        "a hook",
        () =>
          appendEvidenceRecord({
            cwd: dir,
            cmd: CORE.verifyCmd,
            exitCode: 0,
            durationMs: 1,
            outputTail: "",
          }),
      ],
    ])(
      "ends when they change, also once that is part of the base: %s",
      async (_recorder, check) => {
        print("one");
        deliver();
        await check();
        expect(await isStale()).toBe(false);
        print("two");
        expect(await isStale()).toBe(true);
        deliver();
        expect(await isStale()).toBe(true);
        // The same content again is the code that was checked.
        print("one");
        deliver();
        expect(await isStale()).toBe(false);
      },
    );
  });

  it("reads all the code only when something has to be compared with it, and then once", async () => {
    const countReads = async () => {
      const calls = await gitCallsDuring(project, load);
      return calls.filter((call) => call.endsWith(" write-tree")).length;
    };
    print("one");
    ownCheck();
    expect(await countReads()).toBe(0);
    deliver();
    ownCheck("--force");
    expect(await countReads()).toBe(1);
    // The next result lists what changed, and the one before no longer matters.
    print("two");
    ownCheck();
    expect(await countReads()).toBe(0);
    await run([propose("Exports orders")]);
    expect(await countReads()).toBe(1);
  });
});
