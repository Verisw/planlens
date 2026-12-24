import { rmSync, utimesSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import { formatReviewFeedback } from "../src/engine/feedback.js";
import { appendJournalEvents, type JournalEventInput, readJournal } from "../src/engine/journal.js";
import { maintainProjectMemory } from "../src/engine/projectMemory.js";
import { markSeen } from "../src/engine/ruleStore.js";
import { hashStatement } from "../src/engine/schema.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { createProject, type TestProject } from "./support/project.js";

const QUESTION = "Which database?";
const REWORDED = "Which storage engine?";
const NOTE = "The total is wrong";

const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}T08:00:00.000Z`;
const node = (id: string, extra: object = {}) => ({
  id,
  title: `${id} title`,
  type: "backend",
  summary: "",
  expectedFiles: [`src/${id}/**`],
  ...extra,
});
const asks = (statement = QUESTION) => ({
  assumptions: [{ id: "A-1", statement, risk: "high", options: ["SQLite", "MySQL"] }],
});

let project: TestProject;

beforeEach(() => {
  project = createProject([node("core", asks()), node("print")]);
});

afterEach(() => project.remove());

const plan = (nodes: object[], extra: object = {}) =>
  project.write(".planlens/blueprint.json", {
    ...project.json(".planlens/blueprint.json"),
    nodes,
    ...extra,
  });

interface FileContent {
  accepted?: Record<string, number>;
  rework?: Record<string, number>;
  choice?: { action: string; selectedOption?: string; day: number; statement?: string };
}
const reviewFile = ({ accepted = {}, rework = {}, choice }: FileContent) =>
  project.write(".planlens/review.json", {
    blueprintVersion: "1",
    reviewedAt: day(20),
    overallStatus: "approved",
    decisions: choice
      ? [
          {
            assumptionId: "A-1",
            nodeId: "core",
            statementHash: hashStatement(choice.statement ?? QUESTION),
            action: choice.action,
            ...(choice.selectedOption ? { selectedOption: choice.selectedOption } : {}),
            decidedAt: day(choice.day),
          },
        ]
      : [],
    nodeSignoffs: [
      ...Object.entries(accepted).map(([nodeId, n]) => ({
        nodeId,
        action: "accepted",
        updatedAt: day(n),
      })),
      ...Object.entries(rework).map(([nodeId, n]) => ({
        nodeId,
        action: "rework",
        updatedAt: day(n),
      })),
    ],
  });

const record = (...events: JournalEventInput[]) => appendJournalEvents(project.dir, events);
const signed = (nodeId: string, action: "accepted" | "rework", n: number): JournalEventInput => ({
  kind: "signoff",
  source: "human",
  action,
  nodeId,
  title: `${nodeId} title`,
  at: day(n),
  ...(action === "rework" ? { note: NOTE } : {}),
});
const chose = (
  action: "approve" | "override" | "reject",
  n: number,
  extra: object = {},
): JournalEventInput => ({
  kind: "decision",
  source: "human",
  change: "made",
  assumptionId: "A-1",
  nodeId: "core",
  statement: QUESTION,
  statementHash: hashStatement(QUESTION),
  action,
  at: day(n),
  ...extra,
});
const batch = (id: string, nodeIds: string[], n: number) => ({
  id,
  label: id,
  deliveredAt: day(n),
  nodeIds,
});
const batchRecord = (id: string, nodeIds: string[], n: number): JournalEventInput => ({
  kind: "milestone",
  source: "system",
  iterationId: id,
  label: id,
  nodeIds,
  titles: Object.fromEntries(nodeIds.map((nodeId) => [nodeId, nodeId])),
  at: day(n),
});

const snapshot = (dir = project.dir) => loadWorkspaceSnapshot(dir);
const milestone = async (id: string, dir?: string) => {
  const found = (await snapshot(dir)).nodes.find((item) => item.id === id);
  if (!found) throw new Error(`no milestone ${id}`);
  return found;
};
const stateOf = async (id: string, dir?: string) => (await milestone(id, dir)).humanState;
/** Dated before every verdict here, so none of them counts as given before the last edit. */
const work = (id: string) => {
  const file = `src/${id}/index.ts`;
  project.write(file, `export const ${id} = 1;\n`);
  const written = new Date(day(1));
  utimesSync(path.join(project.dir, file), written, written);
};

describe("a milestone the owner sent back", () => {
  beforeEach(() => {
    plan([node("core"), node("print")]);
    work("core");
    record(signed("core", "rework", 5));
  });

  it.each([
    ["deleted", () => {}],
    ["emptied", () => reviewFile({})],
    ["changed to accepted", () => reviewFile({ accepted: { core: 5 } })],
    ["changed to accepted later", () => reviewFile({ accepted: { core: 9 } })],
  ])("stays sent back when the review file is %s", async (_case, tamper) => {
    tamper();
    const core = await milestone("core");
    expect(core.humanState).toBe("needs_rework");
    expect(core.humanSignoff).toMatchObject({ action: "rework", note: NOTE, updatedAt: day(5) });
  });

  it("keeps the time and the words of the owner's verdict", async () => {
    project.write(".planlens/review.json", {
      blueprintVersion: "1",
      reviewedAt: day(20),
      overallStatus: "changes_requested",
      decisions: [],
      nodeSignoffs: [{ nodeId: "core", action: "rework", note: "Looks fine", updatedAt: day(2) }],
    });
    expect((await milestone("core")).humanSignoff).toMatchObject({ note: NOTE, updatedAt: day(5) });
  });

  it("is settled by a later acceptance", async () => {
    record(signed("core", "accepted", 6));
    reviewFile({ accepted: { core: 6 } });
    expect(await stateOf("core")).toBe("human_accepted");
  });

  it("is settled when the owner takes the verdict back", async () => {
    const [sentBack] = readJournal(project.dir).events;
    record({ kind: "retract", source: "human", targetId: sentBack.id, at: day(6) });
    expect(await stateOf("core")).not.toBe("needs_rework");
  });

  it("is only this worktree's business", async () => {
    const copy = path.join(project.dir, "..", `${path.basename(project.dir)}-copy`);
    project.git("worktree", "add", copy);
    try {
      project.git("-C", copy, "config", "user.name", "Copy");
      const files = project.json(".planlens/blueprint.json");
      const { mkdirSync, writeFileSync } = await import("node:fs");
      mkdirSync(path.join(copy, ".planlens"), { recursive: true });
      writeFileSync(path.join(copy, ".planlens", "blueprint.json"), JSON.stringify(files));
      expect(await stateOf("core", copy)).not.toBe("needs_rework");

      // The next worktree with the same folder name does not inherit the old one's verdicts.
      appendJournalEvents(copy, [signed("print", "rework", 5)]);
      expect(await stateOf("print", copy)).not.toBe("needs_rework");
      const born = path.join(project.dir, ".git", "worktrees", path.basename(copy), "commondir");
      utimesSync(born, new Date(day(1)), new Date(day(1)));
      expect((await milestone("print", copy)).humanSignoff?.action).toBe("rework");
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});

describe("taking back something that is no verdict", () => {
  it("does not reopen a milestone whose answer holds no time", async () => {
    plan([node("core", asks())]);
    work("core");
    // Older versions stored no time with an answer, so the time of the whole review counts.
    project.write(".planlens/review.json", {
      blueprintVersion: "1",
      reviewedAt: day(4),
      overallStatus: "changes_requested",
      decisions: [
        {
          assumptionId: "A-1",
          nodeId: "core",
          statementHash: hashStatement(QUESTION),
          action: "override",
          selectedOption: "MySQL",
        },
      ],
    });
    project.write(".planlens/evidence.json", {
      runs: [
        {
          id: "run-1",
          nodeId: "core",
          cmd: "npm test",
          exitCode: 0,
          durationMs: 1,
          finishedAt: day(5),
          outputTail: "",
        },
      ],
    });
    expect(await stateOf("core")).toBe("checked");
    const deadEnd = {
      kind: "attempt",
      result: "failed",
      text: "Tried a cache",
      files: [],
    } as const;
    const [tried] = record({ ...deadEnd, source: "agent", at: day(5) });
    record({ kind: "retract", source: "human", targetId: tried!.id, at: day(6) });
    expect(await stateOf("core")).toBe("checked");
  });
});

describe("an acceptance", () => {
  beforeEach(() => {
    plan([node("core", asks()), node("print")]);
    work("core");
    work("print");
  });

  it("counts from before the history knew about sign-offs", async () => {
    reviewFile({ accepted: { print: 3 } });
    expect(await stateOf("print")).toBe("human_accepted");
    record(signed("core", "accepted", 4));
    expect(await stateOf("print")).toBe("human_accepted");
  });

  it("does not count when nothing had been built by then", async () => {
    // Older versions took it, and stored an empty list with it.
    plan([node("core"), node("print")]);
    const early = (nodeId: string) => {
      record(signed(nodeId, "accepted", 4));
      return { nodeId, action: "accepted", updatedAt: day(4), files: {} };
    };
    const run = { nodeId: "print", cmd: "npm test", exitCode: 0, durationMs: 1, outputTail: "" };
    project.write(".planlens/evidence.json", { runs: [{ ...run, id: "r", finishedAt: day(3) }] });
    project.write(".planlens/review.json", {
      blueprintVersion: "1",
      reviewedAt: day(4),
      overallStatus: "approved",
      decisions: [],
      nodeSignoffs: [early("core"), early("print")],
    });
    expect(await stateOf("core")).toBe("in_progress");
    expect(await stateOf("print")).toBe("human_accepted");
  });

  it("holds after the work became part of the base, also from before files were stored", async () => {
    record(signed("print", "accepted", 4));
    reviewFile({ accepted: { print: 4 } });
    project.git("add", "-A");
    project.git("commit", "-qm", "work", "--no-verify");
    plan([node("core"), node("print")], { baseRef: project.git("rev-parse", "HEAD").trim() });
    expect(await stateOf("print")).toBe("human_accepted");
    expect(await stateOf("core")).toBe("waiting");

    // Another plan can give the id to something else, which nobody has built yet.
    plan([node("core"), node("print", { title: "Wall poster" })]);
    expect(await stateOf("print")).toBe("waiting");
  });

  it("does not count when the owner never gave it", async () => {
    record(signed("core", "accepted", 4));
    reviewFile({ accepted: { print: 6 } });
    expect(await stateOf("print")).toBe("in_progress");
  });

  it("is never newer than its record", async () => {
    record(
      chose("approve", 1),
      signed("core", "accepted", 4),
      chose("override", 6, { change: "changed", selectedOption: "MySQL" }),
    );
    reviewFile({
      accepted: { core: 9 },
      choice: { action: "override", selectedOption: "MySQL", day: 6 },
    });
    expect(await stateOf("core")).toBe("needs_rework");
  });
});

describe("an answer the owner gave", () => {
  beforeEach(() => work("core"));

  it.each([
    ["removed", () => reviewFile({})],
    ["turned into an approval", () => reviewFile({ choice: { action: "approve", day: 9 } })],
    ["lost with the file", () => {}],
  ])("still counts as a rejection when it is %s", async (_case, tamper) => {
    record(chose("reject", 5, { note: "No database at all" }));
    tamper();
    const core = await milestone("core");
    expect(core.humanState).toBe("needs_rework");
    expect(core.reworkDetails?.[0]).toMatchObject({ kind: "reject", note: "No database at all" });
  });

  it("still counts when the file names another option", async () => {
    record(chose("override", 5, { selectedOption: "MySQL" }));
    reviewFile({ choice: { action: "override", selectedOption: "SQLite", day: 5 } });
    expect((await milestone("core")).assumptionStates[0].decision?.selectedOption).toBe("MySQL");
  });

  it("is asked again when the history does not know it", async () => {
    reviewFile({ choice: { action: "approve", day: 5 } });
    expect(await stateOf("core")).not.toBe("needs_decision");
    record(chose("approve", 4, { assumptionId: "A-9" }));
    expect(await stateOf("core")).toBe("needs_decision");
    await maintainProjectMemory(project.dir, await snapshot());
    expect(await stateOf("core")).toBe("needs_decision");
  });

  it("sends the milestone back to the owner when a rejected question disappears", async () => {
    record(chose("reject", 5, { note: "No database at all" }));
    plan([node("core"), node("print")]);
    const core = await milestone("core");
    expect(core.humanState).toBe("ready_for_review");
    expect(core.previousReworkNote).toBe("No database at all");
    expect((await snapshot()).overallStatus).not.toBe("approved");

    record(signed("core", "accepted", 7));
    reviewFile({ accepted: { core: 7 } });
    expect(await stateOf("core")).toBe("human_accepted");
  });

  it("is settled by the owner's answer to the reworded question", async () => {
    record(
      chose("reject", 5),
      chose("approve", 6, { statement: REWORDED, statementHash: hashStatement(REWORDED) }),
    );
    plan([node("core", asks(REWORDED)), node("print")]);
    reviewFile({ choice: { action: "approve", day: 6, statement: REWORDED } });
    expect(await stateOf("core")).toBe("in_progress");
  });
});

describe("an answer changed after the work was done", () => {
  const passed = (n: number) =>
    project.write(".planlens/evidence.json", {
      runs: [
        {
          id: `run-${n}`,
          nodeId: "core",
          cmd: "npm test",
          exitCode: 0,
          durationMs: 1,
          finishedAt: day(n),
          outputTail: "",
        },
      ],
    });
  const change = (accepted: Record<string, number> = {}) =>
    reviewFile({ accepted, choice: { action: "override", selectedOption: "MySQL", day: 5 } });

  beforeEach(() => {
    plan([node("core", { ...asks(), verifyCmd: "npm test" })]);
    work("core");
  });

  it("needs the owner again once the check passes, if they had accepted the old version", async () => {
    passed(3);
    change({ core: 4 });
    expect(await stateOf("core")).toBe("needs_rework");

    passed(6);
    const core = await milestone("core");
    expect(core.humanState).toBe("ready_for_review");
    expect(core.previousReworkNote).toBe("MySQL");
    expect((await snapshot()).overallStatus).toBe("pending_review");

    change({ core: 7 });
    expect(await stateOf("core")).toBe("human_accepted");
    expect((await snapshot()).overallStatus).toBe("approved");
  });

  it("is done with that when they never accepted it before, and can still be accepted", async () => {
    passed(6);
    change();
    const core = await milestone("core");
    expect(core.humanState).toBe("checked");
    expect(core.previousReworkNote).toBeUndefined();

    change({ core: 7 });
    expect(await stateOf("core")).toBe("human_accepted");
    expect((await snapshot()).overallStatus).toBe("approved");
  });

  it("is settled by one acceptance when there is no check to run", async () => {
    plan([node("core", asks())]);
    change({ core: 4 });
    expect(await stateOf("core")).toBe("needs_rework");

    change({ core: 7 });
    expect(await stateOf("core")).toBe("human_accepted");
    expect((await snapshot()).overallStatus).toBe("approved");
  });

  it("is not settled by an acceptance saved together with it", async () => {
    change({ core: 5 });
    expect(await stateOf("core")).toBe("needs_rework");
  });

  it("counts as changed again when the owner goes back to the suggested answer", async () => {
    record(
      chose("override", 2, { selectedOption: "MySQL" }),
      signed("core", "accepted", 3),
      chose("approve", 5, {
        change: "changed",
        previous: { action: "override", selectedOption: "MySQL" },
      }),
    );
    reviewFile({ accepted: { core: 3 }, choice: { action: "approve", day: 5 } });
    expect(await stateOf("core")).toBe("needs_rework");

    passed(6);
    expect(await stateOf("core")).toBe("ready_for_review");
  });
});

describe("a verdict on a milestone that left the plan", () => {
  beforeEach(() => {
    record(signed("core", "rework", 5), chose("reject", 6, { note: "No database at all" }));
    plan([node("print")]);
    work("print");
    record(signed("print", "accepted", 7));
    reviewFile({ accepted: { print: 7 } });
  });

  it("is listed, blocks delivery and reaches the AI", async () => {
    const state = await snapshot();
    expect(state.lostVerdicts).toMatchObject([
      { kind: "rework", nodeId: "core", title: "core title", note: NOTE, at: day(5) },
      { kind: "reject", nodeId: "core", title: QUESTION, note: "No database at all", at: day(6) },
    ]);
    expect(state.overallStatus).toBe("changes_requested");
    const delivery = await getDeliveryStatus(project.dir, state, "en");
    expect(delivery.readyToDeliver).toBe(false);
    expect(delivery.blockers.join("\n")).toContain("core title");
    expect(formatReviewFeedback(state, "en")).toContain(NOTE);
    expect(project.cli(["resume", "--lang", "en"]).stdout).toContain(NOTE);
  });

  it("goes away once the owner marks it handled", async () => {
    const lost = (await snapshot()).lostVerdicts ?? [];
    markSeen(
      project.dir,
      lost.map((item) => item.eventId),
    );
    const state = await snapshot();
    expect(state.lostVerdicts).toBeUndefined();
    expect((await getDeliveryStatus(project.dir, state, "en")).readyToDeliver).toBe(true);
    const entry = readJournal(project.dir).entries.find(
      (item) => item.event.id === lost[0].eventId,
    );
    expect(entry?.resolvedBy).toBeTruthy();
  });

  it("is not brought back by a new milestone with the same name", async () => {
    markSeen(project.dir, [(await snapshot()).lostVerdicts?.[0].eventId ?? ""]);
    plan([node("core"), node("print")]);
    reviewFile({ accepted: { print: 7 }, rework: { core: 5 } });
    expect((await milestone("core")).humanSignoff).toBeUndefined();
  });
});

describe("a delivered batch", () => {
  const delivered = { iterations: [batch("v1", ["core"], 8)] };

  it("covers only the milestones it was recorded with", async () => {
    record(batchRecord("v1", ["core"], 8));
    plan([node("core", { iterationId: "v1" }), node("print", { iterationId: "v1" })], {
      iterations: [batch("v1", ["core", "print"], 8)],
    });
    expect(await stateOf("core")).toBe("human_accepted");
    const print = await milestone("print");
    expect(print.iterationId).toBeUndefined();
    expect(print.humanState).not.toBe("human_accepted");
  });

  it("does not count when nobody accepted its milestones", async () => {
    plan([node("core", { iterationId: "v1" })], delivered);
    const state = await snapshot();
    expect(state.nodes[0].humanState).not.toBe("human_accepted");
    expect(state.blueprint.iterations ?? []).toEqual([]);
    await maintainProjectMemory(project.dir, state);
    expect(readJournal(project.dir).events.filter((e) => e.kind === "milestone")).toEqual([]);
  });

  it("counts while its milestones are accepted, before it is recorded", async () => {
    record(signed("core", "accepted", 7));
    reviewFile({ accepted: { core: 7 } });
    plan([node("core", { iterationId: "v1" })], delivered);
    expect(await stateOf("core")).toBe("human_accepted");
  });

  it("keeps milestones that have since left the plan in its list", async () => {
    record(batchRecord("v1", ["core", "gone"], 8));
    plan([node("core", { iterationId: "v1" })], { iterations: [batch("v1", ["core", "gone"], 8)] });
    expect((await snapshot()).blueprint.iterations?.[0].nodeIds).toEqual(["core", "gone"]);
  });

  it("reopens when the owner sends a delivered milestone back, even without new files", async () => {
    record(batchRecord("v1", ["core"], 8), signed("core", "rework", 9));
    plan([node("core", { iterationId: "v1" })], delivered);
    expect(await stateOf("core")).toBe("needs_rework");
  });
});

it("holds without git as well", async () => {
  rmSync(path.join(project.dir, ".git"), { recursive: true, force: true });
  record(signed("print", "rework", 5));
  reviewFile({ accepted: { print: 9 } });
  expect((await milestone("print")).humanSignoff?.action).toBe("rework");
});
