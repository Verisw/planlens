import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const LITERAL_HEAD_WARNING =
  'baseRef is set to literal "HEAD" (or omitted); committed edits will not appear in diffs. Pin baseRef to a starting commit SHA or branch ref to track committed changes.';

export type ChangedFileStatus = "modified" | "added" | "deleted" | "untracked";

export interface ChangedFileInfo {
  path: string;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  mtimeMs: number;
}

export interface GitSnapshot {
  isGitRepo: boolean;
  branch: string;
  headSha: string;
  baseRef: string;
  baseRefIsLiteralHead: boolean;
  files: ChangedFileInfo[];
  warning?: string;
}

async function execGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    maxBuffer: MAX_BUFFER_BYTES,
    encoding: "utf8",
  });
  return stdout;
}

function normalizeRepoPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function resolveSafePath(cwd: string, filePath: string): string | null {
  const root = path.resolve(cwd);
  const resolved = path.resolve(root, filePath);
  const rel = path.relative(root, resolved);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return null;
  }
  return resolved;
}

function normalizeBaseRef(baseRef?: string): {
  effectiveBaseRef: string;
  baseRefIsLiteralHead: boolean;
} {
  const trimmed = baseRef?.trim() ?? "";
  if (trimmed === "" || trimmed === "HEAD") {
    return {
      effectiveBaseRef: "HEAD",
      baseRefIsLiteralHead: true,
    };
  }
  return {
    effectiveBaseRef: trimmed,
    baseRefIsLiteralHead: false,
  };
}

function isBinaryBuffer(buf: Buffer): boolean {
  const inspectLen = Math.min(buf.length, 8192);
  for (let i = 0; i < inspectLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function splitContentLines(content: string): string[] {
  if (content.length === 0) return [];
  const lines = content.split(/\r?\n/);
  if (content.endsWith("\n") && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function parseNameStatus(output: string): Map<string, ChangedFileStatus> {
  const statuses = new Map<string, ChangedFileStatus>();
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine) continue;
    const parts = rawLine.split("\t");
    if (parts.length < 2) continue;
    const code = parts[0][0];
    const relPath = normalizeRepoPath(parts[parts.length - 1]);
    if (code === "A") {
      statuses.set(relPath, "added");
    } else if (code === "D") {
      statuses.set(relPath, "deleted");
    } else {
      statuses.set(relPath, "modified");
    }
  }
  return statuses;
}

function parseNumstat(output: string): Map<string, { additions: number; deletions: number }> {
  const stats = new Map<string, { additions: number; deletions: number }>();
  for (const rawLine of output.split(/\r?\n/)) {
    if (!rawLine) continue;
    const parts = rawLine.split("\t");
    if (parts.length < 3) continue;
    const additions = parts[0] === "-" ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deletions = parts[1] === "-" ? 0 : Number.parseInt(parts[1], 10) || 0;
    const relPath = normalizeRepoPath(parts.slice(2).join("\t"));
    stats.set(relPath, { additions, deletions });
  }
  return stats;
}

async function safeMtimeMs(cwd: string, relPath: string): Promise<number> {
  const fullPath = resolveSafePath(cwd, relPath);
  if (!fullPath) return 0;
  try {
    const info = await stat(fullPath);
    return info.mtimeMs;
  } catch {
    return 0;
  }
}

export async function getHeadSha(cwd: string): Promise<string> {
  const stdout = await execGit(cwd, ["rev-parse", "HEAD"]);
  return stdout.trim();
}

export async function inspectGit(cwd: string, baseRef?: string): Promise<GitSnapshot> {
  const { effectiveBaseRef, baseRefIsLiteralHead } = normalizeBaseRef(baseRef);
  const warnings: string[] = [];
  if (baseRefIsLiteralHead) {
    warnings.push(LITERAL_HEAD_WARNING);
  }

  let isGitRepo = false;
  try {
    const inside = (await execGit(cwd, ["rev-parse", "--is-inside-work-tree"])).trim();
    isGitRepo = inside === "true";
  } catch {
    isGitRepo = false;
  }

  if (!isGitRepo) {
    return {
      isGitRepo: false,
      branch: "",
      headSha: "",
      baseRef: effectiveBaseRef,
      baseRefIsLiteralHead,
      files: [],
      ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
    };
  }

  let branch = "";
  try {
    branch = (await execGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  } catch {
    branch = "";
  }

  let headSha = "";
  try {
    headSha = await getHeadSha(cwd);
  } catch {
    headSha = "";
  }

  const fileMap = new Map<string, ChangedFileInfo>();

  if (effectiveBaseRef.startsWith("-")) {
    warnings.push(`Invalid baseRef "${effectiveBaseRef}".`);
  } else if (headSha !== "" || effectiveBaseRef !== "HEAD") {
    try {
      const [nameStatusOut, numstatOut] = await Promise.all([
        execGit(cwd, [
          "diff",
          "--relative",
          "--no-color",
          "--no-ext-diff",
          "--no-renames",
          "--name-status",
          effectiveBaseRef,
        ]),
        execGit(cwd, [
          "diff",
          "--relative",
          "--no-color",
          "--no-ext-diff",
          "--no-renames",
          "--numstat",
          effectiveBaseRef,
        ]),
      ]);
      const statuses = parseNameStatus(nameStatusOut);
      const stats = parseNumstat(numstatOut);
      const trackedPaths = new Set([...statuses.keys(), ...stats.keys()]);

      for (const relPath of trackedPaths) {
        const status = statuses.get(relPath) ?? "modified";
        const counts = stats.get(relPath) ?? { additions: 0, deletions: 0 };
        const mtimeMs = status === "deleted" ? 0 : await safeMtimeMs(cwd, relPath);
        fileMap.set(relPath, {
          path: relPath,
          status,
          additions: counts.additions,
          deletions: counts.deletions,
          mtimeMs,
        });
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      warnings.push(`Failed to diff against baseRef "${effectiveBaseRef}": ${detail.trim()}`);
    }
  }

  try {
    const untrackedOut = await execGit(cwd, ["ls-files", "--others", "--exclude-standard"]);
    for (const rawLine of untrackedOut.split(/\r?\n/)) {
      if (!rawLine) continue;
      const relPath = normalizeRepoPath(rawLine);
      if (fileMap.has(relPath)) continue;

      const fullPath = resolveSafePath(cwd, relPath);
      if (!fullPath) continue;

      try {
        const [fileStat, buf] = await Promise.all([stat(fullPath), readFile(fullPath)]);
        const additions = isBinaryBuffer(buf) ? 0 : splitContentLines(buf.toString("utf8")).length;
        fileMap.set(relPath, {
          path: relPath,
          status: "untracked",
          additions,
          deletions: 0,
          mtimeMs: fileStat.mtimeMs,
        });
      } catch {
        // File may have been removed or is unreadable between ls-files and read.
      }
    }
  } catch {
    // Ignore ls-files failures so tracked diff results remain available.
  }

  const files = Array.from(fileMap.values()).sort((a, b) => a.path.localeCompare(b.path));

  return {
    isGitRepo: true,
    branch,
    headSha,
    baseRef: effectiveBaseRef,
    baseRefIsLiteralHead,
    files,
    ...(warnings.length > 0 ? { warning: warnings.join(" ") } : {}),
  };
}

export interface AddedLine {
  line: number;
  text: string;
}

/** Enough to keep the number of git runs low, and the command line short. */
const FILES_PER_DIFF = 500;

/** Reads by the counts in each hunk header, since an added line may itself look like a header. */
function parseAddedLines(diff: string): Map<string, AddedLine[]> {
  const byFile = new Map<string, AddedLine[]>();
  let added: AddedLine[] = [];
  let removedLeft = 0;
  let addedLeft = 0;
  let line = 0;
  for (const raw of diff.split("\n")) {
    if (addedLeft > 0 && raw.startsWith("+")) {
      added.push({ line, text: raw.slice(1).replace(/\r$/, "") });
      line += 1;
      addedLeft -= 1;
      continue;
    }
    if (removedLeft > 0 && raw.startsWith("-")) {
      removedLeft -= 1;
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (hunk) {
      removedLeft = Number(hunk[1] ?? 1);
      line = Number(hunk[2]);
      addedLeft = Number(hunk[3] ?? 1);
    } else if (raw.startsWith("+++ b/")) {
      added = [];
      // Git ends a name that holds a space with a tab.
      byFile.set(raw.slice("+++ b/".length).replace(/\t$/, ""), added);
    }
  }
  return byFile;
}

async function diffAddedLines(
  cwd: string,
  paths: string[],
  baseRef: string,
): Promise<Map<string, AddedLine[]>> {
  try {
    const diff = await execGit(cwd, [
      "--literal-pathspecs",
      "diff",
      "--relative",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      // The user's git settings must not change the format that is read here.
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--submodule=short",
      "--inter-hunk-context=0",
      "-U0",
      baseRef,
      "--",
      ...paths,
    ]);
    return parseAddedLines(diff);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || paths.length === 1) return new Map();
    const half = Math.ceil(paths.length / 2);
    return new Map([
      ...(await diffAddedLines(cwd, paths.slice(0, half), baseRef)),
      ...(await diffAddedLines(cwd, paths.slice(half), baseRef)),
    ]);
  }
}

/**
 * The added lines of every changed file that has any, in the order of `files`. One git run covers
 * many files: with a run for each, a thousand changed files took longer than a session start may.
 */
export async function readAddedLines(
  cwd: string,
  files: ReadonlyArray<Pick<ChangedFileInfo, "path" | "status">>,
  baseRef: string,
): Promise<Map<string, AddedLine[]>> {
  const { effectiveBaseRef } = normalizeBaseRef(baseRef);
  const tracked = files
    .filter(({ status }) => status === "added" || status === "modified")
    .map((file) => file.path);
  const found = new Map<string, AddedLine[]>();
  if (!effectiveBaseRef.startsWith("-")) {
    for (let i = 0; i < tracked.length; i += FILES_PER_DIFF) {
      const batch = tracked.slice(i, i + FILES_PER_DIFF);
      for (const [file, lines] of await diffAddedLines(cwd, batch, effectiveBaseRef)) {
        found.set(file, lines);
      }
    }
  }
  const result = new Map<string, AddedLine[]>();
  for (const { path: file, status } of files) {
    const lines = status === "untracked" ? await readAllLines(cwd, file) : found.get(file);
    if (lines && lines.length > 0) result.set(file, lines);
  }
  return result;
}

async function readAllLines(cwd: string, file: string): Promise<AddedLine[]> {
  const fullPath = resolveSafePath(cwd, file);
  if (!fullPath) return [];
  try {
    const buf = await readFile(fullPath);
    if (isBinaryBuffer(buf)) return [];
    return splitContentLines(buf.toString("utf8")).map((text, i) => ({ line: i + 1, text }));
  } catch {
    return [];
  }
}

export async function getFileDiff(cwd: string, filePath: string, baseRef: string): Promise<string> {
  const normalizedPath = normalizeRepoPath(filePath);

  let untrackedOut = "";
  try {
    untrackedOut = await execGit(cwd, [
      "ls-files",
      "--others",
      "--exclude-standard",
      "--",
      normalizedPath,
    ]);
  } catch {
    untrackedOut = "";
  }

  const isUntracked = untrackedOut
    .split(/\r?\n/)
    .some((entry) => normalizeRepoPath(entry) === normalizedPath);

  if (isUntracked) {
    const fullPath = resolveSafePath(cwd, normalizedPath);
    if (!fullPath) return "";
    const buf = await readFile(fullPath);
    if (isBinaryBuffer(buf)) {
      return `Binary untracked file: ${normalizedPath}\n`;
    }
    const lines = splitContentLines(buf.toString("utf8"));
    const header = [
      "--- /dev/null",
      `+++ b/${normalizedPath}`,
      `@@ -0,0 +${lines.length === 0 ? "0,0" : `1,${lines.length}`} @@`,
    ];
    const body = lines.map((text) => `+${text}`);
    return `${[...header, ...body].join("\n")}\n`;
  }

  const { effectiveBaseRef } = normalizeBaseRef(baseRef);
  if (effectiveBaseRef.startsWith("-")) return "";

  return execGit(cwd, [
    "diff",
    "--relative",
    "--no-color",
    "--no-ext-diff",
    effectiveBaseRef,
    "--",
    normalizedPath,
  ]);
}

export async function getBranchMergeBase(cwd: string): Promise<string | undefined> {
  let branch: string;
  try {
    branch = (await execGit(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
  } catch {
    return undefined;
  }
  if (branch.length === 0 || branch === "HEAD" || branch === "main" || branch === "master") {
    return undefined;
  }

  for (const baseBranch of ["main", "master", "origin/main", "origin/master"]) {
    try {
      const sha = (await execGit(cwd, ["merge-base", "HEAD", baseBranch])).trim();
      if (/^[0-9a-f]{40}$/i.test(sha)) {
        return sha;
      }
    } catch {
      // Try next base branch
    }
  }
  return undefined;
}
