import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyDemoReview, createDemoSnapshot, getDemoDiff } from "../src/engine/demoData.js";
import type { GitSnapshot } from "../src/engine/gitInspector.js";
import { matchGlob } from "../src/engine/glob.js";
import type { HonestyFinding } from "../src/engine/honestyScanner.js";
import { reconcileState } from "../src/engine/reconciler.js";
import {
  type Blueprint,
  type EvidenceFile,
  hashStatement,
  type ReviewDecision,
  type ReviewFile,
  validateEvidence,
} from "../src/engine/schema.js";
import { resolveTargetNodeIds, runVerification } from "../src/engine/verifier.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "planlens-task3-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeGitSnapshot(files: GitSnapshot["files"]): GitSnapshot {
  return {
    isGitRepo: true,
    branch: "feat/retry",
    headSha: "abc1234",
    baseRef: "main",
    baseRefIsLiteralHead: false,
    files,
  };
}

describe("matchGlob", () => {
  it("handles **, *, ?, and exact relative paths", () => {
    expect(matchGlob("src/payments/retry.ts", "src/payments/retry.ts")).toBe(true);
    expect(matchGlob("src/payments/retry.ts", "src/payments/other.ts")).toBe(false);
    expect(matchGlob("src/**/*.ts", "src/index.ts")).toBe(true);
    expect(matchGlob("src/**/*.ts", "src/a/b/retry.ts")).toBe(true);
    expect(matchGlob("src/**/*.ts", "src/a/b/retry.js")).toBe(false);
    expect(matchGlob("src/*.ts", "src/index.ts")).toBe(true);
    expect(matchGlob("src/*.ts", "src/nested/index.ts")).toBe(false);
    expect(matchGlob("src/file?.ts", "src/file1.ts")).toBe(true);
    expect(matchGlob("src/file?.ts", "src/file12.ts")).toBe(false);
    expect(matchGlob("src/**/*.ts", "src\\payments\\retry.ts")).toBe(true);
    expect(matchGlob("./src/**/*.ts", "./src/payments/retry.ts")).toBe(true);
    expect(matchGlob(".planlens/**", ".planlens/evidence.json")).toBe(true);
    expect(matchGlob(".planlens/**", ".planlens/sub/blueprint.json")).toBe(true);
    expect(matchGlob("src/app.config.ts", "src/appXconfig.ts")).toBe(false);
  });
});

describe("reconcileState", () => {
  const baseBlueprint: Blueprint = {
    version: "1.0",
    title: "Test Blueprint",
    nodes: [
      {
        id: "n-failed",
        title: "Failed Node",
        summary: "Latest evidence failed",
        expectedFiles: ["src/failed.ts"],
        verifyCmd: "npm test -- failed",
      },
      {
        id: "n-not-started",
        title: "Not Started Node",
        summary: "No files and no evidence",
        expectedFiles: ["src/notStarted.ts"],
      },
      {
        id: "n-verified",
        title: "Verified Node",
        summary: "Fresh pass with no warnings",
        expectedFiles: ["src/verified.ts"],
        verifyCmd: "npm test -- verified",
      },
      {
        id: "n-in-progress",
        title: "In Progress Node",
        summary: "Partial expected files touched, no evidence",
        expectedFiles: ["src/inProgress.ts", "test/inProgress.test.ts"],
      },
      {
        id: "n-all-touched",
        title: "All Expected Touched",
        summary: "All expected files touched without evidence",
        expectedFiles: ["src/allTouched.ts"],
      },
      {
        id: "n-warned",
        title: "Honesty Warning Node",
        summary: "Has passing evidence but non-test honesty finding",
        expectedFiles: ["src/warned.ts"],
      },
    ],
    edges: [{ from: "n-verified", to: "n-in-progress" }],
  };

  it("computes all 5 states strictly and detects scopeDriftFiles ignoring .planlens/**", () => {
    const t0 = Date.parse("2026-01-01T10:00:00.000Z");
    const t1 = "2026-01-01T10:05:00.000Z";

    const git = makeGitSnapshot([
      {
        path: "src/failed.ts",
        status: "modified",
        additions: 5,
        deletions: 1,
        mtimeMs: t0,
      },
      {
        path: "src/verified.ts",
        status: "modified",
        additions: 10,
        deletions: 2,
        mtimeMs: t0,
      },
      {
        path: "src/inProgress.ts",
        status: "added",
        additions: 20,
        deletions: 0,
        mtimeMs: t0,
      },
      {
        path: "src/allTouched.ts",
        status: "modified",
        additions: 3,
        deletions: 0,
        mtimeMs: t0,
      },
      {
        path: "src/warned.ts",
        status: "modified",
        additions: 4,
        deletions: 0,
        mtimeMs: t0,
      },
      {
        path: "package.json",
        status: "modified",
        additions: 2,
        deletions: 1,
        mtimeMs: t0,
      },
      {
        path: ".planlens/blueprint.json",
        status: "untracked",
        additions: 50,
        deletions: 0,
        mtimeMs: t0,
      },
      {
        path: ".planlens/evidence.json",
        status: "untracked",
        additions: 20,
        deletions: 0,
        mtimeMs: t0,
      },
    ]);

    const evidence: EvidenceFile = {
      runs: [
        {
          id: "e1",
          nodeId: "n-failed",
          cmd: "npm test -- failed",
          exitCode: 1,
          durationMs: 100,
          finishedAt: t1,
          outputTail: "FAIL",
        },
        {
          id: "e2",
          nodeId: "n-verified",
          cmd: "npm test -- verified",
          exitCode: 0,
          durationMs: 80,
          finishedAt: t1,
          outputTail: "PASS",
        },
        {
          id: "e3",
          nodeId: "n-warned",
          cmd: "npm test -- warned",
          exitCode: 0,
          durationMs: 90,
          finishedAt: t1,
          outputTail: "PASS",
        },
        {
          id: "e-proj",
          cmd: "npm run lint",
          exitCode: 0,
          durationMs: 50,
          finishedAt: t1,
          outputTail: "OK",
        },
      ],
    };

    const findings: HonestyFinding[] = [
      {
        path: "src/warned.ts",
        line: 12,
        marker: "TODO",
        snippet: "// TODO: handle edge case",
      },
      {
        // Should be ignored for node honesty status because it is in a test file
        path: "src/verified.test.ts",
        line: 3,
        marker: "mock",
        snippet: "const mockFn = vi.fn();",
      },
    ];

    const snapshot = reconcileState({
      blueprint: baseBlueprint,
      review: null,
      evidence,
      git,
      findings,
    });

    const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
    expect(byId.get("n-failed")?.status).toBe("drift_or_failed");
    expect(byId.get("n-not-started")?.status).toBe("not_started");
    expect(byId.get("n-verified")?.status).toBe("verified");
    expect(byId.get("n-in-progress")?.status).toBe("in_progress");
    expect(byId.get("n-in-progress")?.unmatchedExpectedGlobs).toEqual(["test/inProgress.test.ts"]);
    expect(byId.get("n-all-touched")?.status).toBe("implemented_unverified");
    expect(byId.get("n-warned")?.status).toBe("implemented_unverified");
    expect(byId.get("n-warned")?.findings).toHaveLength(1);

    expect(snapshot.scopeDriftFiles.map((f) => f.path)).toEqual(["package.json"]);
    expect(snapshot.projectEvidence).toHaveLength(1);
    expect(snapshot.projectEvidence[0].id).toBe("e-proj");
    expect(snapshot.mode).toEqual({ demo: false, readonly: false });
    expect(snapshot.summary).toEqual({
      totalNodes: 6,
      verifiedCount: 1,
      failedOrDriftCount: 1,
      inProgressCount: 1,
      unverifiedCount: 2,
      notStartedCount: 1,
      pendingAssumptionsCount: 0,
      warningsCount: 1,
      scopeDriftCount: 1,
      needsReworkCount: 0,
      blockedUpstreamCount: 0,
      inProgressHumanCount: 3,
      readyForReviewCount: 2,
      humanAcceptedCount: 0,
    });
  });

  it("downgrades verified to implemented_unverified when matched file mtime is newer than evidence.finishedAt", () => {
    const evidenceTime = "2026-01-01T10:00:00.000Z";
    const newerMtime = Date.parse("2026-01-01T10:00:01.000Z");

    const blueprint: Blueprint = {
      version: "1.0",
      title: "Stale Evidence Test",
      nodes: [
        {
          id: "n1",
          title: "Node 1",
          summary: "Modified after test run",
          expectedFiles: ["src/worker.ts"],
          verifyCmd: "npm test",
        },
      ],
      edges: [],
    };

    const snapshot = reconcileState({
      blueprint,
      review: null,
      evidence: {
        runs: [
          {
            id: "r1",
            nodeId: "n1",
            cmd: "npm test",
            exitCode: 0,
            durationMs: 120,
            finishedAt: evidenceTime,
            outputTail: "PASS",
          },
        ],
      },
      git: makeGitSnapshot([
        {
          path: "src/worker.ts",
          status: "modified",
          additions: 2,
          deletions: 1,
          mtimeMs: newerMtime,
        },
      ]),
      findings: [],
    });

    expect(snapshot.nodes[0].evidenceStale).toBe(true);
    expect(snapshot.nodes[0].status).toBe("implemented_unverified");
  });

  it("keeps drift_or_failed priority over honesty warnings and stale evidence", () => {
    const blueprint: Blueprint = {
      version: "1.0",
      title: "Priority Test",
      nodes: [
        {
          id: "n1",
          title: "Node 1",
          summary: "Failed and warned and stale",
          expectedFiles: ["src/a.ts"],
        },
      ],
      edges: [],
    };

    const snapshot = reconcileState({
      blueprint,
      review: null,
      evidence: {
        runs: [
          {
            id: "r1",
            nodeId: "n1",
            cmd: "npm test",
            exitCode: 2,
            durationMs: 50,
            finishedAt: "2026-01-01T10:00:00.000Z",
            outputTail: "BOOM",
          },
        ],
      },
      git: makeGitSnapshot([
        {
          path: "src/a.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          mtimeMs: Date.parse("2026-01-01T12:00:00.000Z"),
        },
      ]),
      findings: [{ path: "src/a.ts", line: 1, marker: "FIXME", snippet: "// FIXME" }],
    });

    expect(snapshot.nodes[0].status).toBe("drift_or_failed");
  });

  it("downgrades in_progress to implemented_unverified when a non-test honesty warning is present", () => {
    const blueprint: Blueprint = {
      version: "1.0",
      title: "In Progress Warning",
      nodes: [
        {
          id: "n1",
          title: "Node 1",
          summary: "Partial files with TODO",
          expectedFiles: ["src/a.ts", "src/b.ts"],
        },
      ],
      edges: [],
    };

    const snapshot = reconcileState({
      blueprint,
      review: null,
      evidence: { runs: [] },
      git: makeGitSnapshot([
        {
          path: "src/a.ts",
          status: "added",
          additions: 10,
          deletions: 0,
          mtimeMs: Date.now(),
        },
      ]),
      findings: [{ path: "src/a.ts", line: 4, marker: "stub", snippet: "// stub" }],
    });

    expect(snapshot.nodes[0].status).toBe("implemented_unverified");
  });

  it("tracks review decisions and drops stale assumption decisions", () => {
    const stmt = "Retry up to 3 times with jitter";
    const blueprint: Blueprint = {
      version: "1.0",
      title: "Review Test",
      nodes: [
        {
          id: "n1",
          title: "Node 1",
          summary: "Has assumptions",
          expectedFiles: ["src/a.ts"],
          assumptions: [
            { id: "a1", statement: stmt, risk: "high", options: ["3", "5"] },
            { id: "a2", statement: "Use UUIDv4 keys", risk: "low" },
          ],
        },
      ],
      edges: [],
    };

    const review: ReviewFile = {
      blueprintVersion: "1.0",
      reviewedAt: "2026-01-01T10:00:00.000Z",
      overallStatus: "pending_review",
      decisions: [
        {
          assumptionId: "a1",
          nodeId: "n1",
          statementHash: hashStatement(stmt),
          action: "approve",
        },
        {
          assumptionId: "a2",
          nodeId: "n1",
          statementHash: "deadbeef", // stale
          action: "approve",
        },
      ],
    };

    const snapshot = reconcileState({
      blueprint,
      review,
      evidence: { runs: [] },
      git: makeGitSnapshot([]),
      findings: [],
    });

    expect(snapshot.staleReviewCount).toBe(1);
    expect(snapshot.overallStatus).toBe("pending_review");
    expect(snapshot.summary.pendingAssumptionsCount).toBe(1);
    expect(snapshot.nodes[0].assumptionStates).toHaveLength(2);
    expect(snapshot.nodes[0].assumptionStates[0].state).toBe("approved");
    expect(snapshot.nodes[0].assumptionStates[1].state).toBe("pending");
  });

  it("does not mark evidence stale for sub-millisecond mtimeMs within the same millisecond as finishedAt", () => {
    const finishedAt = "2026-01-01T10:00:00.123Z";
    const finishedMs = Date.parse(finishedAt);
    const blueprint: Blueprint = {
      version: "1.0",
      title: "Sub-millisecond mtime Test",
      nodes: [
        {
          id: "n1",
          title: "Node 1",
          summary: "Same ms file mtime",
          expectedFiles: ["src/a.ts"],
        },
      ],
      edges: [],
    };

    const snapshot = reconcileState({
      blueprint,
      review: null,
      evidence: {
        runs: [
          {
            id: "r1",
            nodeId: "n1",
            cmd: "npm test",
            exitCode: 0,
            durationMs: 10,
            finishedAt,
            outputTail: "ok",
          },
        ],
      },
      git: makeGitSnapshot([
        {
          path: "src/a.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          mtimeMs: finishedMs + 0.78,
        },
      ]),
      findings: [],
    });

    expect(snapshot.nodes[0].evidenceStale).toBe(false);
    expect(snapshot.nodes[0].status).toBe("verified");
  });
});

describe("resolveTargetNodeIds", () => {
  const blueprint: Blueprint = {
    version: "1.0",
    title: "Verifier Targets",
    nodes: [
      {
        id: "n1",
        title: "N1",
        summary: "",
        expectedFiles: ["src/1.ts"],
        verifyCmd: "npm test -- one",
      },
      {
        id: "n2",
        title: "N2",
        summary: "",
        expectedFiles: ["src/2.ts"],
        verifyCmd: "npm test -- shared",
      },
      {
        id: "n3",
        title: "N3",
        summary: "",
        expectedFiles: ["src/3.ts"],
        verifyCmd: "  npm test -- shared  ",
      },
    ],
    edges: [],
  };

  it("matches exact verifyCmd when nodeId is omitted, else returns [null]", () => {
    expect(resolveTargetNodeIds(blueprint, "npm test -- one")).toEqual(["n1"]);
    expect(resolveTargetNodeIds(blueprint, "  npm test -- shared ")).toEqual(["n2", "n3"]);
    expect(resolveTargetNodeIds(blueprint, "npm run lint")).toEqual([null]);
    expect(resolveTargetNodeIds(blueprint, "npm test -- one", "n3")).toEqual(["n3"]);
    expect(resolveTargetNodeIds(blueprint, "npm test", undefined, ["n1", "n2", "n1"])).toEqual([
      "n1",
      "n2",
    ]);
  });
});

describe("runVerification", () => {
  it("captures non-zero exit code, duration, outputTail <= 4096 bytes, and persists atomically", async () => {
    const dir = makeTempDir();
    const evidencePath = path.join(dir, ".planlens", "evidence.json");

    // Pre-seed one run to verify append behavior
    const seedRun = {
      id: "seed-1",
      cmd: "echo seed",
      exitCode: 0,
      durationMs: 5,
      finishedAt: "2026-01-01T00:00:00.000Z",
      outputTail: "seed",
    };
    writeFileSync(
      path.join(dir, "prep.js"),
      [
        'process.stdout.write("A".repeat(6000));',
        'process.stderr.write("TAIL_MARKER");',
        "process.exit(3);",
      ].join("\n"),
      "utf8",
    );

    const first = await runVerification({
      cwd: dir,
      cmd: "echo seed",
      nodeIds: [null],
      evidencePath,
      gitHead: "head0",
    });
    expect(first).toHaveLength(1);
    expect(first[0].exitCode).toBe(0);
    expect(first[0].nodeId).toBeUndefined();

    const runs = await runVerification({
      cwd: dir,
      cmd: `node "${path.join(dir, "prep.js")}"`,
      nodeIds: ["n1"],
      evidencePath,
      gitHead: "head1",
    });

    expect(runs).toHaveLength(1);
    expect(runs[0].nodeId).toBe("n1");
    expect(runs[0].exitCode).toBe(3);
    expect(runs[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(runs[0].gitHead).toBe("head1");
    expect(runs[0].outputTail.length).toBeLessThanOrEqual(4096);
    expect(Buffer.byteLength(runs[0].outputTail, "utf8")).toBeLessThanOrEqual(4096);
    expect(runs[0].outputTail).toContain("TAIL_MARKER");

    const parsed = validateEvidence(JSON.parse(readFileSync(evidencePath, "utf8")));
    expect(parsed.runs).toHaveLength(2);
    expect(parsed.runs[0].cmd).toBe(seedRun.cmd);
    expect(parsed.runs[1].exitCode).toBe(3);
  });
});

describe("demoData", () => {
  it("exposes 5 nodes, pending assumption, honesty warnings, and scopeDriftFiles", () => {
    const snap = createDemoSnapshot();

    expect(snap.mode).toEqual({ demo: true, readonly: false });
    expect(snap.nodes).toHaveLength(5);
    expect(snap.edges.length).toBeGreaterThan(0);

    const statuses = new Set(snap.nodes.map((n) => n.status));
    expect(statuses.has("verified")).toBe(true);
    expect(statuses.has("implemented_unverified")).toBe(true);
    expect(statuses.has("in_progress")).toBe(true);
    expect(statuses.has("not_started")).toBe(true);

    expect(snap.summary.pendingAssumptionsCount).toBeGreaterThan(0);
    expect(snap.summary.warningsCount).toBe(2);
    expect(snap.scopeDriftFiles.map((f) => f.path)).toEqual(["package.json"]);

    const diff = getDemoDiff("src/payments/idempotencyStore.ts");
    expect(diff).toContain("diff --git");
    expect(diff).toContain("TODO");
  });

  it("applyDemoReview updates assumption states and overall status without mutating original", () => {
    const initial = createDemoSnapshot();
    const pendingNodes = initial.nodes.flatMap((n) =>
      n.assumptionStates
        .filter((a) => a.state === "pending")
        .map((a) => ({ nodeId: n.id, assumption: a })),
    );
    expect(pendingNodes.length).toBeGreaterThan(0);

    const decisions: ReviewDecision[] = pendingNodes.map(({ nodeId, assumption }) => ({
      assumptionId: assumption.id,
      nodeId,
      statementHash: assumption.statementHash,
      action: "approve",
    }));

    const updated = applyDemoReview(initial, decisions, "Looks good!");
    expect(updated.overallStatus).toBe("approved");
    expect(updated.summary.pendingAssumptionsCount).toBe(0);
    expect(updated.review?.generalNotes).toBe("Looks good!");
    expect(initial.summary.pendingAssumptionsCount).toBeGreaterThan(0);
  });

  it("keeps older accepted node human_accepted when shared file is updated by a newer/downstream node", () => {
    const signoffAt = "2026-01-01T10:00:00.000Z";
    const newerMtime = Date.parse("2026-01-01T12:00:00.000Z");

    const blueprint: Blueprint = {
      version: "1.0",
      title: "Shared File Transfer",
      nodes: [
        {
          id: "n-old",
          title: "Old Accepted",
          summary: "Already accepted",
          expectedFiles: ["src/shared.ts", "src/old.ts"],
          verifyCmd: "npm test",
        },
        {
          id: "n-new",
          title: "New Requirement",
          summary: "Touches shared.ts",
          expectedFiles: ["src/shared.ts"],
        },
      ],
      edges: [{ from: "n-old", to: "n-new", label: "extends" }],
    };

    const snapshot = reconcileState({
      blueprint,
      review: {
        blueprintVersion: "1.0",
        reviewedAt: signoffAt,
        overallStatus: "approved",
        decisions: [],
        nodeSignoffs: [{ nodeId: "n-old", action: "accepted", updatedAt: signoffAt }],
      },
      evidence: {
        runs: [
          {
            id: "e1",
            nodeId: "n-old",
            cmd: "npm test",
            exitCode: 0,
            durationMs: 100,
            finishedAt: signoffAt,
            outputTail: "PASS",
          },
        ],
      },
      git: makeGitSnapshot([
        {
          path: "src/old.ts",
          status: "modified",
          additions: 1,
          deletions: 0,
          mtimeMs: Date.parse("2026-01-01T09:00:00.000Z"),
        },
        {
          path: "src/shared.ts",
          status: "modified",
          additions: 5,
          deletions: 1,
          mtimeMs: newerMtime,
        },
      ]),
      findings: [],
    });

    const oldNode = snapshot.nodes.find((n) => n.id === "n-old")!;
    const newNode = snapshot.nodes.find((n) => n.id === "n-new")!;
    expect(oldNode.humanState).toBe("human_accepted");
    expect(oldNode.signoffStale).toBeUndefined();
    expect(oldNode.sharedFileUpdates).toEqual([
      { nodeId: "n-new", title: "New Requirement", files: ["src/shared.ts"] },
    ]);
    expect(newNode.humanState).toBe("ready_for_review");
  });

  it("still invalidates accepted node when an exclusive (unclaimed) file changes after sign-off", () => {
    const signoffAt = "2026-01-01T10:00:00.000Z";
    const newerMtime = Date.parse("2026-01-01T12:00:00.000Z");

    const blueprint: Blueprint = {
      version: "1.0",
      title: "Exclusive Edit Check",
      nodes: [
        {
          id: "n-old",
          title: "Old Accepted",
          summary: "Already accepted",
          expectedFiles: ["src/old.ts"],
        },
        {
          id: "n-new",
          title: "New Requirement",
          summary: "Touches other.ts",
          expectedFiles: ["src/other.ts"],
        },
      ],
      edges: [{ from: "n-old", to: "n-new" }],
    };

    const snapshot = reconcileState({
      blueprint,
      review: {
        blueprintVersion: "1.0",
        reviewedAt: signoffAt,
        overallStatus: "approved",
        decisions: [],
        nodeSignoffs: [{ nodeId: "n-old", action: "accepted", updatedAt: signoffAt }],
      },
      evidence: { runs: [] },
      git: makeGitSnapshot([
        {
          path: "src/old.ts",
          status: "modified",
          additions: 3,
          deletions: 0,
          mtimeMs: newerMtime,
        },
      ]),
      findings: [],
    });

    const oldNode = snapshot.nodes.find((n) => n.id === "n-old")!;
    expect(oldNode.humanState).toBe("ready_for_review");
    expect(oldNode.signoffStale).toBe(true);
    expect(oldNode.sharedFileUpdates).toBeUndefined();
  });

  it("drops accepted node out of human_accepted if regression verify fails even when shared file is claimed", () => {
    const signoffAt = "2026-01-01T10:00:00.000Z";
    const newerMtime = Date.parse("2026-01-01T12:00:00.000Z");

    const blueprint: Blueprint = {
      version: "1.0",
      title: "Regression Failure Gate",
      nodes: [
        {
          id: "n-old",
          title: "Old Accepted",
          summary: "Already accepted",
          expectedFiles: ["src/shared.ts"],
          verifyCmd: "npm test",
        },
        {
          id: "n-new",
          title: "New Requirement",
          summary: "Touches shared.ts",
          expectedFiles: ["src/shared.ts"],
        },
      ],
      edges: [{ from: "n-old", to: "n-new" }],
    };

    const snapshot = reconcileState({
      blueprint,
      review: {
        blueprintVersion: "1.0",
        reviewedAt: signoffAt,
        overallStatus: "approved",
        decisions: [],
        nodeSignoffs: [{ nodeId: "n-old", action: "accepted", updatedAt: signoffAt }],
      },
      evidence: {
        runs: [
          {
            id: "e-fail",
            nodeId: "n-old",
            cmd: "npm test",
            exitCode: 1,
            durationMs: 120,
            finishedAt: "2026-01-01T12:05:00.000Z",
            outputTail: "FAIL",
          },
        ],
      },
      git: makeGitSnapshot([
        {
          path: "src/shared.ts",
          status: "modified",
          additions: 2,
          deletions: 1,
          mtimeMs: newerMtime,
        },
      ]),
      findings: [],
    });

    const oldNode = snapshot.nodes.find((n) => n.id === "n-old")!;
    expect(oldNode.status).toBe("drift_or_failed");
    expect(oldNode.humanState).not.toBe("human_accepted");
  });

  it("auto-heals accepted node when fresh passing verification runs after exclusive code edits", () => {
    const signoffAt = "2026-01-01T10:00:00.000Z";
    const newerMtime = Date.parse("2026-01-01T12:00:00.000Z");
    const passedAt = "2026-01-01T12:01:00.000Z";

    const blueprint: Blueprint = {
      version: "1.0",
      title: "Auto Reverify Heal",
      nodes: [
        {
          id: "n-old",
          title: "Accepted Node",
          summary: "Already accepted",
          expectedFiles: ["src/old.ts"],
          verifyCmd: "npm test",
        },
      ],
      edges: [],
    };

    const snapshot = reconcileState({
      blueprint,
      review: {
        blueprintVersion: "1.0",
        reviewedAt: signoffAt,
        overallStatus: "approved",
        decisions: [],
        nodeSignoffs: [{ nodeId: "n-old", action: "accepted", updatedAt: signoffAt }],
      },
      evidence: {
        runs: [
          {
            id: "e-pass",
            nodeId: "n-old",
            cmd: "npm test",
            exitCode: 0,
            durationMs: 80,
            finishedAt: passedAt,
            outputTail: "PASS",
          },
        ],
      },
      git: makeGitSnapshot([
        {
          path: "src/old.ts",
          status: "modified",
          additions: 2,
          deletions: 1,
          mtimeMs: newerMtime,
        },
      ]),
      findings: [],
    });

    const node = snapshot.nodes[0]!;
    expect(node.humanState).toBe("human_accepted");
    expect(node.signoffStale).toBeUndefined();
    expect(node.autoReverifiedAt).toBe(passedAt);
    expect(node.needsAutoReverify).toBeUndefined();
  });

  it("keeps delivered iteration nodes human_accepted and verified after baseRef advances", () => {
    const blueprint: Blueprint = {
      version: "1.0",
      title: "Delivered Iteration Persistence",
      nodes: [
        {
          id: "n-iter1",
          title: "Iter 1 Core",
          summary: "Sealed milestone",
          iterationId: "iter-1",
          expectedFiles: ["src/core.ts"],
          verifyCmd: "npm test",
        },
        {
          id: "n-iter2",
          title: "Iter 2 Next",
          summary: "New work",
          expectedFiles: ["src/next.ts"],
        },
      ],
      edges: [{ from: "n-iter1", to: "n-iter2", label: "extends" }],
      iterations: [
        {
          id: "iter-1",
          label: "第 1 轮交付 · Core",
          commitSha: "abcdef1234567890",
          deliveredAt: "2026-01-01T12:00:00.000Z",
          nodeIds: ["n-iter1"],
          summary: "Iter 1 Core",
        },
      ],
    };

    const snapshot = reconcileState({
      blueprint,
      review: {
        blueprintVersion: "1.0",
        reviewedAt: "2026-01-01T11:00:00.000Z",
        overallStatus: "approved",
        decisions: [],
        nodeSignoffs: [
          {
            nodeId: "n-iter1",
            action: "accepted",
            updatedAt: "2026-01-01T11:00:00.000Z",
          },
        ],
      },
      evidence: { runs: [] },
      git: makeGitSnapshot([
        {
          path: "src/next.ts",
          status: "untracked",
          additions: 10,
          deletions: 0,
          mtimeMs: Date.parse("2026-01-02T10:00:00.000Z"),
        },
      ]),
      findings: [],
    });

    const iter1 = snapshot.nodes.find((n) => n.id === "n-iter1")!;
    expect(iter1.humanState).toBe("human_accepted");
    expect(iter1.status).toBe("verified");
    expect(iter1.iterationId).toBe("iter-1");
  });
});
