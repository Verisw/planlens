import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendJournalEvents, readJournal } from "../src/engine/journal.js";
import {
  findProjectRoot,
  reportedCommandFromProjectRoot,
  resolveSessionProject,
} from "../src/engine/projectRoot.js";
import { createProject, type TestProject } from "./support/project.js";

const NODES = [
  { id: "core", title: "Core storage", summary: "Persist invoices", expectedFiles: ["src/**"] },
  { id: "pkg", title: "Package", summary: "Shared helpers", expectedFiles: ["pkg/**"] },
];
let project: TestProject;
let outside: string;

const at = (...parts: string[]) => path.join(project.dir, ...parts);
const recordFailure = (text: string) =>
  appendJournalEvents(project.dir, [
    { kind: "attempt", result: "failed", source: "agent", nodeId: "core", text, files: [] },
  ]);

/** Another checkout of the same repository; `.planlens/` is ignored by git, so it starts without one. */
function addWorktree(): string {
  const worktree = path.join(outside, "worktree");
  project.git("worktree", "add", "-b", "side", worktree);
  return worktree;
}

beforeEach(() => {
  project = createProject(NODES);
  outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), "planlens-outside-")));
});

afterEach(() => {
  project.remove();
  rmSync(outside, { recursive: true, force: true });
});

describe("finding the project folder", () => {
  it("looks upwards from a subfolder and stops at the edge of the repository", () => {
    expect(findProjectRoot(at("pkg", "deep"))).toBe(project.dir);
    const inner = at("vendor", "inner");
    mkdirSync(path.join(inner, ".git"), { recursive: true });
    expect(findProjectRoot(inner)).toBeNull();
  });

  it("does not take a folder that only holds the machine-wide registry for a project", () => {
    mkdirSync(path.join(outside, ".planlens"));
    writeFileSync(path.join(outside, ".planlens", "registry.json"), "{}");
    mkdirSync(path.join(outside, "notes"));
    expect(findProjectRoot(path.join(outside, "notes"))).toBeNull();
  });

  it("recognises a fresh worktree by the log it shares with the others", () => {
    const worktree = addWorktree();
    expect(findProjectRoot(path.join(worktree, "pkg"))).toBeNull();
    recordFailure("Tried a global cache");
    expect(findProjectRoot(path.join(worktree, "pkg"))).toBe(worktree);
  });

  it("keeps a session in the project it was opened in, even inside an older nested one", () => {
    project.write("pkg/.planlens/blueprint.json", {
      version: "1",
      title: "Old",
      nodes: [],
      edges: [],
    });
    expect(findProjectRoot(at("pkg", "deep"))).toBe(at("pkg"));
    expect(resolveSessionProject(at("pkg", "deep"), [project.dir])).toEqual({
      root: project.dir,
      known: true,
      ownsCode: true,
      home: project.dir,
    });
  });

  it("follows an agent into another worktree or another project", () => {
    recordFailure("Tried a global cache");
    const worktree = addWorktree();
    // What is noted about the session stays where it was opened.
    expect(resolveSessionProject(path.join(worktree, "pkg"), [project.dir])).toMatchObject({
      root: worktree,
      home: project.dir,
    });
    const other = createProject(NODES);
    try {
      expect(resolveSessionProject(other.dir, [project.dir]).root).toBe(other.dir);
    } finally {
      other.remove();
    }
  });

  it("still knows the project when the agent wanders into unrelated code, but not as its code", () => {
    expect(resolveSessionProject(outside, [project.dir])).toEqual({
      root: project.dir,
      known: true,
      ownsCode: false,
      home: project.dir,
    });
  });
});

describe("commands that can be repeated from the project folder", () => {
  it.each([
    ["npm test", "", "npm test"],
    ["npm test", "pkg", "cd pkg && npm test"],
    ["npm test", "my pkg", 'cd "my pkg" && npm test'],
    // Agents often move and test in one command; hooks then report the folder they ended up in.
    ["cd pkg && npm test", "pkg", "cd pkg && npm test"],
    ["cd deep && npm test", "pkg/deep", "cd pkg/deep && npm test"],
    ["cd .. && npm test", "pkg", "cd pkg && npm test"],
    ["cd .. && npm test", "", "npm test"],
    ["(cd deep && npm test)", "pkg", "cd pkg && (cd deep && npm test)"],
    // The terminal put the agent back into its folder afterwards.
    ["cd pkg && npm test", "", "cd pkg && npm test"],
    ["cd pkg\nnpm test", "", "cd pkg && npm test"],
    // Too many moves to tell where the tests ran, so keep the original words.
    [
      "cd pkg && npm run build && cd .. && npm test",
      "",
      "cd pkg && npm run build && cd .. && npm test",
    ],
  ])("%s, ending in ./%s", (command, folder, expected) => {
    expect(reportedCommandFromProjectRoot(command, at(folder), project.dir)).toBe(expected);
  });

  it("ignores a command that ended in other code", () => {
    expect(reportedCommandFromProjectRoot("npm test", outside, project.dir)).toBeNull();
  });

  it("ignores a command that ran in other code before the agent was put back", () => {
    const seen = (command: string) =>
      reportedCommandFromProjectRoot(command, project.dir, project.dir);
    expect(seen(`cd ${outside} && npm test`)).toBeNull();
    expect(seen(`cd "${outside}"\nnpm test`)).toBeNull();
    expect(seen(`cd ${outside} && npm test && cd ${project.dir}`)).toBeNull();
    expect(seen("cd ~ && npm test")).toBeNull();
    expect(seen(`cd ../${path.basename(outside)} && npm test`)).toBeNull();
    expect(seen(`cd ${at("pkg")} && npm test`)).toBe("cd pkg && npm test");
    expect(seen(`cd ${project.dir} && npm test`)).toBe("npm test");
  });
});

describe("working from a subfolder", () => {
  it("gives a session the same brief as in the project folder", () => {
    recordFailure("Tried a global cache");
    const start = { hook_event_name: "SessionStart", source: "compact" };
    const fromRoot = project.cli(["hook", "session-start"], { input: start });
    const fromSub = project.cli(["hook", "session-start"], {
      input: start,
      cwd: at("pkg", "deep"),
    });
    expect(fromRoot.stdout).toContain("Tried a global cache");
    expect(fromSub.stdout).toBe(fromRoot.stdout);
  });

  it("gives a session in a fresh worktree what the others learned", () => {
    recordFailure("Tried a global cache");
    const result = project.cli(["hook", "session-start"], { cwd: addWorktree() });
    expect(result.stdout).toContain("Tried a global cache");
  });

  it("stays silent in repositories that do not use PlanLens", () => {
    mkdirSync(path.join(outside, ".git"));
    const result = project.cli(["hook", "session-start"], { cwd: outside });
    expect(result).toEqual({ stdout: "", stderr: "", status: 0 });
    expect(existsSync(path.join(outside, ".planlens"))).toBe(false);
  });

  it("writes notes to the project log with paths that make sense there", () => {
    const add = (...args: string[]) => {
      const result = project.cli([...args], { cwd: at("pkg") });
      expect(result.status, result.stderr).toBe(0);
    };
    add("deadend", "add", "About one", "--reason", "x", "--path", "deep/util.ts");
    add("deadend", "add", "About two", "--reason", "x", "--path", "src/core.ts");
    add("rule", "set", "About many", "--path", "deep/**", "--path", "src/**");
    const files = readJournal(project.dir).events.map((event) =>
      event.kind === "attempt" ? event.files : event.kind === "rule" ? event.paths : [],
    );
    expect(files.flat().sort()).toEqual([
      "pkg/deep/**",
      "pkg/deep/util.ts",
      "src/**",
      "src/core.ts",
    ]);
  });

  it("runs a check where it was typed and records how to repeat it", () => {
    const check = "node -e \"require('fs').accessSync('deep/util.ts')\"";
    const result = project.cli(["verify", "--cmd", check, "--node", "pkg"], { cwd: at("pkg") });
    expect(result.status).toBe(0);
    const { runs } = project.json<{ runs: { cmd: string }[] }>(".planlens/evidence.json");
    expect(runs.map((run) => run.cmd)).toEqual([`cd pkg && ${check}`]);
    expect(existsSync(at("pkg", ".planlens"))).toBe(false);
  });

  it("records wrapped commands the same way", () => {
    const args = ["run", "--node", "pkg", "--", "node", "-e", "require('fs').accessSync('deep')"];
    expect(project.cli(args, { cwd: at("pkg") }).status).toBe(0);
    const { runs } = project.json<{ runs: { cmd: string }[] }>(".planlens/evidence.json");
    expect(runs[0]!.cmd.startsWith("cd pkg && node -e ")).toBe(true);
  });

  it("files a test run seen by a hook under the project, not the subfolder", () => {
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    const input = {
      hook_event_name: "PostToolUse",
      cwd: at("pkg"),
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      tool_response: { stdout: "ok", stderr: "", interrupted: false },
    };
    expect(project.cli(["hook", "post-tool"], { input, cwd: at("pkg") }).status).toBe(0);
    const { runs } = project.json<{ runs: { cmd: string; nodeId?: string }[] }>(
      ".planlens/evidence.json",
    );
    expect(runs).toMatchObject([{ cmd: "cd pkg && npm test", nodeId: "pkg" }]);
  });

  it("ignores test runs in code that is not this project", () => {
    const input = {
      hook_event_name: "PostToolUse",
      cwd: outside,
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      tool_response: { stdout: "ok", stderr: "", interrupted: false },
    };
    const env = { CLAUDE_PROJECT_DIR: project.dir };
    expect(project.cli(["hook", "post-tool"], { input, cwd: outside, env }).status).toBe(0);
    expect(existsSync(at(".planlens", "evidence.json"))).toBe(false);
    expect(existsSync(path.join(outside, ".planlens"))).toBe(false);
  });

  it("accepts the project explicitly, which is how agents are told to call it", () => {
    const args = ["rule", "set", "A rule from afar", "--project", project.dir];
    expect(project.cli(args, { cwd: outside }).status).toBe(0);
    expect(readJournal(project.dir).events).toMatchObject([{ kind: "rule" }]);
    const wrong = project.cli(["status", "--project", path.join(outside, "missing")]);
    expect(wrong.status).toBe(1);
    expect(wrong.stderr).toContain("--project");
  });

  it("hands agents a command that names the project", () => {
    const { stdout } = project.cli(["resume"], { cwd: at("pkg") });
    for (const command of ["rule set", "deadend add"]) {
      expect(stdout).toMatch(new RegExp(`${command} "[^\`]*--project "${project.dir}"\``));
    }
  });

  it("creates a new project exactly where init is run", () => {
    expect(project.cli(["init"], { cwd: at("pkg") }).status).toBe(0);
    expect(existsSync(at("pkg", ".planlens", "blueprint.json"))).toBe(true);
  });
});
