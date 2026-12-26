import { countOpenFiles, nameWork } from "../../src/engine/workName.js";
import { describeAdvice, describeCheck } from "./examples";
import { type Locale, MESSAGES, type Messages } from "./i18n";
import {
  checksOf,
  describeChecks,
  describeLook,
  describeMarks,
  fill,
  isFinishedButFailing,
  joinNames,
  type StatusLine,
} from "./statusLines";
import {
  type AreaCard,
  type Attached,
  type Attention,
  type AttentionItem,
  type CardsView,
  type CheckLine,
  type ExampleCheck,
  type ExampleView,
  type GitSnapshot,
  type HumanNodeState,
  isFinished,
  isReworkSettled,
  type OtherWork,
  type ReconciledNode,
  type RuleView,
  type WorkbenchSnapshot,
} from "./types";

/** What the home page says, and in which order. Nothing here draws. */

export { describeAgo, fill, joinNames } from "./statusLines";

// --- What the server sends, and what stands in for it ---

export function attentionOf(snapshot: WorkbenchSnapshot): Attention {
  const { now, later } = snapshot.attention ?? deriveAttention(snapshot);
  return {
    // An older server also lists examples that go on without the owner, several in one item.
    now: now.filter((item) => item.kind !== "example" || item.exampleId !== undefined),
    later: { ...later, examples: later.examples ?? [] },
  };
}

/** A server that is older than this page only sends milestones. They tell most of it. */
function deriveAttention({ nodes, lostVerdicts = [] }: WorkbenchSnapshot): Attention {
  const inState = (state: HumanNodeState) => nodes.filter((node) => node.humanState === state);
  return {
    now: [
      ...nodes
        .filter((node) => isFinishedButFailing(node, node.humanState))
        .map(({ id, title, verifyCmd = "" }) => ({
          kind: "failing" as const,
          nodeId: id,
          title,
          culprits: [verifyCmd],
          others: [],
        })),
      ...inState("needs_decision").map(({ id, title, assumptionStates }) => ({
        kind: "decide" as const,
        nodeId: id,
        title,
        questions: assumptionStates.filter(({ state }) => state === "pending").length,
      })),
      ...lostVerdicts.map(({ eventId, title }) => ({ kind: "lost" as const, eventId, title })),
      ...inState("ready_for_review").map((node) => ({
        kind: "review" as const,
        nodeId: node.id,
        title: node.title,
        isRecheck: isReworkSettled(node) || node.previousReworkNote !== undefined,
        examples: [],
      })),
    ],
    later: { ruleChanges: [], forgotten: [], deadEnds: [], examples: [] },
  };
}

const NOTHING: Attached = { rules: [], deadEnds: [], examples: [] };

export const cardsOf = ({ cards }: WorkbenchSnapshot): CardsView =>
  cards ?? {
    milestones: {},
    areas: [],
    project: { ...NOTHING, checks: { level: "none", passed: 0, total: 0 } },
  };

/** Every card a new example can be written for, by the id its draft holds. */
export const listCardIds = (snapshot: WorkbenchSnapshot): Set<string> =>
  new Set([
    ...snapshot.nodes.map(({ id }) => `node:${id}`),
    ...cardsOf(snapshot).areas.map(({ id }) => `area:${id}`),
    "project",
  ]);

// --- The sentence at the top ---

export { describeStanding, isBrokenNow } from "../../src/engine/standing.js";
export { countCrew, nameCrew, nameWork } from "../../src/engine/workName.js";

// --- What the owner has to do ---

/** Finer than the kinds of the server: what is settled in the same way folds together. */
export type RowKind = Exclude<AttentionItem["kind"], "example"> | "wording";

export interface Row {
  kind: RowKind;
  items: AttentionItem[];
  isFolded: boolean;
}

const ROW_ORDER: RowKind[] = [
  "failing",
  "broken",
  "task",
  "wording",
  "decide",
  "conflict",
  "lost",
  "review",
];
const MAX_ROWS = 3;

function rowKindOf(item: AttentionItem): RowKind {
  if (item.kind === "example") return "wording";
  return item.kind === "broken" && item.advice === "wording-waits" ? "wording" : item.kind;
}

export const groupRows = (now: AttentionItem[]): Row[] =>
  ROW_ORDER.flatMap((kind) => {
    const items = now.filter((item) => rowKindOf(item) === kind);
    return items.length > 0 ? [{ kind, items, isFolded: items.length > MAX_ROWS }] : [];
  });

export interface ItemText {
  title: string;
  state: StatusLine;
  /** What is run, to be shown as code. */
  command?: string;
  detail?: string;
  /** What else it is about, below the row. */
  more?: string;
}

const partsOf = (t: Messages, check: ExampleCheck): string[] => {
  const { run, output = "", remark, code, has, hasNot, errorHas } = describeCheck(t, check);
  const named = (name: string, texts: string[]) => texts.map((text) => `${name} ${text}`);
  return [
    run,
    ...output.split("\n"),
    ...(remark ? [remark] : []),
    ...(code ? [code] : []),
    ...named(t.exHas, has),
    ...named(t.exHasNot, hasNot),
    ...named(t.exErrorHas, errorHas),
  ];
};

/** Where a confirmed example and the wording proposed for it differ first, and why it was changed. */
function describeWording(t: Messages, { title, check, proposal }: ExampleView): string {
  if (!proposal) return "";
  const before = partsOf(t, check);
  const after = partsOf(t, proposal.check);
  const at = before.findIndex((part, i) => part !== after[i]);
  const [from, to] = at < 0 ? [title, proposal.title] : [before[at], after[at]];
  const change = fill(t.homeFromTo, { from: from ?? "", to: to ?? "" });
  return proposal.quote ? `${change} ${t.exYouSaid}“${proposal.quote}”` : change;
}

export const isPendingWording = (example: ExampleView): boolean =>
  example.isConfirmed && example.proposal !== undefined;

/** A tab says nothing to somebody who does not write code, unless it is all that differs. */
function withoutTabs(text: string): string {
  const plain = text.replace(/\\t/g, " ");
  const [expected, actual] = plain.match(/"[^"]*"/g) ?? [];
  return expected !== undefined && expected === actual ? text : plain;
}

/** Why it did not pass; without any result, what was in the way of one. */
const why = ({ result, blocked }: ExampleView): string =>
  withoutTabs((result ?? blocked)?.explanation ?? "");

/** A confirmed example with another wording, which only the owner can agree to. */
const describeReworded = (t: Messages, example: ExampleView): ItemText => ({
  title: example.title,
  state: { text: t.homeNewWording, tone: "warn" },
  detail: describeWording(t, example),
});

/** How an example the owner agreed to stands when it does not do its job. */
export function describeOffGuard(t: Messages, advice: ExampleView["advice"]): StatusLine {
  const warn = (text: string): StatusLine => ({ text, tone: "warn" });
  switch (advice) {
    case "wording-waits":
      return warn(t.homeNewWording);
    case "sent-back":
      return warn(t.homeMaybeOld);
    case "cannot-run":
      return warn(t.checksCannotRun);
    case "unchecked":
      return warn(t.checksChangedFailed);
    case "rule-changed":
      return warn(t.homeFailsNow);
    default:
      return { text: t.homeFailsNow, tone: "danger" };
  }
}

/** Several that fail for the same reason are named after the first one. */
export const nameTogether = (t: Messages, name: string, others: number): string =>
  others > 0 ? fill(t.homeTogether, { name, n: others + 1, more: others }) : name;

/** One thing the owner has to do: what it is, how it stands, and what it is about in one line. */
export function describeItem(
  t: Messages,
  item: AttentionItem,
  project: Pick<WorkbenchSnapshot, "nodes" | "examples" | "lostVerdicts"> & {
    /** Once they are loaded. */
    rules?: RuleView[];
  },
): ItemText {
  const { nodes, examples = [], lostVerdicts = [], rules = [] } = project;
  const warn = (text: string): StatusLine => ({ text, tone: "warn" });
  const nodeOf = (id: string) => nodes.find((node) => node.id === id);
  const exampleOf = (id: string) => examples.find(({ exampleId }) => exampleId === id);
  switch (item.kind) {
    case "failing": {
      const { culprits, others = [] } = item;
      const example = examples.find(({ label }) => culprits.includes(label));
      const reason = example
        ? fill(t.homeDiffers, { title: example.title, why: why(example) })
        : fill(t.homeOwnCheck, { cmd: culprits[0] ?? "" });
      const more = culprits.length > 1 ? fill(t.homeMoreWrong, { n: culprits.length - 1 }) : "";
      const name = nodeOf(item.nodeId)?.title ?? item.title;
      const names = others.map(({ nodeId, title }) => nodeOf(nodeId)?.title ?? title);
      return {
        title: nameTogether(t, name, others.length),
        state: { text: t.homeFailsNow, tone: "danger" },
        detail: reason + more,
        ...(names.length > 0 ? { more: fill(t.homeOthers, { names: joinNames(t, names) }) } : {}),
      };
    }
    case "broken": {
      const example = exampleOf(item.exampleId);
      const title = example?.title ?? item.title;
      const { advice } = item;
      const state = describeOffGuard(t, advice);
      if (!example) return { title, state };
      if (isPendingWording(example)) return describeReworded(t, example);
      const hint =
        advice === "unchecked"
          ? t.homeNotByItself
          : advice === "sent-back" || advice === "rule-changed"
            ? describeAdvice(t, example)
            : "";
      return { title, state, detail: [why(example), hint].filter(Boolean).join(" ") };
    }
    case "task": {
      const { nodeId, others, isPlan, runner, reason } = item;
      const whole = isPlan ? t.planOfferBtn : t.homeTaskFeedback;
      const name = nodeId ? (nodeOf(nodeId)?.title ?? item.title) : whole;
      const names = others.map((other) => nodeOf(other.nodeId)?.title ?? other.title);
      return {
        title: nameTogether(t, name, names.length),
        state: warn(t.homeTask),
        detail: fill(t.homeDiffers, { title: runner, why: reason || t.noOutputCaptured }),
        ...(names.length > 0 ? { more: fill(t.homeOthers, { names: joinNames(t, names) }) } : {}),
      };
    }
    case "decide": {
      const node = nodeOf(item.nodeId);
      const title = node?.title ?? item.title;
      const [asked] = node?.assumptionStates.filter(({ state }) => state === "pending") ?? [];
      return asked && item.questions === 1
        ? { title: asked.statement, state: warn(t.ownerDecide), detail: title }
        : {
            title,
            state: warn(t.ownerDecide),
            detail: fill(t.homeQuestions, { n: item.questions }),
          };
    }
    case "conflict": {
      const [first, second] = rules.find(({ ruleId }) => ruleId === item.ruleId)?.conflicts ?? [];
      const detail =
        first && second ? fill(t.homeWhich, { a: first.text, b: second.text }) : item.label;
      return { title: item.title, state: warn(t.rulesConflictBadge), detail };
    }
    case "lost": {
      const lost = lostVerdicts.find(({ eventId }) => eventId === item.eventId);
      const text = lost?.kind === "reject" ? t.homeLostReject : t.homeLostRework;
      return { title: item.title, state: warn(text), ...(lost?.note ? { detail: lost.note } : {}) };
    }
    case "review": {
      const node = nodeOf(item.nodeId);
      const [wrong, ...others] = examples.filter(
        ({ exampleId, state }) => item.examples.includes(exampleId) && state === "failed",
      );
      const bad =
        wrong &&
        fill(t.homeExampleFails, { title: wrong.title, why: why(wrong) }) +
          (others.length > 0 ? fill(t.homeMoreWrong, { n: others.length }) : "");
      const note = item.isRecheck && (node?.humanSignoff?.note ?? node?.previousReworkNote);
      const line = note
        ? fill(t.homeYouAsked, { note })
        : !bad && node && describeChecks(t, checksOf(node)).text;
      return {
        title: node?.title ?? item.title,
        state: warn(node ? describeLook(t, node, item.isRecheck) : t.ownerLook),
        detail: [bad, line, node && describeMarks(t, node)].filter(Boolean).join(" · "),
      };
    }
    case "example": {
      const example = exampleOf(item.exampleId);
      return example
        ? describeReworded(t, example)
        : { title: item.exampleId, state: warn(t.homeNewWording) };
    }
  }
}

// --- The cards ---

export interface CardGroups {
  /** Milestones in work, and finished ones that fail or failed last. */
  open: ReconciledNode[];
  /** Nobody can use them yet, and nobody works on them. What was begun once comes first. */
  waiting: ReconciledNode[];
  /** What no milestone covers: an area, or without one the whole project. */
  others: Array<{ checks: CheckLine; area?: AreaCard }>;
  done: ReconciledNode[];
  /** What was in use before the plan. */
  existing: ReconciledNode[];
  isEmpty: boolean;
}

/** Failing now, then failed last: until it passes, nobody knows that it was fixed. */
const troubleIn = ({ level, lastFailed }: CheckLine): number =>
  level === "failed" ? 2 : lastFailed ? 1 : 0;

const failingFirst = <T>(items: T[], checksIn: (item: T) => CheckLine): T[] =>
  [...items].sort((a, b) => troubleIn(checksIn(b)) - troubleIn(checksIn(a)));

export function groupCards(nodes: ReconciledNode[], cards: CardsView): CardGroups {
  const isDone = (node: ReconciledNode) =>
    isFinished(node.humanState) && troubleIn(checksOf(node)) === 0;
  const isOld = ({ humanState }: ReconciledNode) => humanState === "existing";
  const isHalfDone = (node: ReconciledNode) =>
    node.humanState === "unfinished" && troubleIn(checksOf(node)) === 0;
  const isWaiting = (node: ReconciledNode) =>
    node.humanState === "waiting" && checksOf(node).level === "not-started";
  const { project, areas } = cards;
  const others = [
    // Rules for the whole project alone make no card.
    ...(project.examples.length > 0 ? [{ checks: project.checks }] : []),
    ...areas.map((area) => ({ checks: area.checks, area })),
  ];
  return {
    open: failingFirst(
      nodes.filter((node) => !isDone(node) && !isWaiting(node) && !isHalfDone(node)),
      checksOf,
    ),
    waiting: [...nodes.filter(isHalfDone), ...nodes.filter(isWaiting)],
    others: failingFirst(others, ({ checks }) => checks),
    done: nodes.filter((node) => isDone(node) && !isOld(node)),
    existing: nodes.filter((node) => isDone(node) && isOld(node)),
    isEmpty: nodes.length + others.length === 0,
  };
}

/** How many there are, and how many of them hardly anything looks after. */
export function describeDoneGroup(t: Messages, nodes: ReconciledNode[]): string {
  const bare = nodes
    .map(checksOf)
    .filter(({ total, level }) => total === 0 && level !== "elsewhere" && level !== "not-run");
  const unchecked = bare.filter(({ level }) => level === "none" || level === "not-started").length;
  const selfTested = bare.length - unchecked;
  const isAll = selfTested === nodes.length;
  const notes = [
    selfTested > 0 && fill(isAll ? t.homeAllSelfOnly : t.homeSelfOnly, { n: selfTested }),
    unchecked > 0 && fill(t.homeUnchecked, { n: unchecked }),
  ];
  return fill(t.homeDone, { n: nodes.length, notes: notes.filter(Boolean).join("") });
}

const MAX_PATH = 36;
const shorten = (file: string): string =>
  file.length > MAX_PATH ? `…/${file.split("/").slice(-2).join("/")}` : file;

/** Where something applies, short enough for the end of a line. */
export function describePaths(t: Messages, paths: string[]): string {
  const [file, ...others] = paths;
  if (file === undefined) return t.rulesWholeProject;
  const first = shorten(file);
  if (others.length === 0) return first;
  return fill(t.homeAndMore, { first, n: paths.length, more: others.length });
}

export const countAttached = (
  t: Messages,
  { rules, deadEnds, examples }: Attached = NOTHING,
): string =>
  [
    [t.homeRules, rules.length] as const,
    [t.homeDeadEnds, deadEnds.length] as const,
    [t.homeExamples, examples.length] as const,
  ]
    .filter(([, n]) => n > 0)
    .map(([text, n]) => fill(text, { n }))
    .join(" · ");

// --- The commit that changes are compared with ---

/** Whether moving it changes anything. What is not committed yet stays changed wherever it is. */
export const canMoveBase = ({ baseRef, headSha, baseRefIsLiteralHead }: GitSnapshot): boolean =>
  !baseRefIsLiteralHead && baseRef !== headSha;

// --- Checking everything again ---

/**
 * These only run when the owner clicks on them: they said so, or a run changes something, or fails
 * the second time though nothing is wrong.
 */
const ONLY_ONE_BY_ONE = new Set<ExampleView["whyNot"]>([
  "manual",
  "touches",
  "writes",
  "not-repeatable",
]);

/** What a run of everything runs, and how many of the examples here it leaves out. */
export function listRerun(examples: ExampleView[]): { ids: string[]; leftOut: number } {
  const here = examples.filter(({ counts }) => counts);
  const ids = here
    .filter(({ whyNot }) => !ONLY_ONE_BY_ONE.has(whyNot))
    .map(({ exampleId }) => exampleId);
  return { ids, leftOut: here.length - ids.length };
}

/** Undefined when nothing was ever checked. */
export function lastCheckedAt(
  nodes: ReconciledNode[],
  examples: ExampleView[],
): string | undefined {
  const times = [
    ...nodes.map(({ latestEvidence }) => latestEvidence?.finishedAt),
    ...examples.map(({ result }) => result?.at),
  ].filter((at): at is string => at !== undefined);
  return times.sort().at(-1);
}

// --- What is in work ---

const MAX_NAMED = 3;

/** The first few names, and how many there are. */
export function nameSome(t: Messages, names: string[]): string {
  const first = joinNames(t, names.slice(0, MAX_NAMED));
  if (names.length <= MAX_NAMED) return first;
  return fill(t.homeAndMore, { first, n: names.length, more: names.length - MAX_NAMED });
}

/** Whether somebody is at it right now. What is committed only waits to be merged. */
export const isInWork = ({ openFiles = 0, isRunning }: OtherWork): boolean =>
  openFiles > 0 || isRunning === true;

export interface WorkText {
  title: string;
  state: string;
  /** What was committed for it so far, the latest first. */
  steps: string[];
  detail: string;
}

/** One entry in the list of what is in work: what it is, how far it got and what it changes. */
export function describeWork(item: OtherWork, nodes: ReconciledNode[], locale: Locale): WorkText {
  const t = MESSAGES[locale];
  const { name, title: committed = "", earlier = [], nodeIds } = item;
  const [main, ...others] = nodeIds.flatMap((id) => nodes.find((node) => node.id === id) ?? []);
  const also = others.map((node) => node.title);
  const title = nameWork(item, locale);
  const open = countOpenFiles(item, locale);
  const detail = [
    main && fill(t.workBelongs, { name: main.title }),
    also.length > 0 && fill(t.workAlso, { names: nameSome(t, also) }),
    (committed || open) && !main && t.workNowhere,
    title !== open && open,
    name,
  ];
  return {
    title,
    state: isInWork(item) ? t.workRunning : t.workWaiting,
    steps: [committed, ...earlier].filter((step) => step && step !== title),
    detail: detail.filter(Boolean).join(" · "),
  };
}

/** What is in work on one part. */
export interface PartWork {
  /** What belongs to it. */
  tasks: OtherWork[];
  /** When something that belongs to another part last changed it as well. */
  alsoAt?: string;
}

export function listWorkByPart(work: OtherWork[]): Map<string, PartWork> {
  const parts = new Map<string, PartWork>();
  for (const item of work) {
    for (const [i, id] of item.nodeIds.entries()) {
      const part = parts.get(id) ?? { tasks: [] };
      if (i === 0) part.tasks.push(item);
      else if (item.at > (part.alsoAt ?? "")) part.alsoAt = item.at;
      parts.set(id, part);
    }
  }
  return parts;
}
