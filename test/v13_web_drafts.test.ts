import { describe, expect, it } from "vitest";
import { describeDispatch, requestOutcome } from "../ui/src/dispatchOutcome.js";
import { listHomelessExamples, openDraft } from "../ui/src/exampleForm.js";
import { MESSAGES } from "../ui/src/i18n.js";
import { inTurn } from "../ui/src/oneAtATime.js";
import { explainConflict, listHomeless, rebaseAnswer } from "../ui/src/reviewConflicts.js";
import { followSelection } from "../ui/src/selection.js";
import {
  isNewVerdict,
  type ReconciledNode,
  type RequirementRequest,
  type ReviewDecision,
  type WorkbenchSnapshot,
} from "../ui/src/types.js";
import { chooseVerdict, findUnsaved } from "../ui/src/unsaved.js";

const accepted = { nodeId: "M1", action: "accepted" as const, updatedAt: "2026-01-01T00:00:00Z" };
const node = (humanState: ReconciledNode["humanState"]) =>
  ({ id: "M1", humanState, humanSignoff: accepted }) as ReconciledNode;
const request = (status: RequirementRequest["status"], outputTail?: string) =>
  ({ id: "r1", runnerLabel: "Claude", status, outputTail }) as RequirementRequest;

describe("web workbench: verdicts and dispatch notices", () => {
  it("counts accepting again once a changed answer reopened the milestone", () => {
    expect(isNewVerdict(accepted, node("needs_rework"))).toBe(true);
    expect(isNewVerdict(accepted, node("ready_for_review"))).toBe(true);
    expect(isNewVerdict(accepted, node("accepted"))).toBe(false);
  });

  it("keeps a note with the verdict it was written for", () => {
    const saved = { ...accepted, note: "Fine as it is", noteScope: "standing" as const };
    const judged = { ...node("human_accepted"), humanSignoff: saved, assumptionStates: [] };
    const unsaved = (verdict: typeof saved | null) =>
      findUnsaved(judged, { answers: {}, verdicts: { M1: verdict } });

    const sentBack = chooseVerdict(judged, "rework");
    expect(sentBack.verdict).toMatchObject({ action: "rework", nodeId: "M1" });
    expect(sentBack.verdict.note).toBeUndefined();

    // A slip of the finger costs nothing: the saved verdict is there again, and so is what was typed.
    const typed = { ...sentBack.verdict, note: "The total is wrong", noteScope: "once" as const };
    const back = chooseVerdict(judged, "accepted", typed);
    expect(back.verdict).toMatchObject({ note: "Fine as it is", noteScope: "standing" });
    expect(unsaved(back.verdict as typeof saved)).toBeUndefined();
    const again = chooseVerdict(judged, "rework", back.verdict, back.aside);
    expect(again.verdict).toMatchObject({ note: "The total is wrong", noteScope: "once" });
    expect(again.aside).toEqual({});

    // Taking back what is saved is a change of its own, and choosing it once more undoes that.
    expect(unsaved(null)).toEqual({ answers: [], verdict: null });
    const kept = chooseVerdict(judged, "accepted", null).verdict;
    expect(unsaved(kept as typeof saved)).toBeUndefined();
  });

  it("saves a second answer too when the first is still on its way, and also when that fails", async () => {
    const save = inTurn();
    const sent: string[] = [];
    let lose: (reason: Error) => void = () => undefined;
    const first = save(() => {
      sent.push("first");
      return new Promise((_, reject) => {
        lose = reject;
      });
    });
    const second = save(async () => {
      sent.push("second");
      return "saved";
    });
    await new Promise((resolve) => setTimeout(resolve));
    expect(sent).toEqual(["first"]);
    lose(new Error("offline"));
    await expect(first).rejects.toThrow("offline");
    expect(await second).toBe("saved");
    expect(sent).toEqual(["first", "second"]);
  });

  it("never reports success for work that was not started", () => {
    expect(requestOutcome(request("failed", "boom"), "cli", 0)).toMatchObject({
      status: "failed",
      reason: "boom",
    });
    expect(requestOutcome(request("queued"), "inbox", 0).status).toBe("inbox");
    expect(requestOutcome(request("dispatched"), "terminal", 0).status).toBe("inbox");
    expect(requestOutcome(request("dispatched"), "terminal", 1).status).toBe("waiting_terminal");
    expect(requestOutcome(request("running"), "cli", 0).status).toBe("sent");
    for (const locale of ["en", "zh"] as const) {
      const t = MESSAGES[locale];
      expect(describeDispatch(t, { status: "inbox" }).kind).toBe("info");
      expect(describeDispatch(t, { status: "blocked", reason: "AGENTS.md" }).text).toContain(
        "AGENTS.md",
      );
      expect(describeDispatch(t, { status: "failed", reason: "boom" }).kind).toBe("error");
    }
  });
});

describe("web workbench: answers to a question that changed while the owner was typing", () => {
  const asking = (statement: string, statementHash: string) =>
    ({
      nodes: [{ id: "M1", assumptionStates: [{ id: "A-1", statement, statementHash }] }],
    }) as unknown as WorkbenchSnapshot;
  const gone = { nodes: [] } as unknown as WorkbenchSnapshot;
  const shown = asking("Which database?", "old");
  const answer: ReviewDecision = {
    assumptionId: "A-1",
    nodeId: "M1",
    statementHash: "old",
    action: "override",
    selectedOption: "SQLite",
    note: "small team",
  };
  const other = { ...answer, assumptionId: "A-2" };

  it("moves the answer to the new wording and shows it, so that saving again works", () => {
    const latest = asking("Which database in production?", "new");
    const drafts = rebaseAnswer({ "A-1": answer, "A-2": other }, "A-1", latest);
    expect(drafts).toEqual({ "A-1": { ...answer, statementHash: "new" }, "A-2": other });
    const conflict = {
      kind: "decision",
      id: "A-1",
      title: "Which database in production?",
    } as const;
    for (const locale of ["en", "zh"] as const) {
      const t = MESSAGES[locale];
      const line = explainConflict(t, conflict, { shown, latest, answer });
      expect(line).toContain("Which database in production?");
      expect(line).toContain(t.conflictReworded);
    }
  });

  it("keeps the answer when the question is gone, and says that it was not saved", () => {
    const drafts = { "A-1": answer, "A-2": other };
    expect(rebaseAnswer(drafts, "A-1", gone)).toEqual(drafts);
    const conflict = { kind: "decision", id: "A-1" } as const;
    const line = explainConflict(MESSAGES.en, conflict, { shown, latest: gone, answer });
    expect(line).toBe(`A-1 Which database?${MESSAGES.en.conflictGone}`);
  });

  it("says the same about a milestone that is gone", () => {
    const conflict = { kind: "signoff", id: "M1" } as const;
    const line = explainConflict(MESSAGES.en, conflict, { shown, latest: gone });
    expect(line).toContain(MESSAGES.en.conflictGone);
  });

  it("lists what the owner wrote about things that are no longer in the plan", () => {
    const t = MESSAGES.en;
    const names = new Map([
      ["d:A-1", "Which database?"],
      ["s:M1", "Storage"],
    ]);
    const plain = { ...answer, assumptionId: "A-3", action: "approve" as const };
    const { selectedOption: _, note: __, ...approved } = plain;
    const rework = { nodeId: "M1", action: "rework" as const, note: "too slow", updatedAt: "" };
    const drafts = { answers: { "A-1": answer, "A-3": approved }, signoffs: { M1: rework } };
    expect(listHomeless(t, gone, drafts, names)).toEqual([
      { key: "d:A-1", name: "Which database?", text: "SQLite - small team" },
      { key: "s:M1", name: "Storage", text: `${t.signoffReworkBtn} - too slow` },
    ]);
    // Both are still there, so nothing is without a place.
    expect(listHomeless(t, shown, drafts, names)).toEqual([]);

    // What was meant for the AI, and what was written with the verdict that was not chosen.
    const more = {
      ...{ answers: {}, signoffs: {}, extras: { M1: " Keep it small " } },
      aside: { M1: { accepted: { note: "nice" }, rework: { note: "slow" } } },
    };
    expect(listHomeless(t, gone, more, names)).toEqual([
      { key: "x:M1", name: "Storage", text: "Keep it small" },
      { key: "a:M1", name: "Storage", text: "nice\nslow" },
    ]);
    expect(listHomeless(t, shown, more, names)).toEqual([]);
  });

  it("keeps a new example with its milestone, whatever files that lists, and longer than that", () => {
    const written = (card: { id: string; name: string }) => {
      const draft = openDraft(undefined, ["src/a.ts"], card);
      return { ...draft, now: { ...draft.now, title: "Best first", run: "npx top" } };
    };
    const kept = new Map([
      [":new:node:M1", written({ id: "node:M1", name: "Storage" })],
      [":new:area:web", written({ id: "area:web", name: "web" })],
    ]);
    const list = (...cards: string[]) => listHomelessExamples(kept, [], new Set(cards));
    expect(list("node:M1", "area:web")).toEqual([]);
    expect(list("area:web")).toEqual([
      { key: ":new:node:M1", name: "Storage", text: "Best first\nnpx top" },
    ]);
  });

  it("still shows the answer somebody else saved to the same question", () => {
    const latest = asking("Which database?", "old");
    latest.nodes[0]!.assumptionStates[0]!.decision = { ...answer, selectedOption: "Postgres" };
    const conflict = { kind: "decision", id: "A-1", title: "Which database?" } as const;
    const line = explainConflict(MESSAGES.en, conflict, { shown, latest, answer });
    expect(line).toContain("is now: Postgres - small team");
  });
});

describe("the milestone whose details are open", () => {
  const plan = (...ids: string[]) =>
    ids.map((id) => ({ id, title: `${id} title`, humanState: "waiting" })) as ReconciledNode[];
  const waiting = { ...plan("mail")[0]!, humanState: "ready_for_review" } as ReconciledNode;
  const before = plan("poster", "mail");
  const follow = (
    next: ReconciledNode[],
    known: { selected: string | null; wanted?: string; before?: ReconciledNode[] },
  ) => followSelection(next, { wanted: null, before, ...known });

  it("never turns into another one, which the owner would judge in its place", () => {
    expect(follow(plan("mail", "poster"), { selected: "poster" })).toEqual({ selected: "poster" });
    const renamed = plan("poster-2", "mail");
    const gone = { selected: null, gone: "poster" };
    expect(follow(renamed, { selected: "poster" })).toEqual(gone);
    // Nor with the next change after that.
    expect(follow(renamed, { selected: null, before: renamed })).toEqual({ selected: null });
    // It was asked for in the list of all projects, which is older than the plan.
    expect(follow(renamed, { selected: null, wanted: "poster", before: [] })).toEqual(gone);
  });

  it("is the one that was asked for, or at first what waits for the owner", () => {
    const next = [...plan("poster"), waiting];
    expect(follow(next, { selected: null, before: [] })).toEqual({ selected: "mail" });
    expect(follow(next, { selected: "old", wanted: "poster", before: [] })).toEqual({
      selected: "poster",
    });
    // A new request that is on its way does not move anything yet.
    expect(follow(next, { selected: "poster", wanted: "req-1" })).toEqual({ selected: "poster" });
  });
});
