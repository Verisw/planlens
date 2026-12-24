import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { askGit, type Files, openObjectFolder } from "./codeHash.js";
import { withFileLock } from "./fileStore.js";
import { sharedFolder } from "./journal.js";
import { atomicWriteJson } from "./schema.js";

/** What became of commits, as far as git can tell. */

/** How many commits back it is looked for where the work of another commit was taken over. */
const MAX_BACK = 30;
/** Merging thousands of files takes long. What is not answered by then is asked again next time. */
const MERGE_LIMIT_MS = 5_000;
/** Commits whose answers are kept. */
const MAX_KEPT = 60;

const NOT_HERE = "";
/** No part of the history. Whether its work was taken over has not been looked at. */
const NOT_PART = "?";

/**
 * By commit, for others: the commit in its history that has their work, or one of the two above.
 * Commits never change, so an answer holds for ever.
 */
type Answers = Record<string, Record<string, string>>;

/** For this process, also where nothing may be written. */
const known: Answers = {};

const answersFile = (folder: string): string => path.join(folder, "commits.json");

function readAnswers(folder: string | null): Answers {
  try {
    if (folder) return JSON.parse(readFileSync(answersFile(folder), "utf8")) as Answers;
  } catch {
    // Nothing was asked yet.
  }
  return {};
}

/** Only for this process without a `folder`. */
function keepAnswers(folder: string | null, head: string, found: Record<string, string>): void {
  known[head] = { ...known[head], ...found };
  if (!folder) return;
  try {
    withFileLock(answersFile(folder), () => {
      const { [head]: before, ...others } = readAnswers(folder);
      const latest = Object.entries(others).slice(1 - MAX_KEPT);
      atomicWriteJson(
        answersFile(folder),
        Object.fromEntries([...latest, [head, { ...before, ...found }]]),
      );
    });
  } catch {
    // A sandbox may forbid writing here.
  }
}

const linesOf = (text: string): string[] => text.split("\n").filter(Boolean);

/** Those that are part of the history of any of these. Undefined when git cannot tell. */
async function listParts(
  root: string,
  ends: string[],
  commits: string[],
): Promise<Set<string> | undefined> {
  const ask = (some: string[]) =>
    askGit(root, ["rev-list", "--stdin", "--not", ...ends], { input: some.join("\n") });
  let there = commits;
  let answer = await ask(there);
  if (answer.exitCode !== 0) {
    // One that is gone from the repository spoils the answer for all of them.
    const input = commits.join("\n");
    const { stdout } = await askGit(root, ["cat-file", "--batch-check"], { input });
    const types = new Set(linesOf(stdout).map((line) => line.split(" ", 2).join(" ")));
    there = commits.filter((commit) => types.has(`${commit} commit`));
    if (there.length === 0) return new Set();
    answer = await ask(there);
  }
  if (answer.exitCode !== 0) return undefined;
  const unmerged = new Set(linesOf(answer.stdout));
  return new Set(there.filter((commit) => !unmerged.has(commit)));
}

/**
 * The tree that comes out of each merge, empty when there is a conflict. Fewer than asked for when
 * git is older than 2.39, or not done in time. Nothing in the repository changes.
 */
async function tryMerges(root: string, pairs: Array<[string, string]>): Promise<string[]> {
  if (pairs.length === 0) return [];
  const [drivers, objects] = await Promise.all([
    askGit(root, ["config", "--name-only", "--get-regexp", "^merge\\..*\\.driver$"]),
    askGit(root, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]),
  ]);
  // They are commands of the project, and some of them install packages.
  const noDrivers = linesOf(drivers.stdout).flatMap((name) => ["-c", `${name}=false`]);
  const merge = ["merge-tree", "--stdin", "--no-messages", "--name-only"];
  const { folder, env } = openObjectFolder(objects.stdout.trim());
  try {
    const { stdout } = await askGit(root, [...noDrivers, ...merge, "--allow-unrelated-histories"], {
      env,
      input: pairs.map((pair) => `${pair.join(" ")}\n`).join(""),
      limitMs: MERGE_LIMIT_MS,
    });
    // For each: whether it is clean, the tree, the files in conflict, and an empty one.
    const parts = stdout.split("\0");
    const trees: string[] = [];
    for (let at = 0; ; ) {
      const end = parts.indexOf("", at);
      if (end < at + 2 || end === parts.length - 1) return trees;
      trees.push(parts[at] === "1" ? parts[at + 1]! : "");
      at = end + 1;
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Finds work that was squashed, rebased or picked: merging the commit again changes nothing then,
 * right after that was done.
 */
async function findTakenOver(
  root: string,
  head: string,
  commits: string[],
  answersOf: (at: string) => Record<string, string>,
): Promise<Record<string, string>> {
  const back = ["--first-parent", `--max-count=${MAX_BACK}`];
  const log = await askGit(root, ["log", ...back, "--no-show-signature", "--format=%H %T", head]);
  const trees = new Map(linesOf(log.stdout).map((line) => line.split(" ") as [string, string]));
  const history = [...trees.keys()];
  const asked = await Promise.all(
    commits.map(async (commit) => {
      const answerAt = (at: string) => answersOf(at)[commit] ?? NOT_PART;
      const earlier = history.find((at) => answerAt(at) !== NOT_PART);
      const places = earlier
        ? history.slice(0, history.indexOf(earlier))
        : linesOf((await askGit(root, ["rev-list", ...back, head, `^${commit}`])).stdout);
      return { commit, places, before: earlier ? answerAt(earlier) : NOT_HERE };
    }),
  );
  const merged = await tryMerges(
    root,
    asked.flatMap(({ commit, places }) => places.map((place): [string, string] => [place, commit])),
  );
  let next = 0;
  const found: Record<string, string> = {};
  for (const { commit, places, before } of asked) {
    const results = merged.slice(next, next + places.length);
    next += places.length;
    const first = places.filter((place, i) => results[i] && results[i] === trees.get(place)).at(-1);
    // One that takes too long on its own would do so every time.
    const isGivenUp = merged.length === 0 && commit === asked[0]!.commit;
    if (before) found[commit] = before;
    else if (first) found[commit] = first;
    else if (results.length === places.length || isGivenUp) found[commit] = NOT_HERE;
  }
  return found;
}

/**
 * Where the history of `head` has the work of these commits: at the commit itself, or at the first
 * one that took it over, unless `isExact`. Those whose work is not there are missing.
 */
export async function findInHistory(
  root: string,
  head: string,
  commits: string[],
  { isExact = false, mayNote = true }: { isExact?: boolean; mayNote?: boolean } = {},
): Promise<Map<string, string>> {
  const asked = [...new Set(commits)];
  if (asked.every((commit) => commit === head)) return new Map(asked.map((it) => [it, it]));
  const folder = sharedFolder(root);
  const stored = readAnswers(folder);
  const answersOf = (at: string) => ({ ...stored[at], ...known[at] });
  const here = { ...answersOf(head), [head]: head };
  const found: Record<string, string> = {};

  const open = asked.filter((commit) => here[commit] === undefined);
  if (open.length > 0) {
    const parts = await listParts(root, [head], open);
    if (!parts) return new Map();
    for (const commit of open) found[commit] = parts.has(commit) ? commit : NOT_PART;
  }
  const isUnclear = (commit: string) => (found[commit] ?? here[commit]) === NOT_PART;
  const unclear = isExact ? [] : asked.filter(isUnclear);
  if (unclear.length > 0) {
    Object.assign(found, await findTakenOver(root, head, unclear, answersOf));
  }
  if (Object.keys(found).length > 0) keepAnswers(mayNote ? folder : null, head, found);
  return new Map(
    asked.flatMap((commit): Array<[string, string]> => {
      const place = found[commit] ?? here[commit]!;
      return place === NOT_HERE || place === NOT_PART ? [] : [[commit, place]];
    }),
  );
}

/** Those that a branch, a remote branch or a tag has. */
export async function listKept(root: string, commits: string[]): Promise<Set<string>> {
  const kept = await listParts(root, ["--branches", "--remotes", "--tags"], commits);
  if (!kept) throw new Error("git cannot read the history");
  return kept;
}

interface LogEntry {
  commit: string;
  parents: string[];
  /** In seconds. */
  at: number;
  message: string;
}

/** What a name pointed to, oldest first. Empty where git keeps no log of it. */
async function readLog(root: string, name: string, options: string[] = []): Promise<LogEntry[]> {
  const { stdout } = await askGit(root, [
    ...["log", "-g", "--no-show-signature", "--date=unix", ...options],
    ...["--format=%H%x02%P%x02%gd%x02%gs", name, "--"],
  ]);
  return linesOf(stdout)
    .map((line) => {
      const [commit = "", parents = "", when = "", message = ""] = line.split("\x02");
      const at = Number(/@\{(\d+)\}$/.exec(when)?.[1]);
      return { commit, parents: parents.split(" ").filter(Boolean), at, message };
    })
    .reverse();
}

/** Whether a branch has ever had a commit. Where git keeps no log of it, nobody can deny it. */
export async function hadOnce(root: string, branch: string, commit: string): Promise<boolean> {
  if (!branch) return false;
  const log = await readLog(root, `refs/heads/${branch}`);
  const ends = log.map((entry) => entry.commit);
  return ends.length === 0 || (await listParts(root, ends, [commit]))?.size !== 0;
}

/** What git writes into the log of `HEAD` or of a branch when a commit is made there. */
const MADE = /^(?:commit|cherry-pick|revert|am)\b|\((?:pick|reword|edit|squash|fixup|continue)\): /;

/** The branch only moved on to what somebody else had already done. */
const BROUGHT =
  /^branch: Created|^clone: |^(?:pull|fetch|merge)\b.*: (?:storing head|fast-forward)/i;

/**
 * The commits that were made on a branch. Undefined when nothing was done on it since it was cut or
 * brought up to date.
 */
export async function listMadeOn(root: string, branch: string): Promise<string[] | undefined> {
  const log = await readLog(root, `refs/heads/${branch}`);
  if (BROUGHT.test(log.at(-1)?.message ?? "")) return undefined;
  return log.filter(({ message }) => MADE.test(message)).map(({ commit }) => commit);
}

/** As far back as it is looked for. Where people only pull, there is none. */
const MAX_ENTRIES = 200;

/** When the latest commit was made in this folder, in seconds; 0 when that was long ago. */
export async function findLatestMade(root: string): Promise<number> {
  const entries = await readLog(root, "HEAD", [`--max-count=${MAX_ENTRIES}`]);
  return entries.filter(({ message }) => MADE.test(message)).at(-1)?.at ?? 0;
}

/** What each commit did to files: `[file, before, after]`, the last two as in `CodeState.all`. */
async function readChanged(root: string, commits: string[]) {
  const changed = new Map<string, Array<[file: string, before: string, after: string]>>();
  if (commits.length === 0) return changed;
  const { stdout } = await askGit(
    root,
    [
      ...["-c", "diff.relative=false", "log", "--no-walk=unsorted", "--stdin", "-m"],
      ...["--first-parent", "--raw", "--no-abbrev", "--no-renames", "--no-show-signature", "-z"],
      "--format=%x01%H",
    ],
    { input: commits.join("\n") },
  );
  const contentAs = (mode: string, id: string) => (Number(mode) === 0 ? "" : `${mode} ${id}`);
  for (const entry of stdout.split("\x01")) {
    const files = entry.matchAll(/:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) \w\0([^\0]+)/g);
    changed.set(
      entry.split("\0", 1)[0]!,
      Array.from(files, ([, was = "", is = "", from = "", to = "", file = ""]) => {
        return [file, contentAs(was, from), contentAs(is, to)];
      }),
    );
  }
  return changed;
}

/** What can take files away from the folder: a commit that was made there, or a stash. */
export interface Take {
  id: string;
  /** In seconds. */
  at: number;
  /** The files it changed, as they were until then, and as it has them. */
  before: Files;
  after: Files;
}

/**
 * The commits made in this folder since then, also by amending and rebasing, and what is stashed
 * now, in any worktree. Oldest first.
 */
export async function readTakes(
  root: string,
  since: Date,
): Promise<{ made: Take[]; stashes: Take[] }> {
  const from = `--since=${Math.floor(since.getTime() / 1000)} +0000`;
  const [log, stashes] = await Promise.all([
    readLog(root, "HEAD", [from]),
    readLog(root, "refs/stash"),
  ]);
  const made = log.filter(({ message }) => MADE.test(message));
  // A stash keeps the files that git did not know in a commit of their own.
  const unknown = stashes.flatMap(({ parents }) => parents[2] ?? []);
  const ids = [...made, ...stashes].map(({ commit }) => commit);
  const changed = await readChanged(root, [...ids, ...unknown]);
  const toTake = ({ commit: id, at }: LogEntry, more = ""): Take => {
    const files = [...(changed.get(more) ?? []), ...(changed.get(id) ?? [])];
    const before = new Map(files.map(([file, content]) => [file, content]));
    return { id, at, before, after: new Map(files.map(([file, , content]) => [file, content])) };
  };
  return {
    made: made.map((entry) => toTake(entry)),
    stashes: stashes.map((entry) => toTake(entry, entry.parents[2])),
  };
}

/** Where lines of a file were changed: from which line on, how many went, and how many came. */
type Place = [start: number, removed: number, added: number];

/** What was done to a file: what it was and what it became, as in `CodeState.all`. */
export interface FileChange {
  file: string;
  before: string;
  after: string;
  /** Unknown when it is not a text, or was not there before or afterwards. */
  places?: Place[];
}

/** What differs between a commit and another one, or the folder as it is. */
export async function readPlaces(
  root: string,
  commits: string[],
  files: string[] = [],
): Promise<Map<string, Place[]>> {
  const plain = ["-U0", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames"];
  const { stdout } = await askGit(root, [
    ...["-c", "diff.relative=false", "-c", "core.quotePath=false", "diff", ...plain],
    ...["--src-prefix=a/", "--dst-prefix=b/", ...commits, "--"],
    ...files.map((file) => `:(top,literal)${file}`),
  ]);
  return new Map(
    stdout.split(/^diff --git /m).flatMap((part): Array<[string, Place[]]> => {
      const file = /^\+\+\+ b\/(.+?)\t?$/m.exec(part)?.[1];
      const places = Array.from(
        part.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm),
        ([, ...numbers]) => numbers.map((number = "1") => Number(number)) as Place,
      );
      return file && places.length > 0 ? [[file, places]] : [];
    }),
  );
}

/** Two changes of the same lines. Without removed lines, the new ones come after `start`. */
function isSamePlace(one: Place, other: Place): boolean {
  const [[start, removed], [from, count, added]] = one[1] <= other[1] ? [one, other] : [other, one];
  if (count === 0) return start === from;
  if (removed > 0) return start < from + count && from < start + removed;
  const isBetween = start >= from && start < from + count - 1;
  // Lines were added next to one that somebody else changed: only the same when more came there.
  const isNextTo = start === from - 1 || start === from + count - 1;
  return isBetween || (isNextTo && added > count);
}

/**
 * The files among these that still have the work in them in other versions, as it was or changed
 * again in the same place: in a commit, or without one as they lie in the folder `root` is in. What
 * was changed somewhere else has another reason. Those that `versions` does not name are left out.
 */
export async function listWithWork(
  root: string,
  /** The commit the work was done on. */
  base: string | undefined,
  changes: FileChange[],
  versions: Files,
  commit?: string,
): Promise<FileChange[]> {
  const own = changes.filter(({ file }) => versions.has(file));
  const unclear = own.filter(({ file, before, after }) => {
    const now = versions.get(file);
    return before && after && now && now !== before && now !== after;
  });
  const files = unclear.map(({ file }) => file);
  const isAsked = base !== undefined && files.length > 0;
  const changed = isAsked && (await readPlaces(root, commit ? [base, commit] : [base], files));
  return own.filter((change) => {
    const { file, before, after, places } = change;
    const now = versions.get(file);
    // A new file, or one that is gone.
    if (!unclear.includes(change)) return now === after || (now !== before && after !== "");
    const others = changed ? changed.get(file) : undefined;
    const isThere = (place: Place) => others!.some((other) => isSamePlace(place, other));
    // Where it is no text nobody can tell. A commit can leave out a part of what lay here.
    return !places || !others || (commit ? places.some(isThere) : places.every(isThere));
  });
}

const countLines = (places: Place[] = []): number =>
  places.reduce((count, [, removed, added]) => count + Math.max(removed, added), 0);

/**
 * The files among these that are nearer to what a stash holds than to what was there before it, in
 * a commit or in the folder: it was applied. Anything else could be another change in its place.
 */
export async function listApplied(
  root: string,
  stash: string,
  changes: FileChange[],
  commit?: string,
): Promise<FileChange[]> {
  if (changes.length === 0) return [];
  const files = changes.map(({ file }) => file);
  const [before, after] = await Promise.all(
    [`${stash}^`, stash].map((one) => readPlaces(root, commit ? [one, commit] : [one], files)),
  );
  return changes.filter(({ file }) => {
    return countLines(after!.get(file)) <= countLines(before!.get(file));
  });
}

/** A branch that has the commit in its history, or else a remote branch or a tag. */
export async function findBranchWith(root: string, commit: string): Promise<string> {
  const list = ["for-each-ref", "--count=1", "--format=%(refname:short)", `--contains=${commit}`];
  const places = ["refs/heads", "refs/remotes", "refs/tags"];
  return (await askGit(root, [...list, ...places])).stdout.trim();
}

/** Another worktree that has the work in all of these files, by the path of its top folder. */
export async function findWorktreeWith(
  root: string,
  base: string | undefined,
  changes: FileChange[],
): Promise<string | undefined> {
  const kept = changes.filter(({ after }) => after !== "");
  if (kept.length === 0) return undefined;
  const [list, top] = await Promise.all([
    askGit(root, ["worktree", "list", "--porcelain"]),
    askGit(root, ["rev-parse", "--show-toplevel"]),
  ]);
  const folders = linesOf(list.stdout).flatMap((line) => /^worktree (.+)$/.exec(line)?.[1] ?? []);
  const input = kept.map(({ file }) => file).join("\n");
  for (const folder of folders) {
    if (folder === top.stdout.trim()) continue;
    if (!kept.every(({ file }) => existsSync(path.join(folder, file)))) continue;
    const { stdout } = await askGit(folder, ["hash-object", "--stdin-paths"], { input });
    const ids = linesOf(stdout);
    const versions = new Map(kept.map(({ file }, i) => [file, `100644 ${ids[i]}`]));
    if ((await listWithWork(folder, base, kept, versions)).length === kept.length) return folder;
  }
  return undefined;
}
