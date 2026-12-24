import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const STOP_GRACE_MS = 2_000;
/** How long the output may stay open once the command itself has ended. */
const OUTPUT_GRACE_MS = 200;
/** How long what it left running has to end on request, and then by force. */
const LEFTOVER_GRACE_MS = 800;
const KILL_GRACE_MS = 200;
const POLL_MS = 20;

/** What `timeout` exits with, so a result cut short is not mistaken for a failed check. */
export const TIMEOUT_EXIT_CODE = 124;

export interface ShellResult {
  exitCode: number;
  durationMs: number;
  /** Stopped before it finished, so the exit code says nothing about the code. */
  stopped?: "timeout" | "aborted";
}

export interface ShellOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  /**
   * With a limit or a signal the command gets its own process group, and nothing of that group runs
   * any more when the result is there. Without either it stays in the group of the terminal, where
   * Ctrl-C reaches it.
   */
  timeoutMs?: number;
  /** Leave it out for a step that must not be cut short, and look at it before the next one. */
  signal?: AbortSignal;
  onStdout?: (text: string) => void;
  onStderr?: (text: string) => void;
}

const running = new Set<ChildProcess>();

function signalGroup(child: ChildProcess, signal: "SIGTERM" | "SIGKILL"): void {
  if (child.pid === undefined) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      process.kill(-child.pid, signal);
    }
  } catch {
    // The whole group is gone already.
  }
}

function isGroupAlive(child: ChildProcess): boolean {
  if (child.pid === undefined) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (err) {
    // On a Mac this is said of a group that is ending. It may still hold a port the next command needs.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// A group of its own does not end with this process.
process.on("exit", () => {
  for (const child of running) signalGroup(child, "SIGKILL");
});

/**
 * Calls `stop` when the terminal is closed or someone ends this process. A second request ends it
 * at once, and what it still runs with it.
 */
export function onEndRequest(stop: (signal: NodeJS.Signals) => void): void {
  let isAsked = false;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => {
      if (isAsked) process.exit(1);
      isAsked = true;
      stop(signal);
    });
  }
}

/** Runs a command line and never rejects: one that cannot start counts as failed. */
export function runShell(cmd: string, options: ShellOptions): Promise<ShellResult> {
  const { cwd, env, input, timeoutMs, signal, onStdout, onStderr } = options;
  if (signal?.aborted) {
    return Promise.resolve({ exitCode: 1, durationMs: 0, stopped: "aborted" });
  }
  const isStoppable = timeoutMs !== undefined || signal !== undefined;
  const hasGroup = isStoppable && process.platform !== "win32";
  return new Promise((resolve) => {
    const startMs = Date.now();
    let stopped: ShellResult["stopped"];
    let limit: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;
    let killAt = 0;
    let isClosed = false;

    const child = spawn(cmd, {
      cwd,
      env,
      shell: true,
      detached: hasGroup,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    if (isStoppable) running.add(child);

    const stop = (why: "timeout" | "aborted") => {
      if (stopped) return;
      stopped = why;
      signalGroup(child, "SIGTERM");
      killAt = Date.now() + STOP_GRACE_MS;
      grace = setTimeout(() => finish(1), STOP_GRACE_MS);
    };
    const abort = () => stop("aborted");

    let isDone = false;
    const finish = async (exitCode: number) => {
      if (isDone) return;
      isDone = true;
      const durationMs = Math.max(0, Date.now() - startMs);
      clearTimeout(limit);
      clearTimeout(grace);
      signal?.removeEventListener("abort", abort);
      if (hasGroup) {
        // A command that was stopped has been asked already; a second time would only rush it.
        if (!stopped) {
          signalGroup(child, "SIGTERM");
          killAt = Date.now() + LEFTOVER_GRACE_MS;
        }
        while ((isGroupAlive(child) || !isClosed) && Date.now() < killAt + KILL_GRACE_MS) {
          if (Date.now() >= killAt) signalGroup(child, "SIGKILL");
          await delay(POLL_MS);
        }
      } else if (stopped) {
        signalGroup(child, "SIGKILL");
      }
      running.delete(child);
      // Something that left the group may still hold the output open.
      child.stdout?.destroy();
      child.stderr?.destroy();
      resolve({
        exitCode: stopped === "timeout" ? TIMEOUT_EXIT_CODE : exitCode,
        durationMs,
        ...(stopped ? { stopped } : {}),
      });
    };

    child.stdout?.setEncoding("utf8").on("data", (text: string) => onStdout?.(text));
    child.stderr?.setEncoding("utf8").on("data", (text: string) => onStderr?.(text));
    child.on("error", (err) => {
      onStderr?.(`\n${err.message}`);
      finish(1);
    });
    child.on("close", (code) => {
      isClosed = true;
      finish(code ?? 1);
    });
    if (hasGroup) {
      child.on("exit", (code) => {
        if (stopped) return;
        // It is over and can no longer be stopped, though a server it started may go on.
        clearTimeout(limit);
        signal?.removeEventListener("abort", abort);
        grace = setTimeout(() => finish(code ?? 1), OUTPUT_GRACE_MS);
      });
    }
    if (child.stdin) {
      // A command that does not read its input closes the pipe early.
      child.stdin.on("error", () => undefined);
      child.stdin.end(input);
    }
    if (timeoutMs !== undefined) limit = setTimeout(() => stop("timeout"), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
