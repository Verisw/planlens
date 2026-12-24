import { existsSync, mkdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createExclusive } from "./fileStore.js";
import { getJournalPath, getLocalJournalPath, hasSharedJournal } from "./journal.js";
import { quoteArg } from "./selfCommand.js";

/** Any of these marks a folder PlanLens manages. `~/.planlens` holds only the machine registry. */
const PROJECT_FILES = [
  "blueprint.json",
  "requests.json",
  "review.json",
  "context.json",
  "evidence.json",
  "server.json",
  path.join("memory", "journal.jsonl"),
];

export function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    return path.resolve(folder);
  }
}

export function isInside(folder: string, target: string): boolean {
  const rel = path.relative(folder, target);
  return rel === "" || (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..");
}

function* selfAndParents(folder: string): Generator<string> {
  for (let current = folder; ; current = path.dirname(current)) {
    yield current;
    if (path.dirname(current) === current) return;
  }
}

/** Top folder of the git checkout; in a linked worktree or submodule `.git` is a file. */
export function checkoutRoot(folder: string): string | null {
  for (const current of selfAndParents(folder)) {
    if (existsSync(path.join(current, ".git"))) return current;
  }
  return null;
}

/**
 * The nearest PlanLens project at or above `start`, never leaving its git checkout. A fresh
 * worktree has no `.planlens/` yet, but the log it shares with the others identifies it.
 */
export function findProjectRoot(start: string): string | null {
  const from = realFolder(start);
  const top = checkoutRoot(from);
  const home = realFolder(os.homedir());
  for (const folder of selfAndParents(from)) {
    if (folder === home && folder !== from) return null;
    if (PROJECT_FILES.some((name) => existsSync(path.join(folder, ".planlens", name)))) {
      return folder;
    }
    if (top && hasSharedJournal(top, path.relative(top, folder))) return folder;
    if (folder === top) return null;
  }
  return null;
}

/**
 * Makes the folder a project in every worktree of its repository, which is what lets hooks speak
 * up there: it gets the log they all share, if only an empty one.
 */
export function markProject(root: string): void {
  // Sandboxed agents often cannot write inside `.git`.
  for (const log of [getJournalPath(root), getLocalJournalPath(root)]) {
    try {
      mkdirSync(path.dirname(log), { recursive: true });
      createExclusive(log, "");
      return;
    } catch {
      // Without any it is no project until something is recorded.
    }
  }
}

/** Where to keep records when `start` may not belong to a project yet. */
export function projectRootOrDefault(start: string): string {
  const from = realFolder(start);
  return findProjectRoot(from) ?? checkoutRoot(from) ?? from;
}

export interface SessionProject {
  root: string;
  /** False when nothing was ever recorded here, so there is nothing to tell the session. */
  known: boolean;
  /** False when the agent is in other code, whose test results say nothing about this project. */
  ownsCode: boolean;
  /** The project the session was opened in. What is noted about it is kept there. */
  home: string;
}

/**
 * The project an agent session belongs to. `cwd` follows the agent's `cd`, so on its own it can
 * point at a subfolder, an unrelated nested project or other code; `openedIn` lists the folders
 * the host says the session was opened in.
 */
export function resolveSessionProject(cwd: string, openedIn: string[]): SessionProject {
  const here = realFolder(cwd);
  const opened = openedIn
    .filter((folder) => folder.length > 0 && existsSync(folder))
    .map(findProjectRoot)
    .filter((root): root is string => root !== null);
  const own =
    opened.find((root) => isInside(root, here) && checkoutRoot(root) === checkoutRoot(here)) ??
    findProjectRoot(here);
  const home = opened[0];
  if (own) return { root: own, known: true, ownsCode: true, home: home ?? own };
  if (home) return { root: home, known: true, ownsCode: false, home };
  const root = checkoutRoot(here) ?? here;
  return { root, known: false, ownsCode: true, home: root };
}

/** `file` as seen from the project folder, or null when it lies outside. */
export function toProjectPath(file: string, cwd: string, root: string): string | null {
  const absolute = path.resolve(cwd, file);
  const real = path.join(realFolder(path.dirname(absolute)), path.basename(absolute));
  const inside = [real, absolute].find((candidate) => isInside(root, candidate));
  return inside ? path.relative(root, inside).split(path.sep).join("/") : null;
}

/**
 * Paths or patterns as seen from the project folder; agents also write them that way inside a
 * subfolder, so the reading that exists wins. `**` alone always means the whole project.
 */
export function toProjectFiles(files: string[], typedIn: string, root: string): string[] {
  const exists = (file: string) => {
    const parts = file.split("/");
    const firstPattern = parts.findIndex((part) => /[*?]/.test(part));
    const fixed = firstPattern < 0 ? parts : parts.slice(0, firstPattern);
    return existsSync(path.join(root, ...fixed));
  };
  return files.map((file) => {
    if (/^\*\*(?:\/\*)?$/.test(file)) return file;
    const candidates = [toProjectPath(file, typedIn, root), toProjectPath(file, root, root)]
      .filter((candidate) => candidate !== null)
      .map((candidate) => candidate || ".");
    return candidates.find(exists) ?? candidates[0] ?? file;
  });
}

/** `command`, typed in `folder`, as it has to be typed in the project folder. */
export function commandFromProjectRoot(command: string, folder: string, root: string): string {
  const rel = path.relative(root, folder).split(path.sep).join("/");
  if (rel === "") return command;
  return `cd ${/^[\p{L}\p{N}_@%+=:,./-]+$/u.test(rel) ? rel : quoteArg(rel)} && ${command}`;
}

const LEADING_CD = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|"']+))\s*(?:&&|;|\n)\s*/;

/**
 * The folder a leading `cd` went to, when that is not where the command is said to have ended:
 * some terminals put the agent back into its folder afterwards. A bare `cd ..` cannot be told
 * apart from one that stayed, and a target with a variable cannot be read; both count as stayed.
 */
function folderLeftAgain(target: string, ended: string): string | null {
  if (/[$`*?]/.test(target) || target.startsWith("-")) return null;
  const goal = target.replace(/^~(?=\/|$)/, os.homedir());
  const folder = realFolder(path.resolve(ended, goal));
  if (path.isAbsolute(goal)) return folder === ended ? null : folder;
  const tail = path.normalize(goal).replace(/^(?:\.\.(?:[\\/]|$))+|[\\/]+$/g, "");
  if (
    tail === "" ||
    tail === "." ||
    `${ended}${path.sep}`.endsWith(`${path.sep}${tail}${path.sep}`)
  ) {
    return null;
  }
  // Behind a link the names differ although the agent stayed.
  return existsSync(folder) ? folder : null;
}

/**
 * Same for a command reported by a hook, which names the folder the command ended in rather than
 * the one it was typed in. A single leading `cd` explains that folder, so the rest ran there.
 * Null when the command ran or ended in other code.
 */
export function reportedCommandFromProjectRoot(
  command: string,
  endedIn: string,
  root: string,
): string | null {
  const base = realFolder(root);
  const ended = realFolder(endedIn);
  if (!isInside(base, ended)) return null;
  const cd = LEADING_CD.exec(command);
  const target = cd?.[1] ?? cd?.[2] ?? cd?.[3];
  const left = target === undefined ? null : folderLeftAgain(target, ended);
  if (left && !isInside(base, left)) return null;
  const rest = command.slice(cd?.[0].length ?? 0);
  // A `cd` inside parentheses does not move the shell.
  const movesAgain = /(?:^|[\s;&|])(?:cd|pushd|popd)(?:\s|$)/.test(rest.replace(/\([^()]*\)/g, ""));
  return movesAgain ? command : commandFromProjectRoot(rest, left ?? ended, base);
}

/**
 * Same for a command whose starting folder is known. Null when it ran in other code, or when a
 * leading `cd` goes somewhere only the shell can tell.
 */
export function startedCommandFromProjectRoot(
  command: string,
  startedIn: string,
  root: string,
): string | null {
  const base = realFolder(root);
  const started = realFolder(startedIn);
  const cd = LEADING_CD.exec(command);
  const target = cd?.[1] ?? cd?.[2] ?? cd?.[3];
  if (!cd || target === undefined) {
    return isInside(base, started) ? commandFromProjectRoot(command, started, base) : null;
  }
  if (/^[~-]|[$`*?]/.test(target)) return null;
  const folder = realFolder(path.resolve(started, target));
  if (!isInside(base, folder)) return null;
  return commandFromProjectRoot(command.slice(cd[0].length), folder, base);
}
