import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createExclusive, withFileLock } from "./fileStore.js";
import { ownerEnv } from "./ownerEnv.js";
import { realFolder } from "./projectRoot.js";

/** Relative to the project folder. */
export const CHECKS_FOLDER = ".planlens/memory/checks";

/** Names whoever runs checks in this worktree, until nothing they started runs any more. */
const TURN_FILE = "turn";
/** Names the background run that may go on. Removing it asks that run to stop. */
const RUNNING_FILE = "running";
const BEAT_MS = 500;
/** A computer that slept or a process that was killed leaves its turn behind. */
const TURN_LOST_MS = 60_000;
const LOOK_AGAIN_MS = 100;
const TELL_AFTER_MS = 1_000;
const WAIT_LIMIT_MS = 10 * 60 * 1000;

/** Set for a check while it runs, to the project it belongs to. */
const CHECKING_ENV = "PLANLENS_CHECKING";

export function checksFile(root: string, name: string): string {
  return path.join(root, CHECKS_FOLDER, name);
}

export function createChecksFolder(root: string): void {
  mkdirSync(path.join(root, CHECKS_FOLDER), { recursive: true });
  createExclusive(checksFile(root, ".gitignore"), "*\n");
}

/**
 * The same whoever asks for a check. One may itself be written as a `planlens` command, which has to
 * know where it runs.
 */
export function checkEnv(root: string): NodeJS.ProcessEnv {
  return { ...ownerEnv(), [CHECKING_ENV]: realFolder(root) };
}

function isInsideCheck(root: string): boolean {
  return process.env[CHECKING_ENV] === realFolder(root);
}

/** Someone went on working: a check of half-finished code would only get in the way. */
export function interruptChecks(root: string): void {
  if (!isInsideCheck(root)) rmSync(checksFile(root, RUNNING_FILE), { force: true });
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function isLost(file: string): boolean {
  try {
    return Date.now() - statSync(file).mtimeMs > TURN_LOST_MS;
  } catch {
    return false;
  }
}

function tryToTake(file: string, token: string): boolean {
  if (createExclusive(file, token)) return true;
  if (!isLost(file)) return false;
  // Several may see this at once, and the slower one must not clear away the turn of the faster.
  return withFileLock(file, () => {
    if (isLost(file)) rmSync(file, { force: true });
    return createExclusive(file, token);
  });
}

/**
 * Whether the turn is about to be free. A background run that was asked to stop does not look at
 * the queue again, so the next one has to wait for it or nobody would run what is queued.
 */
function isBeingLeft(root: string): boolean {
  const holder = readText(checksFile(root, TURN_FILE));
  if (holder === undefined) return true;
  return holder.startsWith("background") && readText(checksFile(root, RUNNING_FILE)) !== holder;
}

type TurnKind = "background" | "foreground";

interface TurnOptions {
  /** Ends the wait, and the work through the signal that `work` gets. */
  signal?: AbortSignal;
  locale?: "zh" | "en";
}

async function takeTurn(
  root: string,
  kind: TurnKind,
  token: string,
  { signal, locale = "zh" }: TurnOptions,
): Promise<boolean> {
  const startedAt = Date.now();
  let isTold = false;
  createChecksFolder(root);
  while (!signal?.aborted) {
    if (kind === "foreground") interruptChecks(root);
    if (tryToTake(checksFile(root, TURN_FILE), token)) {
      if (kind === "background") writeFileSync(checksFile(root, RUNNING_FILE), token);
      return true;
    }
    if (kind === "background" && !isBeingLeft(root)) return false;
    const waitedMs = Date.now() - startedAt;
    if (waitedMs > WAIT_LIMIT_MS) {
      throw new Error(
        locale === "zh"
          ? "等了 10 分钟，这个项目里别的检查还没跑完，这次没有开始。"
          : "Another check in this project is still running after 10 minutes, so this one was not started.",
      );
    }
    if (waitedMs > TELL_AFTER_MS && !isTold) {
      isTold = true;
      process.stderr.write(
        locale === "zh"
          ? "planlens: 这个项目里还有别的检查在跑，等它结束…\n"
          : "planlens: waiting for another check in this project to finish…\n",
      );
    }
    await delay(LOOK_AGAIN_MS);
  }
  return false;
}

/**
 * Runs `work` while nobody else runs checks in this worktree. The foreground asks a background run
 * to stop and waits for whoever has the turn. The background gives up at once if someone has it.
 * Undefined when `work` did not run.
 */
export async function withCheckTurn<T>(
  root: string,
  kind: TurnKind,
  work: (stop: AbortSignal) => Promise<T>,
  options: TurnOptions = {},
): Promise<T | undefined> {
  const { signal } = options;
  const stop = new AbortController();
  // The check around this one has the turn, and waits for this one to end.
  if (isInsideCheck(root)) return kind === "background" ? undefined : work(signal ?? stop.signal);
  const token = `${kind} ${randomUUID()}`;
  if (!(await takeTurn(root, kind, token, options))) return undefined;

  const turn = checksFile(root, TURN_FILE);
  const running = checksFile(root, RUNNING_FILE);
  const interrupt = () => stop.abort();
  const release = () => {
    for (const file of [running, turn]) {
      if (readText(file) === token) rmSync(file, { force: true });
    }
  };
  // Ended by force, this process never gets to the cleanup below.
  process.once("exit", release);
  signal?.addEventListener("abort", interrupt, { once: true });
  if (signal?.aborted) interrupt();
  // Goes on after a request to stop: until the work has ended, the turn is not free.
  const beat = setInterval(() => {
    if (readText(turn) !== token) return interrupt();
    if (kind === "background" && readText(running) !== token) interrupt();
    const now = new Date();
    try {
      utimesSync(turn, now, now);
    } catch {
      interrupt();
    }
  }, BEAT_MS);
  try {
    return await work(stop.signal);
  } finally {
    clearInterval(beat);
    signal?.removeEventListener("abort", interrupt);
    process.removeListener("exit", release);
    release();
  }
}
