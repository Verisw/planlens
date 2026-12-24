import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import path from "node:path";

const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 30_000;
const LOCK_RETRY_MS = 15;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function readLock(lockPath: string): string | undefined {
  try {
    return readFileSync(lockPath, "utf8");
  } catch {
    return undefined;
  }
}

function isLockAbandoned(lockPath: string): boolean {
  try {
    if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) return true;
    const pid = Number.parseInt(readFileSync(lockPath, "utf8"), 10);
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return false;
  } catch (err: unknown) {
    return (err as NodeJS.ErrnoException).code === "ESRCH";
  }
}

/** False means another process created the file first. */
export function createExclusive(filePath: string, content: string): boolean {
  let fd: number;
  try {
    fd = openSync(filePath, "wx", 0o600);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
  return true;
}

function removeQuietly(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // Already removed
  }
}

/**
 * Waiters that all saw the same dead lock must not each delete it: the slower
 * ones would delete the fresh lock the fastest just took. A second lock lets
 * one waiter at a time re-check and clear.
 */
function clearAbandonedLock(lockPath: string, token: string): void {
  const takeoverPath = `${lockPath}.takeover`;
  if (!createExclusive(takeoverPath, token)) {
    if (isLockAbandoned(takeoverPath)) removeQuietly(takeoverPath);
    return;
  }
  try {
    if (isLockAbandoned(lockPath)) removeQuietly(lockPath);
  } finally {
    removeQuietly(takeoverPath);
  }
}

export class LockBusyError extends Error {
  constructor(filePath: string) {
    super(`${filePath} is locked by another process`);
    this.name = "LockBusyError";
  }
}

/**
 * Serialize a synchronous read-modify-write across processes (server, CLI and
 * agent hooks all touch the same state files). If the lock cannot be taken in
 * time the work still runs, because losing the write outright would be worse,
 * unless `mustHold` asks for a LockBusyError instead.
 */
export function withFileLock<T>(
  filePath: string,
  work: () => T,
  opts: { mustHold?: boolean } = {},
): T {
  const lockPath = `${filePath}.lock`;
  mkdirSync(path.dirname(lockPath), { recursive: true });
  // Starts with the pid, which is what isLockAbandoned reads back.
  const token = `${process.pid}-${randomBytes(8).toString("hex")}`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  let held = createExclusive(lockPath, token);
  while (!held && Date.now() < deadline) {
    if (isLockAbandoned(lockPath)) clearAbandonedLock(lockPath, token);
    held = createExclusive(lockPath, token);
    if (!held) sleepSync(LOCK_RETRY_MS);
  }
  if (!held && opts.mustHold) throw new LockBusyError(filePath);
  try {
    return work();
  } finally {
    // After a long pause another process may have taken over; leave its lock alone.
    if (held && readLock(lockPath) === token) removeQuietly(lockPath);
  }
}

function endsWithNewline(filePath: string): boolean {
  const fd = openSync(filePath, "r");
  try {
    const { size } = fstatSync(fd);
    if (size === 0) return true;
    const last = Buffer.alloc(1);
    readSync(fd, last, 0, 1, size - 1);
    return last[0] === 0x0a;
  } finally {
    closeSync(fd);
  }
}

/** `mode` only applies to a new file. */
export function appendLines(filePath: string, lines: string[], mode = 0o666): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  // A crash can leave a half-written last line; never glue new lines onto it.
  const lead = existsSync(filePath) && !endsWithNewline(filePath) ? "\n" : "";
  appendFileSync(filePath, `${lead}${lines.join("\n")}\n`, { encoding: "utf8", mode });
}

/** Keep a copy of an unreadable state file before anything overwrites it. */
export function backupCorruptFile(filePath: string): string | undefined {
  if (!existsSync(filePath)) return undefined;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${filePath}.corrupt-${stamp}`;
  copyFileSync(filePath, backupPath);
  return backupPath;
}
