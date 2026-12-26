import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createDemoWork } from "../src/engine/demoData.js";
import { reconcileState } from "../src/engine/reconciler.js";
import { hashStatement } from "../src/engine/schema.js";
import { BlueprintGraph } from "../ui/src/components/BlueprintGraph.js";
import { HomeView, type HomeViewProps } from "../ui/src/components/HomeView.js";
import { NodeInspector } from "../ui/src/components/NodeInspector.js";
import type { AttentionItem, ReconciledNode, WorkbenchSnapshot } from "../ui/src/types.js";

const nothing = () => undefined;
const done = async () => undefined;
const git = { isGitRepo: true, branch: "main", headSha: "a", baseRef: "a", files: [] };
const mode = { demo: false, readonly: false };

const milestone = (id: string, facts: Partial<ReconciledNode> = {}) =>
  ({
    ...{ id, title: id, summary: "", expectedFiles: [], status: "verified" },
    ...{ humanState: "human_accepted", checks: { level: "self", passed: 0, total: 0 } },
    ...{ downstreamNodeIds: [], matchedFiles: [], findings: [], latestEvidence: null },
    ...{ evidenceStale: false, unmatchedExpectedGlobs: [], assumptionStates: [] },
    ...facts,
  }) as ReconciledNode;

const textOf = (html: string): string => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the home page", () => {
  const show = (
    nodes: ReconciledNode[],
    facts: {
      now?: AttentionItem[];
      live?: object;
      cards?: object;
    } & Partial<WorkbenchSnapshot> = {},
    props: Partial<HomeViewProps> = {},
  ): string => {
    const { now = [], ...state } = facts;
    const attention = { now, later: { ruleChanges: [], forgotten: [], deadEnds: [] } };
    const snapshot = { nodes, attention, git, mode, ...state } as unknown as WorkbenchSnapshot;
    return renderToStaticMarkup(
      createElement(HomeView, {
        ...{ snapshot, nodes, examples: [], drafted: new Map(), answers: {}, exampleChoices: {} },
        ...{ apiBase: "", locale: "zh", opened: null, inspector: null, verifyingNodeId: null },
        ...{ progress: null, onOpen: nothing, onClose: nothing, onOpenNode: nothing },
        ...{ onJudge: nothing, onDecide: done, onRequestVerify: nothing, onPutAway: done },
        ...{ onSendAgain: nothing, onRerun: nothing, onRebase: done, onOpenContext: nothing },
        ...{ onOpenDelivery: nothing, onPlanRequested: nothing, onChanged: nothing },
        ...{ onToast: nothing, ...props },
      }),
    );
  };
  const headline = (html: string) => textOf(/<h1.*?<\/h1>/.exec(html)![0]).trim();

  it("does not say that all is well now, while it can only show how it was", () => {
    expect(headline(show([milestone("pay")]))).toBe("一切正常");
    const old = show([milestone("pay")], {}, { staleSince: Date.now() - 60_000 });
    expect(headline(old)).toBe("1 分钟前：一切正常");
  });

  it("offers a map once: not while an AI draws one, and again where it did not", () => {
    // Something to see, but no plan.
    const nobody = { rules: [], deadEnds: [], examples: [] };
    const checks = { level: "none", passed: 0, total: 0 };
    const web = { id: "web", name: "web", paths: ["web/**"], attached: nobody, changedFiles: [] };
    const cards = { milestones: {}, project: { ...nobody, checks }, areas: [{ ...web, checks }] };
    const offers = (facts: { now?: AttentionItem[]; live?: object }) =>
      [...show([], { cards, ...facts }).matchAll(/<button.*?<\/button>/g)]
        .map(([tag]) => `${textOf(tag).trim()}${tag.includes("disabled=") ? " (off)" : ""}`)
        .filter((text) => /画|重新派|知道了/.test(text));
    expect(offers({})).toEqual(["让 AI 画出已有功能"]);
    const busy = "AI 正在读代码，画好会自己出现... (off)";
    expect(offers({ live: { isPlanning: true } })).toEqual([busy]);
    const undone: AttentionItem = {
      ...{ kind: "task", requestId: "r1", title: "让 AI 画出已有功能", isPlan: true, others: [] },
      ...{ runner: "Codex", reason: "Error: not logged in" },
    };
    expect(offers({ now: [undone] })).toEqual(["重新派一次", "知道了"]);
  });

  it("puts what an agent has sent out below that agent, each once", () => {
    const { otherWork, crews } = createDemoWork("zh");
    const own = { name: "main", asked: "把字改大", isHere: true, openFiles: 1, nodeIds: [] };
    const work = [...otherWork, { ...own, at: new Date().toISOString() }];
    const text = textOf(show([milestone("pay")], { otherWork: work, crews }));
    const [crew = "", mine = "", waiting = ""] = text
      .slice(text.indexOf("Claude Code 派的活"))
      .split(/(?= 正在做 1 )|(?= 已提交，等合进来 1 )/);
    expect(crew).toContain("Claude Code 派的活 3 1 件在做，1 件还没派出去，1 件做完");
    expect(crew).toContain("你说的：重复扣款和超时这两件，今晚做完");
    expect(crew).toMatch(
      /修同一笔订单会扣两次款.*给退款也补上编号 还没派出去.*超时后取消请求 做完了/,
    );
    expect(crew).toContain("做完了 · 4 秒没回应就取消，已提交，等合进来");
    expect(mine).toContain("你说的：把字改大");
    expect(mine).not.toContain("修同一笔订单会扣两次款");
    expect(waiting).toContain("超时后取消请求");
    // Nobody leads there, and an older service does not know of it.
    for (const none of [{ otherWork: work, crews: [] }, { otherWork: work }]) {
      const all = textOf(show([milestone("pay")], none));
      expect(all).not.toContain("派的活");
      expect(all).toContain("正在做 2");
      expect(all).toContain("修同一笔订单会扣两次款");
    }
  });
});

describe("a question the owner rejected", () => {
  it("is named by its text, as rejected, and not as if its suggested answer had been taken", () => {
    const statement = "夜里要不要变暗？";
    const asked = { id: "A-3", statement, options: ["要", "不要"], recommended: "要", risk: "low" };
    const node = { ...milestone("style"), assumptions: [asked] };
    const decision = { assumptionId: "A-3", nodeId: "style", action: "reject", note: "灯光会变" };
    const { nodes } = reconcileState({
      blueprint: { version: "1", title: "", nodes: [node], edges: [] },
      review: {
        ...{ blueprintVersion: "1", overallStatus: "changes_requested" },
        reviewedAt: "2026-12-20T00:00:00.000Z",
        decisions: [{ ...decision, statementHash: hashStatement(statement) }],
      },
      ...{ evidence: { runs: [] }, git, findings: [] },
    } as unknown as Parameters<typeof reconcileState>[0]);
    const html = renderToStaticMarkup(
      createElement(NodeInspector, {
        ...{ node: nodes[0] as unknown as ReconciledNode, hasBegun: true, mode, locale: "zh" },
        ...{ priorReviewDecisions: [], draftDecisions: {}, allNodeTitlesById: {}, examples: [] },
        ...{ onUpdateDecision: nothing, onUpdateSignoff: nothing, onHoverImpactNodeIds: nothing },
        ...{ onSelectNode: nothing, onRequestVerify: nothing, onChangeGeneralNotes: nothing },
        ...{ verifyingNodeId: null, verifyError: null, generalNotes: "", copyLabel: "" },
        ...{ onChooseVerdict: nothing, dispatchExtra: "", onChangeDispatchExtra: nothing },
        ...{ onSaveNodeDrafts: async () => true, onTickExample: nothing, isDemo: false },
        ...{ onExamplesChanged: nothing, onToast: nothing },
      }),
    );
    const text = textOf(html);
    expect(text).toContain("为什么要重做 你驳回了「夜里要不要变暗？」：灯光会变");
    expect(text).toMatch(/经过 \d\d:\d\d 驳回 夜里要不要变暗？ \(灯光会变\)/);
  });
});

describe("the graph", () => {
  it("counts work that waits for a decision as that, and is not red because work goes on", () => {
    const nodes = [
      milestone("login", { humanState: "needs_decision", latestEvidence: {} as never }),
      milestone("mail", { humanState: "in_progress" }),
    ];
    const html = renderToStaticMarkup(
      createElement(BlueprintGraph, {
        ...{ nodes, edges: [], selectedNodeId: null, onSelectNode: nothing, isDemo: false },
        ...{ highlightedImpactNodeIds: new Set<string>(), draftDecisions: {}, draftSignoffs: {} },
        locale: "zh",
      }),
    );
    expect(textOf(html)).toContain("等你拍板 1 → 进行中 1 → 等你看 0 → 做好了 0");
    expect(/<button[^>]*>\s*<span>进行中/.exec(html)![0]).not.toContain("danger");
  });
});
