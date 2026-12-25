import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { appendLines, createExclusive } from "./fileStore.js";
import { runGit, sharedFolder } from "./journal.js";

function succeeds(root: string, args: string[]): boolean {
  try {
    runGit(root, args);
    return true;
  } catch {
    return false;
  }
}

/** Whether the file, or any file of the folder, is in the repository already. */
export const isTracked = (root: string, file: string): boolean =>
  succeeds(root, ["ls-files", "--error-unmatch", "--", file]);

/** Whether "commit everything" leaves the file out. A tracked file is never ignored. */
export const isIgnored = (root: string, file: string): boolean =>
  succeeds(root, ["check-ignore", "-q", "--", file]);

/** The repository's private exclude list, and how a path of the project folder is written in it. */
function openExcludeList(root: string): {
  file: string;
  prefix: string;
  lineFor: (item: string) => string;
} {
  const [excludeFile = "", prefix = ""] = runGit(root, [
    "rev-parse",
    "--git-path",
    "info/exclude",
    "--show-prefix",
  ]).split("\n");
  return {
    file: path.resolve(root, excludeFile),
    prefix,
    lineFor: (item) => `/${`${prefix}${item}`.replace(/[\\*?[\]]/g, "\\$&")}`,
  };
}

/**
 * Leaves paths of the project folder out of commits. Uses the repository's private exclude list,
 * never the shared .gitignore. Best effort: a sandbox may forbid it, and the .gitignore may say
 * otherwise, so `isIgnored` tells what came of it.
 */
export function hideFromGit(root: string, paths: string[], what: string): void {
  try {
    const { file, lineFor } = openExcludeList(root);
    const known = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
    const added = paths.map(lineFor).filter((line) => !known.includes(line));
    if (added.length > 0) appendLines(file, [`# ${what}`, ...added]);
  } catch {
    // Git goes on seeing them.
  }
}

/**
 * Takes back what hideFromGit wrote about files that no checkout has any more, or git would stay
 * silent about a file of that name that somebody makes for the repository later.
 */
export function showToGit(root: string, paths: string[], what: string): void {
  try {
    const { file, prefix, lineFor } = openExcludeList(root);
    const checkouts = runGit(root, ["worktree", "list", "--porcelain"])
      .split("\n")
      .flatMap((line) => /^worktree (.+)$/.exec(line)?.[1] ?? []);
    const gone = new Set(
      paths
        .filter((item) => !checkouts.some((folder) => existsSync(path.join(folder, prefix, item))))
        .map(lineFor),
    );
    const heading = `# ${what}`;
    const text = readFileSync(file, "utf8");
    let isBelow = false;
    const kept = text.split("\n").filter((line) => {
      if (line.startsWith("#")) isBelow = line === heading;
      return !(isBelow && gone.has(line));
    });
    const left = kept.filter((line, at) => line !== heading || kept[at + 1]?.startsWith("/"));
    if (left.join("\n") !== text) writeFileSync(file, left.join("\n"));
  } catch {
    // Without git there is no list.
  }
}

/** Stands for the notes, command output and local paths next to it, which are nobody else's. */
const PRIVATE_RECORD = ".planlens/evidence.json";

/** For a folder without git: when that comes, the first commit takes everything it sees. */
function hideFromLaterGit(root: string): void {
  const folder = path.join(root, ".planlens");
  try {
    mkdirSync(folder, { recursive: true });
    createExclusive(path.join(folder, ".gitignore"), "*\n");
  } catch {
    // What cannot be written here holds no records either.
  }
}

/**
 * Agents commit everything they see. Where a team keeps a part of `.planlens/` in the repository,
 * its own rules hold. True when git would have taken the records until now.
 */
export function keepRecordsPrivate(root: string): boolean {
  if (sharedFolder(root) === null) {
    hideFromLaterGit(root);
    return false;
  }
  if (isIgnored(root, PRIVATE_RECORD) || isTracked(root, ".planlens")) return false;
  hideFromGit(root, [".planlens/"], "PlanLens records of this computer");
  return isIgnored(root, PRIVATE_RECORD);
}
