import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { GitSnapshot } from "../src/engine/gitInspector.js";
import { scanAddedLinesForFindings } from "../src/engine/honestyScanner.js";
import { extractToolActivity, formatGateHookOutput } from "../src/engine/hooks.js";
import { parseMarkdownPlan } from "../src/engine/markdownFallback.js";
import { reconcileState } from "../src/engine/reconciler.js";
import type { Blueprint, EvidenceFile, ReviewFile } from "../src/engine/schema.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { computeWorkspaceId, startServer } from "../src/server/httpServer.js";

const CLI_PATH = path.resolve(__dirname, "..", "dist", "cli.js");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initRepo(dir: string): string {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@planlens.local"], {
    cwd: dir,
  });
  execFileSync("git", ["config", "user.name", "PlanLens Test"], { cwd: dir });
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "src", "base.ts"), "export const ok = true;\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir });
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
}

function makeGit(files: GitSnapshot["files"], baseRef = "abc1234"): GitSnapshot {
  return {
    isGitRepo: true,
    branch: "feat/v03",
    headSha: "def5678901234567890",
    baseRef,
    baseRefIsLiteralHead: false,
    files,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("planlens v0.3 product hardening", () => {
  it("self-heals rework after newer edit and fresh passing evidence", () => {
    const blueprint: Blueprint = {
      version: "1",
      title: "Self-healing rework",
      baseRef: "abc1234",
      nodes: [
        {
          id: "n-a",
          title: "Upstream A",
          summary: "Core parser",
          expectedFiles: ["src/a.ts"],
        },
        {
          id: "n-b",
          title: "Downstream B",
          summary: "Consumer",
          expectedFiles: ["src/b.ts"],
        },
      ],
      edges: [{ from: "n-a", to: "n-b" }],
    };

    const reworkTime = "2026-01-01T10:00:00.000Z";
    const review: ReviewFile = {
      blueprintVersion: "1",
      reviewedAt: reworkTime,
      overallStatus: "changes_requested",
      decisions: [],
      nodeSignoffs: [
        {
          nodeId: "n-a",
          action: "rework",
          note: "Handle null input",
          updatedAt: reworkTime,
        },
      ],
    };

    // Before rework fix: n-a is needs_rework, unstarted n-b is blocked_upstream (NOT red needs_rework!)
    const beforeFix = reconcileState({
      blueprint,
      review,
      evidence: { runs: [] },
      git: makeGit([
        {
          path: "src/a.ts",
          status: "modified",
          additions: 5,
          deletions: 1,
          mtimeMs: Date.parse("2026-01-01T09:50:00.000Z"),
        },
      ]),
      findings: [],
    });
    const beforeA = beforeFix.nodes.find((n) => n.id === "n-a")!;
    const beforeB = beforeFix.nodes.find((n) => n.id === "n-b")!;
    expect(beforeA.humanState).toBe("needs_rework");
    expect(beforeA.reworkDetails?.[0]?.note).toBe("Handle null input");
    expect(beforeB.humanState).toBe("blocked_upstream");
    expect(beforeB.reworkDetails?.[0]?.kind).toBe("upstream");
    expect(beforeB.reworkDetails?.[0]?.note).toBe("Handle null input");
    expect(beforeFix.overallStatus).toBe("changes_requested");

    // After edit + fresh passing evidence newer than reworkTime: heals to ready_for_review!
    const afterFix = reconcileState({
      blueprint,
      review,
      evidence: {
        runs: [
          {
            id: "run-fix",
            nodeId: "n-a",
            cmd: "npm test",
            exitCode: 0,
            durationMs: 120,
            finishedAt: "2026-01-01T10:05:00.000Z",
            outputTail: "PASS",
          },
        ],
      },
      git: makeGit([
        {
          path: "src/a.ts",
          status: "modified",
          additions: 10,
          deletions: 2,
          mtimeMs: Date.parse("2026-01-01T10:04:00.000Z"),
        },
      ]),
      findings: [],
    });
    const afterA = afterFix.nodes.find((n) => n.id === "n-a")!;
    const afterB = afterFix.nodes.find((n) => n.id === "n-b")!;
    expect(afterA.humanState).toBe("ready_for_review");
    expect(afterA.previousReworkNote).toBe("Handle null input");
    expect(afterB.humanState).toBe("waiting");
    expect(afterFix.overallStatus).toBe("approved");
  });

  it("invalidates accepted signoff when files change or checks fail after acceptance", () => {
    const blueprint: Blueprint = {
      version: "1",
      title: "Stale accepted",
      baseRef: "abc1234",
      nodes: [
        {
          id: "n-a",
          title: "Node A",
          summary: "Impl",
          expectedFiles: ["src/a.ts"],
        },
      ],
      edges: [],
    };
    const review: ReviewFile = {
      blueprintVersion: "1",
      reviewedAt: "2026-01-01T10:00:00.000Z",
      overallStatus: "approved",
      decisions: [],
      nodeSignoffs: [
        {
          nodeId: "n-a",
          action: "accepted",
          updatedAt: "2026-01-01T10:00:00.000Z",
        },
      ],
    };

    const broken = reconcileState({
      blueprint,
      review,
      evidence: {
        runs: [
          {
            id: "run-fail",
            nodeId: "n-a",
            cmd: "npm test",
            exitCode: 1,
            durationMs: 90,
            finishedAt: "2026-01-01T10:05:00.000Z",
            outputTail: "FAIL",
          },
        ],
      },
      git: makeGit([
        {
          path: "src/a.ts",
          status: "modified",
          additions: 3,
          deletions: 1,
          mtimeMs: Date.parse("2026-01-01T10:04:00.000Z"),
        },
      ]),
      findings: [],
    });
    const node = broken.nodes[0]!;
    expect(node.signoffStale).toBe(true);
    expect(node.humanState).not.toBe("human_accepted");
    expect(broken.overallStatus).toBe("changes_requested");
  });

  it("keeps partial 1-of-2 files in in_progress instead of ready_for_review", () => {
    const blueprint: Blueprint = {
      version: "1",
      title: "Partial WIP",
      baseRef: "abc1234",
      nodes: [
        {
          id: "n-mid",
          title: "Feature",
          summary: "Needs impl + test",
          expectedFiles: ["src/feat.ts", "test/feat.test.ts"],
          verifyCmd: 'pytest -q -k "not slow"',
        },
      ],
      edges: [],
    };
    const snap = reconcileState({
      blueprint,
      review: null,
      evidence: { runs: [] },
      git: makeGit([
        {
          path: "src/feat.ts",
          status: "added",
          additions: 1,
          deletions: 0,
          mtimeMs: Date.now(),
        },
      ]),
      findings: [],
    });
    expect(snap.nodes[0]!.humanState).toBe("in_progress");
    expect(snap.summary.inProgressHumanCount).toBe(1);
    expect(snap.summary.readyForReviewCount).toBe(0);
    expect(snap.nodes[0]!.verifyCmdWarning).toBeDefined();
  });

  it("supports clearNodeSignoffs and git-auto POST /api/review without 400 error", async () => {
    const dir = makeTempDir("planlens-v03-gitauto-");
    initRepo(dir);
    mkdirSync(path.join(dir, "src", "api"), { recursive: true });
    writeFileSync(path.join(dir, "src", "api", "handler.ts"), "export const h = 1;\n");

    const server = await startServer({ cwd: dir, port: 0 });
    try {
      const stateRes = await fetch(`${server.url}/api/state`);
      expect(stateRes.status).toBe(200);
      const state = (await stateRes.json()) as {
        workspace: { id: string };
        nodes: Array<{ id: string; humanState: string }>;
      };
      expect(state.workspace.id).toBe(computeWorkspaceId(dir));
      expect(existsSync(path.join(dir, ".planlens", "server.json"))).toBe(true);
      const nodeId = state.nodes[0]!.id;

      // POST rework in git-auto mode must succeed (HTTP 200, NOT 400)
      const rwRes = await fetch(`${server.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [],
          nodeSignoffs: [
            {
              nodeId,
              action: "rework",
              note: "Fix handler error path",
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      });
      expect(rwRes.status).toBe(200);
      const rwState = (await rwRes.json()) as {
        nodes: Array<{ id: string; humanState: string }>;
      };
      expect(rwState.nodes.find((n) => n.id === nodeId)?.humanState).toBe("needs_rework");

      // clearNodeSignoffs must actually delete the persisted rework signoff
      const clearRes = await fetch(`${server.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [],
          nodeSignoffs: [],
          clearNodeSignoffs: [nodeId],
        }),
      });
      expect(clearRes.status).toBe(200);
      const cleared = (await clearRes.json()) as {
        nodes: Array<{ id: string; humanSignoff?: unknown; humanState: string }>;
      };
      expect(cleared.nodes.find((n) => n.id === nodeId)?.humanSignoff).toBeUndefined();
      expect(cleared.nodes.find((n) => n.id === nodeId)?.humanState).toBe("ready_for_review");
    } finally {
      await server.close();
    }
    expect(existsSync(path.join(dir, ".planlens", "server.json"))).toBe(false);
  });

  it("blocks cross-project planlens note via workspaceId mismatch", async () => {
    const dirA = makeTempDir("planlens-v03-a-");
    const dirB = makeTempDir("planlens-v03-b-");
    initRepo(dirA);
    initRepo(dirB);
    const serverA = await startServer({ cwd: dirA, port: 0 });
    try {
      await expect(
        execFileAsync("node", [CLI_PATH, "note", "FROM_B", "--port", String(serverA.port)], {
          cwd: dirB,
          encoding: "utf8",
        }),
      ).rejects.toThrow(/different PlanLens workspace/i);

      // Same repo note succeeds via .planlens/server.json auto-discovery (no --port flag!)
      const { stdout: okOut } = await execFileAsync("node", [CLI_PATH, "note", "FROM_A"], {
        cwd: dirA,
        encoding: "utf8",
      });
      expect(okOut).toContain("FROM_A");
    } finally {
      await serverA.close();
    }
  });

  it("never records exitCode 0 when hook post-tool lacks exit_code", () => {
    const failedResp = extractToolActivity(
      {
        tool_name: "Bash",
        tool_input: { command: "pytest tests/test_a.py" },
        tool_response: {
          stdout: "FAILED tests/test_a.py::test_x\n1 failed",
          stderr: "",
          interrupted: false,
        },
      },
      "/tmp",
    );
    expect(failedResp?.kind).toBe("verify");
    if (failedResp?.kind === "verify") {
      expect(failedResp.exitCode).toBe(1);
    }

    const ambiguousResp = extractToolActivity(
      {
        tool_name: "Bash",
        tool_input: { command: "pytest tests/test_a.py" },
        tool_response: {
          stdout: "ran something without exit code",
        },
      },
      "/tmp",
    );
    expect(ambiguousResp?.kind).toBe("shell");

    const phaseOut = formatGateHookOutput({
      submissionId: "s1",
      submittedAt: new Date().toISOString(),
      overallStatus: "changes_requested",
      locale: "zh",
      review: {
        blueprintVersion: "1",
        reviewedAt: new Date().toISOString(),
        overallStatus: "changes_requested",
        decisions: [],
        nodeSignoffs: [{ nodeId: "n1", action: "rework", updatedAt: new Date().toISOString() }],
      },
      feedbackMarkdown: "rework",
      deliveredToWaiters: 1,
      summary: {
        totalNodes: 1,
        verifiedCount: 0,
        failedOrDriftCount: 0,
        inProgressCount: 0,
        unverifiedCount: 1,
        notStartedCount: 0,
        pendingAssumptionsCount: 0,
        warningsCount: 0,
        scopeDriftCount: 0,
        needsReworkCount: 1,
      },
    });
    expect(phaseOut.phase).toBe("post_impl_rework");
  });

  it("deduplicates honesty findings per line and detects empty-catch & skipped tests", () => {
    const prod = scanAddedLinesForFindings("src/pay.ts", [
      { line: 10, text: "// TODO: WIP stub implementation" },
      { line: 11, text: "try { pay(); } catch (e) {}" },
    ]);
    expect(prod).toHaveLength(2);
    expect(prod[0]!.marker).toBe("TODO, stub");
    expect(prod[1]!.marker).toBe("empty-catch");

    const testFindings = scanAddedLinesForFindings("test/pay.test.ts", [
      { line: 4, text: "// TODO mock helper in test is allowed" },
      { line: 5, text: 'test.skip("real payment", () => {});' }, // planlens-ignore
    ]);
    expect(testFindings).toHaveLength(1);
    expect(testFindings[0]!.marker).toBe("skipped-test");
  });

  it("improves markdownFallback filtering and discovers docs/superpowers/specs", async () => {
    const dir = makeTempDir("planlens-v03-specs-");
    initRepo(dir);
    mkdirSync(path.join(dir, "docs", "superpowers", "specs"), {
      recursive: true,
    });
    const specText = [
      "# Spec Title",
      "",
      "## Task 1: Core",
      "- Update `<repo>/.claude/knowledge/skills` and `src/real.ts`",
      "- Verify: `src/real.ts`",
      "- [ ] 测试: 跑一遍单测",
      "- [ ] 提交: commit 改动",
      "- [x] Already finished item",
      "- [ ] Keep fail-closed default",
    ].join("\n");
    writeFileSync(path.join(dir, "docs", "superpowers", "specs", "2026-12-20-demo.md"), specText);

    const parsed = parseMarkdownPlan(specText);
    const n = parsed.nodes[0]!;
    expect(n.expectedFiles).toEqual(["src/real.ts"]);
    expect(n.verifyCmd).toBeUndefined();
    expect(n.assumptions?.map((a) => a.statement)).toEqual(["Keep fail-closed default"]);

    const snap = await loadWorkspaceSnapshot(dir);
    expect(snap.blueprint.sourcePath).toBe("docs/superpowers/specs/2026-12-20-demo.md");
  });

  it("computes behaviorProof provenance accurately", async () => {
    const dir = makeTempDir("planlens-v03-proofs-");
    initRepo(dir);
    const blueprint: Blueprint = {
      version: "1",
      title: "Proof provenance",
      baseRef: "HEAD",
      nodes: [
        {
          id: "n1",
          title: "Node 1",
          summary: "Verify proofs",
          expectedFiles: ["src/base.ts"],
          behaviorProofs: [
            { label: "real run", kind: "command", after: "ok", evidenceRunId: "e-pass" },
            { label: "source check", kind: "io", after: "ok", source: "src/base.ts#L1" },
            { label: "ai claim", kind: "preview", after: "fake", source: "src/missing.ts" },
          ],
        },
      ],
      edges: [],
    };
    const evidence: EvidenceFile = {
      runs: [
        {
          id: "e-pass",
          nodeId: "n1",
          cmd: "npm test",
          exitCode: 0,
          durationMs: 10,
          finishedAt: new Date().toISOString(),
          outputTail: "PASS",
        },
      ],
    };
    mkdirSync(path.join(dir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(dir, ".planlens", "blueprint.json"),
      JSON.stringify(blueprint, null, 2),
    );
    writeFileSync(path.join(dir, ".planlens", "evidence.json"), JSON.stringify(evidence, null, 2));

    const snap = await loadWorkspaceSnapshot(dir);
    expect(snap.nodes[0]!.proofVerifications?.map((p) => p.status)).toEqual([
      "verified_evidence",
      "source_exists",
      "unverified_claim",
    ]);
  });

  it("planlens status displays [REWORK] and exits 2 on needs_rework", () => {
    const dir = makeTempDir("planlens-v03-status-");
    const baseSha = initRepo(dir);
    mkdirSync(path.join(dir, ".planlens"), { recursive: true });
    writeFileSync(path.join(dir, "src", "base.ts"), "export const ok = false;\n");
    writeFileSync(
      path.join(dir, ".planlens", "blueprint.json"),
      JSON.stringify({
        version: "1",
        title: "Status test",
        baseRef: baseSha,
        nodes: [{ id: "n1", title: "Base", summary: "s", expectedFiles: ["src/base.ts"] }],
        edges: [],
      }),
    );
    writeFileSync(
      path.join(dir, ".planlens", "review.json"),
      JSON.stringify({
        blueprintVersion: "1",
        reviewedAt: new Date().toISOString(),
        overallStatus: "changes_requested",
        decisions: [],
        nodeSignoffs: [
          {
            nodeId: "n1",
            action: "rework",
            note: "Revert boolean flip",
            updatedAt: new Date().toISOString(),
          },
        ],
      }),
    );

    let exitCode = 0;
    let output = "";
    try {
      output = execFileSync("node", [CLI_PATH, "status"], {
        cwd: dir,
        encoding: "utf8",
      });
    } catch (err: unknown) {
      const e = err as { status?: number; stdout?: string };
      exitCode = e.status ?? 1;
      output = e.stdout ?? "";
    }
    expect(exitCode).toBe(2);
    expect(output).toContain("[REWORK]");
    expect(output).toContain("Revert boolean flip");
  });
});
