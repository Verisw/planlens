import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { findNearTop } from "./folderWalk.js";
import {
  appendJournalEvents,
  getJournalPath,
  getLocalJournalPath,
  type JournalEvent,
  readJournal,
} from "./journal.js";
import { writtenForms } from "./knownSecrets.js";

/**
 * Erases text from PlanLens records. Bytes are overwritten in place with as many `*`; the file is
 * never replaced, because another session may append to the same log at that very moment.
 */

export const MIN_ERASED_LENGTH = 6;
const MAX_ROUNDS = 3;
export const ERASED = "[erased]";
const STATE_FOLDER = ".planlens";

/** Decisions are tied to a hash of the wording in these files, so only a person may reword them. */
const HAND_EDITED_FILES = new Set(["blueprint.json", "plan.md"]);
/** Erasing part of one of these would orphan or hide the record it belongs to. */
const STRUCTURAL_KEY = /^(?:id|at)$|(?:Id|Ids|At|Hash|Sha)$/;

export interface EraseHit {
  file: string;
  count: number;
}

export interface EraseScan {
  hits: EraseHit[];
  /** Overwriting would break these, so they need a person. */
  manual: EraseHit[];
  unreadable: string[];
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: 5_000,
    stdio: ["ignore", "pipe", "ignore"],
  });
}

/** State folders of every PlanLens project in every worktree, and the logs they share. */
function listRecordFolders(cwd: string): string[] {
  const folders = [path.join(cwd, STATE_FOLDER)];
  try {
    const common = git(cwd, ["rev-parse", "--git-common-dir"]).trim();
    folders.push(path.join(path.resolve(cwd, common), "planlens"));
    for (const line of git(cwd, ["worktree", "list", "--porcelain"]).split("\n")) {
      if (!line.startsWith("worktree ")) continue;
      const checkout = line.slice("worktree ".length);
      folders.push(
        ...findNearTop(checkout, (entry) => entry.isDirectory() && entry.name === STATE_FOLDER),
      );
    }
  } catch {
    // Not a git repository: only the project's own folder exists.
  }
  return [...new Set(folders.filter((f) => existsSync(f)).map((f) => realpathSync(f)))];
}

/** The folders of every PlanLens project in every worktree. */
export const listProjects = (cwd: string): string[] =>
  listRecordFolders(cwd)
    .filter((folder) => path.basename(folder) === STATE_FOLDER)
    .map((folder) => path.dirname(folder));

function listFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return listFiles(full);
    return entry.isFile() ? [full] : [];
  });
}

function toPatterns(value: string): Buffer[] {
  const inJson = JSON.stringify(value).slice(1, -1);
  // Recorded output may itself contain JSON.
  const inNestedJson = JSON.stringify(inJson).slice(1, -1);
  return [...new Set([...writtenForms(value), inNestedJson])]
    .map((form) => Buffer.from(form, "utf8"))
    .sort((a, b) => b.length - a.length);
}

function overwriteMatches(content: Buffer, patterns: Buffer[]): { cleaned: Buffer; count: number } {
  const cleaned = Buffer.from(content);
  let count = 0;
  for (const pattern of patterns) {
    let at = cleaned.indexOf(pattern);
    while (at !== -1) {
      cleaned.fill("*", at, at + pattern.length);
      count += 1;
      at = cleaned.indexOf(pattern, at + pattern.length);
    }
  }
  return { cleaned, count };
}

/** Only free text may differ: same keys, numbers, ids and one-word states such as `failed`. */
function onlyTextDiffers(before: unknown, after: unknown, key = ""): boolean {
  if (typeof before === "string") {
    if (before === after) return true;
    return typeof after === "string" && !STRUCTURAL_KEY.test(key) && !/^[a-z_]+$/.test(before);
  }
  if (typeof before !== "object" || before === null) return before === after;
  if (typeof after !== "object" || after === null) return false;
  const source = before as Record<string, unknown>;
  const target = after as Record<string, unknown>;
  const keys = Object.keys(source);
  return (
    keys.length === Object.keys(target).length &&
    keys.every(
      (name) =>
        name in target &&
        onlyTextDiffers(source[name], target[name], Array.isArray(before) ? key : name),
    )
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function canOverwrite(file: string, before: string, after: string): boolean {
  if (HAND_EDITED_FILES.has(path.basename(file))) return false;
  const [oldParts, newParts] = file.endsWith(".jsonl")
    ? [before.split("\n"), after.split("\n")]
    : [[before], [after]];
  return oldParts.every((part, index) => {
    const parsed = parseJson(part);
    // Not JSON, or already damaged: there is no structure to protect.
    return parsed === undefined || onlyTextDiffers(parsed, parseJson(newParts[index] ?? ""));
  });
}

/** Where a value occurs in the records, in any form it is usually written in. */
export function findInRecords(cwd: string, value: string): EraseScan {
  const patterns = toPatterns(value);
  const scan: EraseScan = { hits: [], manual: [], unreadable: [] };
  for (const file of listRecordFolders(cwd).flatMap(listFiles)) {
    let content: Buffer;
    try {
      content = readFileSync(file);
    } catch {
      scan.unreadable.push(file);
      continue;
    }
    const { cleaned, count } = overwriteMatches(content, patterns);
    if (count === 0) continue;
    const safe = canOverwrite(file, content.toString("utf8"), cleaned.toString("utf8"));
    (safe ? scan.hits : scan.manual).push({ file, count });
  }
  return scan;
}

/** The files that hold any of these texts, for whoever can only name them. */
export function findTexts(
  cwd: string,
  texts: Array<string | undefined>,
): { left: string[]; unreadable: string[] } {
  const wanted = Array.from(new Set(texts.map((text) => text?.trim() ?? ""))).filter(
    (text) => text.length >= MIN_ERASED_LENGTH,
  );
  const scans = wanted.map((text) => findInRecords(cwd, text));
  const filesOf = (list: string[]) => Array.from(new Set(list));
  return {
    left: filesOf(scans.flatMap(({ hits, manual }) => [...hits, ...manual].map((h) => h.file))),
    unreadable: filesOf(scans.flatMap(({ unreadable }) => unreadable)),
  };
}

function eraseInFile(file: string, patterns: Buffer[]): number {
  const fd = openSync(file, "r+");
  try {
    const content = readFileSync(fd);
    const { cleaned, count } = overwriteMatches(content, patterns);
    if (count === 0) return 0;
    if (!canOverwrite(file, content.toString("utf8"), cleaned.toString("utf8"))) return 0;
    writeSync(fd, cleaned, 0, cleaned.length, 0);
    fsyncSync(fd);
    return count;
  } finally {
    closeSync(fd);
  }
}

/** Looks again after every pass: a running session can write the value back in between. */
export function eraseFromRecords(
  cwd: string,
  value: string,
): { erased: EraseHit[]; left: EraseScan } {
  const patterns = toPatterns(value);
  const erased = new Map<string, number>();
  let left = findInRecords(cwd, value);
  for (let round = 0; round < MAX_ROUNDS && left.hits.length > 0; round++) {
    for (const { file } of left.hits) {
      try {
        const count = eraseInFile(file, patterns);
        if (count > 0) erased.set(file, (erased.get(file) ?? 0) + count);
      } catch {
        // Read-only or gone: the next look reports what is still there.
      }
    }
    left = findInRecords(cwd, value);
  }
  return { erased: [...erased].map(([file, count]) => ({ file, count })), left };
}

/** Ids, dates and outcomes stay, so the record is neither imported again nor silently missing. */
export function withoutText(event: JournalEvent, placeholder: string): JournalEvent {
  switch (event.kind) {
    case "decision": {
      const { note, selectedOption, previous, ...rest } = event;
      return {
        ...rest,
        statement: placeholder,
        ...(previous ? { previous: { action: previous.action } } : {}),
      };
    }
    case "attempt": {
      const { reason, ...rest } = event;
      return { ...rest, text: placeholder, files: [] };
    }
    case "lesson":
      return { ...event, text: placeholder, files: [] };
    case "milestone":
      return { ...event, label: placeholder, ...(event.titles ? { titles: {} } : {}) };
    case "signoff": {
      const { note, ...rest } = event;
      return { ...rest, title: placeholder };
    }
    case "notes":
      return { ...event, text: placeholder };
    case "rule": {
      const { notFor, quote, forbid, reason, ...rest } = event;
      return { ...rest, status: "retired", title: placeholder, text: "", paths: [] };
    }
    case "example": {
      const { about, quote, reason, ...rest } = event;
      // A check that no longer fits its content id is void, so nobody runs what is left of it.
      return {
        ...rest,
        title: placeholder,
        check: { run: "", expect: {} },
        contentId: "",
        paths: [],
      };
    }
    case "area":
      return { ...event, name: placeholder };
    case "seen":
      return event;
    case "retract": {
      const { reason, ...rest } = event;
      return rest;
    }
  }
}

function eraseLine(event: JournalEvent, length: number): Buffer {
  const fits = [ERASED, ""]
    .map((placeholder) => Buffer.from(JSON.stringify(withoutText(event, placeholder)), "utf8"))
    .find((line) => line.length <= length);
  if (!fits) throw new Error(`Record ${event.id} cannot be erased in place.`);
  return Buffer.concat([fits, Buffer.alloc(length - fits.length, " ")]);
}

/** Erases the text of one record. Returns false when no such record exists. */
export function eraseRecord(cwd: string, id: string): boolean {
  const entry = readJournal(cwd).entries.find((item) => item.event.id === id);
  let found = false;
  for (const file of new Set([getJournalPath(cwd), getLocalJournalPath(cwd)])) {
    if (!existsSync(file)) continue;
    const fd = openSync(file, "r+");
    try {
      const content = readFileSync(fd);
      let start = 0;
      while (start < content.length) {
        const newline = content.indexOf("\n", start);
        const end = newline === -1 ? content.length : newline;
        const event = parseJson(content.toString("utf8", start, end)) as JournalEvent | undefined;
        if (event?.id === id) {
          const line = eraseLine(event, end - start);
          writeSync(fd, line, 0, line.length, start);
          found = true;
        }
        start = end + 1;
      }
      if (found) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  const kind = entry?.event.kind;
  if (found && !entry?.retracted && (kind === "attempt" || kind === "lesson")) {
    appendJournalEvents(cwd, [{ kind: "retract", source: "human", targetId: id }]);
  }
  return found;
}
