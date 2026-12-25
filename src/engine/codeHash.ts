import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  type ChangedFileInfo,
  type GitSnapshot,
  getBranchMergeBase,
  inspectGit,
  resolveSafePath,
} from "./gitInspector.js";
import { matcherOf, matchGlob } from "./glob.js";
import type { Blueprint } from "./schema.js";

/** What `hashFile` gives for a path that does not exist. */
export const MISSING_FILE = "";

const MAX_HASHED_BYTES = 32 * 1024 * 1024;
const MAX_RECORDED_FILES = 300;
const MAX_CACHED_HASHES = 5_000;
const MAX_IGNORED_FILES = 2_000;
const TREE_HASH_TIMEOUT_MS = 20_000;
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;
/** What may pile up in a copy of the index, in KB, before it is made anew. */
const MAX_PILED_KB = 64 * 1024;
const LEFTOVER_MS = 24 * 60 * 60 * 1000;

const hashCache = new Map<string, { stamp: string; hash: string }>();

export function shortHash(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

/** Identifies the content of one project file, so touching it without changing it does not count. */
export function hashFile(root: string, file: string): string {
  const fullPath = resolveSafePath(root, file);
  if (!fullPath) return MISSING_FILE;
  try {
    const info = lstatSync(fullPath);
    if (info.isSymbolicLink()) return shortHash(readlinkSync(fullPath));
    if (!info.isFile()) return MISSING_FILE;
    const stamp = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
    if (info.size > MAX_HASHED_BYTES) return shortHash(`${info.size}:${info.mtimeMs}`);
    const cached = hashCache.get(fullPath);
    if (cached?.stamp === stamp) return cached.hash;
    const hash = shortHash(readFileSync(fullPath));
    if (hashCache.size >= MAX_CACHED_HASHES) hashCache.clear();
    hashCache.set(fullPath, { stamp, hash });
    return hash;
  } catch {
    return MISSING_FILE;
  }
}

export type FilesByNode = Map<string, Record<string, string>>;

/** The changed files of each milestone and their content, to be stored with a test result. */
export function hashMilestoneFiles(
  root: string,
  blueprint: Blueprint,
  changedFiles: ChangedFileInfo[],
  nodeIds: Array<string | null>,
): FilesByNode {
  const byNode: FilesByNode = new Map();
  for (const node of blueprint.nodes) {
    if (!nodeIds.includes(node.id)) continue;
    const files = changedFiles.filter((file) =>
      node.expectedFiles.some((pattern) => matchGlob(pattern, file.path)),
    );
    // Too many to store with every result: the reader then falls back to file times.
    if (files.length > MAX_RECORDED_FILES) continue;
    byNode.set(
      node.id,
      Object.fromEntries(files.map((file) => [file.path, hashFile(root, file.path)])),
    );
  }
  return byNode;
}

/** Like `hashMilestoneFiles`, for callers that have not looked at git yet. Never throws. */
export async function readMilestoneFiles(
  root: string,
  blueprint: Blueprint,
  nodeIds: Array<string | null>,
): Promise<FilesByNode> {
  try {
    const git = await inspectGit(root, blueprint.baseRef ?? (await getBranchMergeBase(root)));
    if (!git.isGitRepo) return new Map();
    return hashMilestoneFiles(root, blueprint, git.files, nodeIds);
  } catch {
    return new Map();
  }
}

/** Ignored files that tools and test runs leave behind; no check depends on them. */
const LEFTOVER_RE =
  /(?:^|\/)(?:\.DS_Store|Thumbs\.db|\.coverage[^/]*|coverage\.(?:xml|json|out)|\.eslintcache|\.stylelintcache|\.phpunit\.result\.cache|[^/]*\.(?:log|pyc|pyo|class|o|tsbuildinfo|swp))$/;

/** What package managers rewrite at every install. */
export const INSTALL_RECORDS = [
  ".package-lock.json",
  ".yarn-integrity",
  ".yarn-state.yml",
  ".modules.yaml",
];

/** What agents, editors and PlanLens keep for themselves in a worktree. */
const TOOL_SETTINGS =
  /(?:^|\/)(?:\.(?:planlens|claude|codex|cursor|gemini|agents|vscode|idea)\/|CLAUDE\.local\.md$)/;

/** Folders that package managers fill. */
const INSTALLED = /^((?:.*\/)?(?:node_modules|\.venv|venv|vendor|Pods|\.bundle)\/)/;

/** Whether it has to be installed or copied in a new worktree, and is not only generated there. */
export const isBroughtAlong = (name: string): boolean =>
  !name.endsWith("/") || INSTALLED.exec(name)?.[1] === name;

/** Folders are looked at from the top down. Packages lie near the top. */
const MAX_FOLDERS = 300;
/** What runs leave behind among the packages. */
const CACHE_RE = /^(?:\.|__pycache__$)/;

/** When something in a folder, or in the folders in it, was last added or taken away. */
function listFolderTimes(top: string): string[] {
  const folders = [top];
  const times: string[] = [];
  for (const folder of folders) {
    if (times.length === MAX_FOLDERS) break;
    try {
      times.push(`${folder} ${statSync(folder).mtimeMs}`);
      const inside = readdirSync(folder, { withFileTypes: true }).filter(
        (entry) => entry.isDirectory() && !CACHE_RE.test(entry.name),
      );
      folders.push(...inside.map(({ name }) => path.join(folder, name)));
    } catch {
      // It was removed meanwhile, or nobody may look into it.
    }
  }
  return times;
}

/** Identifies what is set, stored and installed here, which git and `CodeState.id` leave out. */
export function identifySetup({ present, ignored, topLevel, prefix }: CodeState): string {
  const packages = present.filter((name) => name.endsWith("/") && isBroughtAlong(name));
  const times = packages.flatMap((name) => listFolderTimes(path.join(topLevel, prefix, name)));
  return shortHash(JSON.stringify([present, [...ignored], times]));
}

/** The ignored files and folders a check can depend on. Those of a package count as one. */
function listPresent(ignored: string[]): string[] {
  const names = ignored
    .filter((entry) => entry && !TOOL_SETTINGS.test(entry) && !LEFTOVER_RE.test(entry))
    .map((entry) => INSTALLED.exec(entry)?.[1] ?? entry);
  return [...new Set(names)];
}

/**
 * Ignored files a check can depend on, such as `.env` or a local database, and what is installed
 * in `node_modules`. Other ignored folders hold generated files and are left out. Undefined when
 * there are too many to read.
 */
function readIgnored(topLevel: string, ignored: string[]): Map<string, string> | undefined {
  const files = ignored.flatMap((entry) => {
    if (/(?:^|\/)\.planlens\//.test(entry) || LEFTOVER_RE.test(entry)) return [];
    if (!entry.endsWith("/")) return [entry];
    return /(?:^|\/)node_modules\/$/.test(entry) ? INSTALL_RECORDS.map((name) => entry + name) : [];
  });
  if (files.length > MAX_IGNORED_FILES) return undefined;
  const hashes = files.map((file) => [file, hashFile(topLevel, file)] as const);
  return new Map(hashes.filter(([, hash]) => hash !== MISSING_FILE));
}

interface GitAnswer {
  stdout: string;
  stderr: string;
  /** Null when git was not found, was stopped or could not even be asked. */
  exitCode: number | null;
}

export const askGit = (
  cwd: string,
  args: string[],
  {
    env,
    input = "",
    limitMs = TREE_HASH_TIMEOUT_MS,
  }: { env?: NodeJS.ProcessEnv; input?: string; limitMs?: number } = {},
): Promise<GitAnswer> =>
  new Promise((resolve) => {
    const options = {
      cwd,
      encoding: "utf8" as const,
      // What it says about files it cannot read is only known in English.
      env: { ...process.env, LANGUAGE: "en", ...env },
      maxBuffer: MAX_GIT_OUTPUT,
      timeout: limitMs,
    };
    try {
      const { stdin } = execFile("git", args, options, (error, stdout, stderr) => {
        const code = error ? error.code : 0;
        resolve({ stdout, stderr, exitCode: typeof code === "number" ? code : null });
      });
      // One that ends early does not read it, which its answer tells.
      stdin?.on("error", () => undefined).end(input);
    } catch (error) {
      // More arguments than the system takes are refused at once.
      resolve({ stdout: "", stderr: String(error), exitCode: null });
    }
  });

const reasonOf = ({ stderr }: GitAnswer): Error =>
  new Error(stderr.trim().split("\n", 1)[0] || "git was stopped");

/** For what has to work. */
function outputOf(answer: GitAnswer): string {
  if (answer.exitCode !== 0) throw reasonOf(answer);
  return answer.stdout;
}

interface Place {
  topLevel: string;
  /** The project folder as seen from there: empty, or ending with a slash. */
  prefix: string;
  index: string;
  objects: string;
}

/** Undefined without git. */
async function locate(root: string): Promise<Place | undefined> {
  const wanted = "--show-toplevel --show-prefix --git-path index --git-path objects";
  const answer = await askGit(root, ["rev-parse", ...wanted.split(" ")]);
  if (answer.exitCode === null || /not a git repository/i.test(answer.stderr)) return undefined;
  const [topLevel = "", prefix = "", index = "", objects = ""] = outputOf(answer).split("\n");
  return {
    topLevel,
    prefix,
    index: path.resolve(root, index),
    objects: path.resolve(root, objects),
  };
}

/**
 * A copy of the index that git keeps up to date for us, with an object folder of its own, so that
 * the repository is not touched and only what changed is read again.
 */
interface IndexCopy {
  folder: string;
  /** Tells the index it was made from. */
  source: string;
  ask: (...args: string[]) => Promise<GitAnswer>;
  /** What the last look found. */
  tree?: string;
  files?: ReadonlyMap<string, string>;
  /** After the first look, which has to write all that is in no commit. */
  firstKb?: number;
}

const COPY_PREFIX = "planlens-tree-";

/** A temporary folder in which git keeps what it makes for us, and the settings for that. */
export function openObjectFolder(objects: string): { folder: string; env: NodeJS.ProcessEnv } {
  const folder = mkdtempSync(path.join(os.tmpdir(), COPY_PREFIX));
  const own = path.join(folder, "objects");
  mkdirSync(own);
  return {
    folder,
    env: { GIT_OBJECT_DIRECTORY: own, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects },
  };
}

/** By the index they were made from. */
const copies = new Map<string, IndexCopy>();

function dropCopy(index: string): void {
  const copy = copies.get(index);
  copies.delete(index);
  if (copy) rmSync(copy.folder, { recursive: true, force: true });
}

process.on("exit", () => {
  for (const index of [...copies.keys()]) dropCopy(index);
});

/** What killed processes left in the temporary folder. */
export async function removeLeftovers(): Promise<void> {
  const folder = os.tmpdir();
  const names = await readdir(folder).catch((): string[] => []);
  for (const name of names) {
    if (!name.startsWith(COPY_PREFIX) && !name.startsWith("planlens-example-")) continue;
    const target = path.join(folder, name);
    const { mtimeMs } = await stat(target).catch(() => ({ mtimeMs: Date.now() }));
    if (Date.now() - mtimeMs < LEFTOVER_MS) continue;
    await rm(target, { recursive: true, force: true }).catch(() => undefined);
  }
}

const stampOf = (file: string): string => {
  const info = statSync(file, { throwIfNoEntry: false });
  return info ? `${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}` : "";
};

async function copyIndex({ topLevel, index, objects }: Place, source: string): Promise<IndexCopy> {
  const { folder, env: ownObjects } = openObjectFolder(objects);
  const copied = path.join(folder, "index");
  const env = { ...ownObjects, GIT_INDEX_FILE: copied };
  // The copy is thrown away. Files too large for memory go straight into a pack.
  const settings = [
    `core.hooksPath=${folder}`,
    "core.looseCompression=0",
    "pack.compression=0",
  ].flatMap((setting) => ["-c", setting]);
  const ask: IndexCopy["ask"] = (...args) => askGit(topLevel, [...settings, ...args], { env });
  const copy = { folder, source, ask };
  copies.set(index, copy);
  // A repository without a first `git add` has no index yet.
  if (source !== "") {
    const savedAt = Math.floor(statSync(index).mtimeMs / 1000);
    copyFileSync(index, copied);
    // Git reads a file again only if it is not older than the index. A copy that looks newer would
    // hide an edit made within the second the index was saved.
    utimesSync(copied, savedAt, savedAt);
  }
  const own = ":(glob)**/.planlens/**";
  outputOf(await ask("rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", own));
  return copy;
}

/** Paths are as seen from the top folder of the repository. */
interface Repository {
  /** Git's id for all the content together. */
  tree: string;
  /** Mode and id of the content of every file, or the commit of a nested repository. */
  files: ReadonlyMap<string, string>;
  ignored: Map<string, string> | undefined;
  present: string[];
  unreadable: string[];
  /** A file stays in an index although it is ignored by now. */
  holdsIgnored: boolean;
}

const NOT_READ = [
  /^error: unable to index file '(.+)'$/gm,
  /^error: '(.+)' does not have a commit checked out$/gm,
  /^warning: could not open directory '(.+)': /gm,
];

/** Takes over what changed, and names what git could not read. */
async function updateCopy({ folder, ask }: IndexCopy): Promise<string[]> {
  const startedAt = Math.floor(Date.now() / 1000);
  const others = ":(exclude,glob)**/.planlens/**";
  const answer = await ask("add", "-A", "--ignore-errors", "--", ".", others);
  const { stderr, exitCode } = answer;
  const unreadable = NOT_READ.flatMap((text) =>
    Array.from(stderr.matchAll(text), ([, name]) => name!),
  );
  if (exitCode !== 0 && (exitCode !== 1 || unreadable.length === 0)) throw reasonOf(answer);
  // Git reads every file again that is not older than the index: it could have changed within the
  // same second. After this look that only goes for those written since it began.
  const index = path.join(folder, "index");
  if (existsSync(index)) utimesSync(index, startedAt, startedAt);
  return [...new Set(unreadable)];
}

function holdsAny(files: ReadonlyMap<string, string>, ignored: string[]): boolean {
  const entries = new Set(ignored);
  return [...files.keys()].some((file) => {
    if (entries.has(file) || entries.has(`${file}/`)) return true;
    for (let at = file.indexOf("/"); at >= 0; at = file.indexOf("/", at + 1)) {
      if (entries.has(file.slice(0, at + 1))) return true;
    }
    return false;
  });
}

async function listFiles({ ask }: IndexCopy): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const entry of outputOf(await ask("ls-files", "--stage", "-z")).split("\0")) {
    const [, id, file] = /^(\d+ [0-9a-f]+) \d\t(.+)$/s.exec(entry) ?? [];
    if (id && file) files.set(file, id);
  }
  return files;
}

async function readCopy({ topLevel, index }: Place, copy: IndexCopy): Promise<Repository> {
  const listIgnored = ["ls-files", "-o", "-i", "--exclude-standard", "--directory", "-z"];
  const [unreadable, others] = await Promise.all([updateCopy(copy), askGit(topLevel, listIgnored)]);
  const ignored = outputOf(others).split("\0");
  const tree = outputOf(await copy.ask("write-tree")).trim();
  if (tree !== copy.tree || !copy.files) {
    const [files, objects] = await Promise.all([listFiles(copy), copy.ask("count-objects", "-v")]);
    copy.files = files;
    copy.tree = tree;
    const size = /^size: (\d+)/m.exec(outputOf(objects));
    const kb = Number(size?.[1] ?? 0);
    copy.firstKb ??= kb;
    if (kb - copy.firstKb > MAX_PILED_KB) dropCopy(index);
  }
  return {
    tree,
    files: copy.files,
    ignored: readIgnored(topLevel, ignored),
    present: listPresent(ignored),
    unreadable,
    holdsIgnored: holdsAny(copy.files, ignored),
  };
}

async function readUpToDate(place: Place): Promise<Repository> {
  const { index } = place;
  const source = stampOf(index);
  if (copies.get(index)?.source !== source) dropCopy(index);
  const kept = copies.get(index);
  if (kept) {
    // Whatever is wrong with it, a new one may do better.
    const repository = await readCopy(place, kept).catch(() => undefined);
    if (repository && !repository.holdsIgnored) return repository;
    dropCopy(index);
  }
  try {
    return await readCopy(place, await copyIndex(place, source));
  } catch (error) {
    dropCopy(index);
    throw error;
  }
}

const turns = new Map<string, Promise<unknown>>();

/** One look after the other, because they share the copy and git locks it. */
function readInTurn(place: Place): Promise<Repository> {
  const before = turns.get(place.index) ?? Promise.resolve();
  const look = before.then(() => readUpToDate(place));
  turns.set(
    place.index,
    look.catch(() => undefined),
  );
  return look;
}

function hashTree({ tree, files, ignored, unreadable }: Repository): string | undefined {
  if (!ignored || unreadable.length > 0) return undefined;
  // A nested repository is stored as one commit id, which hides edits inside it.
  if ([...files.values()].some((id) => id.startsWith("160000 "))) return undefined;
  return createHash("sha256")
    .update([tree, ...[...ignored].map((entry) => entry.join("\0"))].join("\n"))
    .digest("hex");
}

export interface CodeState {
  /** The same for the same content, committed or not. Without `.planlens/` and ignored files. */
  id: string;
  /** Also identifies the local data. Undefined when that would not cover all the code. */
  treeHash: string | undefined;
  /** Content id of every file git tracks or would track, by path from the project folder. */
  files: ReadonlyMap<string, string>;
  /** Like `files`, but of the whole repository, by path from its top folder. */
  all: ReadonlyMap<string, string>;
  topLevel: string;
  /** The project folder as seen from there: empty, or ending with a slash. */
  prefix: string;
  /** Content of ignored files a run may read or write, such as `.env` or a local database. */
  ignored: ReadonlyMap<string, string>;
  /** What is there that git does not bring along; folders end with a slash. */
  present: string[];
  /** What git could not read. Nobody notices when something changes in there. */
  unreadable: string[];
}

/**
 * The code as it is now. In a sub-folder of a repository `id` and `ignored` still cover all of it,
 * because a run may use what lies outside the project. Nothing comes back without git, and only
 * the reason when git cannot read the code.
 */
export async function lookAtCode(root: string): Promise<{ code?: CodeState; problem?: string }> {
  try {
    const place = await locate(root);
    if (!place) return {};
    const { prefix, topLevel } = place;
    const repository = await readInTurn(place);
    const { tree, files, ignored, present, unreadable } = repository;
    const seen = (file: string) => path.posix.relative(prefix, file);
    const own = [...files].filter(([file]) => file.startsWith(prefix));
    const code = {
      id: tree,
      treeHash: hashTree(repository),
      files: new Map(own.map(([file, id]) => [file.slice(prefix.length), id])),
      all: files,
      topLevel,
      prefix,
      ignored: new Map([...(ignored ?? [])].map(([file, hash]) => [seen(file), hash])),
      present: present.map((name) => seen(name) + (name.endsWith("/") ? "/" : "")),
      unreadable: unreadable.map(seen),
    };
    return { code };
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}

export const readCode = async (root: string): Promise<CodeState | undefined> =>
  (await lookAtCode(root)).code;

export const computeTreeHash = async (root: string): Promise<string | undefined> =>
  (await readCode(root))?.treeHash;

const MAX_COMMITS_READ = 8;
/** The latest that were asked for. A commit never changes. */
const committed = new Map<string, Promise<ReadonlyMap<string, string>>>();

async function listCommitted(root: string, commit: string): Promise<ReadonlyMap<string, string>> {
  const files = new Map<string, string>();
  const list = await askGit(root, ["ls-tree", "-r", "-z", "--full-tree", commit]);
  for (const entry of outputOf(list).split("\0")) {
    const [, mode, id, file] = /^(\d+) \w+ ([0-9a-f]+)\t(.+)$/s.exec(entry) ?? [];
    if (file && !/(?:^|\/)\.planlens\//.test(file)) files.set(file, `${mode} ${id}`);
  }
  return files;
}

/** What a commit holds, in the form of `CodeState.all`. */
export function readCommitted(root: string, commit: string): Promise<ReadonlyMap<string, string>> {
  const files = committed.get(commit) ?? listCommitted(root, commit);
  committed.delete(commit);
  committed.set(commit, files);
  files.catch(() => committed.delete(commit));
  const [oldest] = committed.keys();
  if (committed.size > MAX_COMMITS_READ) committed.delete(oldest!);
  return files;
}

/** Files by path, with git's id of their content; empty, like one that is not listed, when gone. */
export type Files = ReadonlyMap<string, string>;

export const contentOf = (files: Files, file: string): string => files.get(file) ?? "";

/** The files that are not the same in both, with their content afterwards. */
export function listDifferent(before: Files, after: Files): Record<string, string> {
  const names = new Set([...before.keys(), ...after.keys()]);
  return Object.fromEntries(
    [...names]
      .filter((file) => contentOf(before, file) !== contentOf(after, file))
      .map((file) => [file, contentOf(after, file)]),
  );
}

/** Identifies the content of the files that `patterns` cover; all files without patterns. */
export function hashCovered({ files }: Pick<CodeState, "files">, patterns: string[]): string {
  const isCovered = matcherOf(patterns);
  const covered = [...files].filter(([file]) => patterns.length === 0 || isCovered(file));
  return shortHash(covered.map((entry) => entry.join("\0")).join("\n"));
}

/** The code a result about these milestones covers, to be stored with it. */
export interface JudgedCode {
  filesByNode: FilesByNode;
  /** `hashCovered` of the files of each milestone, where all the code was read. */
  ownIdByNode: Map<string, string>;
  /** `CodeState.id`, where all the code was read. */
  codeId?: string;
  code?: CodeState;
}

/**
 * Never throws. Reads all the code only for milestones without a changed file. What the caller
 * knows by now is not looked up again.
 */
export async function readJudgedCode(
  root: string,
  blueprint: Blueprint,
  nodeIds: Array<string | null>,
  { git, code: known }: { git?: GitSnapshot; code?: CodeState } = {},
): Promise<JudgedCode> {
  const filesByNode = git?.isGitRepo
    ? hashMilestoneFiles(root, blueprint, git.files, nodeIds)
    : await readMilestoneFiles(root, blueprint, nodeIds);
  const judged = blueprint.nodes.filter(({ id }) => nodeIds.includes(id));
  const isUnlisted = ({ id }: { id: string }) =>
    Object.keys(filesByNode.get(id) ?? {}).length === 0;
  const code = known ?? (judged.some(isUnlisted) ? await readCode(root) : undefined);
  const ownIds = code
    ? judged.map(({ id, expectedFiles }) => [id, hashCovered(code, expectedFiles)] as const)
    : [];
  return { filesByNode, ownIdByNode: new Map(ownIds), ...(code ? { codeId: code.id, code } : {}) };
}
