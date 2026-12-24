import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { contentIdOf, type ExampleInput, ExampleProblem } from "./exampleCheck.js";
import { dropResults } from "./exampleResults.js";
import { deriveExamples, type Example, findExample, isHidden, listProposals } from "./examples.js";
import { LockBusyError } from "./fileStore.js";
import {
  appendJournalEvents,
  type ExampleEvent,
  type JournalEvent,
  type JournalEventInput,
  type JournalSource,
  MAX_FILES,
  MAX_TEXT,
  readJournal,
  withJournalLock,
} from "./journal.js";
import { eraseRecord, findTexts, listProjects } from "./memoryPurge.js";
import { loadRules, type RuleOptions } from "./ruleStore.js";
import { finalRule, findRule, isInForce, type Rule } from "./rules.js";
import { REDACTED } from "./secretPatterns.js";

export interface LoadedExamples {
  examples: Example[];
  events: JournalEvent[];
  /** The journal could not be read, so examples may be missing here. */
  readError?: string;
}

export interface ExampleDraft extends ExampleInput {
  /** The milestone it is made for. Without `paths` it guards the files of that milestone. */
  about?: { nodeId: string; title: string; expectedFiles?: string[] };
  source: JournalSource;
}

export interface ExampleTarget {
  /** Label or id. */
  id: string;
  /** `Example.base` of what the caller has read. */
  base?: string;
}

/** Fields left out keep what the example says now. */
export interface ExampleChange extends ExampleTarget, Partial<ExampleDraft> {
  source: JournalSource;
  /** What the owner said that asks for this wording. */
  quote?: string;
}

/** Where to look for rules when the plan is not in its usual place. */
type PlanOptions = Pick<RuleOptions, "planPath">;

type RuleReferences = NonNullable<ExampleEvent["rules"]>;
type NewVersion = Extract<JournalEventInput, { kind: "example" }>;

const LABEL_RE = /^EX-(\d+)/i;

/** Never throws. */
export function loadExamples(cwd: string): LoadedExamples {
  const { events, readError } = readJournal(cwd);
  return { examples: deriveExamples(events), events, ...(readError ? { readError } : {}) };
}

/** Nobody else changes examples while `work` runs. */
function withExamples<T>(cwd: string, work: (now: LoadedExamples) => T): T {
  try {
    return withJournalLock(cwd, () => {
      const now = loadExamples(cwd);
      if (now.readError) throw new ExampleProblem("unreadable", now.readError);
      return work(now);
    });
  } catch (error) {
    throw error instanceof LockBusyError ? new ExampleProblem("busy") : error;
  }
}

/** Written once more as it is shown, a wording with a hidden value would lose that for good. */
function refuseHidden(events: JournalEventInput[]): void {
  for (const event of events) {
    if (event.kind !== "example" || event.status === "retired" || !isHidden(event)) continue;
    throw new ExampleProblem("hidden", event.label);
  }
}

/** `plan` says what to write, knowing what is there. When it throws, nothing is written. */
const change = (cwd: string, plan: (now: LoadedExamples) => JournalEventInput[]): Example[] =>
  withExamples(cwd, (now) => {
    const events = plan(now);
    refuseHidden(events);
    appendJournalEvents(cwd, events);
    return loadExamples(cwd).examples;
  });

/** The example to change, once it is certain that the caller has read what it says now. */
export function requireRead(examples: Example[], name: string, base: string | undefined): Example {
  const example = findExample(examples, name);
  if (!example) {
    const known = examples.filter(({ isRetired }) => !isRetired).map(({ label }) => label);
    throw new ExampleProblem("unknown", `${name} (${known.join(", ")})`);
  }
  if (!base?.trim()) throw new ExampleProblem("needs-base", "", example);
  if (base.trim().toLowerCase() !== example.base) {
    throw new ExampleProblem("stale-base", base, example);
  }
  return example;
}

/** Changes a single example. Returns what is left of it. */
function changeOne(
  cwd: string,
  { id, base }: ExampleTarget,
  plan: (example: Example, events: JournalEvent[]) => JournalEventInput[],
): Example | undefined {
  let exampleId = "";
  const examples = change(cwd, (now) => {
    const example = requireRead(now.examples, id, base);
    exampleId = example.exampleId;
    return plan(example, now.events);
  });
  return findExample(examples, exampleId);
}

/** The journal would cut the rest off without telling anyone. */
function refuseLong(field: string, text = ""): void {
  if (text.trim().length <= MAX_TEXT) return;
  throw new ExampleProblem("too-long", `${field}: ${text.trim().length} > ${MAX_TEXT}`);
}

/** What a version says, without who wrote it, when and why. */
function wordingOf(version: ExampleEvent) {
  const { id, at, source, branch, worktree, status, reason, ...wording } = version;
  return wording;
}

/** What an agent writes is a proposal, what the owner writes is in force. */
const authorOf = (source: JournalSource): Pick<NewVersion, "source" | "status"> => ({
  source,
  status: source === "human" ? "confirmed" : "proposed",
});

function referTo(rules: Rule[], rule: Rule): RuleReferences[number] {
  const { ruleId, current } = finalRule(rules, rule);
  return { ruleId, versionId: current.id };
}

function findRules(cwd: string, names: string[], options: PlanOptions): RuleReferences {
  if (names.length === 0) return [];
  const { rules, warnings } = loadRules(cwd, { ...options, locale: "en" });
  const found = names.map((name) => {
    const rule = findRule(rules, name);
    if (rule) return referTo(rules, rule);
    // A rule kept in a file that cannot be read looks like one that does not exist.
    if (warnings.length > 0) throw new ExampleProblem("unreadable", warnings.join("\n"));
    const known = rules.filter(isInForce).map(({ label }) => label);
    throw new ExampleProblem("unknown-rule", `${name} (${known.join(", ")})`);
  });
  return Array.from(new Map(found.map((item) => [item.ruleId, item])).values());
}

/** The same rules as they read today. One that is gone stays as it was. */
function readAgain(cwd: string, known: RuleReferences, options: PlanOptions): RuleReferences {
  if (known.length === 0) return [];
  const { rules } = loadRules(cwd, { ...options, locale: "en" });
  return known.map((reference) => {
    const rule = findRule(rules, reference.ruleId);
    return rule ? referTo(rules, rule) : reference;
  });
}

/** A list too long to store stands for the whole project, which hides no change. */
function scopeOf({ paths, about }: ExampleDraft): string[] {
  const files = about?.expectedFiles ?? [];
  return paths ?? (files.length <= MAX_FILES ? files : []);
}

/**
 * Adds examples, all or none. One that does the same as an example that is already there is not
 * added again; the one that is there is returned for it.
 */
export function proposeExamples(
  cwd: string,
  items: ExampleDraft[],
  options: PlanOptions = {},
): Array<{ example: Example; isNew: boolean }> {
  const added: Array<{ exampleId: string; isNew: boolean }> = [];
  const examples = change(cwd, (now) => {
    const known = new Map(
      now.examples
        .filter(({ isRetired }) => !isRetired)
        .flatMap(({ exampleId, current, proposal }) =>
          [current, proposal ?? current].map(({ contentId }) => [contentId, exampleId] as const),
        ),
    );
    const numbers = now.events.map((event) =>
      event.kind === "example" ? Number(LABEL_RE.exec(event.label)?.[1] ?? 0) : 0,
    );
    let last = numbers.reduce((highest, number) => Math.max(highest, number), 0);
    return items.flatMap((item): NewVersion[] => {
      const contentId = contentIdOf(item.check);
      const existing = known.get(contentId);
      const exampleId = existing ?? `example:${randomBytes(6).toString("hex")}`;
      added.push({ exampleId, isNew: !existing });
      if (existing) return [];
      known.set(contentId, exampleId);
      last += 1;
      const { title, check, about, rules = [], source } = item;
      return [
        {
          kind: "example",
          exampleId,
          label: `EX-${String(last).padStart(3, "0")}`,
          ...authorOf(source),
          title,
          check,
          contentId,
          paths: scopeOf(item),
          ...(about ? { about: { nodeId: about.nodeId, title: about.title } } : {}),
          rules: findRules(cwd, rules, options),
        },
      ];
    });
  });
  return added.map(({ exampleId, isNew }) => ({
    example: findExample(examples, exampleId)!,
    isNew,
  }));
}

/** Everything the owner would see change. */
const contentOf = ({ current, proposal, isConfirmed, isRetired }: Example) => [
  isConfirmed,
  isRetired,
  wordingOf(current),
  proposal && wordingOf(proposal),
];

/** Writes the next wording of an example: a proposal from an agent, in force from the owner. */
export function changeExample(
  cwd: string,
  draft: ExampleChange,
  options: PlanOptions = {},
): Example {
  const { source, title, check, paths, about, rules, quote } = draft;
  refuseLong("quote", quote);
  return changeOne(cwd, draft, (example, events) => {
    // The owner changes what is in force; what still waits must not slip in along with that.
    const before = source === "human" ? example.current : (example.proposal ?? example.current);
    if (isHidden(before) && JSON.stringify(check ?? "").includes(REDACTED)) {
      throw new ExampleProblem("hidden", example.label, example);
    }
    const { quote: earlierQuote, rules: earlierRules, ...kept } = wordingOf(before);
    const contentId = check ? contentIdOf(check) : before.contentId;
    // Those words asked for the content they came with.
    const said = quote?.trim() || (contentId === before.contentId && earlierQuote);
    const shown = rules ? findRules(cwd, rules, options) : (earlierRules ?? []);
    const next: NewVersion = {
      ...kept,
      ...authorOf(source),
      ...(title ? { title } : {}),
      ...(check ? { check, contentId } : {}),
      ...(paths ? { paths } : {}),
      ...(about ? { about: { nodeId: about.nodeId, title: about.title } } : {}),
      ...(shown.length > 0 ? { rules: shown } : {}),
      ...(said ? { quote: said } : {}),
    };
    const written = { ...next, id: "next", at: new Date().toISOString() };
    const after = findExample(deriveExamples([...events, written]), example.exampleId)!;
    if (isDeepStrictEqual(contentOf(after), contentOf(example))) {
      throw new ExampleProblem("unchanged", example.label, example);
    }
    return [next];
  })!;
}

/** The owner puts examples in force as they were shown: what waits, or else what is there. */
export function confirmExamples(
  cwd: string,
  items: Array<{ id: string; base: string }>,
  options: PlanOptions = {},
): Example[] {
  const confirmed: string[] = [];
  const examples = change(cwd, (now) =>
    items.map(({ id, base }): NewVersion => {
      const example = requireRead(now.examples, id, base);
      const { exampleId, current, proposal, isConfirmed } = example;
      if (isConfirmed && !proposal) throw new ExampleProblem("unchanged", example.label, example);
      confirmed.push(exampleId);
      const wording = wordingOf(proposal ?? current);
      return {
        ...wording,
        ...authorOf("human"),
        rules: readAgain(cwd, wording.rules ?? [], options),
        // The owner's own setting, which a proposal may be too old to know.
        manualOnly: current.manualOnly,
      };
    }),
  );
  return confirmed.map((exampleId) => findExample(examples, exampleId)!);
}

/**
 * Takes an example away. An agent can only withdraw what was only proposed. The owner can refuse
 * the proposal, which leaves the confirmed wording in force, or retire the example. Without
 * `what`, that is the proposal as long as one waits. Returns what is left of it.
 */
export function dropExample(
  cwd: string,
  target: ExampleTarget & {
    source: JournalSource;
    what?: "proposal" | "example";
    reason?: string;
  },
): Example | undefined {
  const { source, reason } = target;
  refuseLong("reason", reason);
  const why = reason?.trim() ? { reason } : {};
  return changeOne(cwd, target, (example, events) => {
    const { exampleId, current, proposal, isConfirmed, isRetired, label } = example;
    const isWaiting = proposal !== undefined || !(isConfirmed || isRetired);
    const { what = isWaiting ? "proposal" : "example" } = target;
    if (source !== "human" && isConfirmed && what === "example") {
      throw new ExampleProblem("confirmed", label, example);
    }
    if (isRetired || (what === "proposal" && !isWaiting)) {
      throw new ExampleProblem("unchanged", label, example);
    }
    if (what === "example" && source === "human") {
      return [{ ...wordingOf(current), source, status: "retired", ...why }];
    }
    // Each of them, or the wording before the last would be back.
    return listProposals(events, exampleId).map((version) => ({
      kind: "retract",
      source,
      targetId: version.id,
      ...why,
    }));
  });
}

/** Whether an example only runs when somebody asks. The owner's setting, not a new wording. */
export function setManualOnly(cwd: string, target: ExampleTarget & { value: boolean }): Example {
  return changeOne(cwd, target, (example) => {
    const { current, isConfirmed, isRetired, label } = example;
    if (isRetired || Boolean(current.manualOnly) === target.value) {
      throw new ExampleProblem("unchanged", label, example);
    }
    return [
      {
        ...wordingOf(current),
        source: "human",
        status: isConfirmed ? "confirmed" : "proposed",
        manualOnly: target.value ? true : undefined,
      },
    ];
  })!;
}

/** Every record of an example, oldest first, also when it was taken back and is no longer listed. */
export function findExampleRecords(
  { examples, events }: Pick<LoadedExamples, "examples" | "events">,
  name: string,
): ExampleEvent[] {
  const records = events.flatMap((event) => (event.kind === "example" ? [event] : []));
  const wanted = name.trim().toLowerCase();
  const exampleId =
    findExample(examples, name)?.exampleId ??
    records.find(({ label }) => label.toLowerCase() === wanted)?.exampleId;
  return records.filter((record) => record.exampleId === exampleId);
}

/** Every text in a value like JSON. */
function listTexts(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(listTexts) : [];
}

/**
 * Erases the text of every wording of an example, which then never runs again, and what any
 * worktree knows about running it. Other files that hold a part of the text are only named.
 */
export function eraseExample(cwd: string, name: string): { left: string[]; unreadable: string[] } {
  return withExamples(cwd, (now) => {
    const records = findExampleRecords(now, name);
    const ids = new Set(records.map(({ id }) => id));
    const withdrawals = now.events.flatMap((event) =>
      event.kind === "retract" && ids.has(event.targetId) ? [event] : [],
    );
    for (const { id } of [...records, ...withdrawals]) eraseRecord(cwd, id);
    for (const { exampleId } of records.slice(0, 1)) {
      for (const project of listProjects(cwd)) dropResults(project, exampleId);
    }
    const texts = records.flatMap(({ title, check, quote, reason }) => {
      // Not the method: a word like DELETE is in many files that have nothing to do with it.
      const { method: _, ...request } = "request" in check ? check.request : { method: "" };
      return [title, quote, reason, ...listTexts({ ...check, request })];
    });
    return findTexts(cwd, [...texts, ...withdrawals.map(({ reason }) => reason)]);
  });
}
