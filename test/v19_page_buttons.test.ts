import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { listNotStarted } from "../src/engine/reviewSave.js";
import { NodeInspector } from "../ui/src/components/NodeInspector.js";
import { RuleList } from "../ui/src/components/RuleParts.js";
import { MESSAGES } from "../ui/src/i18n.js";
import type { RuleDesk } from "../ui/src/ruleTable.js";
import { type DraftedNode, hasBegun } from "../ui/src/statusLines.js";
import type { CheckLine, ReconciledNode, RuleView } from "../ui/src/types.js";

const { zh: t } = MESSAGES;
const SIGNED = "2026-12-20T12:00:00.000Z";
const nothing = () => undefined;

const milestone = (level: CheckLine["level"], facts: Partial<ReconciledNode> = {}) =>
  ({
    id: "export",
    title: "Export",
    summary: "",
    expectedFiles: [],
    status: level === "not-started" ? "not_started" : "implemented_unverified",
    humanState: "waiting",
    checks: { level, passed: 0, total: 0 },
    downstreamNodeIds: [],
    matchedFiles: [],
    findings: [],
    latestEvidence: null,
    evidenceStale: false,
    unmatchedExpectedGlobs: [],
    assumptionStates: [],
    ...facts,
  }) as ReconciledNode;

/** What the buttons in the details of a milestone say. */
function buttonsOf(node: ReconciledNode, draft?: DraftedNode, isGitRepo = true): string[] {
  const html = renderToStaticMarkup(
    createElement(NodeInspector, {
      node,
      draft,
      hasBegun: hasBegun(node, { isGitRepo }),
      priorReviewDecisions: [],
      draftDecisions: {},
      onUpdateDecision: nothing,
      onUpdateSignoff: nothing,
      onHoverImpactNodeIds: nothing,
      allNodeTitlesById: {},
      onSelectNode: nothing,
      mode: { demo: false, readonly: false },
      onRequestVerify: nothing,
      verifyingNodeId: null,
      verifyError: null,
      generalNotes: "",
      onChangeGeneralNotes: nothing,
      copyLabel: "",
      onChooseVerdict: nothing,
      dispatchExtra: "",
      onChangeDispatchExtra: nothing,
      onSaveNodeDrafts: async () => true,
      examples: [],
      onTickExample: nothing,
      onExamplesChanged: nothing,
      onToast: nothing,
      locale: "zh",
      isDemo: false,
    }),
  );
  return [...html.matchAll(/<button.*?<\/button>/g)].map(([tag]) => tag.replace(/<[^>]*>/g, ""));
}

describe("the buttons of a milestone", () => {
  const verdicts = [t.signoffAcceptedBtn, t.signoffReworkBtn];
  const undoing = [t.signoffClearBtn, t.signoffTakeBackYes, t.signoffTakeBackNo];
  const shown = (...args: Parameters<typeof buttonsOf>) =>
    buttonsOf(...args).filter((label) => [...verdicts, ...undoing].includes(label));
  const accepted = { nodeId: "export", action: "accepted" as const, updatedAt: SIGNED };
  const drafted = (node: ReconciledNode, verdict: typeof accepted | null): DraftedNode => ({
    ...node,
    humanSignoff: verdict ?? undefined,
    unsaved: { answers: [], verdict },
  });

  it("let nobody judge what has not begun, as the server would refuse it", () => {
    const untouched = milestone("not-started");
    // Its example waits for a value, or has never run here, and has shown nothing yet.
    const silent = (["cannot-run", "not-run"] as const).map((state) => ({
      node: milestone(state, { status: "not_started" }),
      examples: [{ state, about: { nodeId: "export", title: "Export" } }],
    }));
    for (const { node, examples } of [{ node: untouched, examples: [] }, ...silent]) {
      const refused = listNotStarted({ decisions: [], nodeSignoffs: [accepted] }, {
        nodes: [node],
        examples,
        git: { isGitRepo: true },
      } as unknown as Parameters<typeof listNotStarted>[1]);
      expect([refused, shown(node)]).toEqual([["Export"], []]);
    }
    expect(shown(milestone("none"))).toEqual(verdicts);
    // Nobody can tell there, and then nothing could ever be accepted.
    expect(shown(untouched, undefined, false)).toEqual(verdicts);
    // It was there when the owner accepted it. The way back must not be gone with it.
    expect(shown(untouched, drafted(untouched, accepted))).toEqual([t.signoffClearBtn]);
  });

  it("drop what is not saved, or else say that they take back what is", () => {
    const judged = milestone("self", { humanState: "human_accepted", humanSignoff: accepted });
    expect(shown(judged)).toEqual([...verdicts, t.signoffTakeBackYes]);
    expect(shown(judged, drafted(judged, null))).toEqual([...verdicts, t.signoffClearBtn]);
    const rework = { ...accepted, action: "rework" as const };
    const sentBack = milestone("self", { humanState: "needs_rework", humanSignoff: rework });
    expect(shown(sentBack)).toEqual([...verdicts, t.signoffTakeBackNo]);
  });

  it("do not offer to take back what would stay accepted, or could never be accepted again", () => {
    const done = { humanState: "human_accepted" as const, humanSignoff: accepted };
    expect(shown(milestone("self", { ...done, iterationId: "iter-1" }))).toEqual(verdicts);
    // Part of the starting point by now: without the verdict nobody would see that there was work.
    expect(shown(milestone("none", { ...done, workState: "waiting" }))).toEqual(verdicts);
  });
});

describe("a rule that came with the repository", () => {
  it("does not look like one that the owner made", () => {
    const rule = (label: string, facts: Partial<RuleView> = {}) =>
      ({
        ruleId: label,
        label,
        base: label,
        current: { id: label, status: "active", text: label, title: label, paths: [] },
        isInForce: true,
        isUnsorted: false,
        conflicts: [],
        ...facts,
      }) as unknown as RuleView;
    const rules = [rule("REQ-001"), rule("REQ-002", { cameWithRepository: true })];
    for (const { rulesFromRepository: note } of [MESSAGES.zh, MESSAGES.en]) {
      const html = renderToStaticMarkup(
        createElement(RuleList, {
          rules,
          desk: { draft: null } as unknown as RuleDesk,
          canWrite: true,
          examples: [],
          violations: [],
          t: note === t.rulesFromRepository ? t : MESSAGES.en,
        }),
      );
      expect(html.split("</li>").map((row) => row.includes(note))).toEqual([false, true, false]);
    }
  });
});
