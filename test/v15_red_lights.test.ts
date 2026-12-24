import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildProjectContextSnapshot,
  defaultProjectContextConfig,
} from "../src/engine/contextManager.js";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import type { ExampleView } from "../src/engine/exampleViews.js";
import { formatReviewFeedback } from "../src/engine/feedback.js";
import { appendJournalEvents } from "../src/engine/journal.js";
import type { OpenAnswer } from "../src/engine/ownerVerdicts.js";
import { CHECKS_FOLDER } from "../src/engine/queuedChecks.js";
import { reconcileState } from "../src/engine/reconciler.js";
import { buildResumeBrief, renderResume } from "../src/engine/resume.js";
import {
  type BlueprintNode,
  hashStatement,
  type NodeSignoff,
  type ReviewDecision,
} from "../src/engine/schema.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { computeEffectiveReworkDetails } from "../ui/src/components/BlueprintGraph.js";
import type { ReconciledNode } from "../ui/src/types.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

/** Passes unless the code says "broken". Kept where git does not look, so it is nobody's change. */
const CHECK = "node .planlens/check.cjs";
const SCRIPT = `
const code = require("node:fs").readFileSync("src/core.ts", "utf8");
process.exit(code.includes("broken") ? 1 : 0);
`;
const CORE = {
  id: "core",
  title: "Core storage",
  summary: "Persist invoices",
  expectedFiles: ["src/**"],
  verifyCmd: CHECK,
};
const DAY = "2026-12-20T00:00:00.000Z";

describe("in a real project", () => {
  let project: TestProject;
  let server: Awaited<ReturnType<typeof startServer>> | undefined;

  const open = (nodes: object[]) => {
    project = createProject(nodes);
    project.write(".planlens/check.cjs", SCRIPT);
  };
  const write = (code: string) => project.write("src/core.ts", `export const v = "${code}";\n`);
  const verify = () => project.cli(["verify", "core"]).status;
  const look = () => loadWorkspaceSnapshot(project.dir);

  const checksEnded = async () => {
    const folder = path.join(project.dir, CHECKS_FOLDER);
    const isChecking = () =>
      existsSync(folder) && readdirSync(folder).some((name) => name !== ".gitignore");
    const deadline = Date.now() + 15_000;
    while (isChecking()) {
      if (Date.now() > deadline) throw new Error("The checks did not end within 15 seconds");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.unstubAllEnvs();
    await checksEnded();
    project.remove();
  });

  describe("a delivered milestone", () => {
    const hook = (action: string, event: string, extra: object = {}) => {
      const input = { cwd: project.dir, session_id: "s", hook_event_name: event, ...extra };
      const { status, stderr } = project.cli(["hook", action, "--target", "claude"], { input });
      expect(status, stderr).toBe(0);
    };
    /** One turn of an agent: it edits the file and stops, and what this queued runs to its end. */
    const agentWrites = async (code: string) => {
      write(code);
      const file_path = path.join(project.dir, "src/core.ts");
      const edit = { tool_name: "Edit", tool_input: { file_path }, tool_response: {} };
      hook("post-tool", "PostToolUse", edit);
      hook("stop", "Stop");
      await checksEnded();
      const { humanState, status } = (await look()).nodes[0]!;
      return [humanState, status];
    };

    it.each([
      ["its files", "lib/**"],
      ["files that a newer milestone claims too", "src/**"],
    ])("turns red when %s break, and green again once they are fixed", async (_case, newer) => {
      const next = { id: "next", title: "Next", summary: "", expectedFiles: [newer] };
      open([{ ...CORE, iterationId: "iter-1" }, next]);
      const batch = { label: "One", nodeIds: ["core"] };
      project.write(".planlens/blueprint.json", {
        ...project.json(".planlens/blueprint.json"),
        iterations: [{ ...batch, id: "iter-1", deliveredAt: DAY }],
      });
      appendJournalEvents(project.dir, [
        { ...batch, kind: "milestone", source: "system", iterationId: "iter-1", at: DAY },
      ]);
      write("first");
      expect(verify()).toBe(0);

      expect(await agentWrites("broken")).toEqual(["human_accepted", "drift_or_failed"]);
      expect(await agentWrites("fixed")).toEqual(["human_accepted", "verified"]);
    });
  });

  describe("an accepted milestone", () => {
    const call = async (route: string, body?: object) => {
      const res = await fetch(`${server!.url}${route}`, {
        ...(body
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }
          : {}),
      });
      expect(res.ok, `${route} ${res.status}`).toBe(true);
      return res.json();
    };
    const sign = (nodeId: string, action: "accepted" | "rework") =>
      call("/api/review", { decisions: [], nodeSignoffs: [{ nodeId, action }] });

    beforeEach(async () => {
      open([
        CORE,
        {
          ...{ id: "export", title: "CSV export", summary: "", expectedFiles: ["pkg/**"] },
          look: ["Open the file"],
        },
        { id: "print", title: "Wall poster", summary: "", expectedFiles: ["poster/**"] },
      ]);
      vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
      server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
      write("first");
      expect(verify()).toBe(0);
      await sign("core", "accepted");
    });

    it("stays accepted while its code changes, breaks and is fixed", async () => {
      const seen = async () => {
        const snapshot = await look();
        const { humanState, status, changedSinceAccepted } = snapshot.nodes[0]!;
        const { blockers } = await getDeliveryStatus(project.dir, snapshot, "en");
        const isBlocking = blockers.some((text) => text.includes(CORE.title));
        return [humanState, status, changedSinceAccepted, isBlocking, snapshot.overallStatus];
      };
      expect(await seen()).toEqual(["human_accepted", "verified", undefined, false, "approved"]);

      write("second");
      // Nobody knows whether it still works, so the delivery names it, but it does not fail.
      const outdated = ["human_accepted", "implemented_unverified", true, true, "approved"];
      expect(await seen()).toEqual(outdated);

      write("broken");
      expect(verify()).toBe(1);
      expect(await seen()).toEqual([
        "human_accepted",
        "drift_or_failed",
        true,
        true,
        "changes_requested",
      ]);

      write("fixed");
      expect(await seen()).toEqual(outdated);
      expect(verify()).toBe(0);
      expect(await seen()).toEqual(["human_accepted", "verified", true, false, "approved"]);

      await sign("core", "accepted");
      expect(await seen()).toEqual(["human_accepted", "verified", undefined, false, "approved"]);
    });

    it("is named wherever somebody looks while it fails, and no longer once it passes", async () => {
      const heading = { en: "## Finished Work That Fails Now", zh: "## 做好的东西现在没过检查" };
      const resume = async (locale: "en" | "zh") =>
        renderResume(await buildResumeBrief(project.dir, { locale }), locale);
      const nextStep = async () =>
        (await buildResumeBrief(project.dir, { locale: "en" })).nextStep.nodeId;
      const blockers = async (locale: "en" | "zh") =>
        (await getDeliveryStatus(project.dir, await look(), locale)).blockers.join("\n");
      const overview = async () => {
        const [entry] = (await call("/api/fleet")).fleet;
        const items = entry.attentionItems.map((item: { nodeId: string }) => item.nodeId);
        return [entry.attentionCount, items];
      };
      const complaints = async () => {
        const { health } = await call("/api/context?lang=en");
        return health.issues.filter((issue: { nodeIds: string[] }) =>
          issue.nodeIds.includes("core"),
        );
      };
      project.write("pkg/deep/util.ts", "export const u = 2;\n");
      const before = [await overview(), await complaints()];
      expect(before).toEqual([[1, ["export"]], []]);

      write("broken");
      verify();
      for (const locale of ["en", "zh"] as const) {
        const [, section = ""] = (await resume(locale)).split(heading[locale]);
        expect(section.split("## ")[0]).toMatch(new RegExp(`Core storage \\(core\\).*${CHECK}`));
      }
      const text = await resume("en");
      expect(text.indexOf(heading.en)).toBeLessThan(text.indexOf("## Open Milestones"));
      expect(await blockers("en")).toContain("Finished work fails its check: Core storage");
      expect(await blockers("zh")).toContain("做好的东西现在没过检查：Core storage");
      expect(await overview()).toEqual([2, ["core", "export"]]);
      expect(await complaints()).toHaveLength(1);
      const status = project.cli(["status"]);
      expect([status.status, status.stdout.includes(CHECK)]).toEqual([2, true]);
      expect(formatReviewFeedback(await look(), "en")).toContain(heading.en);

      // Ahead of work that only waits for the owner, behind what the owner sent back.
      expect(await nextStep()).toBe("core");
      project.write("poster/a.ts", "export const p = 1;\n");
      await sign("print", "rework");
      expect(await nextStep()).toBe("print");
      await call("/api/review", { decisions: [], clearNodeSignoffs: ["print"] });
      project.git("clean", "-fdq", "poster");

      write("fixed");
      verify();
      expect(await resume("en")).not.toContain(heading.en);
      expect(await blockers("en")).not.toContain("Finished work");
      expect([await overview(), await complaints()]).toEqual(before);
      expect(await nextStep()).toBe("export");
      expect(project.cli(["status"]).stdout).not.toContain(CHECK);
    });

    it("is done again only once something was done about what the owner sent back", async () => {
      const stateNow = async () => (await look()).nodes[0]!.humanState;
      await sign("core", "rework");
      expect(project.cli(["verify", "core", "--force"]).status).toBe(0);
      expect(await stateNow()).toBe("needs_rework");
      write("second");
      expect(verify()).toBe(0);
      expect(await stateNow()).toBe("ready_for_review");
      // The work goes into the base, which changes no code.
      project.git("add", "-A");
      project.git("commit", "-qm", "work", "--no-verify");
      expect(await stateNow()).toBe("ready_for_review");
    });

    it("keeps the terminal of follow-up work open until that is accepted as well", async () => {
      const at = new Date().toISOString();
      project.write(".planlens/requests.json", [
        {
          id: "req-1",
          targetNodeId: "core",
          title: "Round the totals",
          expectedOutcome: "Rounded",
          dependsOnNodeIds: [],
          runnerId: "orca-claude",
          runnerLabel: "Claude",
          status: "dispatched",
          orcaTerminalHandle: "term_1",
          terminalState: "alive",
          createdAt: at,
          updatedAt: at,
        },
      ]);
      const closedBy = async (nodeId: string) =>
        ((await sign(nodeId, "accepted")).reapedTerminals ?? []).map(
          (terminal: { handle: string }) => terminal.handle,
        );
      write("second");
      project.write("pkg/deep/util.ts", "export const u = 2;\n");
      expect(await closedBy("export")).toEqual([]);
      expect(await closedBy("core")).toEqual(["term_1"]);
    });
  });
});

const FILE = "src/a.ts";
const QUESTION = "Which database?";
const dayTime = (day: number, hour = 0) => new Date(Date.UTC(2026, 11, day, hour)).toISOString();

interface Given {
  /** Exit code of the last check; without it the check never ran. */
  exitCode?: number;
  /** `CodeState.id` of the code that failed. What is there now is "now". */
  failedOn?: string;
  /** The commit an older version stored with the result. The present one is "abc1234". */
  gitHead?: string;
  /** Exit code of another test, which ran a day after `DAY`. */
  otherExitCode?: number;
  /** Content of the file that the check, or the owner, saw. */
  seen?: string;
  now: string;
  /** Whether git lists the file as changed. It does not once it is part of the base. */
  isListed?: boolean;
  hasNoGit?: boolean;
  /** Files that were written a day after `DAY`. */
  later?: string[];
  node?: Partial<BlueprintNode>;
  hasPlaceholder?: boolean;
  signoff?: Partial<NodeSignoff>;
  decision?: Partial<ReviewDecision>;
  /** Answers the plan no longer shows, given a day after `DAY`, unless they say otherwise. */
  openAnswers?: Array<Partial<OpenAnswer>>;
  /** Made for the milestone, confirmed, and passed a day after `DAY`, unless they say otherwise. */
  examples?: Array<Partial<ExampleView>>;
}

const newer = { id: "next", title: "Next", summary: "", expectedFiles: ["src/**"] };
const delivered = { iterationId: "iter-1" };
const ranOn = (day: number) => ({
  result: { at: dayTime(day), outcome: "passed" as const, output: "" },
});

/** `others` come after it, and those that `follow` it are downstream of it. */
function judge(
  given: Given,
  others: BlueprintNode[] = [],
  { follow = [], signoffs = [] }: { follow?: string[]; signoffs?: NodeSignoff[] } = {},
) {
  const { exitCode, seen = "", now, isListed = true, signoff, decision, examples = [] } = given;
  const node: BlueprintNode = {
    id: "core",
    title: "Core storage",
    summary: "",
    expectedFiles: ["src/**"],
    verifyCmd: CHECK,
    ...given.node,
  };
  const recorded = seen ? { files: { [FILE]: seen } } : {};
  const run = { nodeId: "core", durationMs: 1, outputTail: "" };
  const own = {
    ...run,
    ...recorded,
    id: "own",
    cmd: CHECK,
    finishedAt: DAY,
    ...(given.failedOn ? { codeId: given.failedOn } : {}),
    ...(given.gitHead ? { gitHead: given.gitHead } : {}),
  };
  const other = { ...run, id: "other", cmd: "npm run lint", finishedAt: dayTime(21) };
  const change = (path: string, mtimeMs: number) =>
    ({ path, status: "modified", additions: 1, deletions: 0, mtimeMs }) as const;
  return reconcileState({
    blueprint: {
      version: "1",
      title: "Demo",
      nodes: [node, ...others],
      edges: follow.map((to) => ({ from: "core", to })),
      iterations: [{ id: "iter-1", label: "One", deliveredAt: DAY, nodeIds: ["core"] }],
    },
    review: {
      blueprintVersion: "1",
      reviewedAt: DAY,
      overallStatus: "approved",
      decisions: decision
        ? [
            {
              assumptionId: "A-1",
              nodeId: "core",
              statementHash: hashStatement(QUESTION),
              action: "approve",
              ...decision,
            },
          ]
        : [],
      nodeSignoffs: [
        ...(signoff
          ? [
              {
                nodeId: "core",
                action: "accepted" as const,
                updatedAt: DAY,
                ...recorded,
                ...signoff,
              },
            ]
          : []),
        ...signoffs,
      ],
    },
    codeId: "now",
    evidence: {
      runs: [
        ...(exitCode === undefined ? [] : [{ ...own, exitCode }]),
        ...(given.otherExitCode === undefined ? [] : [{ ...other, exitCode: given.otherExitCode }]),
      ],
    },
    git: {
      isGitRepo: !given.hasNoGit,
      branch: "main",
      headSha: "abc1234",
      baseRef: "0000000",
      baseRefIsLiteralHead: false,
      files: [
        ...(isListed ? [change(FILE, 0)] : []),
        ...(given.later ?? []).map((path) => change(path, Date.parse(dayTime(21)))),
      ],
    },
    findings: given.hasPlaceholder
      ? [{ path: FILE, line: 1, marker: "FIXME", snippet: "// FIXME" }]
      : [],
    hashFile: (file) => (file === FILE ? now : ""),
    openAnswers: (given.openAnswers ?? []).map((facts) => ({
      nodeId: "core",
      assumptionId: "A-9",
      action: "override",
      at: dayTime(21),
      isGone: true,
      ...facts,
    })),
    examples: examples.map(
      (facts, i) =>
        ({
          label: `EX-00${i + 1}`,
          about: { nodeId: "core", title: "Core storage" },
          counts: true,
          isConfirmed: true,
          showsResult: true,
          state: "passed",
          ...ranOn(21),
          ...facts,
        }) as ExampleView,
    ),
  });
}

describe("a result and the code as it is now", () => {
  const changed = { seen: "a", now: "b" };
  const same = { seen: "a", now: "a" };

  it.each<[string, Given, BlueprintNode[], string, boolean]>([
    ["failed on this code", { ...same, exitCode: 1 }, [], "drift_or_failed", false],
    ["passed on this code", { ...same, exitCode: 0 }, [], "verified", false],
    ["failed on older code", { ...changed, exitCode: 1 }, [], "implemented_unverified", true],
    ["passed on older code", { ...changed, exitCode: 0 }, [], "implemented_unverified", true],
    [
      "failed on older code after the delivery",
      { ...changed, exitCode: 1, node: delivered },
      [],
      "implemented_unverified",
      true,
    ],
    [
      "belongs to files that a newer milestone claims too",
      { ...changed, exitCode: 0, node: delivered },
      [newer],
      "implemented_unverified",
      true,
    ],
    [
      "passed, and a placeholder in the code is only a remark",
      { ...same, exitCode: 0, hasPlaceholder: true },
      [],
      "verified",
      false,
    ],
    [
      "covers a file that changed and was delivered with something else",
      { ...changed, exitCode: 0, isListed: false, node: delivered },
      [],
      "implemented_unverified",
      true,
    ],
    [
      "covers a file that was only delivered",
      { ...same, exitCode: 0, isListed: false, node: delivered },
      [],
      "verified",
      false,
    ],
    ["does not exist yet", { now: "a" }, [], "implemented_unverified", true],
    ["is not due before work has started", { now: "a", isListed: false }, [], "not_started", false],
    [
      "cannot be had without a check",
      { ...changed, exitCode: 1, node: { verifyCmd: undefined } },
      [],
      "implemented_unverified",
      false,
    ],
    [
      "failed, and only a file of somebody else changed since",
      { ...same, exitCode: 1, failedOn: "before" },
      [],
      "implemented_unverified",
      true,
    ],
    [
      "failed on all of this code",
      { ...same, exitCode: 1, failedOn: "now" },
      [],
      "drift_or_failed",
      false,
    ],
    [
      "failed, and another test that passes does not hide it",
      { ...same, exitCode: 1, otherExitCode: 0 },
      [],
      "drift_or_failed",
      false,
    ],
    [
      "passed, whatever another test says",
      { ...same, exitCode: 0, otherExitCode: 1 },
      [],
      "verified",
      false,
    ],
    [
      "never came, and another test only speaks until it does",
      { now: "a", otherExitCode: 0, gitHead: "" },
      [],
      "verified",
      true,
    ],
    [
      "comes from an older version and another commit, with nothing left to compare",
      { now: "a", isListed: false, exitCode: 1, gitHead: "9999999", node: delivered },
      [],
      "implemented_unverified",
      true,
    ],
    [
      "comes from an older version and this commit",
      { now: "a", isListed: false, exitCode: 1, gitHead: "abc1234", node: delivered },
      [],
      "drift_or_failed",
      false,
    ],
    [
      "failed, and stands as it is without git",
      { now: "b", isListed: false, hasNoGit: true, exitCode: 1 },
      [],
      "drift_or_failed",
      false,
    ],
    [
      "does not exist, and nobody promises one without git",
      { signoff: { isRecorded: true }, now: "a", isListed: false, hasNoGit: true },
      [],
      "implemented_unverified",
      false,
    ],
  ])("%s", (_case, given, others, status, isDue) => {
    const [node] = judge(given, others).nodes;
    expect([node!.status, node!.needsAutoReverify === true]).toEqual([status, isDue]);
  });

  it("does not ask the owner to look at open work whose last check failed, and says why", () => {
    const [failed] = judge({ ...changed, exitCode: 1 }).nodes;
    expect([failed!.humanState, failed!.openBecause]).toEqual([
      "in_progress",
      { failing: [CHECK] },
    ]);
    // The pass is older than the change.
    const [outdated] = judge({ ...changed, exitCode: 0 }).nodes;
    expect([outdated!.humanState, outdated!.openBecause]).toEqual([
      "in_progress",
      { unchecked: true },
    ]);
    const [passed] = judge({ ...changed, now: changed.seen, exitCode: 0 }).nodes;
    expect([passed!.humanState, passed!.openBecause]).toEqual(["checked", undefined]);
  });
});

describe("an acceptance", () => {
  const stateOf = (given: Given) => {
    const [node] = judge(given).nodes;
    return [node!.humanState, node!.changedSinceAccepted];
  };

  it("holds whatever the checks and the scan say", () => {
    const accepted = { signoff: {}, seen: "a", now: "a" };
    expect(stateOf({ ...accepted, exitCode: 1 })).toEqual(["human_accepted", undefined]);
    expect(stateOf({ ...accepted, hasPlaceholder: true })).toEqual(["human_accepted", undefined]);
    expect(stateOf({ ...accepted, now: "b", exitCode: 0 })).toEqual(["human_accepted", true]);
  });

  it("holds when the work became part of the base, until the owner changes an answer", () => {
    const accepted = { signoff: {}, seen: "a", now: "a", isListed: false };
    expect(stateOf(accepted)).toEqual(["human_accepted", undefined]);
    expect(stateOf({ ...accepted, now: "b" })).toEqual(["human_accepted", true]);

    const asked = {
      ...accepted,
      node: { assumptions: [{ id: "A-1", statement: QUESTION, risk: "high" as const }] },
    };
    const answer = { action: "override" as const, selectedOption: "MySQL" };
    expect(stateOf({ ...asked, decision: { ...answer, decidedAt: dayTime(19) } })[0]).toBe(
      "human_accepted",
    );
    expect(stateOf({ ...asked, decision: { ...answer, decidedAt: dayTime(21) } })[0]).toBe(
      "needs_rework",
    );
  });

  it("needs something that was built, unless the history holds it", () => {
    const given = { now: "a", isListed: false };
    expect(stateOf({ ...given, signoff: {} })[0]).toBe("waiting");
    expect(stateOf({ ...given, signoff: { isRecorded: true } })[0]).toBe("human_accepted");
  });

  it("holds while something upstream is sent back, which only covers open work", () => {
    const open = { ...newer, expectedFiles: ["lib/**"] };
    const sentBack = { signoff: { action: "rework" as const }, now: "a", later: ["lib/a.ts"] };
    const stateNext = (signoffs: NodeSignoff[], given: Given = sentBack) => {
      const [core, next] = judge(given, [open], { follow: ["next"], signoffs }).nodes;
      const { humanState, upstreamSentBack, reworkReasons } = next!;
      return [core!.humanState, humanState, upstreamSentBack, reworkReasons.length];
    };
    const accepted = { nodeId: "next", action: "accepted" as const, updatedAt: DAY };
    expect(stateNext([accepted])).toEqual(["needs_rework", "human_accepted", true, 0]);
    expect(stateNext([])).toEqual(["needs_rework", "needs_rework", undefined, 1]);
    const notBegun = { ...sentBack, later: [] };
    expect(stateNext([], notBegun)).toEqual(["needs_rework", "blocked_upstream", undefined, 1]);
  });
});

describe("the page", () => {
  const question = { id: "A-1", statement: QUESTION, risk: "high" as const };
  const asked = { node: { assumptions: [question] } };
  const passing = { ...asked, seen: "a", now: "a", exitCode: 0 };
  const answered = (action: ReviewDecision["action"], day: number) => ({
    decision: { action, decidedAt: dayTime(day) },
  });
  const settled = { ...passing, ...answered("approve", 18) };
  const shared: Given = {
    ...answered("approve", 18),
    node: { ...asked.node, expectedFiles: ["src/**", "lib/a.ts"] },
    now: "a",
    isListed: false,
  };
  const situations: Array<[string, Given]> = [
    ["nobody has begun", { ...asked, now: "a", isListed: false }],
    ["only a file changed that what follows lists as well", shared],
    ["the same, but it is accepted", { ...shared, signoff: { isRecorded: true } }],
    ["the same, but it was sent back", { ...shared, signoff: { action: "rework" } }],
    [
      "the same, but it is accepted, and an answer was changed since",
      { ...shared, ...answered("override", 21), signoff: { isRecorded: true } },
    ],
    ["a question is open", passing],
    ["it passes", settled],
    ["it fails", { ...settled, exitCode: 1 }],
    ["it is accepted", { ...settled, signoff: {} }],
    ["it is accepted, but fails", { ...settled, exitCode: 1, signoff: {} }],
    [
      "it is accepted, after an answer was rejected",
      { ...passing, ...answered("reject", 19), signoff: {} },
    ],
    [
      "an answer was rejected after the acceptance",
      { ...passing, ...answered("reject", 21), signoff: {} },
    ],
    [
      "an answer was changed after the acceptance",
      { ...passing, ...answered("override", 21), signoff: {} },
    ],
    ["it was sent back", { ...settled, signoff: { action: "rework" } }],
    [
      "it was sent back and is done again",
      {
        ...settled,
        signoff: { action: "rework", updatedAt: dayTime(19), files: { [FILE]: "before" } },
      },
    ],
    ["it was delivered", { ...settled, node: { ...asked.node, ...delivered } }],
  ];
  const nowSaved = { updatedAt: dayTime(23), decidedAt: dayTime(23), files: { [FILE]: "a" } };
  type Draft = { signoff?: "accepted" | "rework" | "none"; answer?: ReviewDecision["action"] };
  const drafts: Draft[] = [
    {},
    { signoff: "accepted" },
    { signoff: "rework" },
    { signoff: "none" },
    { answer: "approve" },
    { answer: "override" },
    { answer: "reject" },
  ];
  const save = (given: Given, { signoff, answer }: Draft): Given => {
    const { updatedAt, decidedAt, files } = nowSaved;
    if (signoff === "none") return { ...given, signoff: undefined };
    if (signoff) return { ...given, signoff: { action: signoff, updatedAt, files } };
    // The same answer once more changes nothing.
    if (!answer || answer === given.decision?.action) return given;
    // The history remembers that another answer was in force before.
    const wentBack = answer === "approve" && (given.decision?.action ?? answer) !== answer;
    const back = { assumptionId: "A-1", at: decidedAt, isGone: false, files };
    const openAnswers = wentBack ? [back] : [];
    return { ...given, decision: { action: answer, decidedAt, files }, openAnswers };
  };

  it("shows what the server says, and with a draft what it will say once that is saved", () => {
    const next = { ...newer, expectedFiles: ["lib/**"] };
    const accepted = { nodeId: "next", action: "accepted" as const, updatedAt: DAY };
    const wrong: string[] = [];
    for (const [name, given] of situations) {
      for (const signoffs of [[], [accepted]]) {
        const look = (state: Given) =>
          judge({ ...state, later: ["lib/a.ts"] }, [next], { follow: ["next"], signoffs });
        const { nodes } = look(given);
        for (const draft of drafts) {
          const { signoff, answer } = draft;
          const isBegun = nodes[0]!.status !== "not_started";
          // The server refuses a verdict on work that nobody has begun.
          if (signoff && !(signoff === "none" ? given.signoff : isBegun)) continue;
          const answers = answer && {
            "A-1": {
              assumptionId: "A-1",
              nodeId: "core",
              statementHash: hashStatement(QUESTION),
              action: answer,
            },
          };
          const verdict =
            signoff && signoff !== "none"
              ? { nodeId: "core", action: signoff, updatedAt: nowSaved.updatedAt }
              : undefined;
          const { states: shown } = computeEffectiveReworkDetails(
            nodes as ReconciledNode[],
            answers ?? {},
            signoff ? { core: verdict } : {},
          );
          for (const { id, humanState } of look(save(given, draft)).nodes) {
            if (shown.get(id) === humanState) continue;
            const follower = signoffs.length > 0 ? "accepted" : "open";
            wrong.push(
              `${name}, what follows is ${follower}, ${JSON.stringify(draft)}: ` +
                `${id} is shown as ${shown.get(id)}, saved as ${humanState}`,
            );
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("what the owner asked for", () => {
  const rework = { action: "rework" as const };
  /** Sent back at `DAY`, and its file is still like that. */
  const sentBack = { signoff: rework, seen: "a", now: "a" };
  const redone = { ...sentBack, now: "b" };
  const checked = (files?: Record<string, string>) => ({
    signoff: { ...rework, updatedAt: dayTime(19), files },
    seen: "a",
    now: "a",
    exitCode: 0,
  });
  const noCheck = { node: { verifyCmd: undefined } };
  const fails = { state: "failed" as const };
  const reworded = {
    ...fails,
    proposal: { state: "passed", quote: "Use [ITEM]", ...ranOn(21) } as ExampleView["proposal"],
  };
  const rechosen = (files?: Record<string, string>) => ({
    signoff: {},
    now: "a",
    node: {
      verifyCmd: undefined,
      assumptions: [{ id: "A-1", statement: QUESTION, risk: "high" as const }],
    },
    decision: { action: "override" as const, decidedAt: dayTime(20, 12), files },
  });
  const other = (id: string, facts: Partial<BlueprintNode> = {}): BlueprintNode => ({
    ...newer,
    id,
    expectedFiles: ["lib/**"],
    ...facts,
  });

  it.each<[string, Given, string, BlueprintNode[]?]>([
    [
      "its file changed and an example passed since",
      { ...redone, examples: [{}] },
      "ready_for_review",
    ],
    [
      "nobody confirmed that example yet",
      { ...redone, examples: [{ isConfirmed: false }] },
      "ready_for_review",
    ],
    [
      "after the example passed, only code it is not about changed",
      { ...redone, examples: [{ isEarlier: true }] },
      "ready_for_review",
    ],
    [
      "the work is part of the base by now and has no check of its own",
      { ...redone, ...noCheck, isListed: false, examples: [{}] },
      "ready_for_review",
    ],
    ["the example only passed before that", { ...redone, examples: [ranOn(19)] }, "needs_rework"],
    [
      "an example only passed again on the very same code",
      { ...sentBack, examples: [{ writtenAt: DAY }] },
      "needs_rework",
    ],
    [
      "an example written since shows that the code was right all along",
      { ...sentBack, examples: [{ writtenAt: dayTime(20, 12) }] },
      "ready_for_review",
    ],
    ["its check only passed again on the very same code", checked({ [FILE]: "a" }), "needs_rework"],
    ["its check passed after its file changed", checked({ [FILE]: "before" }), "ready_for_review"],
    [
      "its check passed after `.env` changed",
      checked({ [FILE]: "a", ".env": "old" }),
      "ready_for_review",
    ],
    [
      "it is unknown what the code was like, and the check passed since",
      checked(),
      "ready_for_review",
    ],
    [
      "a file was changed that belongs to no milestone",
      { ...checked({ [FILE]: "a" }), later: ["shared/util.ts"] },
      "ready_for_review",
    ],
    [
      "a file was changed that belongs to accepted work",
      { ...checked({ [FILE]: "a" }), later: ["lib/a.ts"] },
      "ready_for_review",
      [other("done", delivered)],
    ],
    [
      "a file was changed that belongs to other open work",
      { ...checked({ [FILE]: "a" }), later: ["lib/a.ts", ".planlens/evidence.json"] },
      "needs_rework",
      [other("open")],
    ],
    [
      "the example has no result for the code as it is now",
      { ...redone, examples: [{ state: "changed" }] },
      "needs_rework",
    ],
    [
      "one example passed since, but another one fails",
      { ...redone, examples: [{}, { ...fails, isConfirmed: false }] },
      "needs_rework",
    ],
    [
      "an example passed since, but its own check fails",
      { ...checked({ [FILE]: "before" }), exitCode: 1, examples: [{}] },
      "needs_rework",
    ],
    [
      "an example passed since, but its own check failed last, before the code changed again",
      { ...checked({ [FILE]: "before" }), exitCode: 1, failedOn: "before", examples: [{}] },
      "needs_rework",
    ],
    [
      "its check passed since, but an example fails",
      { ...checked({ [FILE]: "before" }), examples: [fails] },
      "needs_rework",
    ],
    [
      "that example has a new wording with the owner's words, which passes",
      { ...checked({ [FILE]: "before" }), examples: [reworded] },
      "ready_for_review",
    ],
    [
      "that new wording is the only thing that passes",
      { ...redone, ...noCheck, examples: [reworded] },
      "ready_for_review",
    ],
    [
      "an example passed since, and a placeholder is left in the code",
      { ...redone, hasPlaceholder: true, examples: [{}] },
      "ready_for_review",
    ],
    [
      "the example is about another branch, or about something else",
      {
        ...redone,
        examples: [{ counts: false }, { about: { nodeId: "core", title: "Had the id before" } }],
      },
      "needs_rework",
    ],
    [
      "there is nothing that could show it, and nothing changed",
      { ...sentBack, ...noCheck },
      "needs_rework",
    ],
    [
      "there is nothing that could show it, but its file changed",
      { ...redone, ...noCheck },
      "ready_for_review",
    ],
    [
      "there is nothing of its own that could show it, but some test failed last",
      { ...redone, ...noCheck, exitCode: 1, failedOn: "before" },
      "needs_rework",
    ],
    [
      "there is nothing that could show it, and only something else changed",
      { ...sentBack, ...noCheck, later: ["shared/util.ts"] },
      "needs_rework",
    ],
    [
      "an answer was changed, and an example passed since on the very same code",
      { ...rechosen({ [FILE]: "a" }), examples: [{ writtenAt: DAY }] },
      "needs_rework",
    ],
    [
      "an answer was changed, and the example passed after its file changed",
      { ...rechosen({ [FILE]: "before" }), examples: [{ writtenAt: DAY }] },
      "ready_for_review",
    ],
    [
      "an answer was changed in an older version, and an example passed since",
      { ...rechosen(), examples: [{}] },
      "ready_for_review",
    ],
    [
      "an answer was changed, and an example only passed before",
      { ...rechosen(), examples: [ranOn(20)] },
      "needs_rework",
    ],
    [
      "an answer was rejected, and the check passed after its file changed",
      {
        ...rechosen({ [FILE]: "before" }),
        decision: { action: "reject", decidedAt: dayTime(20, 12), files: { [FILE]: "before" } },
        examples: [{}],
      },
      "ready_for_review",
    ],
    [
      "an answer was rejected in an older version",
      { ...rechosen(), decision: { action: "reject", decidedAt: dayTime(20, 12) }, examples: [{}] },
      "needs_rework",
    ],
    [
      "an answer was rejected before anybody had begun",
      { ...rechosen(), signoff: undefined, isListed: false, decision: { action: "reject" } },
      "needs_rework",
    ],
    [
      "an answer was rejected before anybody had begun, and only a file changed that others list too",
      {
        ...rechosen(),
        signoff: undefined,
        isListed: false,
        node: { ...rechosen().node, expectedFiles: ["src/**", "lib/a.ts"] },
        decision: { action: "reject", files: {} },
        later: ["lib/a.ts"],
      },
      "needs_rework",
      [other("done", delivered)],
    ],
  ])("%s", (_case, given, state, others) => {
    expect(judge(given, others).nodes[0]!.humanState).toBe(state);
  });

  it("is not done by work on other milestones that the owner wants changed as well", () => {
    const given = { ...checked({ [FILE]: "a" }), later: ["lib/a.ts"] };
    const question = { id: "A-2", statement: QUESTION, risk: "high" as const };
    const stateWith = (facts: Partial<BlueprintNode>, signoffs: NodeSignoff[]) =>
      judge(given, [other("next", facts)], { signoffs }).nodes[0]!.humanState;
    const signed = { nodeId: "next", updatedAt: DAY };
    expect(stateWith({}, [{ ...signed, action: "accepted" }])).toBe("ready_for_review");
    expect(stateWith(delivered, [{ ...signed, action: "rework" }])).toBe("needs_rework");
    const { nodes } = judge(
      { ...given, openAnswers: [{ nodeId: "next", assumptionId: "A-2", isGone: false }] },
      [other("next", { assumptions: [question] })],
      { signoffs: [{ ...signed, action: "accepted" }] },
    );
    expect(nodes[0]!.humanState).toBe("needs_rework");
  });

  it("is marked when nothing can show that it was done", () => {
    const marked = (given: Given) => judge(given).nodes[0]!.isUnproven === true;
    expect(marked({ ...redone, ...noCheck })).toBe(true);
    expect(marked({ ...sentBack, ...noCheck })).toBe(false);
    expect(marked({ ...redone, ...noCheck, examples: [{}] })).toBe(false);
    expect(marked(checked({ [FILE]: "before" }))).toBe(false);
  });

  it("is still open because of what fails", () => {
    const [node] = judge({ ...checked({ [FILE]: "before" }), examples: [fails] }).nodes;
    expect(node!.openBecause).toEqual({ failing: ["EX-001"] });
    expect(judge(sentBack).nodes[0]!.openBecause).toBeUndefined();
  });
});

describe("an example of a milestone", () => {
  const twoFolders = { node: { verifyCmd: undefined, expectedFiles: ["src/**", "docs/**"] } };
  const fails = { state: "failed" as const };
  const reworded = {
    ...fails,
    proposal: { state: "passed", quote: "Use [ITEM]", ...ranOn(21) } as ExampleView["proposal"],
  };
  const passing = { seen: "a", now: "a", exitCode: 0 };

  it.each<[string, Given, string, string, object?]>([
    [
      "fails while the work is open",
      { ...passing, examples: [{}, fails] },
      "in_progress",
      "failed",
      { failing: ["EX-002"] },
    ],
    [
      "fails, but its new wording, with the owner's words, passes",
      { ...passing, examples: [reworded] },
      "checked",
      "self",
    ],
    [
      "fails when only a question that is gone asks for another look",
      { ...passing, signoff: {}, openAnswers: [{}], examples: [fails] },
      "in_progress",
      "failed",
      { failing: ["EX-001"] },
    ],
    [
      "passes, although one of the files the plan expects has not changed",
      { ...twoFolders, now: "a", examples: [{ isConfirmed: false }] },
      "checked",
      "self",
    ],
    [
      "is missing as well as one of the files the plan expects",
      { ...twoFolders, now: "a" },
      "in_progress",
      "none",
      { files: ["docs/**"] },
    ],
    [
      "failed before the code changed again",
      { now: "a", examples: [{ state: "changed", lastFailed: true }] },
      "in_progress",
      "changed",
      { failing: ["EX-001"] },
    ],
    [
      "fails, but nobody confirmed it",
      { now: "a", examples: [{ ...fails, isConfirmed: false }] },
      "in_progress",
      "not-run",
      { failing: ["EX-001"] },
    ],
    [
      "fails before anybody began",
      { now: "a", isListed: false, examples: [fails] },
      "waiting",
      "failed",
    ],
    [
      "fails after the owner accepted the work",
      { ...passing, signoff: {}, examples: [fails] },
      "human_accepted",
      "failed",
    ],
  ])("%s", (_case, given, state, level, openBecause) => {
    const [node] = judge(given).nodes;
    const { humanState, checks } = node!;
    expect([humanState, checks.level, node!.openBecause]).toEqual([state, level, openBecause]);
  });
});

describe("the health report on accepted work", () => {
  const report = (given: Given, mayRunByItself = true) => {
    const snapshot = judge({ signoff: {}, ...given });
    // As for a command that never ran on this computer.
    if (!mayRunByItself) delete snapshot.nodes[0]!.needsAutoReverify;
    const { acceptedContracts, health } = buildProjectContextSnapshot({
      cwd: undefined,
      snapshot,
      config: defaultProjectContextConfig(),
    });
    return [acceptedContracts[0]!.fresh, health.issues.some(({ nodeIds }) => nodeIds.length > 0)];
  };

  it("complains about failures and what nobody will check, not about what runs by itself", () => {
    expect(report({ exitCode: 0, seen: "a", now: "a" })).toEqual([true, false]);
    expect(report({ exitCode: 0, seen: "a", now: "b" })).toEqual([false, false]);
    expect(report({ exitCode: 0, seen: "a", now: "b" }, false)).toEqual([false, true]);
    expect(report({ exitCode: 1, seen: "a", now: "a" })).toEqual([false, true]);
    expect(report({ now: "a" })).toEqual([false, false]);
  });
});
