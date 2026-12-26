import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { askGit } from "./codeHash.js";
import { findInHistory, listMadeOn } from "./commitHistory.js";
import { type Crew, listCrews } from "./crews.js";
import { type Doing, listDoing } from "./doing.js";
import { getHeadSha } from "./gitInspector.js";
import { matcherOf } from "./glob.js";
import { maskKnownSecretsDeep } from "./knownSecrets.js";
import { isFeatureCode } from "./mapGap.js";
import { isInside, realFolder } from "./projectRoot.js";
import type { BlueprintNode } from "./schema.js";

/**
 * Something that is being done to the project. Mostly on other branches and in other worktrees, where
 * agents like to work: whoever looks at this folder alone would think that nothing happens.
 */
export interface OtherWork {
  /** The branch, or the folder where none is checked out. Empty when an agent has none so far. */
  name: string;
  /** What the agent that sent somebody out for it calls it. Only known where hooks are installed. */
  task?: string;
  /** What the owner asked for last in the session that does it. */
  asked?: string;
  /** The terminal of the agent that leads it, see `Crew`. */
  crew?: string;
  /** An agent is at it right now. */
  isRunning?: true;
  /** Written in the folder of the project itself. All the rest is not here yet. */
  isHere?: true;
  /** What its last commit says. Missing when nothing is committed yet. */
  title?: string;
  /** What the commits before that say, the latest first. */
  earlier?: string[];
  /** When it last changed. */
  at: string;
  /** How many files are written and not committed. */
  openFiles?: number;
  /** The parts and milestones it changes. It belongs to the first, which has most of its files. */
  nodeIds: string[];
}

/** Before it is compared with a plan. `files`: code first, then tests and texts. */
export type FoundWork = Omit<OtherWork, "nodeIds"> & { files: string[] };

/** What is older tells what was left lying about, and not what goes on. */
const COMMITTED_LATELY_MS = 3 * 24 * 60 * 60 * 1000;
/** Files that an agent forgot to clean up look like work, too. */
const WRITTEN_LATELY_MS = 30 * 60 * 1000;
/** Git takes a moment to read a worktree, so it is not asked where nobody has used it for so long. */
const USED_LATELY_MS = 24 * 60 * 60 * 1000;
const MAX_BRANCHES = 12;
const MAX_COMMITS = 200;
const MAX_EARLIER = 6;
const MAX_KNOWN = 100;
/** Enough to find out whether any of them was written just now. */
const MAX_TIMED = 200;

const KIND_RE =
  /^(?:feat|fix|docs?|refactor|perf|tests?|chore|build|ci|style|revert|merge)(?:\([^)]*\))?!?:\s*/i;

const isLately = (atMs: number, limitMs: number): boolean => Date.now() - atMs < limitMs;

interface Branch {
  name: string;
  /** The commit it ends with. */
  tip: string;
}

/** Those that lately got a commit which is not here. */
async function listBranches(root: string, head: string): Promise<Branch[]> {
  const { stdout } = await askGit(root, [
    ...["for-each-ref", `--no-merged=${head}`, "--sort=-committerdate", `--count=${MAX_BRANCHES}`],
    ...["--format=%(objectname) %(committerdate:unix) %(refname:short)", "refs/heads"],
  ]);
  return stdout.split("\n").flatMap((line): Branch[] => {
    const [, tip = "", seconds, name = ""] = /^(\S+) (\d+) (.+)$/.exec(line) ?? [];
    return isLately(Number(seconds) * 1000, COMMITTED_LATELY_MS) ? [{ name, tip }] : [];
  });
}

interface Commit {
  sha: string;
  atMs: number;
  title: string;
  files: string[];
}

/** Those of a branch that are not here, the latest first. Undefined when git gave no answer. */
async function listCommits(root: string, head: string, tip: string): Promise<Commit[] | undefined> {
  const { stdout, exitCode } = await askGit(root, [
    ...["log", "--no-show-signature", `--max-count=${MAX_COMMITS}`, "--name-only", "--no-renames"],
    ...["--relative", "-z", "--format=%x01%H%x02%ct%x02%s%x02", tip, `^${head}`],
  ]);
  if (exitCode !== 0) return undefined;
  return stdout
    .split("\x01")
    .slice(1)
    .map((entry) => {
      const [sha = "", seconds, subject = "", files = ""] = entry.split("\x02");
      return {
        sha,
        atMs: Number(seconds) * 1000,
        title: subject.replace(KIND_RE, ""),
        files: files.split(/[\0\n]/).filter(Boolean),
      };
    });
}

interface BranchWork {
  commits: Commit[];
  /** The commits made on it. Undefined when nobody has done anything on it. */
  made?: string[];
}

/** What git said about a branch, which stays the same as long as its commit and the one here do. */
const known = new Map<string, BranchWork>();

async function readBranch(root: string, head: string, { name, tip }: Branch): Promise<BranchWork> {
  const key = [root, head, name, tip].join("\n");
  const before = known.get(key);
  if (before) return before;
  const [commits, made] = await Promise.all([listCommits(root, head, tip), listMadeOn(root, name)]);
  // A computer that is too busy to answer in time will do so later.
  if (!commits) return { commits: [] };
  if (known.size > MAX_KNOWN) known.clear();
  known.set(key, { commits, made });
  return { commits, made };
}

type Item = Omit<FoundWork, "at"> & { atMs: number };

/** What was committed on other branches. */
async function listCommitted(root: string, head: string, mayNote: boolean): Promise<Item[]> {
  const branches = await listBranches(root, head);
  const tips = branches.map(({ tip }) => tip);
  // One that was squashed or rebased is here as well, only that git does not call it merged.
  const isHere = await findInHistory(root, head, tips, { mayNote });
  const open = branches.filter(({ tip }) => !isHere.has(tip));
  const answers = await Promise.all(open.map((branch) => readBranch(root, head, branch)));
  return open.flatMap(({ name }, i): Item[] => {
    const { commits, made } = answers[i]!;
    // Nobody has done anything on it yet. What it has is from the branch it was cut from.
    if (!made) return [];
    const others = new Set(answers.flatMap((answer, j) => (i === j ? [] : (answer.made ?? []))));
    const own = commits.filter(({ sha, files }) => files.length > 0 && !others.has(sha));
    const [latest] = own;
    if (!latest || !isLately(latest.atMs, COMMITTED_LATELY_MS)) return [];
    const files = [...new Set(own.flatMap((commit) => commit.files))];
    const earlier = own.slice(1, 1 + MAX_EARLIER).map(({ title }) => title);
    const { title, atMs } = latest;
    return [{ name, title, ...(earlier.length > 0 ? { earlier } : {}), atMs, files }];
  });
}

interface Worktree {
  folder: string;
  branch?: string;
  /** The one that was cloned, not one added to it later. */
  isMain?: true;
}

/** The one the project is in, all others, and where in them the project is. */
export async function listWorktrees(
  root: string,
): Promise<{ prefix: string; own?: Worktree; others: Worktree[] }> {
  const [list, place] = await Promise.all([
    askGit(root, ["worktree", "list", "--porcelain"]),
    askGit(root, ["rev-parse", "--show-toplevel", "--show-prefix"]),
  ]);
  const [top = "", prefix = ""] = place.stdout.split("\n");
  const all = list.stdout.split("\n\n").flatMap((entry, i): Worktree[] => {
    const folder = /^worktree (.+)$/m.exec(entry)?.[1];
    if (!folder || /^(?:bare|prunable)\b/m.test(entry)) return [];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(entry)?.[1];
    // Git names the main one first.
    return [{ folder, branch, ...(i === 0 ? { isMain: true } : {}) }];
  });
  const isOwn = ({ folder }: Worktree) => realFolder(folder) === realFolder(top);
  return { prefix, own: all.find(isOwn), others: all.filter((tree) => !isOwn(tree)) };
}

/** Whether git did anything there lately. Agents ask it all the time. */
async function isInUse(folder: string): Promise<boolean> {
  const link = path.join(folder, ".git");
  const text = await readFile(link, "utf8").catch(() => "");
  const own = path.resolve(folder, /^gitdir: (.+)$/m.exec(text)?.[1] ?? link);
  const index = await stat(path.join(own, "index")).catch(() => undefined);
  return index !== undefined && isLately(index.mtimeMs, USED_LATELY_MS);
}

/** The files that are changed in a worktree and not committed, if somebody is at it right now. */
async function listWritten(
  { folder }: Worktree,
  prefix: string,
): Promise<{ files: string[]; atMs: number } | undefined> {
  if (!(await isInUse(folder))) return undefined;
  const project = path.join(folder, prefix);
  const { stdout } = await askGit(project, [
    ...["--no-optional-locks", "status", "--porcelain", "--untracked-files=all", "--no-renames"],
    ...["-z", "--", "."],
  ]);
  const files = stdout
    .split("\0")
    .map((entry) => entry.slice(3 + prefix.length))
    // A folder is a repository or a worktree of its own.
    .filter((file) => file && !file.endsWith("/") && !file.startsWith(".planlens/"));
  const times = files.slice(0, MAX_TIMED).map(async (file) => {
    return (await stat(path.join(project, file)).catch(() => undefined))?.mtimeMs ?? 0;
  });
  const atMs = Math.max(0, ...(await Promise.all(times)));
  return isLately(atMs, WRITTEN_LATELY_MS) ? { files, atMs } : undefined;
}

/** Worktrees inside of the project folder, relative to it. What changes there is not here. */
function listNested(root: string, worktrees: Worktree[]): string[] {
  const own = realFolder(root);
  return worktrees
    .map(({ folder }) => realFolder(folder))
    .filter((folder) => isInside(own, folder))
    .map((folder) => path.relative(own, folder).split(path.sep).join("/"));
}

export const listNestedWorktrees = async (root: string): Promise<string[]> =>
  listNested(root, (await listWorktrees(root)).others);

/** How much later than somebody's last write a change can still be theirs. */
const SLACK_MS = 2 * 60 * 1000;
/** A session that goes on, but has not written there for that long, is at something else by now. */
const LEFT_MS = 10 * 60 * 1000;

/** Such a one was sent out for it: as long as it runs, all that it changes is for that. */
const hasOneTask = ({ isHelper, isOrder }: Doing): boolean => isHelper || isOrder;

/** Whose work it is: who wrote there last, unless somebody has changed it since without a word. */
function findWorker(item: Item, doing: Doing[]): Doing | undefined {
  const atOf = ({ places }: Doing) => places.get(item.name) ?? 0;
  const isIts = (one: Doing) =>
    (hasOneTask(one) && one.isRunning) || atOf(one) >= item.atMs - SLACK_MS;
  const [writer] = doing
    .filter((one) => atOf(one) > 0 && isIts(one))
    .sort((a, b) => atOf(b) - atOf(a));
  if (writer || !item.openFiles) return writer;
  // A script can write files as well. Then it is whoever is at work in that folder.
  return doing
    .filter(({ isRunning, sitsAt }) => isRunning && sitsAt === item.name)
    .sort((a, b) => b.atMs - a.atMs)[0];
}

/** Says what each of them is about, as far as agents told. Returns those who are at one right now. */
function nameItems(items: Item[], doing: Doing[]): Set<Doing> {
  const placed = new Set<Doing>();
  for (const item of items) {
    const worker = findWorker(item, doing);
    if (!worker) continue;
    if (hasOneTask(worker)) item.task = worker.text;
    else item.asked = worker.text;
    if (worker.crew) item.crew = worker.crew;
    const wroteMs = worker.places.get(item.name) ?? 0;
    // What a script writes for it only shows in the files.
    const lastMs = worker.sitsAt === item.name ? item.atMs : wroteMs;
    const isThere = hasOneTask(worker) || wroteMs === 0 || isLately(lastMs, LEFT_MS);
    if (worker.isRunning && isThere) {
      item.isRunning = true;
      placed.add(worker);
    }
    item.atMs = Math.max(item.atMs, wroteMs);
  }
  return placed;
}

/** Agents at work of which git has seen nothing yet. */
function listUnseen(doing: Doing[], placed: Set<Doing>): Item[] {
  const running = doing.filter(({ isRunning }) => isRunning);
  const helped = new Set(running.flatMap((one) => (one.isHelper ? one.session : [])));
  return (
    running
      .filter((one) => !placed.has(one))
      // What its helpers do says more than what it was asked for, unless that is a task itself.
      .filter((one) => hasOneTask(one) || !helped.has(one.session))
      .map((one) => ({
        name: one.sitsAt ?? "",
        ...(hasOneTask(one) ? { task: one.text } : { asked: one.text }),
        ...(one.crew ? { crew: one.crew } : {}),
        isRunning: true,
        atMs: one.atMs,
        files: [],
      }))
  );
}

/**
 * Says of each agent who leads it and what that one calls its work. The hooks of an agent only know
 * the words it was sent, and one without hooks says nothing at all.
 */
function joinCrews(doing: Doing[], crews: Crew[], worktrees: Worktree[]): Doing[] {
  // After "/clear" there are several in one terminal, and the latest is the one that sits there.
  const all = [...doing].sort((a, b) => b.atMs - a.atMs);
  const sitsIn = (handle: string) =>
    all.find(({ terminal, isHelper }) => terminal === handle && !isHelper);
  for (const crew of crews) {
    const lead = sitsIn(crew.lead);
    if (lead && !lead.isOrder && lead.text) crew.asked = lead.text;
    // To lead them is no work of its own: what it was asked for stands above what it has sent out.
    const isBusy = crew.tasks.some(({ state }) => state === "running" || state === "waiting");
    if (lead?.places.size === 0 && isBusy) all.splice(all.indexOf(lead), 1);
  }
  const tasks = crews
    .flatMap(({ lead, tasks }) => tasks.map((task) => ({ ...task, crew: lead })))
    .sort(
      (a, b) =>
        Number(b.state === "running") - Number(a.state === "running") || b.at.localeCompare(a.at),
    );
  const seen = new Set<string>();
  for (const { terminal = "", folder, title, state, at, crew } of tasks) {
    // What was done in the same terminal before is over.
    if (!terminal || seen.has(terminal)) continue;
    seen.add(terminal);
    const isRunning = state === "running";
    const place = worktrees.find((tree) => realFolder(tree.folder) === folder);
    const sitsAt = place && nameOf(place);
    const about = { text: title, isOrder: true, crew, isRunning };
    const own = sitsIn(terminal);
    if (!own) {
      const nobody = { isHelper: false, session: terminal, places: new Map<string, number>() };
      if (isRunning) all.push({ ...about, ...nobody, terminal, sitsAt, atMs: Date.parse(at) });
      // Afterwards the owner has asked for something else there.
    } else if (isRunning || own.isOrder || !own.text) {
      Object.assign(own, about, { sitsAt: own.sitsAt ?? sitsAt });
      // Those it has sent out itself work on the same task.
      for (const helper of all.filter((one) => one.isHelper && one.session === own.session)) {
        for (const [name, atMs] of helper.places) {
          own.places.set(name, Math.max(atMs, own.places.get(name) ?? 0));
        }
        all.splice(all.indexOf(helper), 1);
      }
    }
  }
  return all;
}

const isActive = ({ isRunning, openFiles }: Item): boolean =>
  isRunning === true || openFiles !== undefined;

const toFound = ({ atMs, files, ...item }: Item): FoundWork => ({
  ...item,
  at: new Date(atMs).toISOString(),
  files: files.sort((a, b) => Number(isFeatureCode(b)) - Number(isFeatureCode(a))),
});

const nameOf = ({ folder, branch = path.basename(folder) }: Worktree): string => branch;

/**
 * What goes on: first what somebody is at right now, the latest first. And which folders in the
 * project belong to other worktrees. Empty without git. `withHere`: also what is done in the folder
 * of the project itself, and which agents lead others. `mayNote`: what git found out may be kept for
 * next time.
 */
export async function findWork(
  root: string,
  { mayNote = true, withHere = false }: { mayNote?: boolean; withHere?: boolean } = {},
): Promise<{ work: FoundWork[]; nested: string[]; crews: Crew[] }> {
  const head = await getHeadSha(root).catch(() => "");
  if (!head) return { work: [], nested: [], crews: [] };
  const { prefix, own, others } = await listWorktrees(root);
  const checkouts = own ? [own, ...others] : others;
  const [found, written, led] = await Promise.all([
    listCommitted(root, head, mayNote),
    Promise.all(others.map((worktree) => listWritten(worktree, prefix))),
    withHere ? listCrews(checkouts.map(({ folder }) => folder)) : [],
  ]);
  const crews = maskKnownSecretsDeep(root, led);
  for (const [i, now] of written.entries()) {
    if (!now) continue;
    const branch = nameOf(others[i]!);
    const item = found.find(({ name }) => name === branch);
    if (item) {
      item.atMs = Math.max(item.atMs, now.atMs);
      item.openFiles = now.files.length;
      item.files = [...new Set([...item.files, ...now.files])];
    } else found.push({ name: branch, ...now, openFiles: now.files.length });
  }
  const here = withHere && own && (await listWritten(own, prefix));
  if (here) found.push({ name: nameOf(own), isHere: true, openFiles: here.files.length, ...here });
  const told = checkouts.flatMap(({ folder }) => listDoing(path.join(folder, prefix)));
  const doing = joinCrews(told, crews, checkouts).filter(({ text }) => text);
  const placed = nameItems(found, doing);
  // Without it the reader is an agent itself, and would find its own work in the list.
  if (withHere) found.push(...listUnseen(doing, placed));
  const work = found
    .sort((a, b) => Number(isActive(b)) - Number(isActive(a)) || b.atMs - a.atMs)
    .map(toFound);
  return { work, nested: listNested(root, others), crews };
}

/** With the parts of the plan that are concerned, the one it belongs to first. */
export function placeWork(
  work: FoundWork[],
  nodes: Array<Pick<BlueprintNode, "id" | "expectedFiles">>,
): OtherWork[] {
  const parts = nodes.map(({ id, expectedFiles }) => ({ id, covers: matcherOf(expectedFiles) }));
  return work.map(({ files, ...item }) => {
    const code = files.filter(isFeatureCode);
    const touched = parts
      // Tests and texts only decide where there is no code.
      .map(({ id, covers }) => ({
        id,
        code: code.filter(covers).length,
        all: files.filter(covers),
      }))
      .filter(({ all }) => all.length > 0)
      .sort((a, b) => b.code - a.code || b.all.length - a.all.length);
    return { ...item, nodeIds: touched.map(({ id }) => id) };
  });
}
