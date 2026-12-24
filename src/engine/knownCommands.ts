import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { appendLines } from "./fileStore.js";
import { sharedFolder } from "./journal.js";
import { ranExactly } from "./testCommand.js";

/** The longest a check may take when nobody is waiting for it. */
export const UNATTENDED_LIMIT_MS = 10 * 60 * 1000;

const LIST_FILE = "commands";
const TOO_SLOW = "-";

function hashOf(cmd: string): string {
  return createHash("sha256").update(cmd.trim()).digest("hex");
}

/** The last line about a command counts; undefined means it never ran here. */
function readMark(root: string, cmd: string): "ran" | "too slow" | undefined {
  const folder = sharedFolder(root);
  if (!folder) return undefined;
  try {
    const hash = hashOf(cmd);
    const last = readFileSync(path.join(folder, LIST_FILE), "utf8")
      .split("\n")
      .filter((line) => line === hash || line === TOO_SLOW + hash)
      .at(-1);
    if (last === undefined) return undefined;
    return last === hash ? "ran" : "too slow";
  } catch {
    return undefined;
  }
}

/** Whether a command ever ran in this project on this computer, however long it took. */
export const hasRunHere = (root: string, cmd: string): boolean => readMark(root, cmd) !== undefined;

/** Notes that a command ran on this computer. Without a duration an earlier note stays. */
export function noteCommand(root: string, cmd: string, durationMs?: number): void {
  const folder = sharedFolder(root);
  if (!folder || cmd.trim().length === 0) return;
  const known = readMark(root, cmd);
  if (known !== undefined && durationMs === undefined) return;
  const mark = (durationMs ?? 0) >= UNATTENDED_LIMIT_MS ? "too slow" : "ran";
  if (mark === known) return;
  try {
    appendLines(path.join(folder, LIST_FILE), [`${mark === "ran" ? "" : TOO_SLOW}${hashOf(cmd)}`]);
  } catch {
    // A sandbox may forbid writing here. The command then only runs when someone asks for it.
  }
}

/** Notes which of the declared checks ran. `cmd` is the command as seen from the project folder. */
export function noteDeclaredCommands(
  root: string,
  cmd: string,
  declared: string[],
  durationMs?: number,
): void {
  for (const known of new Set(declared)) {
    if (!ranExactly(cmd, known)) continue;
    noteCommand(root, known, known.trim() === cmd.trim() ? durationMs : undefined);
  }
}

/**
 * A blueprint can come from someone else, so a command in it only runs by itself once it ran in
 * this project on this computer. The list is kept in the git folder, which a clone never brings.
 */
export function mayRunUnattended(root: string, cmd: string): boolean {
  return readMark(root, cmd) === "ran";
}
