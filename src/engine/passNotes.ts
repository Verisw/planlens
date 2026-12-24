import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  askGit,
  type CodeState,
  contentOf,
  type Files,
  isBroughtAlong,
  listDifferent,
  readCommitted,
  shortHash,
} from "./codeHash.js";
import {
  type FileChange,
  findBranchWith,
  findInHistory,
  findLatestMade,
  findWorktreeWith,
  hadOnce,
  listApplied,
  listKept,
  listWithWork,
  readPlaces,
  readTakes,
  type Take,
} from "./commitHistory.js";
import { createExclusive, withFileLock } from "./fileStore.js";
import { getBranchMergeBase } from "./gitInspector.js";
import { matcherOf } from "./glob.js";
import { currentBranch, isFromRepository, sharedFolder } from "./journal.js";
import { realFolder } from "./projectRoot.js";
import { atomicWriteJson } from "./schema.js";

/**
 * Where a guard counts: an example, or the check of a milestone, that passed once and has to go on
 * passing. All worktrees and branches see it, but the work it is about may only be on some of them,
 * and a failure says nothing where it is not. A guard that passed in this worktree counts, unless
 * the work can be shown to be kept somewhere else and not here: on another branch, in a stash, or
 * in another worktree. Where it never passed, the work has to be found here first. What is noted at
 * every pass tells, together with what git knows about commits.
 */

/** Files by path from the top of the repository, with their content afterwards: empty when gone. */
type Work = Record<string, string>;

/** By an id made from the content, because many guards pass on the same code. */
interface Contents {
  works: Record<string, Work>;
  /** Names of what was there and git does not bring along. */
  setups: Record<string, string[]>;
  /** What was not committed. Only the worktree where it passed needs to know. */
  opens?: Record<string, FileChange[]>;
}

/** The latest pass of a guard in this worktree. */
interface Pass {
  at: string;
  /** Empty on a detached HEAD. */
  branch: string;
  /** The commit that was checked out; none in a repository without any. */
  head?: string;
  /** `CodeState.id` of what passed. */
  codeId: string;
  /** What of the work that commit did not have. */
  open: string;
  /** The work since the branch began. Missing when there was too much of it. */
  work?: string;
  setup: string;
  /** Other worktrees do not know it yet, because a sandbox forbade writing there. */
  isUnshared?: true;
}

/** The check of a milestone that failed here, and what it takes to try it again on the same code. */
interface Miss {
  at: string;
  codeId?: string;
  /** `identifySetup` of then, where it has never passed. */
  setupId?: string;
  /** What this worktree lacks, unlike those where it passes. */
  names?: string[];
  /** Its own files, by `hashCovered`, where its work seems to be somewhere else. */
  ownId?: string;
}

interface OwnNotes extends Contents {
  opens: Record<string, FileChange[]>;
  passes: Record<string, Pass>;
  /** Only of milestones. An example keeps it in its record. */
  misses: Record<string, Miss>;
}

/** What all worktrees know about a guard. */
interface Noted {
  /** Commits that hold it, the first on each line only, and the branch each was seen on. */
  commits: Record<string, string>;
  /** Work that passed, by its id, and where it did last. */
  works: Record<string, { folder: string; branch: string; head?: string }>;
  /** What was there at every pass. */
  setup?: string;
}

interface SharedNotes extends Contents {
  guards: Record<string, Noted>;
}

/** More than anybody writes for one thing. The commit that holds it is noted all the same. */
const MAX_FILES = 300;

const ownFile = (cwd: string): string => path.join(cwd, ".planlens", "memory", "passes.json");
const sharedFile = (folder: string): string => path.join(folder, "passes.json");

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

function readNotes<T extends Contents>(file: string, empty: T): T {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as T;
    if (Object.keys(empty).every((name) => isObject(raw[name as keyof T]))) return raw;
  } catch {
    // Nothing has passed yet.
  }
  return empty;
}

const readOwn = (cwd: string): OwnNotes => {
  const empty = { works: {}, setups: {}, opens: {}, passes: {}, misses: {} };
  return isFromRepository(cwd, ownFile(cwd)) ? empty : readNotes(ownFile(cwd), empty);
};
const readShared = (folder: string): SharedNotes =>
  readNotes(sharedFile(folder), { works: {}, setups: {}, guards: {} });

/** Contents nobody refers to any more are dropped along the way. */
function changeNotes<T extends Contents>(
  file: string,
  read: () => T,
  listUsed: (notes: T) => Array<string | undefined>,
  change: (notes: T) => void,
): void {
  withFileLock(file, () => {
    const notes = read();
    const before = JSON.stringify(notes);
    change(notes);
    const used = new Set(listUsed(notes));
    const keep = <V>(table: Record<string, V>) =>
      Object.fromEntries(Object.entries(table).filter(([id]) => used.has(id)));
    const { works, setups, opens } = notes;
    const kept = { works: keep(works), setups: keep(setups), ...(opens && { opens: keep(opens) }) };
    const after = { ...notes, ...kept };
    if (JSON.stringify(after) !== before) atomicWriteJson(file, after);
  });
}

function changeOwn(cwd: string, change: (notes: OwnNotes) => void): void {
  const listUsed = ({ passes }: OwnNotes) =>
    Object.values(passes).flatMap(({ open, work, setup }) => [open, work, setup]);
  try {
    changeNotes(ownFile(cwd), () => readOwn(cwd), listUsed, change);
    createExclusive(path.join(path.dirname(ownFile(cwd)), ".gitignore"), "*\n");
  } catch {
    // Without a note a pass still counts where it was, and the rest is found out again.
  }
}

/** False when a sandbox forbids it. */
function changeShared(folder: string, change: (notes: SharedNotes) => void): boolean {
  const listUsed = ({ guards }: SharedNotes) =>
    Object.values(guards).flatMap(({ works, setup }) => [...Object.keys(works), setup]);
  try {
    changeNotes(sharedFile(folder), () => readShared(folder), listUsed, change);
    return true;
  } catch {
    return false;
  }
}

/** Guards that passed here on work nobody had committed. A commit made since then may hold it. */
export async function listUnsettled(cwd: string): Promise<Set<string>> {
  const { passes, opens } = readOwn(cwd);
  const open = Object.entries(passes).filter(([, pass]) => opens[pass.open]?.length);
  if (open.length === 0) return new Set();
  const { head } = await readHead(cwd);
  return new Set(open.filter(([, pass]) => pass.head !== head).map(([key]) => key));
}

/** Whether a guard last passed here on a commit that held all of the files it is about. */
export async function readKept(cwd: string): Promise<(key: string, paths: string[]) => boolean> {
  const { passes, opens } = readOwn(cwd);
  if (Object.keys(passes).length === 0) return () => false;
  const { prefix } = await readHead(cwd);
  return (key, paths) => {
    const { head, open } = passes[key] ?? {};
    if (head === undefined || open === undefined) return false;
    const covers = matcherOf(paths);
    return !(opens[open] ?? []).some(
      ({ file }) => file.startsWith(prefix) && covers(file.slice(prefix.length)),
    );
  };
}

function put<V>(table: Record<string, V>, value: V): string {
  const id = shortHash(JSON.stringify(value));
  table[id] = value;
  return id;
}

interface CheckedOut {
  /** The project folder of this worktree, as results name it, and as in `CodeState`. */
  here: string;
  prefix: string;
  /** None before the first commit. */
  head?: string;
  /** Empty on a detached HEAD. */
  branch: string;
}

async function readHead(cwd: string): Promise<CheckedOut> {
  const names = ["--show-prefix", "HEAD", "--symbolic-full-name", "HEAD"];
  const { stdout, exitCode } = await askGit(cwd, ["rev-parse", ...names]);
  const [prefix = "", head = "", name = ""] = stdout.split("\n");
  const place = { here: realFolder(cwd), prefix };
  if (exitCode !== 0) return { ...place, branch: currentBranch(cwd) ?? "" };
  const branch = name.startsWith("refs/heads/") ? name.slice("refs/heads/".length) : "";
  return { ...place, head, branch };
}

const NO_FILES: Files = new Map();
const readFiles = async (cwd: string, commit: string | undefined): Promise<Files> =>
  commit === undefined ? NO_FILES : readCommitted(cwd, commit);

/** What was changed since a commit, up to another one or in the folder. New files come last. */
async function listChanges(
  cwd: string,
  [from, to]: [from: string | undefined, to?: string],
  after: Files,
  leftOut = new Set<string>(),
): Promise<FileChange[]> {
  const before = await readFiles(cwd, from);
  const changes = Object.entries(listDifferent(before, after))
    .filter(([file]) => !leftOut.has(file))
    .slice(0, MAX_FILES)
    .map(([file, id]) => ({ file, before: contentOf(before, file), after: id }));
  if (from === undefined || !changes.some((change) => change.before && change.after))
    return changes;
  const places = await readPlaces(cwd, to ? [from, to] : [from]);
  return changes.map((change) => {
    const own = places.get(change.file);
    return own ? { ...change, places: own } : change;
  });
}

const without = (work: Work, files: Set<string>): Work =>
  Object.fromEntries(Object.entries(work).filter(([file]) => !files.has(file)));

/** New files somebody left out of a commit on purpose: drafts, and what a tool wrote. */
async function listLeftOut(
  cwd: string,
  { topLevel, all }: CodeState,
  inHead: Files,
): Promise<Set<string>> {
  const added = [...all.keys()].filter((file) => !inHead.has(file));
  if (added.length === 0) return new Set();
  const latest = await findLatestMade(cwd);
  const isOlder = (file: string) => {
    const info = statSync(path.join(topLevel, file), { throwIfNoEntry: false });
    return info !== undefined && Math.floor(Math.max(info.mtimeMs, info.ctimeMs) / 1000) < latest;
  };
  return new Set(added.filter(isOlder));
}

/** What there is to note about a pass on this code. */
interface Facts {
  branch: string;
  head?: string;
  codeId: string;
  open: FileChange[];
  work?: Work;
  setup: string[];
}

async function readFacts(
  cwd: string,
  code: CodeState,
  { head, branch }: CheckedOut,
): Promise<Facts> {
  const [inHead, began] = await Promise.all([readFiles(cwd, head), getBranchMergeBase(cwd)]);
  const leftOut = await listLeftOut(cwd, code, inHead);
  const start = began && began !== head ? await readFiles(cwd, began) : inHead;
  const work = without(listDifferent(start, code.all), leftOut);
  // Packages, single files, and folders of generated files.
  const needOf = (name: string) => (!name.endsWith("/") ? 1 : isBroughtAlong(name) ? 0 : 2);
  const byNeed = [...code.present].sort((a, b) => needOf(a) - needOf(b));
  return {
    branch,
    ...(head ? { head } : {}),
    codeId: code.id,
    open: await listChanges(cwd, [head], code.all, leftOut),
    ...(Object.keys(work).length > MAX_FILES ? {} : { work }),
    setup: byNeed.slice(0, MAX_FILES),
  };
}

/** Of the code that passed last, by project: examples run one after the other on the same. */
const latestFacts = new Map<string, { about: string; facts: Promise<Facts> }>();

async function factsOf(cwd: string, code: CodeState): Promise<Facts> {
  const checkedOut = await readHead(cwd);
  const about = [code.id, checkedOut.head, checkedOut.branch, ...code.present].join("\n");
  const known = latestFacts.get(cwd);
  if (known?.about === about) return known.facts;
  const facts = readFacts(cwd, code, checkedOut);
  latestFacts.set(cwd, { about, facts });
  facts.catch(() => latestFacts.delete(cwd));
  return facts;
}

interface Shareable extends Omit<Facts, "open" | "codeId"> {
  key: string;
  /** Everything that passed is in the commit. */
  isWhole: boolean;
}

/** Tells the other worktrees. False when a sandbox forbids it. */
async function share(cwd: string, folder: string, passes: Shareable[]): Promise<boolean> {
  const { guards } = readShared(folder);
  const commitsOf = ({ key }: Shareable) => Object.keys(guards[key]?.commits ?? {});
  const known = new Set<Shareable>();
  for (const head of new Set(passes.flatMap((pass) => pass.head ?? []))) {
    const own = passes.filter((pass) => pass.head === head);
    const found = await findInHistory(cwd, head, own.flatMap(commitsOf), { isExact: true });
    // What descends from a commit that holds it does so as well.
    const isKnown = (pass: Shareable) => commitsOf(pass).some((commit) => found.has(commit));
    for (const pass of own.filter(isKnown)) known.add(pass);
  }
  const here = realFolder(cwd);
  return changeShared(folder, (notes) => {
    for (const pass of passes) {
      const { key, head, branch, isWhole, work = {}, setup } = pass;
      const noted = notes.guards[key] ?? { commits: {}, works: {} };
      notes.guards[key] = noted;
      const always = noted.setup === undefined ? setup : (notes.setups[noted.setup] ?? []);
      noted.setup = put(
        notes.setups,
        always.filter((name) => setup.includes(name)),
      );
      if (known.has(pass)) continue;
      if (isWhole && head) noted.commits[head] = branch;
      // Nobody needs what it was before the work went on.
      for (const [id, place] of Object.entries(noted.works)) {
        if (place.folder === here && place.head === head) delete noted.works[id];
      }
      if (Object.keys(work).length > 0) {
        noted.works[put(notes.works, work)] = { folder: here, branch, head };
      }
    }
  });
}

/** Remembers that these passed on `code`, here and for all worktrees. */
export async function notePass(cwd: string, keys: string[], code: CodeState): Promise<void> {
  const folder = sharedFolder(cwd);
  if (!folder || keys.length === 0) return;
  const at = new Date().toISOString();
  const facts = await factsOf(cwd, code).catch(() => undefined);
  // Without a note a pass still counts where it was.
  if (!facts) return;
  const { open, codeId, ...known } = facts;
  const { passes, opens } = readOwn(cwd);
  // Where the work of an earlier pass went has to be known before a new one takes its place.
  const moved = keys.filter((key) => {
    const pass = passes[key];
    const isOther = pass && pass.head !== facts.head && pass.codeId !== codeId;
    return isOther && opens[pass.open]?.length !== 0;
  });
  const guards = moved.map((key) => ({ key, hasPassed: true }));
  await locateGuards(cwd, guards, async () => code, { mayNote: true });

  const isWhole = open.length === 0;
  const news = keys.map((key): Shareable => ({ ...known, key, isWhole }));
  const isShared = await share(cwd, folder, news);
  changeOwn(cwd, (notes) => {
    const { work, setup, ...where } = known;
    for (const key of keys) {
      notes.passes[key] = {
        at,
        ...where,
        codeId,
        open: put(notes.opens, open),
        ...(work ? { work: put(notes.works, work) } : {}),
        setup: put(notes.setups, setup),
        ...(isShared ? {} : { isUnshared: true }),
      };
      delete notes.misses[key];
    }
  });
}

/** Tells the other worktrees what they do not know yet. */
async function shareRest(cwd: string, folder: string, own: OwnNotes): Promise<void> {
  const rest = Object.entries(own.passes).filter(([, { isUnshared }]) => isUnshared);
  if (rest.length === 0) return;
  const passes = rest.map(([key, { branch, head, open, work, setup }]) => ({
    ...{ key, branch, head, isWhole: own.opens[open]?.length === 0 },
    work: own.works[work ?? ""],
    setup: own.setups[setup] ?? [],
  }));
  if (!(await share(cwd, folder, passes))) return;
  changeOwn(cwd, (notes) => {
    for (const [key, { at }] of rest) {
      if (notes.passes[key]?.at === at) delete notes.passes[key].isUnshared;
    }
  });
}

/** Without a miss the code is to blame, and an earlier note is out of date. */
export function noteMiss(cwd: string, key: string, miss: Miss | undefined): void {
  if (!miss && !readOwn(cwd).misses[key]) return;
  changeOwn(cwd, (notes) => {
    if (miss) notes.misses[key] = miss;
    else delete notes.misses[key];
  });
}

/** By the key of the guard. */
export const readMisses = (cwd: string): Record<string, Miss> => readOwn(cwd).misses;

export const hasPassedHere = (cwd: string, key: string): boolean =>
  readOwn(cwd).passes[key] !== undefined;

/**
 * What was there wherever it passed and is not here: packages, and files such as `.env`. A folder
 * of generated files is only missed when `text`, how it runs and what it printed, names it.
 */
export function listMissing(cwd: string, key: string, text: string): string[] {
  const folder = sharedFolder(cwd);
  if (!folder) return [];
  const { guards, setups } = readShared(folder);
  const missing = (setups[guards[key]?.setup ?? ""] ?? []).filter(
    (name) => !existsSync(path.join(cwd, name)),
  );
  const brought = missing.filter(isBroughtAlong);
  if (brought.length > 0) return brought.map((name) => name.replace(/\/$/, ""));
  const isNamed = (name: string) => {
    const folderName = path.basename(name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\w.-])${folderName}/`).test(text);
  };
  return missing.filter(isNamed).map((name) => name.replace(/\/$/, ""));
}

interface Guard {
  key: string;
  /** This worktree has a result that says so, though nothing may be noted about it. */
  hasPassed: boolean;
  /** Of work that never passed: the commit its latest result is about. */
  ranAt?: string;
  /** The files it is about, from the project folder, as far as somebody wrote them down. */
  paths?: string[];
}

export interface Whereabouts {
  /** Undefined when it never passed anywhere. */
  isHere?: boolean;
  /** Another branch that has it, as far as that is known. */
  branch?: string;
}

const once = <T>(work: () => Promise<T>): (() => Promise<T>) => {
  let answer: Promise<T> | undefined;
  return () => {
    answer ??= work();
    return answer;
  };
};

type Afterwards = Pick<FileChange, "file" | "after">;

/** All files are as they were after the work. Where it only removed some, that says nothing. */
const isIn = (files: Files, work: Afterwards[]): boolean =>
  work.every(({ file, after }) => contentOf(files, file) === after) &&
  work.some(({ after }) => after !== "");

/** What is asked about one checkout, each thing once and only when it is needed. */
interface Checkout extends CheckedOut {
  cwd: string;
  mayNote: boolean;
  inHead: () => Promise<Files>;
  /** The code as it is; undefined when git cannot read it. */
  now: () => Promise<CodeState | undefined>;
  /** Commits made in this folder since the earliest pass, and what is stashed. */
  takes: () => Promise<{ made: Take[]; stashes: Take[] }>;
  /** Whether a branch, a remote branch or a tag has it. */
  isKept: (commit: string) => Promise<boolean>;
}

function openCheckout(known: Omit<Checkout, "takes" | "isKept">, asked: Asked[]): Checkout {
  const { cwd } = known;
  const passes = asked.flatMap(({ pass }) => pass ?? []);
  const since = new Date(Math.min(Date.now(), ...passes.map(({ at }) => Date.parse(at))));
  const heads = passes.flatMap((pass) => pass.head ?? []);
  const commits = new Set([...heads, ...asked.flatMap((guard) => guard.commits)]);
  const kept = once(() => listKept(cwd, [...commits]));
  return {
    ...known,
    takes: once(() => readTakes(cwd, since)),
    isKept: async (commit) =>
      (await (commits.has(commit) ? kept() : listKept(cwd, [commit]))).has(commit),
  };
}

/** Where some work is. */
interface Fate extends Whereabouts {
  /** It was here, and nobody has it any more. */
  isLost?: true;
  /** A commit that has all of it, as far as anybody added it. */
  heldBy?: string;
}

const HERE: Fate = { isHere: true };
const AWAY: Fate = { isHere: false };

/** Undefined when nobody has the commit any more. */
async function findCommit(
  { cwd, head, branch, mayNote, isKept }: Checkout,
  commit: string,
  madeOn?: string,
): Promise<Fate | undefined> {
  if (head && (await findInHistory(cwd, head, [commit], { mayNote })).size > 0) return HERE;
  if (!(await isKept(commit))) return undefined;
  const isOther = madeOn && madeOn !== branch;
  return { ...AWAY, branch: isOther ? madeOn : await findBranchWith(cwd, commit) };
}

/** The first stash that took any of these changes from the folder, and which. */
async function findStash(
  cwd: string,
  base: string | undefined,
  changes: FileChange[],
  stashes: Take[],
): Promise<{ id: string; files: FileChange[] } | undefined> {
  for (const { id, before, after } of stashes) {
    const found = await listWithWork(cwd, base, changes, after, id);
    // What was committed by then is in that commit. Nobody gets it back from the stash.
    const earlier = await listWithWork(cwd, base, found, before, `${id}^`);
    const files = found.filter((change) => !earlier.includes(change));
    if (files.length > 0) return { id, files };
  }
  return undefined;
}

/** What became of changes that lay in this folder when a guard passed. */
async function followChanges(
  checkout: Checkout,
  pass: Pass,
  /** Since which commit. */
  base: string | undefined,
  changes: FileChange[],
  /** The first commit that had them, when nobody has that any more. */
  dropped?: string,
): Promise<Fate> {
  const { cwd, branch } = checkout;
  const now = (await checkout.now())?.all;
  if (!now) return HERE;
  // Nobody has taken what still lies there as it was.
  const missing = changes.filter(({ file, after }) => contentOf(now, file) !== after);
  let left = missing;
  const { made, stashes } = missing.length > 0 ? await checkout.takes() : { made: [], stashes: [] };
  const stash = await findStash(cwd, base, missing, stashes);
  /** Those of the rest that have the work in them in a commit, or as they lie in the folder. */
  const listTaken = async (versions: Files, commit?: string): Promise<FileChange[]> => {
    const found = await listWithWork(cwd, base, left, versions, commit);
    if (!stash) return found;
    const stashed = found.filter((change) => stash.files.includes(change));
    const applied = await listApplied(cwd, stash.id, stashed, commit);
    return found.filter((change) => !stashed.includes(change) || applied.includes(change));
  };
  const drop = (files: FileChange[]) => {
    left = left.filter((change) => !files.includes(change));
  };

  /** New files can be left out on purpose. */
  const isAll = (files: FileChange[]): boolean =>
    files.length > 0 && changes.every((it) => it.before === "" || files.includes(it));

  let gone = dropped;
  let heldBy: string | undefined;
  // The log only knows seconds. What came before the commit it passed on is older in any case.
  const second = Math.floor(Date.parse(pass.at) / 1000);
  const from = made.map(({ id }) => id).lastIndexOf(pass.head ?? "") + 1;
  for (const { id, after } of made.slice(from).filter(({ at }) => at >= second)) {
    const taken = await listTaken(after, id);
    if (taken.length === 0) continue;
    const fate = await findCommit(checkout, id);
    // Without places nobody can tell for sure whether a commit has the work.
    const sure = taken.filter((it) => it.places !== undefined || after.get(it.file) === it.after);
    if (!fate) gone ??= id;
    else if (isAll(sure)) heldBy ??= id;
    if (fate?.isHere === false) return { ...fate, heldBy };
    if (fate) drop(taken);
  }
  // A new file that a commit left out is none of the work.
  if (left.length < missing.length) drop(left.filter(({ before }) => before === ""));
  const committed = await checkout.inHead();
  if (left.length === 0) {
    const isTaken = (it: FileChange) => missing.includes(it) && it.places !== undefined;
    const isIn = (it: FileChange) => contentOf(committed, it.file) === it.after || isTaken(it);
    if (isAll(changes.filter(isIn))) heldBy ??= checkout.head;
    return { ...HERE, heldBy };
  }

  // What is changed here in the same place is being worked on.
  const isOpen = ([file, id]: [string, string]) => contentOf(committed, file) !== id;
  drop(await listTaken(new Map([...now].filter(isOpen))));
  if (left.length === 0) return HERE;
  if (stash?.files.some((change) => left.includes(change))) return { ...AWAY, branch: "git stash" };
  const folder = await findWorktreeWith(cwd, base, left);
  if (folder) return { ...AWAY, branch: path.basename(folder) };
  // What this branch never had was deleted on purpose, together with another branch.
  if (gone !== undefined && !(await hadOnce(cwd, branch, gone))) return AWAY;
  // Some of it is here. That new files still lie around would be so on any branch.
  const known = changes.filter((change) => change.before !== "" || missing.includes(change));
  return left.length < known.length ? HERE : { ...HERE, isLost: true };
}

/** A guard with what is noted about it. */
interface Asked extends Guard {
  noted?: Noted;
  pass?: Pass;
  /** Of what its latest pass here had open, what it is about. */
  open: FileChange[];
  /** Something it is about was committed by then. */
  isCommitted: boolean;
  /** Commits that hold it. */
  commits: string[];
  /** Work that passed, and where. */
  works: Array<{ folder: string; branch: string; files: Afterwards[] }>;
  /** Where files it lists are among these, the rest was other work that lay in the folder. */
  pick: <T extends { file: string }>(files: T[]) => T[];
}

const filesOf = (work: Work = {}): Afterwards[] =>
  Object.entries(work).map(([file, after]) => ({ file, after }));

function recall(guard: Guard, own: OwnNotes, shared: SharedNotes, at: CheckedOut): Asked {
  const { here, prefix } = at;
  const isCovered = matcherOf(guard.paths ?? []);
  const isListed = ({ file }: { file: string }) =>
    file.startsWith(prefix) && isCovered(file.slice(prefix.length));
  const pick: Asked["pick"] = (files) => (files.some(isListed) ? files.filter(isListed) : files);

  const noted = shared.guards[guard.key];
  const pass = own.passes[guard.key];
  const works = Object.entries(noted?.works ?? {}).map(([id, place]) => {
    return { ...place, files: pick(filesOf(shared.works[id])) };
  });
  const changes = own.opens[pass?.open ?? ""] ?? [];
  const work = filesOf(own.works[pass?.work ?? ""]);
  if (pass) works.push({ folder: here, branch: pass.branch, files: pick(work) });
  const listed = [...changes, ...work].filter(isListed);
  const open = listed.length > 0 ? changes.filter(isListed) : changes;
  const isOpen = ({ file }: { file: string }) => open.some((change) => change.file === file);
  const isCommitted = open.length === 0 || !listed.every(isOpen);
  const commits = Object.keys(noted?.commits ?? {});
  if (pass?.head && open.length === 0) commits.push(pass.head);
  return { ...guard, noted, pass, open, isCommitted, commits, works, pick };
}

/** What the latest pass in this worktree tells about the checkout. */
async function followPass(
  checkout: Checkout,
  pass: Pass,
  { open, isCommitted, pick }: Asked,
): Promise<Fate> {
  const { cwd } = checkout;
  const { head, branch } = pass;
  const fate = open.length > 0 ? await followChanges(checkout, pass, head, open) : HERE;
  if (!isCommitted || head === undefined || !fate.isHere || fate.isLost) return fate;
  const found = await findCommit(checkout, head, branch);
  if (found) return found;
  // It may have been amended or rebased, or what it had lies open in the folder again.
  const { stdout } = await askGit(cwd, ["merge-base", "HEAD", head]);
  const base = stdout.trim() || undefined;
  const changes = await listChanges(cwd, [base, head], await readFiles(cwd, head));
  return followChanges(checkout, pass, base, pick(changes), head);
}

/** The branches of other commits and worktrees that are known to have what a guard is about. */
async function listOthers({ isKept, here }: Checkout, asked: Asked): Promise<string[]> {
  const names: string[] = [];
  for (const [commit, branch] of Object.entries(asked.noted?.commits ?? {})) {
    if (await isKept(commit)) names.push(branch);
  }
  for (const { folder, branch } of asked.works) {
    if (folder !== here && existsSync(folder)) names.push(branch);
  }
  return names;
}

/**
 * Whether the work each guard is about is part of what is checked out here. What is found out on
 * the way is noted, so that it still holds after the files have changed.
 */
export async function locateGuards(
  cwd: string,
  guards: Guard[],
  readCode: () => Promise<CodeState | undefined>,
  options: { mayNote: boolean },
): Promise<Map<string, Whereabouts>> {
  const folder = sharedFolder(cwd);
  // Without git, or where it fails, what passed here counts here.
  const assumed = new Map(
    guards.map(({ key, hasPassed }) => [key, hasPassed ? { isHere: true } : {}]),
  );
  if (!folder || guards.length === 0) return assumed;
  return locate(cwd, folder, guards, readCode, options).catch(() => assumed);
}

async function locate(
  cwd: string,
  folder: string,
  guards: Guard[],
  readCode: () => Promise<CodeState | undefined>,
  { mayNote }: { mayNote: boolean },
): Promise<Map<string, Whereabouts>> {
  const answers = new Map<string, Whereabouts>();
  const own = readOwn(cwd);
  if (mayNote) await shareRest(cwd, folder, own);
  const shared = readShared(folder);
  const checkedOut = await readHead(cwd);
  const { here, head, branch } = checkedOut;
  const now = once(readCode);
  const inHead = once(() => readFiles(cwd, head));

  /** Commits to note, by key, and the branch that has them. */
  const places = new Map<string, { head: string; branch: string }>();
  let left = guards.map((guard) => recall(guard, own, shared, checkedOut));
  const settle = (findPlace: (asked: Asked) => string | undefined) => {
    left = left.filter((asked) => {
      const place = findPlace(asked);
      if (!place) return true;
      answers.set(asked.key, HERE);
      const isNew = asked.noted?.commits[place] === undefined;
      if (isNew) places.set(asked.key, { head: place, branch });
      return false;
    });
  };
  const settleIn = async (options: { isExact: boolean }) => {
    const all = left.flatMap(({ commits }) => commits);
    const found = head && (await findInHistory(cwd, head, all, { ...options, mayNote }));
    if (found) settle(({ commits }) => commits.flatMap((commit) => found.get(commit) ?? [])[0]);
  };
  await settleIn({ isExact: true });
  if (left.some(({ works }) => works.length > 0)) {
    const files = await inHead();
    settle(({ works }) => (works.some((work) => isIn(files, work.files)) ? head : undefined));
  }
  await settleIn({ isExact: false });

  const checkout = openCheckout({ ...checkedOut, cwd, mayNote, now, inHead }, left);
  const fates = new Map<string, Promise<Fate>>();
  /** Those that pass on the very code there is, but on another commit than before. */
  const moved: string[] = [];
  const findFate = async (asked: Asked): Promise<Fate> => {
    const { key, pass, works, noted, hasPassed, ranAt, open, isCommitted, paths } = asked;
    const code = works.length > 0 ? await now() : undefined;
    const isSame = pass !== undefined && pass.codeId === code?.id;
    if (isSame && pass.head === head) return HERE;
    // Somebody carried it over without a commit.
    const isCarried = works.some(
      (work) => work.folder !== here && code && isIn(code.all, work.files),
    );
    if (isCarried) return HERE;
    if (pass) {
      // Many guards passed on the same work, one after the other.
      const files = open.map(({ file }) => file);
      const facts = [pass.at.slice(0, 19), pass.head, pass.open, files, isCommitted && paths];
      const about = JSON.stringify(facts);
      const fate = fates.get(about) ?? followPass(checkout, pass, asked);
      fates.set(about, fate);
      // Where git cannot tell, it counts.
      const found = await fate.catch(() => HERE);
      if (!isSame || found.heldBy) return found;
      moved.push(key);
      return HERE;
    }
    if (hasPassed) return HERE;
    if (noted) return AWAY;
    if (!ranAt) return {};
    return (await findCommit(checkout, ranAt)) ?? { isHere: await hadOnce(cwd, branch, ranAt) };
  };
  for (const asked of left) {
    const fate = await findFate(asked);
    const { isLost, heldBy, branch: found } = fate;
    if (heldBy) places.set(asked.key, { head: heldBy, branch: found ?? branch });
    const others = isLost || fate.isHere === false ? await listOthers(checkout, asked) : [];
    // Where it passed says more than a stash or the name of a folder.
    const name = [...others, found].find((other) => other && other !== branch);
    const isHere = isLost ? others.length === 0 : fate.isHere;
    answers.set(asked.key, { isHere, ...(name ? { branch: name } : {}) });
  }

  const code = mayNote && moved.length > 0 ? await now() : undefined;
  if (code) await notePass(cwd, moved, code);
  if (mayNote && places.size > 0) {
    changeShared(folder, ({ guards: all }) => {
      for (const [key, { head: commit, branch: name }] of places) {
        const guard = all[key] ?? { commits: {}, works: {} };
        all[key] = { ...guard, commits: { ...guard.commits, [commit]: name } };
      }
    });
    // What a commit has need not be followed any more.
    changeOwn(cwd, ({ passes, opens }) => {
      const at = new Date().toISOString();
      for (const [key, place] of places) {
        const pass = passes[key];
        const isStillSo = pass !== undefined && pass.at === own.passes[key]?.at;
        if (isStillSo) passes[key] = { ...pass, at, ...place, open: put(opens, []) };
      }
    });
  }
  return answers;
}
