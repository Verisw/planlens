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

function resolveSafePath(cwd: string, filePath: string): string | null {
  const root = path.resolve(cwd);
  const resolved = path.resolve(root, filePath);
  const rel = path.relative(root, resolved);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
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

export async function getAddedLines(
  cwd: string,
  filePath: string,
  baseRef: string,
  isUntracked: boolean,
): Promise<Array<{ line: number; text: string }>> {
  const normalizedPath = normalizeRepoPath(filePath);

  if (isUntracked) {
    const fullPath = resolveSafePath(cwd, normalizedPath);
    if (!fullPath) return [];
    try {
      const buf = await readFile(fullPath);
      if (isBinaryBuffer(buf)) return [];
      return splitContentLines(buf.toString("utf8")).map((text, idx) => ({
        line: idx + 1,
        text,
      }));
    } catch {
      return [];
    }
  }

  const { effectiveBaseRef } = normalizeBaseRef(baseRef);
  if (effectiveBaseRef.startsWith("-")) return [];

  let diffOut: string;
  try {
    diffOut = await execGit(cwd, [
      "diff",
      "--relative",
      "--no-color",
      "--no-ext-diff",
      "-U0",
      effectiveBaseRef,
      "--",
      normalizedPath,
    ]);
  } catch {
    return [];
  }

  const added: Array<{ line: number; text: string }> = [];
  let inHunk = false;
  let newLine = 0;

  for (const rawLine of diffOut.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    if (line.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }

    const hunkMatch = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunkMatch) {
      inHunk = true;
      newLine = Number.parseInt(hunkMatch[1], 10);
      continue;
    }

    if (!inHunk) continue;

    if (line.startsWith("+")) {
      added.push({ line: newLine, text: line.slice(1) });
      newLine += 1;
    } else if (line.startsWith(" ")) {
      newLine += 1;
    }
    // Deletions ("-") and "\ No newline at end of file" do not advance newLine.
  }

  return added;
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
    return [...header, ...body].join("\n") + "\n";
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
