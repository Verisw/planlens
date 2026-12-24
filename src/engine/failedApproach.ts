import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { createExclusive, withFileLock } from "./fileStore.js";
import { inspectGit, readAddedLines } from "./gitInspector.js";
import { matchGlob } from "./glob.js";
import { appendJournalEvents, type JournalEvent, readJournal } from "./journal.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { atomicWriteJson } from "./schema.js";
import { redactSecrets } from "./secretPatterns.js";
import { bareCommand } from "./testCommand.js";

/**
 * Notices approaches that were tried, failed a check and were then taken out again. Only salted
 * hashes of the added lines and the names they use are kept, never the code itself.
 */

/** Relative to the project folder. */
export const FAILURES_FOLDER = ".planlens/memory/failures";

const MIN_LINES = 5;
const MIN_GONE_SHARE = 0.4;
const MAX_SNAPSHOTS = 5;
const MAX_LINES = 3_000;
const MAX_FILES = 40;
const MAX_NAMES = 6;
const MAX_RECORDS_PER_NODE = 5;

/** Say nothing about the approach, and "vanish" whenever a whole file does. */
const COMMON_WORDS = new Set(
  (
    "abstract async await boolean break case catch class const continue default delete describe " +
    "elif else enum except export extends false final finally from func function implements import " +
    "interface lambda length make match none null number object package pass private protected " +
    "public raise readonly require return self static string struct super switch test this throw " +
    "true type typeof undefined unknown void while with yield expect"
  ).split(" "),
);

interface FailedLine {
  hash: string;
  names: string[];
}

interface FailureSnapshot {
  at: string;
  cmd: string;
  error: string;
  /** Another branch, commit or stash also makes lines vanish, without anyone giving up on them. */
  place: string;
  salt: string;
  files: Record<string, FailedLine[]>;
}

export interface CheckRun {
  root: string;
  nodeId: string;
  /** The file patterns of the milestone. */
  expectedFiles: string[];
  cmd: string;
  exitCode: number;
  output: string;
  locale: "zh" | "en";
}

function git(root: string, args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/** Empty outside a repository and before the first commit. */
function currentPlace(root: string): string {
  const head = git(root, ["rev-parse", "-q", "--verify", "HEAD"]);
  if (!head) return "";
  const branch = git(root, ["symbolic-ref", "-q", "HEAD"]);
  const stash = git(root, ["rev-parse", "-q", "--verify", "refs/stash"]);
  return [head, branch, stash].join(" ");
}

function hashLine(salt: string, line: string): string {
  return createHash("sha256").update(salt).update(line.trim()).digest("hex").slice(0, 16);
}

/** Identifiers only: text in quotes and comments could hold anything. */
function namesIn(line: string): string[] {
  const code = line
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, " ")
    .replace(/["'`].*$/, "")
    .replace(/\/\/.*$|^\s*(?:#|\/?\*).*$/, "");
  const words = code.match(/[\p{L}_$][\p{L}\p{N}_$]{3,}/gu) ?? [];
  return [...new Set(words.filter((word) => !COMMON_WORDS.has(word.toLowerCase())))];
}

function isTelling(line: string): boolean {
  return /[\p{L}\p{N}]{2}/u.test(line) && line.trim().length > 3;
}

/** The line that names the problem, without colours. */
function firstError(root: string, output: string): string {
  const lines = output
    // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colours start with ESC.
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const line =
    lines.find((text) => /\b(?:\w*error|\w*exception|fail(?:ed|ure)?|expected)\b/i.test(text)) ??
    lines.at(-1) ??
    "";
  return redactSecrets(maskKnownSecrets(root, line.slice(0, 1_000))).slice(0, 200);
}

/** A narrower or wider run of the same command counts as the same check. */
function isSameCheck(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
}

function readText(root: string, file: string): string {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch {
    return "";
  }
}

async function takeSnapshot(run: CheckRun, cmd: string, place: string): Promise<FailureSnapshot> {
  const { root } = run;
  const salt = randomBytes(16).toString("hex");
  const changed = (await inspectGit(root, "HEAD")).files.filter(
    (file) =>
      file.status !== "deleted" &&
      file.additions > 0 &&
      !file.path.startsWith(".planlens/") &&
      run.expectedFiles.some((pattern) => matchGlob(pattern, file.path)),
  );
  const files: FailureSnapshot["files"] = {};
  let room = MAX_LINES;
  for (const [file, added] of await readAddedLines(root, changed.slice(0, MAX_FILES), "HEAD")) {
    const lines = added.filter(({ text }) => isTelling(text)).slice(0, room);
    room -= lines.length;
    if (lines.length === 0) continue;
    files[file] = lines.map(({ text }) => ({
      hash: hashLine(salt, text),
      names: namesIn(text).filter(
        (name) => redactSecrets(maskKnownSecrets(root, name)) === name && name.length <= 60,
      ),
    }));
  }
  return {
    at: new Date().toISOString(),
    cmd,
    error: firstError(root, run.output),
    place,
    salt,
    files,
  };
}

/** What of a failed version is no longer there; null while most of it still is. */
function findRemoved(
  root: string,
  snapshot: FailureSnapshot,
): { names: string[]; files: string[] } | null {
  const files = Object.keys(snapshot.files);
  const texts = files.map((file) => readText(root, file));
  // Compared with all of them, because code that only moved was not given up.
  const present = new Set(
    texts.flatMap((text) => text.split("\n").map((line) => hashLine(snapshot.salt, line))),
  );
  const all = Object.values(snapshot.files).flat();
  const gone = all.filter((line) => !present.has(line.hash));
  if (gone.length < MIN_LINES || gone.length / all.length < MIN_GONE_SHARE) return null;

  const stillUsed = new Set(
    texts.flatMap((text) => text.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? []),
  );
  const uses = new Map<string, number>();
  for (const name of gone.flatMap((line) => line.names)) {
    if (!stillUsed.has(name)) uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  // Without a name that vanished it was an edit, not another approach.
  if (uses.size === 0) return null;
  return {
    names: [...uses]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_NAMES)
      .map(([name]) => name),
    files: files.filter((file) => snapshot.files[file]!.some((line) => !present.has(line.hash))),
  };
}

function snapshotFile(root: string, nodeId: string): string {
  const name = createHash("sha256").update(nodeId).digest("hex").slice(0, 16);
  return path.join(root, FAILURES_FOLDER, `${name}.json`);
}

function loadSnapshots(file: string): FailureSnapshot[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? (parsed as FailureSnapshot[]) : [];
  } catch {
    return [];
  }
}

/** Records written by this module that nobody has confirmed or rejected yet. */
export function listUnconfirmed(
  root: string,
  nodeId?: string,
): Array<Extract<JournalEvent, { kind: "attempt" }>> {
  return readJournal(root).entries.flatMap(({ event, retracted }) =>
    event.kind === "attempt" &&
    event.unconfirmed &&
    !retracted &&
    (nodeId === undefined || event.nodeId === nodeId)
      ? [event]
      : [],
  );
}

function recordRemoved(run: CheckRun, snapshots: FailureSnapshot[]): void {
  const { root, nodeId } = run;
  const known = new Set(readJournal(root).events.map((event) => event.id));
  let room =
    MAX_RECORDS_PER_NODE -
    readJournal(root).events.filter(
      (event) => event.kind === "attempt" && event.source === "system" && event.nodeId === nodeId,
    ).length;
  for (const snapshot of snapshots) {
    const removed = findRemoved(root, snapshot);
    if (!removed || room <= 0) continue;
    const key = JSON.stringify([nodeId, [...removed.names].sort()]);
    const id = `auto-${createHash("sha256").update(key).digest("hex").slice(0, 12)}`;
    if (known.has(id)) continue;
    known.add(id);
    room -= 1;
    const names = removed.names.join(", ");
    appendJournalEvents(root, [
      {
        kind: "attempt",
        id,
        at: snapshot.at,
        source: "system",
        result: "failed",
        unconfirmed: true,
        text:
          run.locale === "zh"
            ? `用到 ${names} 的写法，检查失败后被撤掉了`
            : `Code using ${names} was removed after a failed check`,
        ...(snapshot.error ? { reason: snapshot.error } : {}),
        files: removed.files,
        nodeId,
      },
    ]);
  }
}

/** Call after every check: a failure is remembered, and the next success tells what was dropped. */
export async function trackApproaches(run: CheckRun): Promise<void> {
  const { root } = run;
  const file = snapshotFile(root, run.nodeId);
  if (run.exitCode === 0 && !existsSync(file)) return;
  const place = currentPlace(root);
  const cmd = redactSecrets(maskKnownSecrets(root, bareCommand(run.cmd)));
  const latest = run.exitCode === 0 || !place ? null : await takeSnapshot(run, cmd, place);

  mkdirSync(path.dirname(file), { recursive: true });
  createExclusive(path.join(path.dirname(file), ".gitignore"), "*\n");
  withFileLock(file, () => {
    const usable = loadSnapshots(file).filter((snapshot) => snapshot.place === place);
    if (run.exitCode === 0) {
      const settled = usable.filter((snapshot) => isSameCheck(snapshot.cmd, cmd));
      recordRemoved(run, settled);
      const waiting = usable.filter((snapshot) => !settled.includes(snapshot));
      if (waiting.length > 0) atomicWriteJson(file, waiting);
      else if (existsSync(file)) unlinkSync(file);
      return;
    }
    // An earlier failure only matters if its code was already replaced by something else.
    const replaced = usable.filter((snapshot) => findRemoved(root, snapshot) !== null);
    const next = latest && Object.keys(latest.files).length > 0 ? [...replaced, latest] : replaced;
    atomicWriteJson(file, next.slice(-MAX_SNAPSHOTS));
  });
}
