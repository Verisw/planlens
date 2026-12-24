import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, inject, it } from "vitest";
import { getBranchMergeBase } from "../src/engine/gitInspector.js";
import { scanAddedLinesForFindings } from "../src/engine/honestyScanner.js";
import {
  generateCodexAgentsBlock,
  generateCodexConfigTomlSnippet,
  generateHooks,
  mergeAgentsMd,
  mergeHooks,
} from "../src/engine/hookInstall.js";
import { extractToolActivity } from "../src/engine/hooks.js";
import { parseMarkdownPlan } from "../src/engine/markdownFallback.js";
import { validateBlueprint, validateEvidence } from "../src/engine/schema.js";
import { isVerificationCommand } from "../src/engine/testCommand.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "../src/server/httpServer.js";

const CLI_PATH = path.join(inject("compiledDir"), "cli.js");

const tempDirs: string[] = [];

function createTempDir(prefix = "planlens-zero-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const SKILL_PLAN = `# Shop Implementation Plan

> **For agentic workers:** steps use checkbox (\`- [ ]\`) syntax for tracking.

**Goal:** Sell things without ever charging twice.

**Architecture:** One package with a price list and a till.

**Tech Stack:** Node.js, TypeScript, Vitest

## Global Constraints

- No runtime dependencies.

## File Structure Map

\`\`\`text
shop/src/prices.ts
\`\`\`

---

### Task 1: Price List

**Files:**
- Create: \`package.json\`, \`src/prices.ts\`
- Test: \`test/prices.test.ts\`

**Interfaces:**
- Produces:
  - \`prices.ts\`: \`priceOf(id: string): number\`

- [ ] **Step 1: Write failing tests in \`test/prices.test.ts\`**
  - \`priceOf rejects an unknown id\`

- [ ] **Step 2: Run tests to verify failure**
  - Run: \`npm test -- test/prices.test.ts\`
  - Expected: FAIL (\`Cannot find module '../src/prices.js'\`).

- [ ] **Step 3: Implement \`src/prices.ts\`**

- [ ] **Step 4: Commit**
  - \`git commit -m "feat: price list"\`

---

### Task 2: Till

**Files:**
- Create: \`src/till.ts\`
- Modify: \`src/prices.ts\`
- Test: \`test/till.test.ts\`

- [ ] **Step 1: Write failing tests**
  - Run: \`npm test -- test/till.test.ts\`
`;

describe("zero-token plan parsing & projects without a plan", () => {
  it("parses a plan as planning skills write it into its tasks, with goal, files and commands", () => {
    const sourcePath = "docs/superpowers/plans/2026-12-19-shop.md";
    const bp = parseMarkdownPlan(SKILL_PLAN, { sourcePath });

    expect(() => validateBlueprint(bp)).not.toThrow();
    expect(bp.source).toBe("markdown-fallback");
    expect(bp.sourcePath).toBe(sourcePath);
    expect(bp.goal).toMatch(/^Sell things/);
    expect(bp.nodes.map(({ title }) => title)).toEqual([
      expect.stringMatching(/^Task 1/),
      expect.stringMatching(/^Task 2/),
    ]);
    expect(bp.nodes[0]!.expectedFiles).toContain("src/prices.ts");
    expect(bp.nodes.every(({ verifyCmd }) => Boolean(verifyCmd))).toBe(true);
  });

  it("extracts explicit Assumption/Decision lines with inline options and risk levels", () => {
    const md = `# Feature Plan
**Goal:** Zero token test

## Task 1: Auth Middleware
- Update \`src/auth.ts\`
- Assumption: Keep JWT expiry at 15m (15m | 1h)
- Decision: Breaking token format requires versioned header
- Run: \`npm test -- auth\`
`;
    const bp = parseMarkdownPlan(md);
    expect(bp.goal).toBe("Zero token test");
    expect(bp.nodes).toHaveLength(1);
    const node = bp.nodes[0]!;
    expect(node.verifyCmd).toBe("npm test -- auth");
    expect(node.assumptions).toHaveLength(2);
    expect(node.assumptions![0]!.options).toEqual(["15m", "1h"]);
    expect(node.assumptions![1]!.risk).toBe("high");
  });

  it("compares a branch without a plan with its merge base, and makes no milestones up", async () => {
    const dir = createTempDir("planlens-no-plan-");
    git(dir, "init", "-b", "main");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.com");
    writeFileSync(path.join(dir, "README.md"), "# Hi\n", "utf8");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const mainSha = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-b", "feat/auto");
    mkdirSync(path.join(dir, "src", "api"), { recursive: true });
    writeFileSync(path.join(dir, "src", "api", "a.ts"), "export const a = 1;\n");
    writeFileSync(path.join(dir, "index.ts"), "export {};\n");
    git(dir, "add", "src", "index.ts");
    git(dir, "commit", "-m", "feat");

    const mergeBase = await getBranchMergeBase(dir);
    expect(mergeBase).toBe(mainSha);

    const snap = await loadWorkspaceSnapshot(dir);
    expect(snap.nodes).toEqual([]);
    expect(snap.git.baseRef).toBe(mainSha);
    expect(snap.git.files.map((file) => file.path)).toEqual(["index.ts", "src/api/a.ts"]);
    // A plan that an older version made up and stored can still be read.
    expect(validateBlueprint({ ...snap.blueprint, source: "git-auto" }).source).toBe("git-auto");
  });
});

describe("zero-token hooks & run wrapper", () => {
  it("classifies verification commands accurately", () => {
    expect(isVerificationCommand("npm test")).toBe(true);
    expect(isVerificationCommand("npx vitest run test/a.test.ts")).toBe(true);
    expect(isVerificationCommand("bash scripts/smoke_test.sh")).toBe(true);
    expect(isVerificationCommand("pytest -q")).toBe(true);
    expect(isVerificationCommand("git status")).toBe(false);
    expect(isVerificationCommand("ls -la")).toBe(false);
    expect(isVerificationCommand("cat README.md")).toBe(false);
  });

  it("merges Claude hooks idempotently", () => {
    const existing = {
      hooks: {
        PostToolUse: [
          {
            matcher: "Bash",
            hooks: [{ type: "command", command: "echo user-hook" }],
          },
        ],
      },
      permissions: { allow: ["Bash"] },
    };
    const gen = generateHooks("claude", { prefix: "npx planlens" });
    const merged1 = mergeHooks("claude", existing, gen);
    const merged2 = mergeHooks("claude", merged1, gen);
    expect(merged2).toEqual(merged1);
    const postHooks = (merged1.hooks as { PostToolUse: Array<{ matcher: string }> }).PostToolUse;
    expect(postHooks).toHaveLength(2);
    expect(merged1.permissions).toEqual({ allow: ["Bash"] });
  });

  it("planlens hook post-tool records Bash test evidence automatically from stdin JSON", () => {
    const dir = createTempDir("planlens-hook-");
    git(dir, "init", "-b", "main");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.com");
    writeFileSync(path.join(dir, "README.md"), "# Hook\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const hookPayload = JSON.stringify({
      tool_name: "Bash",
      tool_input: { command: "npx vitest run test/sample.test.ts" },
      tool_response: { stdout: "Tests 3 passed (3)", exit_code: 0 },
    });
    const res = spawnSync(process.execPath, [CLI_PATH, "hook", "post-tool", "--port", "0"], {
      cwd: dir,
      input: hookPayload,
      encoding: "utf8",
    });
    expect(res.status).toBe(0);

    const evidencePath = path.join(dir, ".planlens", "evidence.json");
    expect(existsSync(evidencePath)).toBe(true);
    const evidence = validateEvidence(JSON.parse(readFileSync(evidencePath, "utf8")));
    expect(evidence.runs).toHaveLength(1);
    expect(evidence.runs[0]!.cmd).toBe("npx vitest run test/sample.test.ts");
    expect(evidence.runs[0]!.exitCode).toBe(0);
    expect(evidence.runs[0]!.outputTail).toContain("Tests 3 passed");
  });

  it("planlens run wraps command output transparently and records objective evidence", () => {
    const dir = createTempDir("planlens-run-");
    git(dir, "init", "-b", "main");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.com");
    writeFileSync(path.join(dir, "README.md"), "# Run\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");

    const res = spawnSync(
      process.execPath,
      [CLI_PATH, "run", "--port", "0", "--", "node", "-e", "console.log('wrapped-ok')"],
      { cwd: dir, encoding: "utf8" },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toContain("wrapped-ok");

    const evidencePath = path.join(dir, ".planlens", "evidence.json");
    expect(existsSync(evidencePath)).toBe(true);
    const evidence = validateEvidence(JSON.parse(readFileSync(evidencePath, "utf8")));
    expect(evidence.runs).toHaveLength(1);
    expect(evidence.runs[0]!.exitCode).toBe(0);
    expect(evidence.runs[0]!.outputTail).toContain("wrapped-ok");
  });

  it("normalizes Cursor, Gemini, and Codex hook payloads", () => {
    const cwd = "/repo";
    expect(
      extractToolActivity({ hook_event_name: "afterFileEdit", file_path: "/repo/src/a.ts" }, cwd),
    ).toEqual({ kind: "edit", filePaths: ["src/a.ts"] });
    expect(
      extractToolActivity(
        {
          hook_event_name: "afterShellExecution",
          command: "npx vitest run",
          output: "all pass",
          exit_code: 0,
        },
        cwd,
      ),
    ).toEqual({
      kind: "verify",
      cmd: "npx vitest run",
      exitCode: 0,
      outputTail: "all pass",
    });
    expect(
      extractToolActivity(
        {
          tool_name: "run_shell_command",
          tool_input: { command: "npm test" },
          tool_response: { stdout: "ok", exit_code: 0 },
        },
        cwd,
      ),
    ).toEqual({
      kind: "verify",
      cmd: "npm test",
      exitCode: 0,
      outputTail: "ok",
    });
    expect(
      extractToolActivity(
        {
          type: "agent-turn-complete",
          "last-assistant-message": "Implemented multi-terminal hooks.",
        },
        cwd,
      ),
    ).toEqual({ kind: "notify", message: "Implemented multi-terminal hooks." });
  });

  it("generates and merges Cursor, Gemini, and Codex configs idempotently", () => {
    const cursorGen = generateHooks("cursor", { prefix: "npx planlens" });
    const c1 = mergeHooks(
      "cursor",
      { hooks: { afterFileEdit: [{ command: "echo hi" }] } },
      cursorGen,
    );
    const c2 = mergeHooks("cursor", c1, cursorGen);
    expect(c2).toEqual(c1);
    expect((c1.hooks as { afterFileEdit: unknown[] }).afterFileEdit).toHaveLength(2);

    const geminiGen = generateHooks("gemini", { prefix: "npx planlens" });
    const g1 = mergeHooks("gemini", {}, geminiGen);
    const g2 = mergeHooks("gemini", g1, geminiGen);
    expect(g2).toEqual(g1);
    expect((g1.hooks as { AfterTool: unknown[] }).AfterTool).toHaveLength(1);

    const block = generateCodexAgentsBlock("npx planlens");
    const m1 = mergeAgentsMd("# Repo Guidelines\n", block);
    const m2 = mergeAgentsMd(m1, block);
    expect(m2).toBe(m1);
    expect(m1).toContain("# Repo Guidelines");
    // Every command an agent is told to run has to exist.
    const help = execFileSync("node", [CLI_PATH, "--help"], { encoding: "utf8" });
    const told = [...block.matchAll(/`npx (planlens [a-z]+(?: [a-z]+)?)/g)].map((m) => m[1]);
    expect(told).toEqual(expect.arrayContaining(["planlens rule set", "planlens deadend add"]));
    for (const command of told) expect(help).toContain(command);
    expect(generateCodexConfigTomlSnippet("npx planlens")).toBe(
      'notify = ["npx","planlens","hook","notify"]',
    );
  });

  it("reduces honestyScanner noise and filters execution checkboxes in markdownFallback", () => {
    expect(
      scanAddedLinesForFindings("docs/notes.md", [{ line: 1, text: "// TODO: docs mention" }]),
    ).toEqual([]);
    const uiFindings = scanAddedLinesForFindings("ui/src/Input.tsx", [
      { line: 1, text: '<input placeholder="Enter text" className="placeholder:text-sm" />' },
      { line: 2, text: "// TODO: wire validation" },
      { line: 3, text: "// FIXME: ignored line planlens-ignore" },
      { line: 4, text: 'const tag = "PLACEHOLDER";' },
    ]);
    expect(uiFindings.map((f) => `${f.line}:${f.marker}`)).toEqual(["2:TODO", "4:PLACEHOLDER"]);

    const md = `# Sample
## Task 1: Build Feature
- [ ] **Step 1: Scaffold files in \`src/a.ts\`**
- [ ] Keep API compatible with v1? (yes | no)
- [ ] Run tests
`;
    const bp = parseMarkdownPlan(md);
    expect(bp.nodes).toHaveLength(1);
    expect(bp.nodes[0]!.assumptions?.map((a) => a.statement)).toEqual([
      "Keep API compatible with v1?",
    ]);
    expect(bp.nodes[0]!.summary).not.toContain("**");
    expect(bp.nodes[0]!.summary).not.toContain("`");
  });

  it("supports POST /api/scope/accept and POST /api/scope/rebase on a real repo", async () => {
    const dir = createTempDir("planlens-scope-");
    git(dir, "init", "-b", "main");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.com");
    mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "base");
    const baseSha = git(dir, "rev-parse", "HEAD");

    mkdirSync(path.join(dir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(dir, ".planlens", "blueprint.json"),
      JSON.stringify({
        version: "1",
        title: "Scope Test",
        baseRef: baseSha,
        nodes: [
          {
            id: "node-a",
            title: "Node A",
            summary: "Modify a.ts",
            expectedFiles: ["src/a.ts"],
          },
        ],
        edges: [],
      }),
      "utf8",
    );
    writeFileSync(path.join(dir, "src", "extra.ts"), "export const extra = 2;\n");

    const server = await startServer({ cwd: dir, port: 0 });
    try {
      const before = (await (await fetch(`${server.url}/api/state`)).json()) as {
        scopeDriftFiles: Array<{ path: string }>;
      };
      expect(before.scopeDriftFiles.map((f) => f.path)).toEqual(["src/extra.ts"]);

      const acceptRes = await fetch(`${server.url}/api/scope/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: "src/extra.ts", nodeId: "node-a" }),
      });
      expect(acceptRes.status).toBe(200);
      const afterAccept = (await acceptRes.json()) as {
        scopeDriftFiles: Array<{ path: string }>;
      };
      expect(afterAccept.scopeDriftFiles).toEqual([]);

      // Commit everything and, once the milestone is settled, rebase baseRef to HEAD
      git(dir, "add", "src/extra.ts");
      git(dir, "commit", "-m", "add extra");
      const newHead = git(dir, "rev-parse", "HEAD");
      const signed = await fetch(`${server.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [],
          nodeSignoffs: [{ nodeId: "node-a", action: "accepted" }],
        }),
      });
      expect(signed.status).toBe(200);

      const rebaseRes = await fetch(`${server.url}/api/scope/rebase`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(rebaseRes.status).toBe(200);
      const afterRebase = (await rebaseRes.json()) as {
        git: { baseRef: string };
      };
      expect(afterRebase.git.baseRef).toBe(newHead);
    } finally {
      await server.close();
    }
  });
});
