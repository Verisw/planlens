import { plain } from "./exampleCheck.js";
import type { ExampleView } from "./exampleViews.js";
import type { AttemptEvent, JournalEvent } from "./journal.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { isMadeFor, whatIsInTheWay } from "./milestoneChecks.js";
import { describeBrought } from "./ownerVerdicts.js";
import {
  isFinished,
  isFinishedButFailing,
  type ReconciledNode,
  type WorkbenchSnapshot,
} from "./reconciler.js";
import { listConflicts, listForgotten, listRecentChanges, type Rule } from "./rules.js";
import type { RequirementRequest } from "./runners.js";
import { listUndone } from "./tasks.js";

/** One thing that waits for the owner. The page, the overview and `planlens status` show the same. */
export type AttentionItem =
  /** Finished work that fails now. What fails for the same reason is one thing to repair. */
  | {
      kind: "failing";
      nodeId: string;
      title: string;
      culprits: string[];
      /** More milestones that fail for it. */
      others: Array<{ nodeId: string; title: string }>;
    }
  /** Any other confirmed example that does not do its job: see `ExampleView.advice`. */
  | {
      kind: "broken";
      exampleId: string;
      label: string;
      title: string;
      advice: ExampleView["advice"];
    }
  /** An AI was sent out and did not do it, and nothing newer says otherwise. */
  | {
      kind: "task";
      requestId: string;
      /** Missing for one about the project as a whole. */
      nodeId?: string;
      title: string;
      /** More milestones it went out for. */
      others: Array<{ nodeId: string; title: string }>;
      /** It was to write the plan. */
      isPlan?: true;
      runner: string;
      /** The last thing it printed. */
      reason: string;
    }
  | { kind: "decide"; nodeId: string; title: string; questions: number }
  | { kind: "conflict"; ruleId: string; label: string; title: string }
  | { kind: "lost"; eventId: string; title: string }
  | {
      kind: "review";
      nodeId: string;
      title: string;
      /** It was sent back and is done again. */
      isRecheck: boolean;
      /** What accepting it confirms as well. */
      examples: string[];
    }
  /** Another wording for what the owner confirmed, which only they can agree to. */
  | { kind: "example"; exampleId: string };

export interface Attention {
  /** What only the owner can settle, in the order it matters. */
  now: AttentionItem[];
  /**
   * Ids of what goes on without them: rules, requests nobody wrote down, dead ends nobody confirmed,
   * and examples that already guard the project without having been confirmed.
   */
  later: { ruleChanges: string[]; forgotten: string[]; deadEnds: string[]; examples: string[] };
}

export interface AttentionInput
  extends Pick<WorkbenchSnapshot, "nodes" | "examples" | "lostVerdicts" | "blueprint"> {
  rules: Rule[];
  /** What the owner has seen is among them. */
  events: JournalEvent[];
  /** Neither withdrawn nor settled. */
  deadEnds: AttemptEvent[];
  /** What was sent out to an AI from here. */
  requests?: RequirementRequest[];
}

/** Finished milestones that fail now, together where the same command or example fails. */
export function groupFailing(
  nodes: ReconciledNode[],
): Array<{ nodes: ReconciledNode[]; culprits: string[] }> {
  const groups: Array<{ nodes: ReconciledNode[]; culprits: string[] }> = [];
  for (const node of nodes.filter(isFinishedButFailing)) {
    const { culprits = [] } = node.checks;
    const group = groups.find((one) => one.culprits.some((name) => culprits.includes(name)));
    if (!group) {
      groups.push({ nodes: [node], culprits });
      continue;
    }
    group.nodes.push(node);
    group.culprits = [...new Set([...group.culprits, ...culprits])];
  }
  return groups;
}

/** Confirmed examples that need somebody and are not named with a milestone that fails. */
export function listOffGuard(nodes: ReconciledNode[], examples: ExampleView[]): ExampleView[] {
  const named = new Set(groupFailing(nodes).flatMap(({ culprits }) => culprits));
  return examples.filter(
    ({ isConfirmed, advice, label }) => isConfirmed && advice !== undefined && !named.has(label),
  );
}

const idOf = ({ exampleId }: ExampleView): string => exampleId;

const nameNode = ({ id, title }: ReconciledNode) => ({ nodeId: id, title });

const MAX_REASON = 200;

/** The last line with words in it. */
function lastLine(output = ""): string {
  const lines = plain(output).split(/[\r\n]+/);
  const line = lines.filter((text) => /\p{L}/u.test(text)).at(-1) ?? "";
  return Array.from(line.trim()).slice(0, MAX_REASON).join("");
}

const listTasks = (input: AttentionInput): AttentionItem[] =>
  listUndone(input).map(({ request, nodes: [first, ...others], isPlan }) => ({
    kind: "task",
    requestId: request.id,
    ...(first ? { nodeId: first.id } : {}),
    title: first?.title ?? request.title,
    others: others.map(nameNode),
    ...(isPlan ? { isPlan } : {}),
    runner: request.runnerLabel,
    reason: lastLine(request.outputTail),
  }));

function listReviews(nodes: ReconciledNode[], waiting: ExampleView[]): AttentionItem[] {
  return nodes
    .filter(({ humanState }) => humanState === "ready_for_review")
    .map((node) => ({
      kind: "review",
      nodeId: node.id,
      title: node.title,
      isRecheck: node.humanSignoff?.action === "rework" || node.previousReworkNote !== undefined,
      examples: waiting.filter((example) => isMadeFor(example, node)).map(idOf),
    }));
}

/** No example is named twice, so that every item is one thing to do. */
export function listAttention(input: AttentionInput): Attention {
  const { nodes, lostVerdicts = [], rules, events, deadEnds } = input;
  const examples = (input.examples ?? []).filter(({ counts }) => counts);

  const reworded = examples.filter(
    ({ isConfirmed, proposal, advice }) => isConfirmed && proposal && !advice,
  );
  const unconfirmed = examples.filter(({ isConfirmed }) => !isConfirmed);
  // An agent still settles what it wrote for work that is not done.
  const open = nodes.filter((node) => !isFinished(node));
  const onGuard = unconfirmed.filter((example) => !open.some((node) => isMadeFor(example, node)));

  const now: AttentionItem[] = [
    ...groupFailing(nodes).map(({ nodes: [first, ...others], culprits }) => ({
      kind: "failing" as const,
      nodeId: first!.id,
      title: first!.title,
      culprits,
      others: others.map(nameNode),
    })),
    ...listOffGuard(nodes, examples).map(({ exampleId, label, title, advice }) => ({
      kind: "broken" as const,
      exampleId,
      label,
      title,
      advice,
    })),
    ...listTasks(input),
    ...nodes
      .filter(({ humanState }) => humanState === "needs_decision")
      .map(({ id, title, assumptionStates }) => ({
        kind: "decide" as const,
        nodeId: id,
        title,
        questions: assumptionStates.filter(({ state }) => state === "pending").length,
      })),
    ...rules
      .filter((rule) => listConflicts(rule).length > 0)
      .map(({ ruleId, label, current: { title } }) => ({
        kind: "conflict" as const,
        ruleId,
        label,
        title,
      })),
    ...lostVerdicts.map(({ eventId, title }) => ({ kind: "lost" as const, eventId, title })),
    ...listReviews(nodes, unconfirmed),
    ...reworded.map(({ exampleId }) => ({ kind: "example" as const, exampleId })),
  ];
  const later = {
    ruleChanges: listRecentChanges(rules, events).map(({ ruleId }) => ruleId),
    forgotten: listForgotten(rules).map(({ ruleId }) => ruleId),
    deadEnds: deadEnds.filter(({ unconfirmed }) => unconfirmed).map(({ id }) => id),
    examples: onGuard.map(idOf),
  };
  return { now, later };
}

const TEXTS = {
  zh: {
    failing: "做好的东西现在没过",
    broken: {
      fix: "确认过的例子现在没过",
      "wording-waits": "用新写法还是旧写法",
      "sent-back": "例子写的可能是旧要求",
      "rule-changed": "确认过的例子现在没过，它关联的规矩改过",
      unconfirmed: "没确认过的例子现在没过",
      "cannot-run": "确认过的例子跑不起来",
      unchecked: "确认过的例子上次没过，之后没再跑",
    },
    task: "AI 没做成",
    decide: "等你拍板",
    conflict: "规矩有两版对不上",
    lost: "打回或驳回过，计划里却找不到了",
    review: "等你看",
    recheck: "已重做，等你复看",
    unproven: "改过了，没有检查能证明，等你看",
    example: "例子有新写法，用新的还是旧的",
    look: (steps: string) => `怎么看：${steps}`,
    questions: (n: number) => `${n} 个问题`,
    examples: (n: number) => `带 ${n} 条例子`,
    fails: (label: string) => `例子 ${label} 没过`,
    marks: (n: number, marker: string) => `代码里有 ${n} 处“${marker}”这类记号`,
    run: (command: string) => `运行 \`${command}\``,
    together: (name: string, n: number) => `${name} 等 ${n} 个`,
    colon: "：",
    comma: "，",
    and: "、",
  },
  en: {
    failing: "Finished, but fails now",
    broken: {
      fix: "Confirmed example fails now",
      "wording-waits": "Choose the old or the new wording",
      "sent-back": "This example may show the old requirement",
      "rule-changed": "Confirmed example fails now, and its rule has changed",
      unconfirmed: "Unconfirmed example fails now",
      "cannot-run": "Confirmed example cannot run",
      unchecked: "Confirmed example failed last and has not run since",
    },
    task: "The AI did not do it",
    decide: "Decide",
    conflict: "Two versions of a rule disagree",
    lost: "Sent back or rejected, but gone from the plan",
    review: "Look at",
    recheck: "Done again, look once more",
    unproven: "Changed, but no check can prove it, look at",
    example: "An example has a new wording, choose one",
    look: (steps: string) => `how to: ${steps}`,
    questions: (n: number) => `${n} question(s)`,
    examples: (n: number) => `with ${n} example(s)`,
    fails: (label: string) => `example ${label} fails`,
    marks: (n: number, marker: string) => `${n} mark(s) like “${marker}” left in the code`,
    run: (command: string) => `run \`${command}\``,
    together: (name: string, n: number) => `${name} and ${n - 1} more`,
    colon: ": ",
    comma: ", ",
    and: ", ",
  },
};

/** One line of text for an item, with what is known about it in the same state. */
export function describeAttention(
  item: AttentionItem,
  { nodes, examples = [] }: Pick<WorkbenchSnapshot, "nodes" | "examples">,
  locale: "zh" | "en",
): string {
  const t = TEXTS[locale];
  const q = (text: string) => quoteMemoryText(text, 80);
  const milestone = ({ title, nodeId }: { title: string; nodeId: string }) =>
    `${q(title)} (${safeId(nodeId)})`;
  const together = (name: string, { others }: { others: unknown[] }) =>
    others.length > 0 ? t.together(name, others.length + 1) : name;
  const say = (what: string, whom: string, ...more: string[]) =>
    `${what}${t.colon}${[whom, ...more].join(t.comma)}`;
  switch (item.kind) {
    case "failing":
      return say(t.failing, together(milestone(item), item), item.culprits.map(q).join(t.and));
    case "broken": {
      const { advice = "fix", label, title } = item;
      const isIdle = advice === "cannot-run" || advice === "unchecked";
      const command = isIdle ? [t.run(`planlens verify ${safeId(label)}`)] : [];
      const example = examples.find(({ exampleId }) => exampleId === item.exampleId);
      const why = example && whatIsInTheWay(example);
      return say(
        t.broken[advice],
        `${safeId(label)} ${q(title)}`,
        ...(why ? [why] : []),
        ...command,
      );
    }
    case "task": {
      const { nodeId, title, runner, reason } = item;
      const name = nodeId ? milestone({ title, nodeId }) : q(title);
      const why = [q(runner), ...(reason ? [quoteMemoryText(reason, MAX_REASON)] : [])];
      return say(t.task, together(name, item), why.join(t.colon));
    }
    case "decide":
      return say(t.decide, milestone(item), t.questions(item.questions));
    case "conflict":
      return say(t.conflict, `${safeId(item.label)} ${q(item.title)}`);
    case "lost":
      return say(t.lost, q(item.title));
    case "review": {
      const node = nodes.find(({ id }) => id === item.nodeId);
      const brought = examples.filter(({ exampleId }) => item.examples.includes(exampleId));
      const wrong = brought.find(({ state }) => state === "failed");
      const marks = node?.findings ?? [];
      return say(
        node?.isUnproven ? t.unproven : item.isRecheck ? t.recheck : t.review,
        milestone(item),
        ...(node?.broughtVerdict ? [describeBrought(node.broughtVerdict, locale === "zh")] : []),
        ...(node?.look ? [t.look(node.look.map(q).join(" → "))] : []),
        ...(wrong ? [t.fails(safeId(wrong.label))] : []),
        ...(brought.length > 0 ? [t.examples(brought.length)] : []),
        ...(marks[0] ? [t.marks(marks.length, marks[0].marker)] : []),
      );
    }
    case "example": {
      const { label = "", title = "" } =
        examples.find(({ exampleId }) => exampleId === item.exampleId) ?? {};
      return say(t.example, `${safeId(label)} ${q(title)}`);
    }
  }
}
