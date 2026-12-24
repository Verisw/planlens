import { execFileSync } from "node:child_process";
import { chmodSync, readFileSync } from "node:fs";
import path from "node:path";
import type { TestProject } from "./project.js";

/** What this process asked git for while `work` ran, one line per call. */
export async function gitCallsDuring(
  project: TestProject,
  work: () => Promise<unknown>,
): Promise<string[]> {
  const { PATH } = process.env;
  const git = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const bin = path.join(project.dir, ".planlens/bin");
  const log = path.join(bin, "log");
  project.write(".planlens/bin/log", "");
  project.write(".planlens/bin/git", `#!/bin/sh\necho "$*" >> "${log}"\nexec "${git}" "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  try {
    await work();
  } finally {
    process.env.PATH = PATH;
  }
  return readFileSync(log, "utf8").split("\n").filter(Boolean);
}
