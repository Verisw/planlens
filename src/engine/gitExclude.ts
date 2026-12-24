import { existsSync, mkdirSync, readFileSync } from "node:fs";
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

/**
 * Leaves paths of the project folder out of commits. Uses the repository's private exclude list,
 * never the shared .gitignore. Best effort: a sandbox may forbid it, and the .gitignore may say
 * otherwise, so `isIgnored` tells what came of it.
 */
export function hideFromGit(root: string, paths: string[], what: string): void {
  try {
    const [excludeFile = "", prefix = ""] = runGit(root, [
      "rev-parse",
      "--git-path",
      "info/exclude",
      "--show-prefix",
    ]).split("\n");
    const file = path.resolve(root, excludeFile);
    const known = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
    const added = paths
      .map((item) => `/${`${prefix}${item}`.replace(/[\\*?[\]]/g, "\\$&")}`)
      .filter((line) => !known.includes(line));
    if (added.length > 0) appendLines(file, [`# ${what}`, ...added]);
  } catch {
    // Git goes on seeing them.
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
