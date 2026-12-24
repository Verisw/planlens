import { createHash } from "node:crypto";
import type { ProjectInvariant } from "./contextManager.js";
import {
  cleanDecisionValue,
  type DecisionEvent,
  findRetractions,
  type JournalEvent,
  MAX_FILES,
  type RuleEvent,
  type SignoffEvent,
} from "./journal.js";
import { choiceText, safeId } from "./memoryText.js";
import {
  type Blueprint,
  hashStatement,
  type ReviewFile,
  reconcileReviewDecisions,
} from "./schema.js";
import { splitSentences } from "./standingRequest.js";

/**
 * One table of standing rules, worked out from the journal and from what older versions kept in
 * other places: `context.json`, the owner's decisions and notes, and lessons that quote the owner.
 * Nothing is migrated. A rule from another place counts as a first version until someone changes it.
 */

export type RuleOrigin = "rule" | "context" | "decision" | "note" | "lesson" | "heard";

/** The milestone a rule was said about. */
export interface RuleSubject {
  nodeId: string;
  title: string;
  files: string[];
}

export interface Rule {
  ruleId: string;
  /** What people and agents call it, such as REQ-004. */
  label: string;
  origin: RuleOrigin;
  about?: RuleSubject;
  /** Oldest first. */
  versions: RuleEvent[];
  /** The versions nobody has built on. Worktrees that changed the same version leave more than one. */
  heads: RuleEvent[];
  current: RuleEvent;
  /** Changes whenever `heads` does. An update has to name it, so nobody overwrites unseen text. */
  base: string;
  /** The rule this one was merged into. */
  replacedBy?: string;
  /** A decision nobody wrote down, held although the plan no longer asks it that way. */
  hasLeftPlan?: true;
  /** Kept in a file that git tracks, and changed by nobody on this computer: not the owner's word. */
  cameWithRepository?: true;
}

export interface RuleSources {
  events: JournalEvent[];
  /** The records made in this worktree. Without them, choices nobody wrote down are not kept. */
  ownEvents?: JournalEvent[] | undefined;
  invariants: ProjectInvariant[];
  blueprint?: Blueprint | null | undefined;
  review?: ReviewFile | null | undefined;
  locale: "zh" | "en";
}

interface Draft {
  ruleId: string;
  origin: RuleOrigin;
  label: string;
  /** Somebody has seen it under this name, because it was written down with it. */
  isNamed: boolean;
  about?: RuleSubject;
  versions: Map<string, RuleEvent>;
  /** What the owner chose last, for a decision. */
  chosen?: RuleEvent;
  hasLeftPlan?: true;
}

const MAX_TITLE = 60;
const MAX_CHOICE = 36;
const ARROW = " → ";
/** Where the answer starts in the text of a decision, see `choiceText`. Older versions wrote 否决. */
const CHOICE_RE =
  / → (?=(?:驳回|否决|改选|同意)(?:：|$)|(?:rejected|chose instead|approved)(?:: |$))/;
const UNKNOWN_TIME = new Date(0).toISOString();
const OWNER_WORDS = /负责人|评审|reviewer/i;
const ORIGINS = new Set<string>(["rule", "context", "decision", "note", "lesson", "heard"]);

const digest = (value: unknown, length = 16): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, length);

const timeOf = (version: RuleEvent): number => Date.parse(version.at);

const knownTime = (iso: string | undefined): string =>
  iso !== undefined && !Number.isNaN(Date.parse(iso)) ? iso : UNKNOWN_TIME;

/** Undefined for an old answer that was stored without a date. */
export const dayOf = ({ at }: RuleEvent): string | undefined =>
  at === UNKNOWN_TIME ? undefined : at.slice(0, 10);

/** A list too long to store stands for the whole project, which never hides a rule. */
const toScope = (files: string[] | undefined): string[] =>
  files && files.length <= MAX_FILES ? files : [];

const originOf = (ruleId: string): RuleOrigin => {
  const prefix = ruleId.slice(0, ruleId.indexOf(":"));
  return ORIGINS.has(prefix) ? (prefix as RuleOrigin) : "rule";
};

const shortName = (prefix: string, value: string): string => `${prefix}-${digest(value, 6)}`;

function shorten(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

const firstSentence = (text: string): string =>
  (text.trim().split(/[。！？!?；;\n]|\.\s/, 1)[0] ?? "").trim();

/** For a decision, the question alone would hide what the owner chose. */
export function autoTitle(text: string): string {
  const arrow = text.search(CHOICE_RE);
  if (arrow < 0) return shorten(firstSentence(text), MAX_TITLE);
  const chosen = shorten(firstSentence(text.slice(arrow + ARROW.length)), MAX_CHOICE);
  const room = MAX_TITLE - ARROW.length - Array.from(chosen).length;
  return `${shorten(firstSentence(text.slice(0, arrow)), room)}${ARROW}${chosen}`;
}

/** Older versions could only keep the owner's words as a lesson. Such a lesson counts as a rule. */
export const isOwnerLesson = (event: JournalEvent): boolean =>
  event.kind === "lesson" && OWNER_WORDS.test(event.text);

/** Identical text said twice is one rule, wherever it was said. */
export const heardRuleId = (text: string): string => `heard:${digest(text)}`;
export const heardLabel = (text: string): string => shortName("ASK", text);

type FirstVersion = Pick<RuleEvent, "id" | "ruleId" | "label" | "text"> & Partial<RuleEvent>;

const firstVersion = (parts: FirstVersion): RuleEvent => ({
  kind: "rule",
  at: UNKNOWN_TIME,
  source: "human",
  revision: 1,
  baseEventIds: [],
  status: "active",
  title: autoTitle(parts.text),
  paths: [],
  ...parts,
});

/** False once the decision was changed after its promotion, so the newer choice stays visible. */
function saysTheSame(
  invariant: ProjectInvariant,
  decision: { action: string; selectedOption?: string; note?: string },
): boolean {
  return (
    decision.action !== "reject" &&
    [decision.selectedOption, decision.note?.trim()].every(
      (part) => !part || invariant.rule.includes(part),
    )
  );
}

interface First {
  version: RuleEvent;
  about?: RuleSubject;
  /** Other wordings of the same version. */
  aliases?: string[];
  /** Each time the owner said it, as the version it becomes when it had been dropped before. */
  said?: RuleEvent[];
  hasLeftPlan?: true;
}

const contextRuleId = ({ id }: ProjectInvariant): string => `context:${id}`;

function fromContext(
  { invariants }: RuleSources,
  written: ReadonlyMap<string, RuleEvent[]>,
): First[] {
  // Once somebody changed it here, what the repository says by now is no version of it.
  const isChangedHere = (ruleId: string) =>
    written.get(ruleId)?.some(({ baseEventIds }) => baseEventIds.length > 0) === true;
  return invariants
    .filter((inv) => !inv.cameWithRepository || !isChangedHere(contextRuleId(inv)))
    .map((inv) => {
      const status = inv.enabled && !inv.supersededBy ? "active" : "retired";
      return {
        version: firstVersion({
          id: `ctx-${digest([inv.id, inv.rule, inv.paths, inv.forbid, status])}`,
          at: knownTime(inv.createdAt),
          ruleId: contextRuleId(inv),
          label: inv.id,
          status,
          title: inv.title,
          text: inv.rule,
          paths: toScope(inv.paths),
          ...(inv.forbid?.length ? { forbid: inv.forbid } : {}),
          ...(inv.cameWithRepository ? { source: "system" } : {}),
        }),
      };
    });
}

/** Whether the choice lives on as a project rule the owner made of it. */
const isPromoted = (
  invariants: ProjectInvariant[],
  assumptionId: string,
  decision: Parameters<typeof saysTheSame>[1],
): boolean =>
  invariants.some(
    (inv) =>
      inv.promotedFromDecisionId === assumptionId &&
      inv.enabled &&
      !inv.supersededBy &&
      !inv.cameWithRepository &&
      saysTheSame(inv, decision),
  );

type Choice = Pick<
  DecisionEvent,
  "assumptionId" | "statementHash" | "action" | "selectedOption" | "note"
>;

/** The next plan may use the same number for another question, so the wording is part of the id. */
export const decisionRuleId = ({
  assumptionId,
  statementHash,
}: Pick<Choice, "assumptionId" | "statementHash">): string =>
  `decision:${assumptionId}:${statementHash}`;

/** What was chosen, then the remark on it. Whoever goes back to a choice goes back to its rule. */
const CHOICE_ID_RE = /^choice-([0-9a-f]+)-[0-9a-f]+/;

function choiceId(choice: Choice): string {
  const { action, selectedOption, note } = cleanDecisionValue(choice);
  const { assumptionId, statementHash } = choice;
  const chosen = digest([assumptionId, statementHash, action, selectedOption]);
  return `choice-${chosen}-${digest(note ?? "")}`;
}

function fromChoice(
  choice: Choice,
  statement: string,
  decidedAt: string | undefined,
  paths: string[],
  locale: RuleSources["locale"],
): First {
  const inLanguage = (language: RuleSources["locale"]) =>
    `${statement}${ARROW}${choiceText(choice, language)}`;
  return {
    version: firstVersion({
      id: choiceId(choice),
      at: knownTime(decidedAt),
      ruleId: decisionRuleId(choice),
      label: choice.assumptionId,
      text: inLanguage(locale),
      paths,
    }),
    aliases: [inLanguage("zh"), inLanguage("en")],
  };
}

function fromDecisions(sources: RuleSources): First[] {
  const { blueprint, review, invariants, locale } = sources;
  if (!blueprint || !review) return [];
  const chosen = new Map(
    reconcileReviewDecisions(blueprint, review).decisions.map((d) => [d.assumptionId, d]),
  );
  return blueprint.nodes.flatMap((node) =>
    (node.assumptions ?? []).flatMap((asked): First[] => {
      const decision = chosen.get(asked.id);
      if (!decision) return [];
      if (isPromoted(invariants, asked.id, decision)) return [];
      const { expectedFiles: files, id: nodeId, title } = node;
      const paths = toScope(files);
      const first = fromChoice(decision, asked.statement, decision.decidedAt, paths, locale);
      const again = {
        ...first.version,
        id: `${first.version.id}-${digest(first.version.at, 8)}`,
      };
      return [{ ...first, about: { nodeId, title, files }, said: [again] }];
    }),
  );
}

/** The last answer under each key, leaving out those that merely lapsed with their question. */
function lastDecisions(
  events: JournalEvent[],
  keyOf: (event: DecisionEvent) => string,
): Map<string, DecisionEvent> {
  const last = new Map<string, DecisionEvent>();
  for (const event of events) {
    if (event.kind === "decision" && event.change !== "invalidated") last.set(keyOf(event), event);
  }
  return last;
}

/**
 * Choices the owner has not replaced: the last one for its place in the plan and for its wording.
 * A plain approval is not worth keeping, asking again does no harm.
 */
function listStandingChoices(events: JournalEvent[]): DecisionEvent[] {
  const byWording = lastDecisions(events, decisionRuleId);
  const byPlace = lastDecisions(events, (event) => `${event.nodeId}\n${event.assumptionId}`);
  return Array.from(byPlace.values()).filter(
    (event) =>
      byWording.get(decisionRuleId(event)) === event &&
      (event.action === "override" || (event.action === "approve" && Boolean(event.note?.trim()))),
  );
}

/** Questions that are gone from the plan: written down as rules before, or still standing here. */
function fromPastDecisions(
  { events, ownEvents, invariants, blueprint, locale }: RuleSources,
  written: ReadonlyMap<string, RuleEvent[]>,
): First[] {
  const past = (event: DecisionEvent, paths: string[]): First =>
    fromChoice(event, event.statement, event.at, paths, locale);
  const own = new Set(ownEvents ?? events);
  // What another worktree still works on is not settled here before it was written down as well.
  const counts = (event: JournalEvent): boolean =>
    own.has(event) ||
    (event.kind === "decision" &&
      (written.get(decisionRuleId(event)) ?? []).some(
        ({ id }) => CHOICE_ID_RE.exec(id)?.[0] === choiceId(event),
      ));
  const writtenDown = Array.from(lastDecisions(events.filter(counts), decisionRuleId)).flatMap(
    ([ruleId, event]) => {
      const versions = written.get(ruleId) ?? [];
      const last = versions.at(-1);
      // What was erased must not be put together again from other records.
      return !last || versions.some(isErased) ? [] : [past(event, last.paths)];
    },
  );
  const asked = new Set(
    (blueprint?.nodes ?? [])
      .flatMap((node) => node.assumptions ?? [])
      .map(({ id, statement }) =>
        decisionRuleId({ assumptionId: id, statementHash: hashStatement(statement) }),
      ),
  );
  const kept = listStandingChoices(ownEvents ?? [])
    .filter(
      (event) =>
        !written.has(decisionRuleId(event)) && !isPromoted(invariants, event.assumptionId, event),
    )
    .map((event): First => {
      // Nobody can tell while the plan cannot be read.
      const isGone = Boolean(blueprint) && !asked.has(decisionRuleId(event));
      return { ...past(event, []), ...(isGone ? { hasLeftPlan: true } : {}) };
    });
  return [...writtenDown, ...kept];
}

interface NoteGroup {
  ruleId: string;
  text: string;
  /** Oldest first, also those the owner took back: the id must not change with them. */
  records: SignoffEvent[];
}

/** The same words on several milestones are one rule, called after the first time they were said. */
function groupNotes(events: JournalEvent[]): NoteGroup[] {
  const writtenAs = new Map<string, string>();
  const byText = new Map<string, SignoffEvent[]>();
  for (const event of events) {
    if (event.kind === "rule") {
      const isFirst = originOf(event.ruleId) === "note" && event.baseEventIds.length === 0;
      if (isFirst && !isErased(event)) writtenAs.set(event.text, event.ruleId);
    } else if (event.kind === "signoff" && event.note?.trim()) {
      // An older rework note is only about the rework, which the milestone itself shows.
      if (event.noteScope === undefined && event.action === "rework") continue;
      const text = event.note.trim();
      const records = byText.get(text) ?? [];
      records.push(event);
      byText.set(text, records);
    }
  }
  return Array.from(byText, ([text, records]) => ({
    ruleId: writtenAs.get(text) ?? `note:${records[0]!.id}`,
    text,
    records,
  }));
}

/**
 * The owner's own words, sent as they are until an agent works them into a rule. They may well
 * concern more than the milestone they were typed on, so they are never narrowed to its files.
 */
function fromNotes({ events, blueprint }: RuleSources): First[] {
  const withdrawn = findRetractions(events);
  const files = new Map((blueprint?.nodes ?? []).map((node) => [node.id, node.expectedFiles]));
  return groupNotes(events).flatMap(({ ruleId, text, records }): First[] => {
    const standing = records.filter(({ id }) => !withdrawn.has(id));
    // The last word on a milestone tells whether the owner still means it for later.
    const scopes = new Map(standing.map(({ nodeId, noteScope }) => [nodeId, noteScope]));
    const said = standing.filter(
      ({ nodeId, noteScope }) => noteScope !== "once" && scopes.get(nodeId) !== "once",
    );
    const last = said.at(-1);
    if (!last) return [];
    const firstId = ruleId.slice("note:".length);
    const versions = said.map(({ id, at }) =>
      firstVersion({ id: `note-${id}`, at, ruleId, label: shortName("NOTE", firstId), text }),
    );
    const { nodeId, title } = last;
    return [
      {
        version: { ...versions[0]!, id: `note-${firstId}` },
        about: { nodeId, title, files: files.get(nodeId) ?? [] },
        said: versions,
      },
    ];
  });
}

function fromLessons({ events }: RuleSources): First[] {
  const withdrawn = findRetractions(events);
  return events.flatMap((event): First[] => {
    if (event.kind !== "lesson" || !isOwnerLesson(event) || withdrawn.has(event.id)) return [];
    const { id, at, source, text, files } = event;
    const ruleId = `lesson:${id}`;
    const label = shortName("OLD", id);
    return [
      { version: firstVersion({ id: `old-${id}`, at, source, ruleId, label, text, paths: files }) },
    ];
  });
}

/** Erasing leaves a version without its text. */
const isErased = (version: RuleEvent): boolean => version.text === "";

/**
 * These ids are worked out from the content, so erasing a value elsewhere changes them. A version
 * that was written down and says the same is still that version, or a dropped rule would return.
 */
function keepWrittenId({ version, aliases }: First, written: RuleEvent[]): RuleEvent {
  const firsts = written.filter(({ baseEventIds }) => baseEventIds.length === 0);
  if (firsts.some(({ id }) => id === version.id)) return version;
  const wordings = (aliases ?? [version.text]).map((text) => text.trim());
  const limits = ({ status, paths, forbid }: RuleEvent) =>
    JSON.stringify([status, paths, forbid ?? []]);
  const same = firsts.find((known) =>
    isErased(known)
      ? known.at === version.at
      : wordings.includes(known.text) &&
        (originOf(version.ruleId) !== "context" || limits(known) === limits(version)),
  );
  return same ? { ...version, id: same.id } : version;
}

const contentOf = (version: RuleEvent): string => {
  const { status, title, text, paths, notFor, forbid } = version;
  return JSON.stringify([status, title, text, paths, notFor ?? "", forbid ?? []]);
};

/** The versions a version was written on top of, and whatever those were written on. */
function listAncestors(version: RuleEvent, byId: ReadonlyMap<string, RuleEvent>): Set<RuleEvent> {
  const found = new Set<RuleEvent>();
  const visit = ({ baseEventIds }: RuleEvent): void => {
    for (const id of baseEventIds) {
      const base = byId.get(id);
      if (!base || found.has(base)) continue;
      found.add(base);
      visit(base);
    }
  };
  visit(version);
  return found;
}

/**
 * The owner can change a decision at any time, which ends whatever was made of the earlier choice.
 * A new remark on the same choice does not: it stands next to the rule until somebody adds it.
 */
function findDecisionHeads(
  heads: RuleEvent[],
  versions: ReadonlyMap<string, RuleEvent>,
  latest: RuleEvent | undefined,
): RuleEvent[] {
  const choiceOf = ({ id }: RuleEvent) => CHOICE_ID_RE.exec(id);
  const chosen =
    latest ??
    Array.from(versions.values())
      .filter(choiceOf)
      .sort((a, b) => timeOf(a) - timeOf(b))
      .at(-1);
  if (!chosen) return heads;
  const [withRemark, choice] = choiceOf(chosen)!;
  const standing = heads.filter((head) => {
    const own = choiceOf(head);
    if (own) return own[0] === withRemark;
    const choices = Array.from(listAncestors(head, versions)).filter(choiceOf);
    const last = choices.sort((a, b) => a.revision - b.revision || timeOf(a) - timeOf(b)).at(-1);
    if (last && choiceOf(last)![1] !== choice) return false;
    // Dropped before the owner said more about it, so what was said now holds.
    const hasSeen = choices.some((version) => choiceOf(version)![0] === withRemark);
    return head.status !== "retired" || hasSeen || timeOf(head) > timeOf(chosen);
  });
  return standing.length > 0 ? standing : heads;
}

function findHeads({ origin, versions, chosen }: Draft): RuleEvent[] {
  const all = Array.from(versions.values());
  const builtOn = new Set(all.flatMap((version) => version.baseEventIds));
  const heads = all.filter((version) => !builtOn.has(version.id));
  return origin === "decision" ? findDecisionHeads(heads, versions, chosen) : heads;
}

const pickCurrent = (heads: RuleEvent[]): RuleEvent => {
  const inForce = heads.filter((head) => head.status === "active");
  return (inForce.length > 0 ? inForce : heads).reduce((best, head) =>
    timeOf(head) >= timeOf(best) ? head : best,
  );
};

const headFields = (heads: RuleEvent[]): Pick<Rule, "heads" | "current" | "base"> => ({
  heads,
  current: pickCurrent(heads),
  base: digest(heads.map((head) => head.id).sort(), 8),
});

function giveUniqueLabels(drafts: Draft[]): void {
  const taken = new Set<string>();
  for (const draft of [
    ...drafts.filter(({ isNamed }) => isNamed),
    ...drafts.filter(({ isNamed }) => !isNamed),
  ]) {
    let label = draft.label;
    for (let n = 2; taken.has(label.toLowerCase()); n += 1) label = `${draft.label}-${n}`;
    taken.add(label.toLowerCase());
    draft.label = label;
  }
}

/** Marks the rules that were taken over as a whole. Returns the heads nobody took over. */
function markMerged(rules: Rule[]): Map<Rule, RuleEvent[]> {
  const mergedInto = new Map<string, Rule>();
  for (const rule of rules) {
    for (const id of rule.heads.flatMap((head) => head.replacesIds ?? [])) mergedInto.set(id, rule);
  }
  const left = new Map<Rule, RuleEvent[]>();
  for (const rule of rules) {
    delete rule.replacedBy;
    const own = rule.heads.filter(({ id }) => (mergedInto.get(id) ?? rule) === rule);
    left.set(rule, own);
    if (own.length === 0) rule.replacedBy = mergedInto.get(rule.heads[0]!.id)!.label;
  }
  return left;
}

/** The rule that holds now what this one said: merged rules can be merged again. */
export function finalRule(rules: Rule[], rule: Rule): Rule {
  const passed = new Set<Rule>();
  let last = rule;
  while (last.replacedBy !== undefined && !passed.has(last)) {
    passed.add(last);
    last = findRule(rules, last.replacedBy) ?? last;
  }
  return last;
}

/** What the owner says again after it was dropped holds again, as the next version. */
function reviveRepeated(rules: Rule[], said: ReadonlyMap<string, RuleEvent[]>): boolean {
  let hasRevived = false;
  for (const rule of rules) {
    const final = finalRule(rules, rule);
    if (isInForce(final)) continue;
    const droppedAt = Math.max(...[...rule.heads, ...final.heads].map(timeOf));
    const again = said
      .get(rule.ruleId)
      ?.find(
        (version) =>
          timeOf(version) > droppedAt && rule.versions.every(({ id }) => id !== version.id),
      );
    if (!again) continue;
    const replacesIds = Array.from(new Set(rule.heads.flatMap((head) => head.replacesIds ?? [])));
    const version: RuleEvent = {
      ...again,
      label: rule.label,
      revision: Math.max(...rule.heads.map((head) => head.revision)) + 1,
      baseEventIds: rule.heads.map((head) => head.id),
      ...(replacesIds.length > 0 ? { replacesIds } : {}),
    };
    rule.versions.push(version);
    Object.assign(rule, headFields([version]));
    hasRevived = true;
  }
  return hasRevived;
}

export function deriveRules(sources: RuleSources): Rule[] {
  const written = new Map<string, RuleEvent[]>();
  for (const event of sources.events) {
    if (event.kind !== "rule") continue;
    written.set(event.ruleId, [...(written.get(event.ruleId) ?? []), event]);
  }

  const drafts = new Map<string, Draft>();
  const said = new Map<string, RuleEvent[]>();
  const draftOf = ({ ruleId, label }: RuleEvent): Draft => {
    const origin = originOf(ruleId);
    const draft = drafts.get(ruleId) ?? {
      ruleId,
      origin,
      label,
      isNamed: false,
      versions: new Map(),
    };
    drafts.set(ruleId, draft);
    return draft;
  };
  const addFirst = (first: First): void => {
    const version = keepWrittenId(first, written.get(first.version.ruleId) ?? []);
    const draft = draftOf(version);
    draft.versions.set(version.id, version);
    if (draft.origin === "decision") draft.chosen = version;
    if (first.about) draft.about = first.about;
    if (first.said) said.set(version.ruleId, first.said);
  };
  for (const first of [
    ...fromContext(sources, written),
    ...fromDecisions(sources),
    ...fromNotes(sources),
    ...fromLessons(sources),
  ]) {
    addFirst(first);
  }
  for (const first of fromPastDecisions(sources, written)) {
    const { ruleId } = first.version;
    if (drafts.has(ruleId)) continue;
    addFirst(first);
    if (first.hasLeftPlan) drafts.get(ruleId)!.hasLeftPlan = true;
  }
  // A first version that was written down wins over the one worked out: its text may be erased.
  for (const version of Array.from(written.values()).flat()) {
    const draft = draftOf(version);
    draft.versions.set(version.id, version);
    draft.label = version.label;
    draft.isNamed = true;
  }

  giveUniqueLabels(Array.from(drafts.values()));
  const brought = new Set(
    sources.invariants.filter((inv) => inv.cameWithRepository).map(contextRuleId),
  );
  const rules = Array.from(drafts.values(), (draft): Rule => {
    const { ruleId, label, origin, about, versions, hasLeftPlan } = draft;
    const heads = headFields(findHeads(draft));
    // Nobody here stands for a version of the system, also when it is one to go back to.
    const isBrought = brought.has(ruleId) && heads.current.source === "system";
    return {
      ruleId,
      label,
      origin,
      ...(about ? { about } : {}),
      ...(hasLeftPlan ? { hasLeftPlan } : {}),
      ...(isBrought ? { cameWithRepository: true } : {}),
      versions: Array.from(versions.values()).sort(
        (a, b) => a.revision - b.revision || timeOf(a) - timeOf(b),
      ),
      ...heads,
    };
  });
  let left: Map<Rule, RuleEvent[]>;
  do left = markMerged(rules);
  while (reviveRepeated(rules, said));
  // What was written after a merge stands alone; the text that was merged is not sent again.
  for (const [rule, heads] of left) {
    if (heads.length > 0 && heads.length < rule.heads.length) {
      Object.assign(rule, headFields(heads));
    }
  }
  return rules.sort((a, b) => timeOf(a.versions[0]!) - timeOf(b.versions[0]!));
}

export const isInForce = (rule: Rule): boolean =>
  rule.replacedBy === undefined && rule.heads.some((head) => head.status === "active");

/** For sorting: what the owner said comes before what came with the repository. */
export const ownFirst = (a: Rule, b: Rule): number =>
  Number(a.cameWithRepository ?? false) - Number(b.cameWithRepository ?? false);

/** The owner's own words, not yet worked into a rule by anyone. */
export const isOwnerWords = ({ current }: Rule): boolean => /^(?:note|old|ask)-/.test(current.id);

/** Something the owner said while working, which nobody has made a rule of. */
export const isHeard = ({ current }: Rule): boolean => current.status === "suggested";

/** Whether taking it over has to prove the caller read it: words as they were said never change. */
export const needsBaseToMerge = (rule: Rule): boolean => !isOwnerWords(rule) && !isHeard(rule);

/** Owner's words that are sent as they are until an agent works them into a rule. */
export const isUnsorted = (rule: Rule): boolean =>
  isOwnerWords(rule) && rule.current.status === "active";

/** The versions that disagree, newest first; empty when there is nothing to settle. */
export function listConflicts(rule: Rule): RuleEvent[] {
  if (rule.replacedBy !== undefined) return [];
  const byContent = new Map<string, RuleEvent>();
  for (const head of rule.heads) byContent.set(contentOf(head), head);
  if (byContent.size < 2) return [];
  return Array.from(byContent.values()).sort((a, b) => timeOf(b) - timeOf(a));
}

/** An agent that was reminded needs a moment before its silence means anything. */
const HEARD_GRACE_MS = 10 * 60 * 1000;

/** What people put around a request without changing what they ask for. */
const LEAD_RE =
  /^(?:(?:请|那么?|所以|还有|另外|你们?|大家|记住|记得|从今|以后|今后|往后|从现在起|从现在开始|(?:please|remember|from now on|from here on|going forward|always)(?![a-z]))[\s,，、:：]*)+/;
const TAIL_RE = /(?:[哦啊吧哈啦了]|\bplease)?[^\p{L}\p{N}]*$/u;

const gist = (sentence: string): string =>
  sentence
    .toLowerCase()
    .replace(LEAD_RE, "")
    .replace(TAIL_RE, "")
    .replace(/[^\p{L}\p{N}]+|都/gu, "");

/**
 * Whether a rule of the owner in force already says this, in its text or in the words it quotes.
 * Only a whole sentence counts: "error messages in Chinese" does not cover "everything in Chinese".
 * Asking once too often is a nuisance; taking a request for kept loses it.
 */
export function isKept(rules: Rule[], sentence: string): boolean {
  const said = gist(sentence);
  return (
    said !== "" &&
    rules
      .filter((rule) => isInForce(rule) && !rule.cameWithRepository)
      .flatMap(({ current }) => [current.text, current.quote ?? ""])
      .some((text) => [text, ...splitSentences(text)].some((kept) => gist(kept) === said))
  );
}

/** Whether something overheard still waits for somebody to make a rule of it. */
export const isWaiting = (rules: Rule[], heard: Rule): boolean =>
  // The rule it became may be gone by now.
  heard.current.status === "suggested" && !isInForce(finalRule(rules, heard));

/** What the owner asked for and no agent has written down, newest first. */
export function listForgotten(rules: Rule[], now = Date.now()): Rule[] {
  return rules
    .filter(
      (rule) =>
        rule.replacedBy === undefined &&
        isWaiting(rules, rule) &&
        now - timeOf(rule.current) > HEARD_GRACE_MS &&
        !isKept(rules, rule.current.text),
    )
    .sort((a, b) => timeOf(b.current) - timeOf(a.current));
}

export const sameContent = (a: RuleEvent, b: RuleEvent): boolean => contentOf(a) === contentOf(b);

/** What agents did to one rule since the owner last looked at it, as a single step. */
export interface RecentChange {
  ruleId: string;
  label: string;
  /** What `undo` needs, so that it never takes back something newer than what is shown. */
  base: string;
  /** What the owner last saw; missing for a rule that is new to them. */
  before?: RuleEvent;
  after: RuleEvent;
  /** Rules this change took over. */
  merged: { label: string; text: string }[];
  /** Everything that counts as read once the owner has read this. */
  versionIds: string[];
  /** Nothing changed it: the question it answers is gone, so the owner should know it holds. */
  hasLeftPlan?: true;
}

function findRecentChange(rule: Rule, rules: Rule[], seen: Set<string>): RecentChange[] {
  // Versions that disagree are shown as such, and settling them is the change to look at.
  if (rule.replacedBy !== undefined || listConflicts(rule).length > 0) return [];
  // The first version of a rule taken from elsewhere is nothing an agent did, but the owner has
  // to hear once that a choice outlived its question.
  const isKnown = (version: RuleEvent) =>
    seen.has(version.id) ||
    (!rule.hasLeftPlan &&
      (version.source === "human" ||
        (rule.origin !== "rule" && version.baseEventIds.length === 0)));
  const after = rule.current;
  if (isKnown(after)) return [];
  const before = rule.versions.filter(isKnown).at(-1);
  const taken = new Set(after.replacesIds ?? []);
  for (const id of before?.replacesIds ?? []) taken.delete(id);
  const merged = rules
    .filter((other) => other !== rule && other.versions.some((version) => taken.has(version.id)))
    .map(({ label, current }) => ({ label, text: current.text }));
  const isSame = before ? sameContent(before, after) : after.status === "retired";
  if (isSame && merged.length === 0) return [];
  return [
    {
      ruleId: rule.ruleId,
      label: rule.label,
      base: rule.base,
      ...(before ? { before } : {}),
      after,
      merged,
      versionIds: rule.versions.filter((version) => !isKnown(version)).map(({ id }) => id),
      ...(rule.hasLeftPlan ? { hasLeftPlan: rule.hasLeftPlan } : {}),
    },
  ];
}

/** What the owner has not looked at yet, newest first. `events` hold what the owner has seen. */
export function listRecentChanges(rules: Rule[], events: JournalEvent[]): RecentChange[] {
  const seen = new Set(events.flatMap((event) => (event.kind === "seen" ? event.targetIds : [])));
  return rules
    .flatMap((rule) => findRecentChange(rule, rules, seen))
    .sort((a, b) => timeOf(b.after) - timeOf(a.after));
}

/** Labels are typed by hand, so case does not matter; full ids work too. */
export function findRule(rules: Rule[], name: string): Rule | undefined {
  const wanted = name.trim().toLowerCase();
  return rules.find(({ label, ruleId }) =>
    [label, safeId(label), ruleId].some((known) => known.toLowerCase() === wanted),
  );
}

/** The journal records that hold the text of a rule: its versions and what it was taken from. */
export function listRuleRecords({ ruleId }: Rule, events: JournalEvent[]): string[] {
  const words = groupNotes(events).find((group) => group.ruleId === ruleId)?.text;
  const holdsText = (event: JournalEvent): boolean => {
    switch (event.kind) {
      case "rule":
        return event.ruleId === ruleId;
      case "signoff":
        return words !== undefined && event.note?.trim() === words;
      case "lesson":
        return ruleId === `lesson:${event.id}`;
      case "decision":
        return ruleId === decisionRuleId(event);
      default:
        return false;
    }
  };
  return events.filter(holdsText).map((event) => event.id);
}
