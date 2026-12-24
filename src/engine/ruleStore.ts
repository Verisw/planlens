import { randomBytes } from "node:crypto";
import { loadProjectContextConfig } from "./contextManager.js";
import { LockBusyError } from "./fileStore.js";
import {
  appendJournalEvents,
  cleanPaths,
  type JournalEntry,
  type JournalEvent,
  type JournalSource,
  MAX_TEXT,
  ownRecords,
  type RuleEvent,
  readJournal,
  withJournalLock,
} from "./journal.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { ERASED, eraseRecord, findTexts, withoutText } from "./memoryPurge.js";
import { checkOwnerRecords } from "./ownerVerdicts.js";
import { cleanForbidden } from "./ruleScan.js";
import {
  autoTitle,
  decisionRuleId,
  deriveRules,
  findRule,
  heardLabel,
  heardRuleId,
  isHeard,
  isInForce,
  isKept,
  isOwnerWords,
  isWaiting,
  listConflicts,
  listRuleRecords,
  needsBaseToMerge,
  type Rule,
  type RuleSources,
  sameContent,
} from "./rules.js";
import { type Blueprint, hashStatement, type ReviewFile } from "./schema.js";
import { REDACTED, redactSecrets } from "./secretPatterns.js";
import { loadBlueprintFromDisk, loadReviewFromDisk } from "./workspace.js";

/** Longer rules are lists in disguise, and a list hides what it holds. */
export const MAX_RULE_CHARS = 400;
const MAX_QUOTE_CHARS = 200;
const LABEL_RE = /^REQ-(\d+)/i;

export type RuleProblemCode =
  | "empty"
  | "too-long"
  | "not-for-too-long"
  | "bad-path"
  | "bad-forbid"
  | "secret"
  | "unknown"
  | "needs-base"
  | "stale-base"
  | "replaced"
  | "unchanged"
  | "conflict"
  | "no-previous"
  | "unreadable"
  | "busy";

/** A change that was refused. Nothing was written. */
export class RuleProblem extends Error {
  constructor(
    readonly code: RuleProblemCode,
    readonly detail = "",
    /** The rule as it stands, for telling what to do instead. */
    readonly rule?: Rule,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "RuleProblem";
  }
}

export interface RuleOptions {
  locale: "zh" | "en";
  planPath?: string | undefined;
}

export interface LoadedRules {
  rules: Rule[];
  entries: JournalEntry[];
  events: JournalEvent[];
  blueprint: Blueprint | null;
  review: ReviewFile | null;
  /** Files that could not be read, so rules kept in them are missing here. */
  warnings: string[];
  /** The journal itself could not be read. */
  readError?: string;
}

/** Fields left out keep what the rule says now. */
export interface RuleDraft {
  /** The rule to change; a new one is made without it. */
  id?: string | undefined;
  /** `Rule.base` of the text this change was written against. */
  base?: string | undefined;
  text?: string | undefined;
  title?: string | undefined;
  /** As seen from the project folder. `**` stands for the whole project. */
  paths?: string[] | undefined;
  notFor?: string | undefined;
  forbid?: string[] | undefined;
  quote?: string | undefined;
  /** Rules this one takes over, as `<id>` or `<id>@<base>`. They are no longer sent. */
  from?: string[] | undefined;
  source: JournalSource;
}

export interface RuleChange {
  /** As it stands now. */
  rule: Rule;
  /** What it said before; missing for a new rule. */
  before?: RuleEvent;
  /** The rules it took over, as they were. */
  merged: Rule[];
}

type NewVersion = Omit<RuleEvent, "id" | "at" | "kind">;

function load(cwd: string, options: RuleOptions): LoadedRules & { sources: RuleSources } {
  const warnings: string[] = [];
  const read = <T>(work: () => T): T | null => {
    try {
      return work();
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error));
      return null;
    }
  };
  const context = loadProjectContextConfig(cwd);
  if (context.loadError) warnings.push(`.planlens/context.json: ${context.loadError}`);
  const { entries, events, readError } = readJournal(cwd);
  const plan = read(() => loadBlueprintFromDisk(cwd, options.planPath));
  const filed = read(() => loadReviewFromDisk(cwd));
  const { blueprint, review } = plan
    ? checkOwnerRecords(cwd, { blueprint: plan, review: filed }, events)
    : { blueprint: null, review: filed };
  const { invariants } = context;
  const sources: RuleSources = {
    events,
    ownEvents: ownRecords(cwd, events),
    invariants,
    blueprint,
    review,
    locale: options.locale,
  };
  return {
    rules: deriveRules(sources),
    entries,
    events,
    blueprint,
    review,
    warnings,
    sources,
    ...(readError ? { readError } : {}),
  };
}

/** Never throws: what cannot be read becomes a warning. */
export function loadRules(cwd: string, options: RuleOptions): LoadedRules {
  const { sources: _, ...loaded } = load(cwd, options);
  return loaded;
}

function withRuleLock<T>(cwd: string, work: () => T): T {
  try {
    return withJournalLock(cwd, work);
  } catch (error) {
    throw error instanceof LockBusyError ? new RuleProblem("busy") : error;
  }
}

/** Versions worked out from another file, ready to be written down under the name people know. */
const listUnwritten = (rule: Rule, events: JournalEvent[]): RuleEvent[] => {
  const known = new Set(events.map((event) => event.id));
  return rule.versions
    .filter((version) => !known.has(version.id))
    .map((version) => ({ ...version, label: rule.label }));
};

interface Change {
  ruleId: string;
  next: NewVersion;
  target?: Rule;
  before?: RuleEvent;
  merged?: Rule[];
}

function commit(cwd: string, options: RuleOptions, plan: (rules: Rule[]) => Change): RuleChange {
  return withRuleLock(cwd, () => {
    const { rules, events, sources, warnings, readError } = load(cwd, options);
    if (readError) throw new RuleProblem("unreadable", readError);
    let change: Change;
    try {
      change = plan(rules);
    } catch (error) {
      // A rule kept in a file that cannot be read looks like one that does not exist.
      const isHidden =
        error instanceof RuleProblem && error.code === "unknown" && warnings.length > 0;
      throw isHidden ? new RuleProblem("unreadable", warnings.join("\n")) : error;
    }
    const { ruleId, next, target, before, merged = [] } = change;
    // Written down first, so it can be brought back, and stays merged, after that file changes.
    const unwritten = [...(target ? [target] : []), ...merged].flatMap((rule) =>
      listUnwritten(rule, events),
    );
    const written = appendJournalEvents(cwd, [...unwritten, { ...next, kind: "rule" }]);
    const rule = deriveRules({ ...sources, events: [...events, ...written] }).find(
      (candidate) => candidate.ruleId === ruleId,
    );
    if (!rule) throw new Error(`The rule ${next.label} was written but cannot be read back.`);
    return { rule, merged, ...(before ? { before } : {}) };
  });
}

function cleanScope(raw: string[]): string[] {
  try {
    return cleanPaths(raw);
  } catch (error) {
    throw new RuleProblem("bad-path", error instanceof Error ? error.message : String(error));
  }
}

function cleanWords(raw: string[]): string[] {
  try {
    return cleanForbidden(raw);
  } catch (error) {
    throw new RuleProblem("bad-forbid", error instanceof Error ? error.message : String(error));
  }
}

const cut = (text: string, max: number): string => {
  const chars = Array.from(text.trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};

function requireRule(rules: Rule[], name: string): Rule {
  const rule = findRule(rules, name);
  if (!rule) {
    const known = rules.filter((item) => isInForce(item) || isHeard(item));
    throw new RuleProblem("unknown", `${name} (${known.map((item) => item.label).join(", ")})`);
  }
  return rule;
}

function requireRead(rule: Rule, base: string | undefined): void {
  if (!base?.trim()) throw new RuleProblem("needs-base", "", rule);
  if (base.trim().toLowerCase() !== rule.base) throw new RuleProblem("stale-base", base, rule);
}

/** The rule to change, once it is certain that the caller has read what it says now. */
function requireCurrent(rules: Rule[], name: string, base: string | undefined): Rule {
  const rule = requireRule(rules, name);
  if (rule.replacedBy !== undefined) throw new RuleProblem("replaced", rule.replacedBy, rule);
  requireRead(rule, base);
  return rule;
}

/** One `from` item: `<id>` or `<id>@<base>`. A name may hold an `@` itself. */
function findMerged(rules: Rule[], item: string): { rule: Rule; base?: string } {
  const named = findRule(rules, item);
  const at = item.lastIndexOf("@");
  if (named || at < 0) return { rule: named ?? requireRule(rules, item) };
  return { rule: requireRule(rules, item.slice(0, at)), base: item.slice(at + 1) };
}

/** The rules to take over, once it is certain that no unread change gets lost with them. */
function requireMerged(rules: Rule[], from: string[], target: Rule | undefined): Rule[] {
  return from
    .map((item) => findMerged(rules, item))
    .filter(({ rule }) => rule !== target)
    .map(({ rule, base }) => {
      if (needsBaseToMerge(rule)) requireRead(rule, base);
      return rule;
    });
}
const allReplaced = (rule: Rule): string[] => rule.heads.flatMap((head) => head.replacesIds ?? []);

/** What is sent now, or what was sent last. Versions that disagree all count. */
const liveHeads = (rule: Rule): RuleEvent[] => {
  const live = rule.heads.filter((head) => head.status === "active");
  return live.length > 0 ? live : [rule.current];
};

const nextOf = (
  rule: Rule,
): Pick<NewVersion, "ruleId" | "label" | "revision" | "baseEventIds"> => ({
  ruleId: rule.ruleId,
  label: rule.label,
  revision: Math.max(...rule.heads.map((head) => head.revision)) + 1,
  baseEventIds: rule.heads.map((head) => head.id),
});

const contentFields = (
  version: RuleEvent,
): Pick<NewVersion, "title" | "text" | "paths"> & Partial<NewVersion> => {
  const { title, text, paths, notFor, quote, forbid } = version;
  return {
    title,
    text,
    paths,
    ...(notFor ? { notFor } : {}),
    ...(quote ? { quote } : {}),
    ...(forbid?.length ? { forbid } : {}),
  };
};

function planSet(rules: Rule[], draft: RuleDraft): Change {
  const named = draft.id === undefined ? undefined : requireRule(rules, draft.id);
  // Something overheard has no rule yet, so naming it means making one out of it.
  const isFromHeard = named !== undefined && isHeard(named);
  const target = named && !isFromHeard ? requireCurrent(rules, named.label, draft.base) : undefined;
  const merged = Array.from(
    new Set([...(isFromHeard ? [named] : []), ...requireMerged(rules, draft.from ?? [], target)]),
  );
  const before = target?.current;

  const text = draft.text?.trim() ?? before?.text ?? "";
  if (!text) throw new RuleProblem("empty", "", target);
  const length = Array.from(text).length;
  if (text !== before?.text && length > MAX_RULE_CHARS) {
    throw new RuleProblem("too-long", String(length), target);
  }

  const keepsTitle = before !== undefined && before.title !== autoTitle(before.text);
  const title = draft.title?.trim() || (keepsTitle ? before.title : autoTitle(text));
  const notFor = draft.notFor?.trim() ?? before?.notFor;
  // The journal would cut the rest off without telling anyone.
  if (notFor && notFor !== before?.notFor && notFor.length > MAX_TEXT) {
    throw new RuleProblem("not-for-too-long", String(notFor.length), target);
  }
  const inherited = [...(target ? [target] : []), ...merged].flatMap(liveHeads);
  const forbid = cleanWords(draft.forbid ?? inherited.flatMap((version) => version.forbid ?? []));
  const quotes = [
    ...(target ? liveHeads(target).map((version) => version.quote) : []),
    ...merged.flatMap((rule) =>
      isOwnerWords(rule)
        ? [cut(rule.current.text, MAX_QUOTE_CHARS)]
        : liveHeads(rule).map((version) => version.quote),
    ),
  ];
  const quote = draft.quote?.trim() || Array.from(new Set(quotes.filter(Boolean))).join(" / ");
  const replacesIds = Array.from(
    new Set([
      ...(target ? allReplaced(target) : []),
      ...merged.flatMap((rule) => rule.heads.map((head) => head.id)),
    ]),
  );

  const highest = Math.max(0, ...rules.map((rule) => Number(LABEL_RE.exec(rule.label)?.[1] ?? 0)));
  const next: NewVersion = {
    ...(target
      ? nextOf(target)
      : {
          ruleId: `rule:${randomBytes(6).toString("hex")}`,
          label: `REQ-${String(highest + 1).padStart(3, "0")}`,
          revision: 1,
          baseEventIds: [],
        }),
    source: draft.source,
    status: "active",
    title: cut(title, 60),
    text,
    paths: draft.paths ? cleanScope(draft.paths) : (before?.paths ?? []),
    ...(notFor ? { notFor } : {}),
    ...(quote ? { quote } : {}),
    ...(forbid.length > 0 ? { forbid } : {}),
    ...(replacesIds.length > 0 ? { replacesIds } : {}),
  };

  const asVersion: RuleEvent = { ...next, id: "", at: "", kind: "rule" };
  // What the owner agrees to is theirs from then on, also when the repository says it already.
  const isSaid = (rule: Rule) => !rule.cameWithRepository && sameContent(rule.current, asVersion);
  const twin = target
    ? target.heads.length === 1 && isSaid(target) && target
    : rules.find((rule) => isInForce(rule) && isSaid(rule));
  if (twin && merged.length === 0) throw new RuleProblem("unchanged", twin.label, twin);

  return {
    ruleId: next.ruleId,
    next,
    merged,
    ...(target ? { target } : {}),
    ...(before ? { before } : {}),
  };
}

/** Adds a rule, or writes the next version of one. */
export function setRule(cwd: string, draft: RuleDraft, options: RuleOptions): RuleChange {
  // Masked, the entry would quietly check for the wrong text.
  const isSecret = (word: string): boolean =>
    word.includes(REDACTED) || maskKnownSecrets(cwd, redactSecrets(word)) !== word;
  if (draft.forbid?.some(isSecret)) throw new RuleProblem("secret");
  return commit(cwd, options, (rules) => planSet(rules, draft));
}

export interface RuleTarget {
  id: string;
  base?: string | undefined;
  reason?: string | undefined;
  source: JournalSource;
}

/** Stops sending a rule. Whatever it had taken over stays off as well. */
export function retireRule(cwd: string, target: RuleTarget, options: RuleOptions): RuleChange {
  return commit(cwd, options, (rules) => {
    const named = requireRule(rules, target.id);
    const rule = isHeard(named) ? named : requireCurrent(rules, target.id, target.base);
    if (rule.replacedBy !== undefined) throw new RuleProblem("replaced", rule.replacedBy, rule);
    if (rule.heads.every((head) => head.status === "retired")) {
      throw new RuleProblem("unchanged", rule.label, rule);
    }
    const replacesIds = allReplaced(rule);
    return {
      ruleId: rule.ruleId,
      target: rule,
      before: rule.current,
      next: {
        ...nextOf(rule),
        ...contentFields(rule.current),
        source: target.source,
        status: "retired",
        ...(replacesIds.length > 0 ? { replacesIds } : {}),
        ...(target.reason?.trim() ? { reason: target.reason.trim() } : {}),
      },
    };
  });
}

/**
 * Takes back the last change to a rule, and with it any merge that change made. `to` goes back
 * further: to the version with that id, or with `null` to before the rule was there.
 */
export function undoRule(
  cwd: string,
  target: RuleTarget & { to?: string | null | undefined },
  options: RuleOptions,
): RuleChange {
  return commit(cwd, options, (rules) => {
    const { id, base, source, to } = target;
    const rule = requireCurrent(rules, id, base);
    const { current } = rule;
    if (listConflicts(rule).length > 0) throw new RuleProblem("conflict", rule.label, rule);
    const isFirst = to === null || (to === undefined && current.baseEventIds.length === 0);
    const isTarget = (version: RuleEvent) =>
      to ? version.id === to && version !== current : current.baseEventIds.includes(version.id);
    const previous = isFirst ? undefined : rule.versions.filter(isTarget).at(-1);
    // The first version of a rule kept elsewhere is not a change anyone made here.
    if (isFirst ? rule.origin !== "rule" : !previous) {
      throw new RuleProblem("no-previous", rule.label, rule);
    }
    return {
      ruleId: rule.ruleId,
      target: rule,
      before: current,
      next: {
        ...nextOf(rule),
        ...contentFields(previous ?? current),
        // Going back to what the repository says does not make it the owner's word.
        source: previous?.source === "system" ? "system" : source,
        status: previous?.status ?? "retired",
        ...(previous?.replacesIds?.length ? { replacesIds: previous.replacesIds } : {}),
      },
    };
  });
}

/** Every text of a rule that other files may hold as well. */
function listTexts(
  rule: Rule,
  { events, blueprint, review }: LoadedRules,
): Array<string | undefined> {
  const isSource = (asked: { assumptionId: string; statementHash: string }): boolean =>
    decisionRuleId(asked) === rule.ruleId;
  const questions = (blueprint?.nodes ?? [])
    .flatMap((node) => node.assumptions ?? [])
    .map(({ id, statement }) => ({
      assumptionId: id,
      statementHash: hashStatement(statement),
      statement,
    }));
  const decisions = events.flatMap((event) => (event.kind === "decision" ? [event] : []));
  return [
    ...rule.versions.flatMap(({ text, quote, notFor }) => [text, quote, notFor]),
    ...[...questions, ...decisions].filter(isSource).map(({ statement }) => statement),
    ...[...(review?.decisions ?? []), ...decisions]
      .filter(isSource)
      .flatMap(({ selectedOption, note }) => [selectedOption, note]),
  ];
}

/**
 * Erases the text of every version of a rule and stops sending it. Other files that hold the text
 * are only named: overwritten there, the rule would come back as a new one made of asterisks.
 */
export function eraseRule(
  cwd: string,
  name: string,
  options: RuleOptions,
): { left: string[]; unreadable: string[] } {
  return withRuleLock(cwd, () => {
    const loaded = load(cwd, options);
    const { rules, events, readError } = loaded;
    if (readError) throw new RuleProblem("unreadable", readError);
    const rule = requireRule(rules, name);
    appendJournalEvents(
      cwd,
      listUnwritten(rule, events).map((version) => withoutText(version, ERASED)),
    );
    for (const id of listRuleRecords(rule, events)) eraseRecord(cwd, id);
    return findTexts(cwd, listTexts(rule, loaded));
  });
}

/**
 * A decision keeps holding after its delivered milestone is replaced by the next plan, so it is
 * written down as a rule while the plan still tells what it was about.
 */
export function keepDeliveredDecisions(
  cwd: string,
  { blueprint, review }: { blueprint: Blueprint; review: ReviewFile | null },
): void {
  const delivered = new Set(blueprint.nodes.filter((n) => n.iterationId).map((n) => n.id));
  if (!review || delivered.size === 0) return;
  const questions = blueprint.nodes.flatMap((node) => node.assumptions ?? []);
  const isChinese = questions.some(({ statement }) => /\p{Script=Han}/u.test(statement));
  const findUnwritten = (): RuleEvent[] => {
    const { events, readError } = readJournal(cwd);
    if (readError) return [];
    const { invariants } = loadProjectContextConfig(cwd);
    const locale = isChinese ? "zh" : "en";
    return deriveRules({ events, invariants, blueprint, review, locale })
      .filter(({ origin, about }) => origin === "decision" && about && delivered.has(about.nodeId))
      .flatMap((rule) => listUnwritten(rule, events));
  };
  if (findUnwritten().length === 0) return;
  withRuleLock(cwd, () => appendJournalEvents(cwd, findUnwritten()));
}

/**
 * Keeps what the owner said while talking to an agent until somebody makes a rule of it. Returns
 * what still waits for that, also if the owner said it before: saying it twice means it was missed.
 */
export function recordHeard(
  cwd: string,
  sentences: string[],
  options: RuleOptions,
): { label: string; text: string }[] {
  if (sentences.length === 0) return [];
  const { rules } = loadRules(cwd, options);
  const known = new Map(rules.map((rule) => [rule.ruleId, rule]));
  const said = new Map(sentences.map((text) => [heardRuleId(text.trim()), text.trim()]));
  const waiting = Array.from(said)
    .filter(([, text]) => !isKept(rules, text))
    .flatMap(([ruleId]) => known.get(ruleId) ?? [])
    .filter((rule) => isWaiting(rules, rule))
    .map((rule) => rule.current);
  const fresh = Array.from(said).filter(([id, text]) => !known.has(id) && !isKept(rules, text));
  const written = appendJournalEvents(
    cwd,
    fresh.map(([ruleId, text]) => ({
      kind: "rule" as const,
      // The same sentence heard by two worktrees at once is written under one id.
      id: ruleId.replace("heard:", "ask-"),
      source: "human" as const,
      ruleId,
      label: heardLabel(text),
      revision: 1,
      baseEventIds: [],
      status: "suggested" as const,
      title: autoTitle(text),
      text,
      paths: [],
    })),
  );
  return [...waiting, ...written].flatMap((event) =>
    event.kind === "rule" ? [{ label: event.label, text: event.text }] : [],
  );
}

/** Marks versions the owner has looked at, so the page stops listing them as recent changes. */
export function markSeen(cwd: string, targetIds: string[]): void {
  if (targetIds.length > 0) {
    appendJournalEvents(cwd, [{ kind: "seen", source: "human", targetIds }]);
  }
}
