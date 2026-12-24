import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inject } from "vitest";

export interface TestProject {
  dir: string;
  git: (...args: string[]) => string;
  write: (file: string, content: string | object) => void;
  json: <T = Record<string, unknown>>(file: string) => T;
  cli: (args: string[], options?: CliOptions) => { stdout: string; stderr: string; status: number };
  remove: () => void;
}

export interface CliOptions {
  cwd?: string;
  input?: string | object;
  env?: Record<string, string>;
}

/** Host variables that would make a test depend on the session running it. */
const CLEAN_ENV = {
  PLANLENS_DISPATCH: "",
  ORCA_TERMINAL_HANDLE: "",
  CLAUDE_PROJECT_DIR: "",
  GEMINI_PROJECT_DIR: "",
};

/** A committed git repository with a PlanLens blueprint. Folder names are real paths. */
export function createProject(nodes: object[] = []): TestProject {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "planlens-project-")));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  const write = (file: string, content: string | object) => {
    const target = path.join(dir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content));
  };
  git("init", "-b", "main");
  git("config", "user.email", "test@planlens.local");
  git("config", "user.name", "PlanLens Test");
  write(".gitignore", ".planlens/\n.registry.json\n");
  write("src/core.ts", "export const v = 1;\n");
  write("pkg/deep/util.ts", "export const u = 1;\n");
  git("add", ".");
  git("commit", "-m", "init");
  write(".planlens/blueprint.json", {
    version: "1",
    title: "Demo",
    goal: "Remember everything",
    baseRef: git("rev-parse", "HEAD").trim(),
    source: "blueprint-json",
    nodes,
    edges: [],
  });
  return {
    dir,
    git,
    write,
    json: (file) => JSON.parse(readFileSync(path.join(dir, file), "utf8")),
    cli: (args, options = {}) => {
      const input = options.input ?? "";
      const result = spawnSync(
        process.execPath,
        [path.join(inject("compiledDir"), "cli.js"), ...args],
        {
          cwd: options.cwd ?? dir,
          encoding: "utf8",
          input: typeof input === "string" ? input : JSON.stringify(input),
          env: {
            ...process.env,
            ...CLEAN_ENV,
            PLANLENS_REGISTRY_PATH: path.join(dir, ".registry.json"),
            ...options.env,
          },
        },
      );
      return { stdout: result.stdout, stderr: result.stderr, status: result.status ?? -1 };
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
