import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Gives the tests a temporary folder of their own and removes it with all that is in it. A test
 * that runs into its time limit, and the worker that Vitest ends at the last test, cannot clean up.
 */
export default function setup(): void {
  const folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), "planlens-tests-")));
  // What `os.tmpdir()` reads, on every system
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = folder;
  // Vitest calls no teardown when somebody stops the tests half way, and its own listener ends the
  // process before the next one gets its turn.
  process.prependOnceListener("exit", () => {
    if (process.platform !== "win32") {
      // The workers first, because they write there
      spawnSync("pkill", ["-KILL", "-P", String(process.pid)]);
      // Whatever still runs was started from the build in this folder.
      spawnSync("pkill", ["-f", folder]);
    }
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
}
