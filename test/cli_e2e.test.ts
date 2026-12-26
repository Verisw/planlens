import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, inject, it } from "vitest";
import type { WorkbenchSnapshot } from "../src/engine/reconciler.js";
import { validateBlueprint, validateEvidence } from "../src/engine/schema.js";

const execFileAsync = promisify(execFile);

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLANLENS_ROOT = path.resolve(TEST_DIR, "..");
const CLI_PATH = path.join(inject("compiledDir"), "cli.js");
const PKG_VERSION = (
  JSON.parse(readFileSync(path.join(PLANLENS_ROOT, "package.json"), "utf8")) as {
    version: string;
  }
).version;

const tempDirs: string[] = [];

function createTempDir(prefix = "planlens-cli-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function initTempGitRepo(): { dir: string; headSha: string } {
  const dir = createTempDir("planlens-cli-repo-");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Test User");
  git(dir, "config", "user.email", "test@example.com");
  writeFileSync(path.join(dir, "README.md"), "# Temp Repo\n", "utf8");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "initial commit");
  const headSha = git(dir, "rev-parse", "HEAD");
  return { dir, headSha };
}

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(cwd: string, args: string[]): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 15000,
    });
    return { code: 0, stdout, stderr };
  } catch (err: unknown) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === "number" ? e.code : 1,
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : "",
    };
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("planlens CLI end-to-end", () => {
  it("prints all subcommands on --help and exits 0", async () => {
    const dir = createTempDir();
    const res = await runCli(dir, ["--help"]);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("open");
    expect(res.stdout).toContain("--demo");
    expect(res.stdout).toContain("init");
    expect(res.stdout).toContain("verify");
    expect(res.stdout).toContain("status");
  });

  it("prints package version on --version and exits 0", async () => {
    const dir = createTempDir();
    const res = await runCli(dir, ["--version"]);
    expect(res.code).toBe(0);
    expect(res.stdout.trim()).toBe(PKG_VERSION);
  });

  it("init pins baseRef to HEAD commit SHA, avoids overwriting, and supports --skill", async () => {
    const { dir, headSha } = initTempGitRepo();

    const initRes = await runCli(dir, ["init"]);
    expect(initRes.code).toBe(0);

    const bpPath = path.join(dir, ".planlens", "blueprint.json");
    expect(existsSync(bpPath)).toBe(true);
    const bp = validateBlueprint(JSON.parse(readFileSync(bpPath, "utf8")));
    expect(bp.baseRef).toBe(headSha);
    expect(bp.baseRef).not.toBe("HEAD");
    expect(bp.nodes).toEqual([]);

    // Re-running init should not overwrite existing blueprint.json
    const customBp = { ...bp, title: "Custom Preserved Title" };
    writeFileSync(bpPath, JSON.stringify(customBp, null, 2), "utf8");
    const secondInit = await runCli(dir, ["init", "--skill", "--lang", "en"]);
    expect(secondInit.code).toBe(0);
    expect(secondInit.stdout.toLowerCase()).toContain("already exists");
    const afterSecond = validateBlueprint(JSON.parse(readFileSync(bpPath, "utf8")));
    expect(afterSecond.title).toBe("Custom Preserved Title");

    // --skill without dir writes .planlens/SKILL.md
    const defaultSkillPath = path.join(dir, ".planlens", "SKILL.md");
    const templateContent = readFileSync(path.join(PLANLENS_ROOT, "templates", "SKILL.md"), "utf8");
    expect(existsSync(defaultSkillPath)).toBe(true);
    expect(readFileSync(defaultSkillPath, "utf8")).toBe(templateContent);

    // --skill <dir> writes <dir>/SKILL.md
    const customSkillDir = path.join(dir, ".claude", "skills", "planlens");
    const thirdInit = await runCli(dir, ["init", "--skill", customSkillDir]);
    expect(thirdInit.code).toBe(0);
    expect(readFileSync(path.join(customSkillDir, "SKILL.md"), "utf8")).toBe(templateContent);
    // The skill refers to this file, so it has to arrive with it.
    expect(templateContent).toContain("BLUEPRINT.md");
    expect(existsSync(path.join(customSkillDir, "BLUEPRINT.md"))).toBe(true);
  });

  it("init handles git repo with no commits yet gracefully", async () => {
    const dir = createTempDir("planlens-cli-empty-repo-");
    git(dir, "init", "-b", "main");

    const res = await runCli(dir, ["init", "--lang", "en"]);
    expect(res.code).toBe(0);
    const bpPath = path.join(dir, ".planlens", "blueprint.json");
    const bp = validateBlueprint(JSON.parse(readFileSync(bpPath, "utf8")));
    expect(bp.baseRef).toBe("HEAD");
    expect(`${res.stdout}\n${res.stderr}`.toLowerCase()).toContain("commit");
  });

  it("does its work without a word of complaint when nobody reads its output to the end", async () => {
    const { dir } = initTempGitRepo();
    const child = spawn(process.execPath, [CLI_PATH, "init"], { cwd: dir });
    let complaint = "";
    child.stderr.on("data", (chunk: Buffer) => {
      complaint += chunk.toString();
    });
    child.stdout.destroy();
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect({ code, complaint }).toEqual({ code: 0, complaint: "" });
    expect(existsSync(path.join(dir, ".planlens", "blueprint.json"))).toBe(true);
  });

  it("status reports not_started (exit 0), detects scope drift (exit 2), and verify updates evidence", async () => {
    const { dir, headSha } = initTempGitRepo();

    const initRes = await runCli(dir, ["init"]);
    expect(initRes.code).toBe(0);

    const bpPath = path.join(dir, ".planlens", "blueprint.json");
    const bp = validateBlueprint(JSON.parse(readFileSync(bpPath, "utf8")));
    expect(bp.baseRef).toBe(headSha);
    const nodeId = "core";
    bp.nodes.push({ id: nodeId, title: "Core", summary: "The code", expectedFiles: ["src/**"] });
    writeFileSync(bpPath, JSON.stringify(bp), "utf8");

    // Clean initial state -> not_started, exit 0
    const statusClean = await runCli(dir, ["status", "--json"]);
    expect(statusClean.code).toBe(0);
    const snapClean = JSON.parse(statusClean.stdout) as WorkbenchSnapshot;
    expect(snapClean.nodes[0].status).toBe("not_started");
    expect(snapClean.scopeDriftFiles).toEqual([]);

    // Out-of-scope file -> status exits 2 and reports extra.txt as scope drift
    writeFileSync(path.join(dir, "extra.txt"), "unexpected change\n", "utf8");
    const statusDriftText = await runCli(dir, ["status"]);
    expect(statusDriftText.code).toBe(2);
    expect(statusDriftText.stdout).toContain("extra.txt");

    const statusDriftJson = await runCli(dir, ["status", "--json"]);
    expect(statusDriftJson.code).toBe(2);
    const snapDrift = JSON.parse(statusDriftJson.stdout) as WorkbenchSnapshot;
    expect(snapDrift.scopeDriftFiles.map((f) => f.path)).toContain("extra.txt");

    // Remove out-of-scope file so verify tests isolate node status cleanly
    rmSync(path.join(dir, "extra.txt"));

    // Passing verify writes evidence.json and updates status to verified
    const verifyPass = await runCli(dir, [
      "verify",
      "--cmd",
      "node -e 'process.exit(0)'",
      "--node",
      nodeId,
    ]);
    expect(verifyPass.code).toBe(0);

    const evidencePath = path.join(dir, ".planlens", "evidence.json");
    expect(existsSync(evidencePath)).toBe(true);
    const evidenceAfterPass = validateEvidence(JSON.parse(readFileSync(evidencePath, "utf8")));
    expect(evidenceAfterPass.runs.length).toBe(1);
    expect(evidenceAfterPass.runs[0].nodeId).toBe(nodeId);
    expect(evidenceAfterPass.runs[0].exitCode).toBe(0);
    expect(evidenceAfterPass.runs[0].gitHead).toBe(headSha);

    const statusVerified = await runCli(dir, ["status", "--json"]);
    expect(statusVerified.code).toBe(0);
    const snapVerified = JSON.parse(statusVerified.stdout) as WorkbenchSnapshot;
    expect(snapVerified.nodes[0].status).toBe("verified");

    // Failing verify exits with command exit code and triggers status exit 2
    const verifyFail = await runCli(dir, [
      "verify",
      "--cmd",
      "node -e 'process.exit(3)'",
      "--node",
      nodeId,
    ]);
    expect(verifyFail.code).toBe(3);

    const statusFailed = await runCli(dir, ["status", "--json"]);
    expect(statusFailed.code).toBe(2);
    const snapFailed = JSON.parse(statusFailed.stdout) as WorkbenchSnapshot;
    expect(snapFailed.nodes[0].status).toBe("drift_or_failed");
  });

  it("verify --all-changed with 0 changed nodes records project-level run instead of falling through to verifyCmd matching", async () => {
    const { dir, headSha } = initTempGitRepo();
    const sharedCmd = "node -e 'process.exit(0)'";

    const blueprint = {
      version: "1",
      title: "All-changed zero test",
      baseRef: headSha,
      nodes: [
        {
          id: "node-a",
          title: "Node A",
          summary: "Node A summary",
          expectedFiles: ["src/a.ts"],
          verifyCmd: sharedCmd,
        },
      ],
      edges: [],
    };
    await runCli(dir, ["init"]);
    writeFileSync(
      path.join(dir, ".planlens", "blueprint.json"),
      JSON.stringify(blueprint, null, 2),
      "utf8",
    );

    const res = await runCli(dir, ["verify", "--cmd", sharedCmd, "--all-changed"]);
    expect(res.code).toBe(0);

    const evidencePath = path.join(dir, ".planlens", "evidence.json");
    const evidence = validateEvidence(JSON.parse(readFileSync(evidencePath, "utf8")));
    expect(evidence.runs.length).toBe(1);
    expect(evidence.runs[0].nodeId).toBeUndefined();
  });

  it("checks and shows the milestones of a plan in Markdown once it is named", async () => {
    const { dir } = initTempGitRepo();
    const check = "bash scripts/check.sh";
    mkdirSync(path.join(dir, "scripts"));
    writeFileSync(path.join(dir, "scripts/check.sh"), "exit 0\n");
    writeFileSync(
      path.join(dir, "plan.md"),
      `# Tool\n\n## Task 1: Export\n- Describe it in \`README.md\`\n- Run \`${check}\`\n`,
    );
    const milestone = "task-1-export";
    const named = ["--plan", "plan.md"];
    // A file that nobody named is no plan.
    expect((await runCli(dir, ["verify", milestone])).stderr).toContain("planlens init");
    for (const call of [[milestone], ["--cmd", check, "--node", milestone]]) {
      const { code, stdout } = await runCli(dir, ["verify", ...call, ...named, "--force"]);
      expect([code, stdout], call.join(" ")).toEqual([0, expect.stringContaining(milestone)]);
    }

    // Such a plan does not say where the work began, but the project does since `init`.
    await runCli(dir, ["init"]);
    writeFileSync(path.join(dir, "README.md"), "# Exports\n");
    git(dir, "commit", "-aqm", "work", "--no-verify");
    const { stdout } = await runCli(dir, ["status", "--json", ...named]);
    expect((JSON.parse(stdout) as WorkbenchSnapshot).nodes).toMatchObject([
      { id: milestone, latestEvidence: { exitCode: 0 }, matchedFiles: [{ path: "README.md" }] },
    ]);
  });

  it("--demo starts server in zero-git dir and shuts down cleanly on SIGTERM", async () => {
    const dir = createTempDir("planlens-cli-demo-");

    const child = spawn(process.execPath, [CLI_PATH, "--demo", "--port", "0", "--no-open"], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const url = await new Promise<string>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Timed out waiting for server URL. stdout=${stdout} stderr=${stderr}`));
      }, 8000);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        const match = /http:\/\/127\.0\.0\.1:\d+\/?/.exec(stdout);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited early with code ${code}. stdout=${stdout} stderr=${stderr}`));
      });
    });

    try {
      const resp = await fetch(`${url.replace(/\/$/, "")}/api/state`);
      expect(resp.status).toBe(200);
      const snapshot = (await resp.json()) as WorkbenchSnapshot;
      expect(snapshot.mode.demo).toBe(true);
    } finally {
      const exitPromise = new Promise<number | null>((resolve) => {
        child.on("exit", (code) => resolve(code));
      });
      child.kill("SIGTERM");
      const exitCode = await exitPromise;
      expect(exitCode).toBe(0);
    }
  });

  it("status exits 1 with stderr naming evidence.json when .planlens/evidence.json is corrupt", async () => {
    const { dir } = initTempGitRepo();
    await runCli(dir, ["init"]);
    writeFileSync(path.join(dir, ".planlens", "evidence.json"), "{corrupt json", "utf8");

    const res = await runCli(dir, ["status"]);
    expect(res.code).toBe(1);
    expect(res.stderr).toContain("evidence.json");
  });

  it("validates --skill placement and non-empty directory value", async () => {
    const { dir } = initTempGitRepo();

    const statusWithSkill = await runCli(dir, ["status", "--skill"]);
    expect(statusWithSkill.code).toBe(1);
    expect(statusWithSkill.stderr).toContain("--skill");

    const verifyWithSkill = await runCli(dir, ["verify", "--cmd", "echo ok", "--skill"]);
    expect(verifyWithSkill.code).toBe(1);
    expect(verifyWithSkill.stderr).toContain("--skill");

    const skillBeforeInit = await runCli(dir, ["--skill", "init"]);
    expect(skillBeforeInit.code).toBe(1);
    expect(skillBeforeInit.stderr).toContain("--skill");

    const emptyEquals = await runCli(dir, ["init", "--skill="]);
    expect(emptyEquals.code).toBe(1);
    expect(emptyEquals.stderr).toContain("--skill");

    const emptyArg = await runCli(dir, ["init", "--skill", ""]);
    expect(emptyArg.code).toBe(1);
    expect(emptyArg.stderr).toContain("--skill");

    // Ensure init --skill=custom/dir still works cleanly
    const customDir = "custom/skill-dir";
    const ok = await runCli(dir, ["init", `--skill=${customDir}`]);
    expect(ok.code).toBe(0);
    expect(existsSync(path.join(dir, customDir, "SKILL.md"))).toBe(true);
    expect(existsSync(path.join(dir, "SKILL.md"))).toBe(false);
  });
});
