import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readForeignPrompt } from "./foreignPrompt.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { checkoutRoot, realFolder } from "./projectRoot.js";
import { redactSecrets } from "./secretPatterns.js";
import {
  AT_WORK_MS,
  listSessionFolders,
  type SessionState,
  shortHash,
  WORKED,
} from "./sessionState.js";
import { typedWords } from "./standingRequest.js";

/**
 * What agents are at, as their hooks tell it: what the owner asked for, how the task of a helper is
 * called, and on which branches they work. Git alone only knows files.
 */
export interface Doing {
  /** The owner's own words, or the name that a task was given. Empty when nobody has said. */
  text: string;
  isHelper: boolean;
  /** The text is a task that another agent has sent. */
  isOrder: boolean;
  /** The terminal it sits in, as Orca calls it. */
  terminal?: string;
  /** The terminal of the one that leads it, see `crews.ts`. */
  crew?: string;
  /** The session it is, or that sent the helper out. */
  session: string;
  /** Not finished, and heard of lately. */
  isRunning: boolean;
  /** When it last did something. */
  atMs: number;
  /** The branches it wrote on, each with when it last did. */
  places: Map<string, number>;
  /** The branch in whose folder it is. Only for a session: a helper has the folder of its session. */
  sitsAt?: string;
}

const MAX_CHARS = 80;
/** "继续" or "ok" does not say what it is about, so what was asked before still counts. */
const MIN_CHARS = 6;
const TEXT_FILE = "doing";
const TERMINAL_FILE = "terminal";
const PLACE = "at-";
const SITS = "sits";
const ACTIVE = "active";
const DONE = "done";
/** As long as work on another branch is listed. */
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;

const PATCHED_RE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;
const GOES_RE =
  /(?:^|[\n;&|(]\s*)cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|"')]+))|\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|"')]+))/g;
const WRITES_RE =
  /\bgit\b[^\n;&|]*\s(?:add|commit|apply|am|cherry-pick|merge|rebase|revert)\b|\bsed\s+-i/;

/** `sentBy`: only for a helper. `isOrder`: another agent has sent it. */
function writeText(
  state: SessionState,
  root: string,
  text: string,
  { sentBy, isOrder }: { sentBy?: string; isOrder?: true } = {},
): void {
  const safe = redactSecrets(maskKnownSecrets(root, text));
  const chars = Array.from(safe.replace(/\s+/g, " ").trim());
  const isLong = chars.length > MAX_CHARS;
  const short = isLong ? `${chars.slice(0, MAX_CHARS - 1).join("")}…` : chars.join("");
  if (short) state.write(TEXT_FILE, JSON.stringify({ text: short, sentBy, isOrder }));
}

/** What the owner just typed. */
export function noteRequest(state: SessionState, root: string, prompt: string): void {
  const words = typedWords(prompt).trim();
  if (words.length >= MIN_CHARS) writeText(state, root, words);
}

/** What another agent has sent this one to do. */
export const noteOrder = (state: SessionState, root: string, title: string): void =>
  writeText(state, root, title, { isOrder: true });

/** Where the session is, so that it can be told who leads it. Its helpers sit in the same place. */
export function noteTerminal(state: SessionState): void {
  const handle = process.env.ORCA_TERMINAL_HANDLE ?? "";
  if (/^\w{1,80}(?:-[\w-]{1,80})?$/.test(handle) && state.read(TERMINAL_FILE) !== handle) {
    state.write(TERMINAL_FILE, handle);
  }
}

/** The task a helper was sent out with, as the agent that did calls it. */
export function noteTask(
  helper: SessionState,
  root: string,
  { name, session, hasEnded }: { name: string; session: SessionState; hasEnded: boolean },
): void {
  writeText(helper, root, name, { sentBy: session.id });
  helper.raise(hasEnded ? DONE : ACTIVE);
}

export const noteFinished = (helper: SessionState): void => helper.raise(DONE);

/** The checkout around a folder: its branch, or the name of the folder where there is none. */
function findCheckout(folder: string): { name: string; repository: string } | undefined {
  const top = checkoutRoot(realFolder(folder));
  if (!top) return undefined;
  try {
    const link = path.join(top, ".git");
    const own = statSync(link).isDirectory()
      ? link
      : path.resolve(top, /^gitdir: (.+)$/m.exec(readFileSync(link, "utf8"))?.[1] ?? "");
    const shared = path.join(own, "commondir");
    const repository = existsSync(shared)
      ? path.resolve(own, readFileSync(shared, "utf8").trim())
      : own;
    const branch = /^ref: refs\/heads\/(.+)$/m.exec(readFileSync(path.join(own, "HEAD"), "utf8"));
    return { name: branch?.[1] ?? path.basename(top), repository: realFolder(repository) };
  } catch {
    return undefined;
  }
}

/** The folders that a command goes to, as far as it spells them out. */
export function listGoals(command: string, cwd: string): string[] {
  return [...command.matchAll(GOES_RE)]
    .map((match) => match.slice(1).find(Boolean) ?? "")
    .filter((goal) => !/[$`*?]/.test(goal) && !goal.startsWith("-"))
    .map((goal) => path.resolve(cwd, goal.replace(/^~(?=\/|$)/, os.homedir())));
}

/** The folders where a tool call changes something. */
function listFolders({ tool_input: input }: Record<string, unknown>, cwd: string): string[] {
  const { file_path: file, path: other, command } = (input ?? {}) as Record<string, unknown>;
  const edited = [file ?? other].filter((value) => typeof value === "string");
  const cmd = typeof command === "string" ? command : "";
  const patched = [...cmd.matchAll(PATCHED_RE)].map(([, name = ""]) => name.trim());
  const files = [...edited, ...patched].map((name) => path.dirname(path.resolve(cwd, name)));
  if (files.length > 0 || !WRITES_RE.test(cmd)) return files;
  const goals = listGoals(cmd, cwd);
  return goals.length > 0 ? goals.filter((folder) => existsSync(folder)) : [cwd];
}

/**
 * On which branches of this repository an agent works. Only what it writes counts: many look at
 * what somebody else has done there.
 */
export function notePlaces(
  state: SessionState,
  root: string,
  payload: Record<string, unknown>,
  { cwd, isHelper }: { cwd: string; isHelper: boolean },
): void {
  if (isHelper) state.raise(ACTIVE);
  const repository = findCheckout(root)?.repository;
  if (!repository) return;
  const nameOf = (folder: string): string | undefined => {
    const checkout = findCheckout(folder);
    return checkout?.repository === repository ? checkout.name : undefined;
  };
  const seat = isHelper ? undefined : nameOf(cwd);
  if (seat) state.write(SITS, seat);
  for (const folder of new Set(listFolders(payload, cwd))) {
    const place = nameOf(folder);
    if (place) state.write(`${PLACE}${shortHash(place)}`, place);
  }
}

/** What is in the file. `sentBy`: only for a helper. */
interface Said {
  text: string;
  sentBy: string;
  isOrder: boolean;
}

/** Everything that agents were at lately, in a project folder. */
export function listDoing(root: string): Doing[] {
  return listSessionFolders(root).flatMap((folder): Doing[] => {
    const times = new Map<string, number>();
    const read = (name: string) => readFileSync(path.join(folder, name), "utf8");
    const isThere = (name: string) => existsSync(path.join(folder, name));
    try {
      const said = isThere(TEXT_FILE) ? read(TEXT_FILE) : "{}";
      const { text = "", sentBy, isOrder = false }: Partial<Said> = JSON.parse(said);
      const isHelper = sentBy !== undefined;
      const session = sentBy ?? path.basename(folder);
      const places = new Map<string, number>();
      for (const name of readdirSync(folder)) {
        const isPlace = name.startsWith(PLACE);
        if (!isPlace && ![ACTIVE, DONE, WORKED, TEXT_FILE].includes(name)) continue;
        const { mtimeMs } = statSync(path.join(folder, name));
        if (isPlace) places.set(read(name), mtimeMs);
        else times.set(name, mtimeMs);
      }
      const lastMs = times.get(isHelper ? ACTIVE : WORKED) ?? 0;
      const isFresh = Date.now() - lastMs < AT_WORK_MS;
      const isRunning = isFresh && lastMs > (times.get(DONE) ?? 0);
      const atMs = Math.max(lastMs, times.get(TEXT_FILE) ?? 0, ...places.values());
      if (Date.now() - atMs > KEEP_MS) return [];
      const sitsAt = isThere(SITS) ? read(SITS) : undefined;
      const terminal = isThere(TERMINAL_FILE) ? read(TERMINAL_FILE) : undefined;
      // An older version took what a program had put into the terminal for the owner's words.
      const isTheirs = isHelper || isOrder || !readForeignPrompt(text);
      const what = { text: isTheirs ? text : "", isHelper, isOrder, session };
      return [{ ...what, isRunning, atMs, places, sitsAt, terminal }];
    } catch {
      // Its folder is being removed.
      return [];
    }
  });
}
