import { listNames } from "../../src/engine/standing.js";
import { getHumanStateLabel, type Locale, MESSAGES, type Messages } from "./i18n";
import {
  type CheckLine,
  type GitSnapshot,
  HUMAN_STATE_META,
  type HumanNodeState,
  isFinished,
  isReworkSettled,
  NODE_STATUS_META,
  type ReconciledNode,
  type StatusMeta,
} from "./types";
import type { Unsaved } from "./unsaved";

export interface StatusLine {
  text: string;
  tone: "success" | "warn" | "danger" | "neutral";
  /** Said more quietly behind it. */
  note?: string;
}

export const fill = (text: string, values: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));

/** The languages of the page join names differently. */
export const joinNames = (t: Messages, names: string[]): string =>
  names.join(t === MESSAGES.zh ? "、" : ", ");

/** What a server that is older than this page would have said in `checks`. */
function deriveChecks(node: ReconciledNode): CheckLine {
  const { status, latestEvidence, evidenceStale, needsAutoReverify } = node;
  const counts = { passed: 0, total: 0 };
  if (!latestEvidence) {
    return { level: status === "not_started" ? "not-started" : "none", ...counts };
  }
  const hasFailed = latestEvidence.exitCode !== 0;
  if (!evidenceStale) return { level: hasFailed ? "failed" : "self", ...counts };
  return {
    level: "changed",
    ...counts,
    ...(hasFailed ? { lastFailed: true } : {}),
    ...(needsAutoReverify ? { willRerun: true } : {}),
  };
}

export const checksOf = (node: ReconciledNode): CheckLine => node.checks ?? deriveChecks(node);

/** An example can show something before anybody has begun, but not without a run. */
const SHOWS_NOTHING = new Set<CheckLine["level"]>(["not-started", "cannot-run", "not-run"]);

/** Whether there is anything to accept or to send back. Without git nobody can tell. */
export const hasBegun = (
  node: ReconciledNode,
  { isGitRepo }: Pick<GitSnapshot, "isGitRepo">,
): boolean =>
  !isGitRepo || node.status !== "not_started" || !SHOWS_NOTHING.has(checksOf(node).level);

export function describeChecks(t: Messages, checks: CheckLine): StatusLine {
  switch (checks.level) {
    case "failed":
      return { text: t.checksFailed, tone: "danger" };
    case "cannot-run": {
      const names = listNames(checks.lacks ?? [], t === MESSAGES.zh);
      return { text: names ? fill(t.checksLacks, { names }) : t.checksCannotRun, tone: "warn" };
    }
    case "changed": {
      const text = checks.lastFailed ? t.checksChangedFailed : t.checksChanged;
      return { text: checks.willRerun ? `${text}${t.checksWillRerun}` : text, tone: "neutral" };
    }
    case "not-run":
      return { text: t.checksNotRun, tone: "neutral" };
    case "examples": {
      const text = countExamples(t.checksExamples, checks);
      return { text: checks.isEarlier ? `${text}${t.checksEarlier}` : text, tone: "success" };
    }
    case "self":
      return { text: t.checksSelf, tone: "neutral" };
    case "unconfirmed":
      return { text: t.checksUnconfirmed, tone: "neutral" };
    case "elsewhere": {
      const { madeIn: name } = checks;
      return {
        text: name ? fill(t.checksElsewhere, { name }) : t.checksOtherBranch,
        tone: "neutral",
      };
    }
    case "none":
      return { text: t.checksNone, tone: "neutral" };
    case "not-started":
      return { text: t.checksNotStarted, tone: "neutral" };
  }
}

export const countExamples = (text: string, { passed, total }: CheckLine): string =>
  fill(text, { passed, total });

export function dayOf(iso: string | undefined, locale: Locale): string {
  const at = new Date(iso ?? "");
  if (Number.isNaN(at.getTime())) return "";
  if (locale === "en") return at.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return [at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

export function describeAgo(t: Messages, iso: string, locale: Locale, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (minutes < 1) return t.homeJustNow;
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days >= 7) return dayOf(iso, locale);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const say = (n: number, unit: "day" | "hour" | "minute") =>
    // Chinese texts on this page set numbers apart.
    relative.format(-n, unit).replace(/(\d)(?=\p{Script=Han})/u, "$1 ");
  if (days > 0) return say(days, "day");
  return hours > 0 ? say(hours, "hour") : say(minutes, "minute");
}

const hasOwnReason = ({ id, reworkDetails }: ReconciledNode, isSentBack: boolean): boolean =>
  (reworkDetails ?? []).some(
    ({ kind, sourceNodeId }) => sourceNodeId === id && (kind === "signoff") === isSentBack,
  );

/** Words in the code that usually mean that something is missing. */
export const describeMarks = (t: Messages, { findings = [] }: ReconciledNode): string =>
  findings[0] ? fill(t.ownerMarks, { n: findings.length, marker: findings[0].marker }) : "";

/** Why the owner has to look at it. */
export function describeLook(t: Messages, node: ReconciledNode, isRedone: boolean): string {
  const { broughtVerdict: brought, isUnproven } = node;
  if (brought?.action === "accepted") return t.ownerBrought;
  // Without words of theirs nothing follows the colon.
  if (brought)
    return fill(t.ownerBroughtBack, { note: brought.note ?? "" }).replace(/[：:]\s*$/, "");
  if (isUnproven) return t.ownerUnproven;
  return isRedone ? t.ownerLookAgain : t.ownerLook;
}

const joinNotes = (t: Messages, notes: string[]): string =>
  notes.join(t === MESSAGES.zh ? "，" : ", ");

const MAX_COMMAND = 80;

/** A command inside a sentence. Some are whole scripts. */
function shortCommand(command: string): string {
  const line = command.replace(/\s+/g, " ").trim();
  return line.length > MAX_COMMAND ? `${line.slice(0, MAX_COMMAND - 1)}…` : line;
}

/** Why it is not the owner's turn yet. */
function describeOpen(t: Messages, { openBecause }: ReconciledNode): StatusLine | null {
  if (!openBecause) return null;
  const say = (text: string): StatusLine => ({ text, tone: "neutral" });
  if ("files" in openBecause) {
    return say(fill(t.ownerUntouched, { names: joinNames(t, openBecause.files) }));
  }
  if ("failing" in openBecause) {
    return say(fill(t.ownerFails, { names: joinNames(t, openBecause.failing.map(shortCommand)) }));
  }
  return say("unchecked" in openBecause ? t.ownerUnchecked : t.ownerNoCheck);
}

/** What the owner did or has to do, or what is missing before it is their turn. */
export function describeOwner(
  t: Messages,
  node: ReconciledNode,
  locale: Locale,
): StatusLine | null {
  const verdict = node.humanSignoff;
  const dated = (text: string) => text.replace("{date}", dayOf(verdict?.updatedAt, locale)).trim();
  switch (node.humanState) {
    case "needs_decision":
      return { text: t.ownerDecide, tone: "warn" };
    case "ready_for_review": {
      const isRedone = isReworkSettled(node) || Boolean(node.previousReworkNote);
      const marks = describeMarks(t, node);
      return {
        text: describeLook(t, node, isRedone),
        tone: "warn",
        ...(marks ? { note: marks } : {}),
      };
    }
    case "checked":
      return { text: t.ownerChecked, tone: "neutral" };
    case "human_accepted":
    case "existing": {
      const isOld = node.humanState === "existing";
      const ago =
        node.ownLatestMtimeMs !== undefined &&
        describeAgo(t, new Date(node.ownLatestMtimeMs).toISOString(), locale);
      const lately = ago ? fill(t.ownerChangedAgo, { ago }) : t.ownerChangedLately;
      const changed = isOld ? lately : t.ownerChangedSince;
      const notes = [
        ...(isOld && node.broughtVerdict ? [t.ownerBrought] : []),
        ...(node.changedSinceAccepted ? [changed] : []),
        ...(node.upstreamSentBack ? [t.ownerUpstreamBack] : []),
      ];
      return {
        text: isOld ? t.humanExisting : dated(t.ownerAccepted),
        tone: "neutral",
        ...(notes.length > 0 ? { note: joinNotes(t, notes) } : {}),
      };
    }
    case "needs_rework":
    case "blocked_upstream":
      if (hasOwnReason(node, true)) return { text: dated(t.ownerSentBack), tone: "neutral" };
      return {
        text: hasOwnReason(node, false) ? t.ownerChoiceChanged : t.ownerBlocked,
        tone: "neutral",
      };
    case "unfinished":
    case "waiting": {
      const { humanState, missing } = node;
      if (!missing) return null;
      const isBegun = humanState === "unfinished";
      return {
        text: isBegun ? fill(t.ownerHalfDone, { what: missing }) : missing,
        tone: "neutral",
      };
    }
    default:
      return describeOpen(t, node);
  }
}

/** A milestone as what is not saved yet will leave it: what it is about, and what builds on that. */
export interface DraftedNode extends ReconciledNode {
  unsaved: Unsaved;
}

/** The second line, saying of what is not saved that it is not. */
function describeDraft(
  t: Messages,
  saved: ReconciledNode,
  draft: DraftedNode,
  locale: Locale,
): StatusLine | null {
  const { answers, verdict } = draft.unsaved;
  const mark = (text: string): StatusLine => ({ text: `${text}${t.ownerUnsaved}`, tone: "warn" });
  if (verdict === null) return mark(t.ownerTookBack);
  if (!verdict && answers.length > 0) {
    return { text: fill(t.ownerAnswered, { n: answers.length }), tone: "warn" };
  }
  const line = describeOwner(t, draft, locale);
  // An open question can stand in front of the verdict; then the line is not about that.
  const isNew = verdict
    ? draft.humanState !== "needs_decision"
    : draft.humanState !== saved.humanState;
  return line && isNew ? mark(line.text) : line;
}

/** Both lines. What is done or was judged was made, so it never reads as not started. */
export function describeNode(
  t: Messages,
  saved: ReconciledNode,
  locale: Locale,
  draft?: DraftedNode,
): { checks: StatusLine; owner: StatusLine | null } {
  const node = draft ?? saved;
  const isJudged =
    isFinished(node.humanState) ||
    node.humanState === "ready_for_review" ||
    hasOwnReason(node, true);
  const checks = checksOf(node);
  const isUnknown = checks.level === "not-started" && isJudged;
  const line = describeChecks(t, isUnknown ? { ...checks, level: "none" } : checks);
  // Red is for what should work: this goes back to the AI anyway.
  const isExpected = checks.level === "failed" && node.humanState === "needs_rework";
  const { humanState, missing } = node;
  if (!draft && humanState === "unfinished" && checks.level !== "failed" && !checks.lastFailed) {
    // That the tests it has pass would be the wrong thing to read first.
    const owner: StatusLine | null = missing ? { text: missing, tone: "neutral" } : null;
    return { checks: { text: t.humanUnfinished, tone: "warn" }, owner };
  }
  return {
    checks: isExpected ? { ...line, tone: "warn" } : line,
    owner: draft ? describeDraft(t, saved, draft, locale) : describeOwner(t, saved, locale),
  };
}

export const isFinishedButFailing = (node: ReconciledNode, state: HumanNodeState): boolean =>
  isFinished(state) && checksOf(node).level === "failed";

/** What was sent back is the turn of an agent. */
const WAITING = new Set<HumanNodeState>(["needs_decision", "ready_for_review"]);

/** What to look at: finished work that fails now, then the rest in the order of the plan. */
export function listAttention(
  nodes: ReconciledNode[],
  /** As the unsaved verdicts on the page change them. */
  states: ReadonlyMap<string, HumanNodeState> = new Map(),
): ReconciledNode[] {
  const stateOf = (node: ReconciledNode) => states.get(node.id) ?? node.humanState;
  return [
    ...nodes.filter((node) => isFinishedButFailing(node, stateOf(node))),
    ...nodes.filter((node) => WAITING.has(stateOf(node))),
  ];
}

/** The stage of a milestone, or that it fails although it is finished. */
export function stageBadge(
  node: ReconciledNode,
  state: HumanNodeState,
  locale: Locale,
): { label: string; meta: StatusMeta } {
  if (isFinishedButFailing(node, state)) {
    return { label: MESSAGES[locale].checksFailed, meta: NODE_STATUS_META.drift_or_failed };
  }
  return { label: getHumanStateLabel(state, locale), meta: HUMAN_STATE_META[state] };
}
