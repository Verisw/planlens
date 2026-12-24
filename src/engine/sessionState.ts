import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { appendLines, createExclusive, withFileLock } from "./fileStore.js";
import type { TerminalName } from "./hookInstall.js";

/**
 * Relative to the project folder. Holds empty marks and file names, and of what was said only the
 * one line that `doing.ts` keeps.
 */
export const SESSIONS_FOLDER = ".planlens/memory/sessions";

const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_FOLDER_RE = /^([a-z]+)-[0-9a-f]{16}$/;
const EDITED_FILE = "edited";
const TOUCHED_FILE = "touched";
const VISITED_FILE = "visited";

/** Raised by every tool call and taken when the agent stops. Without it a turn was only talk. */
export const WORKED = "worked";
/** An agent that was closed in the middle of its turn never says that it stopped. */
export const AT_WORK_MS = 30 * 60 * 1000;

/**
 * What one agent session was already told. Hooks fire often and can be installed twice (for the
 * project and for the whole machine), so every delivery is claimed here first.
 */
export interface SessionState {
  /** The name of its folder. */
  id: string;
  /** `withinMs`: older marks do not count. */
  has(mark: string, withinMs?: number): boolean;
  /** True for exactly one caller, and again once the mark is older than `againAfterMs`. */
  claim(mark: string, againAfterMs?: number): boolean;
  /** Forgets every mark that starts with `prefix`, so it can be claimed again. */
  forget(prefix: string): void;
  raise(flag: string): void;
  /** Keeps a short text. It replaces the one before. */
  write(name: string, text: string): void;
  read(name: string): string | undefined;
  /** True for one caller if the flag was raised since the last call. */
  take(flag: string): boolean;
  addEditedFiles(files: string[]): void;
  /** Files added since the last call. */
  takeEditedFiles(): string[];
  /** Remembers for the whole session which files it edited. */
  addTouchedFiles(files: string[]): void;
  touchedFiles(): string[];
  /** Remembers in which other projects it worked, by folder. */
  addVisited(root: string): void;
  visited(): string[];
}

export function shortHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** Marks may contain ids from the host, so anything unusual is replaced by its hash. */
function markFile(mark: string): string {
  return /^[a-z][\w.-]{0,79}$/i.test(mark) ? mark : `h-${shortHash(mark)}`;
}

function ageMs(file: string): number {
  return Date.now() - statSync(file).mtimeMs;
}

function removeOldSessions(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (!SESSION_FOLDER_RE.test(name)) continue;
    const target = path.join(folder, name);
    try {
      if (ageMs(target) > KEEP_MS) rmSync(target, { recursive: true, force: true });
    } catch {
      // Another hook is removing it as well.
    }
  }
}

/**
 * Null when the host names no session or the folder cannot be written. `dispatch` is for marks
 * that all sessions in the terminal of one task share.
 */
export function openSessionState(
  root: string,
  terminal: TerminalName | "dispatch",
  sessionId: string | undefined,
): SessionState | null {
  if (!sessionId) return null;
  const parent = path.join(root, SESSIONS_FOLDER);
  const folder = path.join(parent, `${terminal}-${shortHash(sessionId)}`);
  try {
    mkdirSync(parent, { recursive: true });
    createExclusive(path.join(parent, ".gitignore"), "*\n");
    if (mkdirSync(folder, { recursive: true }) !== undefined) removeOldSessions(parent);
  } catch {
    return null;
  }
  const fileOf = (mark: string) => path.join(folder, markFile(mark));

  const claim = (mark: string, againAfterMs = Number.POSITIVE_INFINITY): boolean => {
    const file = fileOf(mark);
    try {
      if (createExclusive(file, "")) return true;
      if (ageMs(file) <= againAfterMs) return false;
      return withFileLock(file, () => {
        if (ageMs(file) <= againAfterMs) return false;
        const now = new Date();
        utimesSync(file, now, now);
        return true;
      });
    } catch {
      return false;
    }
  };

  const take = (flag: string): boolean => {
    try {
      unlinkSync(fileOf(flag));
      return true;
    } catch {
      return false;
    }
  };

  const readList = (name: string): string[] => {
    try {
      return readFileSync(path.join(folder, name), "utf8").split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  const addToList = (name: string, lines: string[]): void => {
    const known = new Set(readList(name));
    const added = lines.filter((line) => !known.has(line));
    if (added.length > 0) appendLines(path.join(folder, name), added);
  };

  return {
    id: path.basename(folder),
    claim,
    take,
    has: (mark, withinMs = Number.POSITIVE_INFINITY) => {
      try {
        return ageMs(fileOf(mark)) <= withinMs;
      } catch {
        return false;
      }
    },
    touchedFiles: () => readList(TOUCHED_FILE),
    addTouchedFiles: (files) => addToList(TOUCHED_FILE, files),
    visited: () => readList(VISITED_FILE),
    addVisited: (root) => addToList(VISITED_FILE, [root]),
    forget: (prefix) => {
      for (const name of readdirSync(folder)) {
        if (name.startsWith(prefix)) take(name);
      }
    },
    raise: (flag) => {
      // Written every time, so that its age tells when it was last raised.
      writeFileSync(fileOf(flag), "");
    },
    write: (name, text) => writeFileSync(fileOf(name), text, { mode: 0o600 }),
    read: (name) => {
      try {
        return readFileSync(fileOf(name), "utf8");
      } catch {
        return undefined;
      }
    },
    addEditedFiles: (files) => appendLines(path.join(folder, EDITED_FILE), files),
    takeEditedFiles: () => {
      const taken = path.join(folder, `${EDITED_FILE}-${process.pid}`);
      try {
        // Renaming hands the list to one caller, and later edits start a new one.
        renameSync(path.join(folder, EDITED_FILE), taken);
        const files = readFileSync(taken, "utf8").split("\n").filter(Boolean);
        unlinkSync(taken);
        return [...new Set(files)];
      } catch {
        return [];
      }
    },
  };
}

/** One for each session and each helper; only those of the last seven days are kept. */
export function listSessionFolders(root: string): string[] {
  const folder = path.join(root, SESSIONS_FOLDER);
  try {
    const names = readdirSync(folder).filter((name) => SESSION_FOLDER_RE.test(name));
    return names.map((name) => path.join(folder, name));
  } catch {
    return [];
  }
}

/** When each terminal last received the project's memory. */
export function listDeliveries(root: string): Partial<Record<TerminalName, string>> {
  const newest = new Map<string, number>();
  for (const folder of listSessionFolders(root)) {
    const [terminal = ""] = path.basename(folder).split("-");
    try {
      for (const mark of readdirSync(folder)) {
        if (!mark.startsWith("brief-") || mark.endsWith(".lock")) continue;
        const at = statSync(path.join(folder, mark)).mtimeMs;
        newest.set(terminal, Math.max(newest.get(terminal) ?? 0, at));
      }
    } catch {
      // Removed while it was being read.
    }
  }
  return Object.fromEntries([...newest].map(([name, at]) => [name, new Date(at).toISOString()]));
}

/** Whether an agent is in the middle of its turn, so that the code may be half finished. */
export function isAgentAtWork(root: string): boolean {
  try {
    return listSessionFolders(root).some((folder) => {
      const mark = statSync(path.join(folder, WORKED), { throwIfNoEntry: false });
      return mark !== undefined && Date.now() - mark.mtimeMs < AT_WORK_MS;
    });
  } catch {
    return false;
  }
}
