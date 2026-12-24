import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { ExampleCheck } from "./exampleCheck.js";
import { appendLines, LockBusyError, withFileLock } from "./fileStore.js";
import { maskKnownSecrets, maskKnownSecretsDeep } from "./knownSecrets.js";
import type { ReviewAction } from "./schema.js";
import { redactSecrets } from "./secretPatterns.js";

export type JournalSource = "human" | "agent" | "system";
export type AttemptResult = "failed" | "partial" | "worked";

interface JournalBase {
  id: string;
  at: string;
  source: JournalSource;
  branch?: string;
  worktree?: string;
}

export interface DecisionValue {
  action: ReviewAction;
  selectedOption?: string;
  note?: string;
}

export interface DecisionEvent extends JournalBase, DecisionValue {
  kind: "decision";
  /** baseline: imported when the journal was first enabled; invalidated: no longer in force. */
  change: "baseline" | "made" | "changed" | "invalidated";
  assumptionId: string;
  nodeId: string;
  statement: string;
  statementHash: string;
  previous?: DecisionValue;
  reason?: "statement_changed" | "node_removed";
}

export interface AttemptEvent extends JournalBase {
  kind: "attempt";
  result: AttemptResult;
  text: string;
  reason?: string;
  files: string[];
  nodeId?: string;
  /** Noticed by the program; nobody has said yet whether the approach really failed. */
  unconfirmed?: true;
}

export interface LessonEvent extends JournalBase {
  kind: "lesson";
  text: string;
  files: string[];
  nodeId?: string;
}

export interface MilestoneEvent extends JournalBase {
  kind: "milestone";
  iterationId: string;
  label: string;
  nodeIds: string[];
  /** Node id to title, so other branches can tell what was built. Absent in older records. */
  titles?: Record<string, string>;
  commitSha?: string;
}

/** A human verdict on a delivered milestone: "not satisfied" is not the same as "approach failed". */
export interface SignoffEvent extends JournalBase {
  kind: "signoff";
  action: "accepted" | "rework";
  nodeId: string;
  title: string;
  note?: string;
  /** Whether the note keeps applying or was about this delivery only. Absent in older records. */
  noteScope?: "standing" | "once";
}

/** What the owner says about the work as a whole, all of it each time. */
export interface NotesEvent extends JournalBase {
  kind: "notes";
  text: string;
}

export type RuleStatus = "active" | "retired" | "suggested";

/** One version of a standing rule. Each holds the whole text, so any of them reads on its own. */
export interface RuleEvent extends JournalBase {
  kind: "rule";
  ruleId: string;
  /** The name people and agents use, such as REQ-004. */
  label: string;
  revision: number;
  /** The versions this one was written on top of. */
  baseEventIds: string[];
  /** suggested: something the owner said that nobody has written down as a rule yet. */
  status: RuleStatus;
  title: string;
  text: string;
  /** Empty means the whole project. */
  paths: string[];
  notFor?: string;
  /** The owner's own words. */
  quote?: string;
  /** Words, or `/patterns/`, that newly added code must not contain. */
  forbid?: string[];
  /** Versions of other rules that were merged into this one and are no longer sent. */
  replacesIds?: string[];
  reason?: string;
}

/** One wording of an example. Like a rule version, each holds everything it says. */
export interface ExampleEvent extends JournalBase {
  kind: "example";
  exampleId: string;
  /** The name people and agents use, such as EX-001. */
  label: string;
  /** An agent can only propose; confirmed and retired are the owner's. */
  status: "proposed" | "confirmed" | "retired";
  title: string;
  check: ExampleCheck;
  /** `contentIdOf(check)` as it was written. When it no longer fits, a value in it was erased. */
  contentId: string;
  /** Files it guards; empty means the whole project. */
  paths: string[];
  /** The milestone it was made for. */
  about?: { nodeId: string; title: string };
  /** Rules it shows at work, each with the version it read at that time. */
  rules?: Array<{ ruleId: string; versionId: string }>;
  /** Only runs when somebody asks. */
  manualOnly?: true;
  /** What the owner said that asks for this wording. */
  quote?: string;
  reason?: string;
}

/** What the owner called a part of the project, or put together. */
export interface AreaEvent extends JournalBase {
  kind: "area";
  areaId: string;
  name: string;
  /** Folders as `dir/**`, and files. */
  paths: string[];
  status: "active" | "removed";
}

/** The owner has looked at these rule versions, or dealt with these verdicts. */
export interface SeenEvent extends JournalBase {
  kind: "seen";
  targetIds: string[];
}

export interface RetractEvent extends JournalBase {
  kind: "retract";
  targetId: string;
  reason?: string;
}

export type JournalEvent =
  | DecisionEvent
  | AttemptEvent
  | LessonEvent
  | MilestoneEvent
  | SignoffEvent
  | NotesEvent
  | RuleEvent
  | ExampleEvent
  | AreaEvent
  | SeenEvent
  | RetractEvent;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type JournalEventInput = DistributiveOmit<JournalEvent, "id" | "at"> & {
  id?: string;
  at?: string;
};

/** Kinds that are read elsewhere, or only say something about another record. */
type SideEvent = NotesEvent | RetractEvent | RuleEvent | ExampleEvent | AreaEvent | SeenEvent;

export interface JournalEntry {
  event: Exclude<JournalEvent, SideEvent>;
  /** Set when a human or agent withdrew this record. */
  retracted?: { retractId: string; at: string; reason?: string };
  /**
   * The later success or acceptance on the same milestone that settled this failed attempt or
   * rework. Sending the milestone back again makes its earlier failed attempts relevant again.
   */
  resolvedBy?: string;
}

export interface JournalReadResult {
  /** Without rules, examples and areas, which `rules.ts`, `examples.ts` and `areas.ts` work out. */
  entries: JournalEntry[];
  events: JournalEvent[];
  badLineCount: number;
  readError?: string;
}

export const MAX_TEXT = 1_000;
const MAX_WHOLE_TEXT = 10_000;
export const MAX_FILES = 30;
const JOURNAL_FILE = "journal.jsonl";

function cleanText(text: string): string {
  // Cut first: only the start is kept, and huge input would make the scan slow.
  const redacted = redactSecrets(text.slice(0, MAX_TEXT * 10)).trim();
  return redacted.length > MAX_TEXT ? `${redacted.slice(0, MAX_TEXT - 1)}…` : redacted;
}

/** For what the owner asked for: a requirement cut short would say something else. */
function cleanWhole(text: string): string {
  return redactSecrets(text.slice(0, MAX_WHOLE_TEXT)).trim();
}

/** A decision as it is kept here. */
export function cleanDecisionValue(value: DecisionValue): DecisionValue {
  return {
    action: value.action,
    ...(value.selectedOption ? { selectedOption: cleanText(value.selectedOption) } : {}),
    ...(value.note?.trim() ? { note: cleanText(value.note) } : {}),
  };
}

function cleanFiles(files: string[]): string[] {
  const unique = new Set(
    files.map((f) => cleanText(f.trim().replace(/\\/g, "/").replace(/^\.\//, ""))),
  );
  unique.delete("");
  return Array.from(unique).slice(0, MAX_FILES);
}

/** Paths somebody typed, as seen from the project folder. Throws an error that names a bad one. */
export function cleanPaths(raw: string[]): string[] {
  const paths = Array.from(
    new Set(
      raw.map((item) =>
        item
          .trim()
          .replace(/\\/g, "/")
          .replace(/^(?:\.\/)+/, ""),
      ),
    ),
  ).filter(Boolean);
  if (paths.some((item) => item === "." || item === "**" || item === "**/*")) return [];
  const bad = paths.find(
    (item) => item.includes("{") || path.isAbsolute(item) || item.split("/").includes(".."),
  );
  if (bad !== undefined) throw new Error(bad);
  if (paths.length > MAX_FILES) throw new Error(`${paths.length} > ${MAX_FILES}`);
  return paths;
}

interface GitLocation {
  dir: string;
  worktree: string;
  /** This worktree's own part of the repository data. */
  gitDir: string;
}

const gitLocationCache = new Map<string, GitLocation>();

export function runGit(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 5_000,
    // Whoever wrote a repository decides how many names it holds.
    maxBuffer: Number.POSITIVE_INFINITY,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/** Several PlanLens projects may live in one repository: key by sub-path. */
function journalFolderName(sub: string): string {
  return sub
    ? `${sub.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 60)}-${createHash("sha256").update(sub).digest("hex").slice(0, 8)}`
    : "";
}

/** Whether git has anything to look for here. Asking it takes a process of its own every time. */
function isInCheckout(folder: string): boolean {
  if (existsSync(path.join(folder, ".git"))) return true;
  const parent = path.dirname(folder);
  return parent !== folder && isInCheckout(parent);
}

/** Null without git. That is not remembered, because `git init` may come later. */
function resolveGitLocation(cwd: string): GitLocation | null {
  const key = path.resolve(cwd);
  const cached = gitLocationCache.get(key);
  if (cached) return cached;
  try {
    if (!isInCheckout(realpathSync(key))) return null;
    const [commonDir = "", topLevel = "", prefix = "", gitDir = ""] = runGit(cwd, [
      "rev-parse",
      "--git-common-dir",
      "--show-toplevel",
      "--show-prefix",
      "--git-dir",
    ]).split("\n");
    if (!commonDir) return null;
    const location = {
      dir: path.join(
        path.resolve(cwd, commonDir),
        "planlens",
        journalFolderName(prefix.replace(/\/$/, "")),
      ),
      worktree: path.basename(topLevel),
      gitDir: path.resolve(cwd, gitDir),
    };
    gitLocationCache.set(key, location);
    return location;
  } catch {
    return null;
  }
}

/** Shared by all worktrees of a repository and never part of a clone; null without git. */
export function sharedFolder(cwd: string): string | null {
  return resolveGitLocation(cwd)?.dir ?? null;
}

/** The branch that is checked out; empty on a detached HEAD, undefined without git. */
export function currentBranch(cwd: string): string | undefined {
  if (!resolveGitLocation(cwd)) return undefined;
  try {
    return runGit(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]).trim();
  } catch {
    return "";
  }
}

/** Whether any worktree recorded something for the project at `sub` in the checkout at `top`. */
export function hasSharedJournal(top: string, sub: string): boolean {
  const location = resolveGitLocation(top);
  if (!location) return false;
  const folder = journalFolderName(sub.split(path.sep).join("/"));
  return existsSync(path.join(location.dir, folder, JOURNAL_FILE));
}

/** What git tracks in folders like `.planlens/`, by project folder, for one state of the index. */
const tracked = new Map<string, { stamp: number; names: string[] }>();

function listTracked(cwd: string, { gitDir }: GitLocation): string[] {
  const index = statSync(path.join(gitDir, "index"), { throwIfNoEntry: false });
  const stamp = index?.mtimeMs ?? 0;
  const known = tracked.get(cwd);
  if (known?.stamp === stamp) return known.names;
  const names = runGit(cwd, ["ls-files", "-z", "--", ".*"]).split("\0").filter(Boolean);
  tracked.set(cwd, { stamp, names });
  return names;
}

/** Which file or link this is, whatever name it goes by. */
function identityOf(file: string): string | undefined {
  const found = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return found && `${found.dev}:${found.ino}`;
}

/**
 * Whether git tracks a file in which PlanLens keeps what was said and done here, or a link that
 * leads there. Then a clone brought it, and it must not speak for the owner of this computer.
 *
 * Names do not tell: for a Mac `.PlanLens/` and `.planlenſ/` are the same folder, which goes by the
 * name of whoever made it first. So everything git names is looked up on the disk.
 */
export function isFromRepository(cwd: string, file: string): boolean {
  const location = resolveGitLocation(cwd);
  if (!location || !existsSync(file)) return false;
  const parts = path.relative(cwd, file).split(path.sep);
  const way = parts.map((_part, i) => identityOf(path.join(cwd, ...parts.slice(0, i + 1))));
  const topOf = (name: string) => name.split("/", 1)[0]!;
  try {
    const names = listTracked(cwd, location);
    const tops = Array.from(new Set(names.map(topOf))).filter(
      (top) => identityOf(path.join(cwd, top)) === way[0],
    );
    return names.some(
      (name) => tops.includes(topOf(name)) && way.includes(identityOf(path.join(cwd, name))),
    );
  } catch {
    // The index is damaged, and no clone brings one like that.
    return false;
  }
}

/** Local fallback: non-git folders, and sandboxes where `.git` is read-only. */
export function getLocalJournalPath(cwd: string): string {
  return path.join(cwd, ".planlens", "memory", JOURNAL_FILE);
}

/**
 * The journal lives in the shared git directory so every worktree sees it, it
 * survives `git worktree remove`, and `git add` can never pick it up.
 */
export function getJournalPath(cwd: string): string {
  const location = resolveGitLocation(cwd);
  return location ? path.join(location.dir, JOURNAL_FILE) : getLocalJournalPath(cwd);
}

/**
 * Two agents changing rules or examples at once must see each other's change, or one of them is
 * lost. Throws a LockBusyError when the turn does not come.
 */
export function withJournalLock<T>(cwd: string, work: () => T): T {
  const shared = getJournalPath(cwd);
  const local = getLocalJournalPath(cwd);
  let hasStarted = false;
  const hold = (filePath: string): T =>
    withFileLock(
      filePath,
      () => {
        hasStarted = true;
        return work();
      },
      { mustHold: true },
    );
  try {
    return hold(shared);
  } catch (error) {
    if (hasStarted || shared === local || error instanceof LockBusyError) throw error;
    // Sandboxed agents often cannot write inside `.git`; their records go to the local file.
    return hold(local);
  }
}

function appendEvents(filePath: string, events: JournalEvent[]): void {
  appendLines(
    filePath,
    events.map((event) => JSON.stringify(event)),
    0o600,
  );
  try {
    if (statSync(filePath).mode & 0o077) chmodSync(filePath, 0o600);
  } catch {
    // The records are saved; tightening an older file's permissions is best effort.
  }
}

function normalizeEvent(cwd: string, rawInput: JournalEventInput): JournalEvent {
  const input = maskKnownSecretsDeep(cwd, {
    ...rawInput,
    branch: rawInput.branch ?? currentBranch(cwd),
    worktree: rawInput.worktree ?? resolveGitLocation(cwd)?.worktree,
  });
  const { branch, worktree } = input;
  const base = {
    id: input.id ?? `mem-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`,
    at: input.at ?? new Date().toISOString(),
    source: input.source,
    ...(branch ? { branch } : {}),
    ...(worktree ? { worktree } : {}),
  };
  switch (input.kind) {
    case "decision":
      return {
        ...base,
        kind: "decision",
        change: input.change,
        assumptionId: input.assumptionId,
        nodeId: input.nodeId,
        statement: cleanText(input.statement),
        statementHash: input.statementHash,
        ...cleanDecisionValue(input),
        ...(input.previous ? { previous: cleanDecisionValue(input.previous) } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      };
    case "attempt":
      return {
        ...base,
        kind: "attempt",
        result: input.result,
        text: cleanText(input.text),
        ...(input.reason?.trim() ? { reason: cleanText(input.reason) } : {}),
        files: cleanFiles(input.files),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        ...(input.unconfirmed ? { unconfirmed: true as const } : {}),
      };
    case "lesson":
      return {
        ...base,
        kind: "lesson",
        text: cleanText(input.text),
        files: cleanFiles(input.files),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
      };
    case "milestone":
      return {
        ...base,
        kind: "milestone",
        iterationId: input.iterationId,
        label: cleanText(input.label),
        nodeIds: input.nodeIds,
        ...(input.titles
          ? {
              titles: Object.fromEntries(
                Object.entries(input.titles).map(([id, title]) => [id, cleanText(title)]),
              ),
            }
          : {}),
        ...(input.commitSha ? { commitSha: input.commitSha } : {}),
      };
    case "signoff":
      return {
        ...base,
        kind: "signoff",
        action: input.action,
        nodeId: input.nodeId,
        title: cleanText(input.title),
        ...(input.note?.trim() ? { note: cleanWhole(input.note) } : {}),
        ...(input.noteScope ? { noteScope: input.noteScope } : {}),
      };
    case "notes":
      return { ...base, kind: "notes", text: cleanWhole(input.text) };
    case "rule":
      return {
        ...base,
        kind: "rule",
        ruleId: input.ruleId,
        label: input.label,
        revision: input.revision,
        baseEventIds: input.baseEventIds,
        status: input.status,
        title: cleanText(input.title),
        text: cleanWhole(input.text),
        paths: cleanFiles(input.paths),
        ...(input.notFor?.trim() ? { notFor: cleanText(input.notFor) } : {}),
        ...(input.quote?.trim() ? { quote: cleanText(input.quote) } : {}),
        ...(input.forbid?.length ? { forbid: input.forbid.map(redactSecrets) } : {}),
        ...(input.replacesIds?.length ? { replacesIds: input.replacesIds } : {}),
        ...(input.reason?.trim() ? { reason: cleanText(input.reason) } : {}),
      };
    case "example":
      return {
        ...base,
        kind: "example",
        exampleId: input.exampleId,
        label: input.label,
        status: input.status,
        title: input.title,
        // As it was checked. Cleaned like other texts, it would run as another command.
        check: input.check,
        contentId: input.contentId,
        paths: cleanFiles(input.paths),
        ...(input.about
          ? { about: { nodeId: input.about.nodeId, title: cleanText(input.about.title) } }
          : {}),
        ...(input.rules?.length ? { rules: input.rules } : {}),
        ...(input.manualOnly ? { manualOnly: true as const } : {}),
        ...(input.quote?.trim() ? { quote: cleanText(input.quote) } : {}),
        ...(input.reason?.trim() ? { reason: cleanText(input.reason) } : {}),
      };
    case "area":
      return {
        ...base,
        kind: "area",
        areaId: input.areaId,
        name: cleanText(input.name),
        paths: cleanFiles(input.paths),
        status: input.status,
      };
    case "seen":
      return { ...base, kind: "seen", targetIds: input.targetIds };
    case "retract":
      return {
        ...base,
        kind: "retract",
        targetId: input.targetId,
        ...(input.reason?.trim() ? { reason: cleanText(input.reason) } : {}),
      };
  }
}

export function appendJournalEvents(cwd: string, inputs: JournalEventInput[]): JournalEvent[] {
  if (inputs.length === 0) return [];
  const events = inputs.map((input) => normalizeEvent(cwd, input));
  const shared = getJournalPath(cwd);
  const local = getLocalJournalPath(cwd);
  if (shared !== local) {
    try {
      appendEvents(shared, events);
      return events;
    } catch {
      // Sandboxed agents often cannot write inside `.git`; readers merge both files.
    }
  }
  appendEvents(local, events);
  const ignorePath = path.join(path.dirname(local), ".gitignore");
  if (!existsSync(ignorePath)) writeFileSync(ignorePath, "*\n", { mode: 0o600 });
  return events;
}

const isString = (value: unknown): value is string => typeof value === "string";
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isStringRecord = (value: unknown): value is Record<string, string> =>
  isObject(value) && Object.values(value).every(isString);
const REVIEW_ACTIONS = new Set<unknown>(["approve", "override", "reject"]);
const ATTEMPT_RESULTS = new Set<unknown>(["failed", "partial", "worked"]);

const RULE_STATUSES = new Set<unknown>(["active", "retired", "suggested"]);
const EXAMPLE_STATUSES = new Set<unknown>(["proposed", "confirmed", "retired"]);
const AREA_STATUSES = new Set<unknown>(["active", "removed"]);
const isCheck = (value: unknown): boolean =>
  isObject(value) &&
  isObject(value.expect) &&
  (isString(value.run) || (isString(value.serve) && isObject(value.request)));
const isOptional = (value: unknown, check: (value: unknown) => boolean): boolean =>
  value === undefined || check(value);

const IS_VALID: Record<JournalEvent["kind"], (raw: Record<string, unknown>) => boolean> = {
  decision: (raw) =>
    isString(raw.assumptionId) &&
    isString(raw.nodeId) &&
    isString(raw.statement) &&
    isString(raw.statementHash) &&
    REVIEW_ACTIONS.has(raw.action),
  attempt: (raw) =>
    isString(raw.text) && isStringArray(raw.files) && ATTEMPT_RESULTS.has(raw.result),
  lesson: (raw) => isString(raw.text) && isStringArray(raw.files),
  milestone: (raw) =>
    isString(raw.iterationId) &&
    isString(raw.label) &&
    isStringArray(raw.nodeIds) &&
    isOptional(raw.titles, isStringRecord),
  signoff: (raw) =>
    isString(raw.nodeId) &&
    isString(raw.title) &&
    (raw.action === "accepted" || raw.action === "rework"),
  notes: (raw) => isString(raw.text),
  rule: (raw) =>
    isString(raw.ruleId) &&
    isString(raw.label) &&
    Number.isInteger(raw.revision) &&
    isStringArray(raw.baseEventIds) &&
    RULE_STATUSES.has(raw.status) &&
    isString(raw.title) &&
    isString(raw.text) &&
    isStringArray(raw.paths) &&
    isOptional(raw.notFor, isString) &&
    isOptional(raw.quote, isString) &&
    isOptional(raw.forbid, isStringArray) &&
    isOptional(raw.replacesIds, isStringArray),
  example: (raw) =>
    isString(raw.exampleId) &&
    isString(raw.label) &&
    EXAMPLE_STATUSES.has(raw.status) &&
    isString(raw.title) &&
    isCheck(raw.check) &&
    isString(raw.contentId) &&
    isStringArray(raw.paths) &&
    isOptional(raw.about, isStringRecord) &&
    isOptional(raw.rules, (rules) => Array.isArray(rules) && rules.every(isStringRecord)) &&
    isOptional(raw.quote, isString),
  area: (raw) =>
    isString(raw.areaId) &&
    isString(raw.name) &&
    isStringArray(raw.paths) &&
    AREA_STATUSES.has(raw.status),
  seen: (raw) => isStringArray(raw.targetIds),
  retract: (raw) => isString(raw.targetId),
};

function parseEvent(line: string): JournalEvent | "unknown-kind" | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  if (!isString(raw.id) || !isString(raw.at) || Number.isNaN(Date.parse(raw.at))) return null;
  if (!isString(raw.kind)) return null;
  if (!Object.hasOwn(IS_VALID, raw.kind)) return "unknown-kind";
  return IS_VALID[raw.kind as JournalEvent["kind"]](raw) ? (raw as unknown as JournalEvent) : null;
}

export function readJournal(cwd: string): JournalReadResult {
  const byId = new Map<string, JournalEvent>();
  let badLineCount = 0;
  let readError: string | undefined;
  const local = getLocalJournalPath(cwd);
  for (const filePath of new Set([getJournalPath(cwd), local])) {
    if (!existsSync(filePath)) continue;
    if (filePath === local && isFromRepository(cwd, local)) continue;
    let text: string;
    try {
      text = readFileSync(filePath, "utf8");
    } catch (err: unknown) {
      readError = `${filePath}: ${err instanceof Error ? err.message : String(err)}`;
      continue;
    }
    // Older records may hold a value that only became a known secret later.
    const holdsSecret = maskKnownSecrets(cwd, text) !== text;
    for (const line of text.split("\n")) {
      if (line.trim().length === 0) continue;
      const event = parseEvent(line);
      // Written by another version of PlanLens, which knows what it means.
      if (event === "unknown-kind") continue;
      if (!event) badLineCount += 1;
      // A record written again under its own id completes the earlier one.
      else byId.set(event.id, holdsSecret ? maskKnownSecretsDeep(cwd, event) : event);
    }
  }
  const events = Array.from(byId.values()).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return {
    entries: deriveEntries(events),
    events,
    badLineCount,
    ...(readError ? { readError } : {}),
  };
}

/**
 * Records made in this worktree. All worktrees of a repository share one history, and a new one may
 * reuse the folder name of a deleted one, so records older than the worktree are not its own.
 */
export function ownRecords(cwd: string, events: JournalEvent[]): JournalEvent[] {
  const location = resolveGitLocation(cwd);
  if (!location) return events;
  // Git writes this file once, when it adds a linked worktree.
  const link = statSync(path.join(location.gitDir, "commondir"), { throwIfNoEntry: false });
  const madeAt = link?.mtimeMs ?? 0;
  return events.filter(
    ({ worktree, at }) => !worktree || (worktree === location.worktree && Date.parse(at) >= madeAt),
  );
}

/**
 * Records made on the branch that is checked out, in whatever worktree. Two detached HEADs have no
 * name to tell them apart, so there only this worktree's own count. Without git all of them do.
 */
export function recordsOfBranch(
  cwd: string,
  events: JournalEvent[],
  branch = currentBranch(cwd),
): JournalEvent[] {
  if (branch === undefined) return events;
  if (branch === "") return ownRecords(cwd, events).filter((event) => event.branch === undefined);
  // Those without a worktree were made before there was a repository, and so before any branch.
  return events.filter((event) => event.branch === branch || event.worktree === undefined);
}

/** Withdrawn records by id. Withdrawing a withdrawal restores the original record. */
export function findRetractions(events: JournalEvent[]): Map<string, RetractEvent> {
  const retractions = new Map<string, RetractEvent>();
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.kind === "retract" && !retractions.has(event.id)) {
      retractions.set(event.targetId, event);
    }
  }
  return retractions;
}

/** Pure projection of the log: withdrawn and superseded records are flagged, never dropped. */
export function deriveEntries(events: JournalEvent[]): JournalEntry[] {
  const retractions = findRetractions(events);
  const handledBy = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "seen") for (const id of event.targetIds) handledBy.set(id, event.id);
  }
  const latestSuccess = new Map<string, string>();
  const sentBackAgain = new Set<string>();
  const entries: JournalEntry[] = [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i]!;
    if (event.kind === "retract" || event.kind === "seen" || event.kind === "notes") continue;
    if (event.kind === "rule" || event.kind === "example" || event.kind === "area") continue;
    const retraction = retractions.get(event.id);
    const entry: JournalEntry = { event };
    const handled = handledBy.get(event.id);
    if (handled) entry.resolvedBy = handled;
    if (retraction) {
      entry.retracted = {
        retractId: retraction.id,
        at: retraction.at,
        ...(retraction.reason ? { reason: retraction.reason } : {}),
      };
    } else if (!handled && (event.kind === "attempt" || event.kind === "signoff") && event.nodeId) {
      const succeeded =
        event.kind === "attempt" ? event.result === "worked" : event.action === "accepted";
      if (succeeded) {
        if (!latestSuccess.has(event.nodeId)) latestSuccess.set(event.nodeId, event.id);
      } else {
        const successId = latestSuccess.get(event.nodeId);
        if (!successId) {
          if (event.kind === "signoff") sentBackAgain.add(event.nodeId);
        } else if (event.kind === "signoff" || !sentBackAgain.has(event.nodeId)) {
          entry.resolvedBy = successId;
        }
      }
    }
    entries.push(entry);
  }
  return entries.reverse();
}
