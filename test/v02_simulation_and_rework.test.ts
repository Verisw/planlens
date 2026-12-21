import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatReviewFeedback } from "../src/engine/feedback.js";
import type { GitSnapshot } from "../src/engine/gitInspector.js";
import { reconcileState } from "../src/engine/reconciler.js";
import {
  type Blueprint,
  hashStatement,
  type ReviewFile,
  validateBlueprint,
  validateReview,
} from "../src/engine/schema.js";
import {
  type PlanlensServer,
  type ReviewSubmissionEvent,
  startServer,
} from "../src/server/httpServer.js";

const tempDirs: string[] = [];
const activeServers: PlanlensServer[] = [];

function createTempDir(prefix = "planlens-v02-"): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function trackServer(server: PlanlensServer): PlanlensServer {
  activeServers.push(server);
  return server;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeChainBlueprint(): { bp: Blueprint; statement: string } {
  const statement = "Use synchronous 503 response on exhausted retries.";
  const bp: Blueprint = {
    version: "2.0",
    title: "v0.2 Chain Blueprint",
    nodes: [
      {
        id: "node-a",
        title: "Gateway Policy",
        summary: "Decides timeout and response code.",
        behaviorDeltas: ["Adds 4s AbortSignal timeout", "Returns structured error"],
        behaviorProofs: [
          {
            label: "Timeout response",
            kind: "io",
            before: "Hangs until socket reset",
            after: "503 { retryAfterSec: 2 }",
            source: "manual-check",
          },
        ],
        expectedFiles: ["src/a.ts"],
        assumptions: [
          {
            id: "a-resp",
            statement,
            risk: "medium",
            options: ["503 Retry-After", "202 Async Queue"],
            recommended: "503 Retry-After",
            optionDetails: [
              {
                option: "503 Retry-After",
                summary: "Fail fast with standard HTTP retry header.",
                behaviorBefore: "Indefinite hang",
                behaviorAfter: "Immediate 503 with retry hint",
                affectedNodeIds: ["node-a", "node-b"],
                pros: ["No queue dependency"],
                cons: ["Client must retry"],
              },
              {
                option: "202 Async Queue",
                summary: "Enqueue request for background replay.",
                behaviorAfter: "Returns 202 and processes later",
                affectedNodeIds: ["node-a", "node-b", "node-c"],
                pros: ["Higher checkout completion"],
                cons: ["Needs queue worker"],
                extraFiles: ["src/queue/worker.ts"],
              },
            ],
          },
        ],
      },
      {
        id: "node-b",
        title: "Checkout Controller",
        summary: "Maps gateway outcome to HTTP response.",
        expectedFiles: ["src/b.ts"],
      },
      {
        id: "node-c",
        title: "Telemetry Alerts",
        summary: "Tracks exhausted retries.",
        expectedFiles: ["src/c.ts"],
      },
    ],
    edges: [
      { from: "node-a", to: "node-b", label: "outcome" },
      { from: "node-b", to: "node-c", label: "metric event" },
    ],
    scenarios: [
      {
        id: "happy-retry",
        title: "Happy Path",
        kind: "happy",
        description: "Gateway recovers on attempt 2.",
        steps: [
          {
            nodeId: "node-a",
            title: "Retry triggered",
            input: "503 on attempt #1",
            rule: "Retryable status -> backoff",
            output: "Retry attempt #2 succeeds",
            outcome: "ok",
          },
          {
            nodeId: "node-b",
            title: "Return 200",
            input: "charge succeeded",
            rule: "Emit receipt",
            output: "200 OK",
            outcome: "ok",
          },
        ],
      },
    ],
  };
  return { bp, statement };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.2 simulation, human sign-off & rework cascade", () => {
  it("validates optionDetails, behaviorDeltas, behaviorProofs, scenarios, and nodeSignoffs", () => {
    const { bp } = makeChainBlueprint();
    const validated = validateBlueprint(bp);
    expect(validated.scenarios).toHaveLength(1);
    expect(validated.nodes[0]!.behaviorDeltas).toHaveLength(2);
    expect(validated.nodes[0]!.behaviorProofs).toHaveLength(1);
    expect(validated.nodes[0]!.assumptions![0]!.optionDetails).toHaveLength(2);

    // Reject scenario step pointing to unknown nodeId
    expect(() =>
      validateBlueprint({
        ...bp,
        scenarios: [
          {
            id: "bad",
            title: "Bad Scenario",
            description: "Unknown node",
            steps: [
              {
                nodeId: "ghost-node",
                title: "Step",
                input: "i",
                rule: "r",
                output: "o",
              },
            ],
          },
        ],
      }),
    ).toThrow(/ghost-node/);

    const review = validateReview({
      blueprintVersion: "2.0",
      reviewedAt: "2026-12-19T22:00:00Z",
      overallStatus: "changes_requested",
      decisions: [],
      nodeSignoffs: [
        {
          nodeId: "node-a",
          action: "rework",
          note: "Switch to 202 async flow",
          updatedAt: "2026-12-19T22:00:00Z",
        },
      ],
    });
    expect(review.nodeSignoffs).toHaveLength(1);
    expect(review.nodeSignoffs![0]!.action).toBe("rework");
  });

  it("computes humanState and cascades needs_rework transitively down DAG edges", () => {
    const { bp, statement } = makeChainBlueprint();
    const gitSnap: GitSnapshot = {
      isGitRepo: true,
      branch: "feat/v02",
      headSha: "abc1234",
      baseRef: "0000000",
      baseRefIsLiteralHead: false,
      files: [
        { path: "src/a.ts", status: "modified", additions: 10, deletions: 2, mtimeMs: 1000 },
        { path: "src/b.ts", status: "modified", additions: 5, deletions: 1, mtimeMs: 1000 },
        { path: "src/c.ts", status: "modified", additions: 3, deletions: 0, mtimeMs: 1000 },
      ],
    };

    // 1. No review yet -> node-a needs_decision, node-b & node-c ready_for_review
    const initial = reconcileState({
      blueprint: bp,
      review: null,
      evidence: { runs: [] },
      git: gitSnap,
      findings: [],
    });
    expect(initial.nodes.find((n) => n.id === "node-a")?.humanState).toBe("needs_decision");
    expect(initial.nodes.find((n) => n.id === "node-b")?.humanState).toBe("ready_for_review");
    expect(initial.nodes.find((n) => n.id === "node-c")?.humanState).toBe("ready_for_review");
    expect(initial.nodes.find((n) => n.id === "node-a")?.downstreamNodeIds).toEqual([
      "node-b",
      "node-c",
    ]);

    // 2. Approved assumption + accepted signoffs -> human_accepted
    const acceptedReview: ReviewFile = {
      blueprintVersion: "2.0",
      reviewedAt: "2026-12-19T22:00:00Z",
      overallStatus: "approved",
      decisions: [
        {
          assumptionId: "a-resp",
          nodeId: "node-a",
          statementHash: hashStatement(statement),
          action: "approve",
          selectedOption: "503 Retry-After",
        },
      ],
      nodeSignoffs: [
        { nodeId: "node-a", action: "accepted", updatedAt: "2026-12-19T22:00:00Z" },
        { nodeId: "node-b", action: "accepted", updatedAt: "2026-12-19T22:00:00Z" },
      ],
    };
    const accepted = reconcileState({
      blueprint: bp,
      review: acceptedReview,
      evidence: { runs: [] },
      git: gitSnap,
      findings: [],
    });
    expect(accepted.nodes.find((n) => n.id === "node-a")?.humanState).toBe("human_accepted");
    expect(accepted.nodes.find((n) => n.id === "node-b")?.humanState).toBe("human_accepted");
    expect(accepted.summary.humanAcceptedCount).toBe(2);

    // 3. Rework sign-off on node-a cascades needs_rework to node-b AND node-c!
    const reworkReview: ReviewFile = {
      ...acceptedReview,
      nodeSignoffs: [
        {
          nodeId: "node-a",
          action: "rework",
          note: "Handle timeout differently",
          updatedAt: "2026-12-19T22:01:00Z",
        },
        { nodeId: "node-b", action: "accepted", updatedAt: "2026-12-19T22:00:00Z" },
      ],
    };
    const cascaded = reconcileState({
      blueprint: bp,
      review: reworkReview,
      evidence: { runs: [] },
      git: gitSnap,
      findings: [],
    });
    expect(cascaded.overallStatus).toBe("changes_requested");
    expect(cascaded.nodes.find((n) => n.id === "node-a")?.humanState).toBe("needs_rework");
    expect(cascaded.nodes.find((n) => n.id === "node-b")?.humanState).toBe("needs_rework");
    expect(cascaded.nodes.find((n) => n.id === "node-c")?.humanState).toBe("needs_rework");
    expect(cascaded.summary.needsReworkCount).toBe(3);

    const feedbackZh = formatReviewFeedback(cascaded, "zh");
    expect(feedbackZh).toContain("## 节点人工验收与返工联动");
    expect(feedbackZh).toContain("Handle timeout differently");
    expect(feedbackZh).toContain("node-b");
    expect(feedbackZh).toContain("node-c");
  });

  it("POST /api/review persists nodeSignoffs and broadcasts rework cascade over SSE", async () => {
    const dir = createTempDir("planlens-v02-srv-");
    git(dir, "init", "-b", "main");
    git(dir, "config", "user.name", "Test");
    git(dir, "config", "user.email", "test@example.com");
    mkdirSync(path.join(dir, "src"), { recursive: true });
    writeFileSync(path.join(dir, "src", "a.ts"), "export const a = 1;\n");
    writeFileSync(path.join(dir, "src", "b.ts"), "export const b = 1;\n");
    writeFileSync(path.join(dir, "src", "c.ts"), "export const c = 1;\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "init");
    const baseSha = git(dir, "rev-parse", "HEAD");

    const { bp, statement } = makeChainBlueprint();
    bp.baseRef = baseSha;
    mkdirSync(path.join(dir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(dir, ".planlens", "blueprint.json"),
      JSON.stringify(bp, null, 2),
      "utf8",
    );

    const server = trackServer(await startServer({ cwd: dir, port: 0 }));

    const submission = await new Promise<ReviewSubmissionEvent>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for rework SSE")), 4000);
      const req = http.get(`${server.url}/api/events?client=terminal`, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buf += chunk;
          if (buf.includes("event: connected")) {
            fetch(`${server.url}/api/review`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                decisions: [
                  {
                    assumptionId: "a-resp",
                    nodeId: "node-a",
                    statementHash: hashStatement(statement),
                    action: "approve",
                    selectedOption: "503 Retry-After",
                  },
                ],
                nodeSignoffs: [
                  {
                    nodeId: "node-b",
                    action: "rework",
                    note: "Preserve idempotency key on retry",
                  },
                ],
                submitToTerminal: true,
                locale: "zh",
              }),
            }).catch(reject);
          }
          const match = /event: review-submitted\ndata: ([^\n]+)/.exec(buf);
          if (match) {
            clearTimeout(timer);
            req.destroy();
            resolve(JSON.parse(match[1]) as ReviewSubmissionEvent);
          }
        });
      });
      req.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    expect(submission.overallStatus).toBe("changes_requested");
    expect(submission.deliveredToWaiters).toBe(1);
    expect(submission.feedbackMarkdown).toContain("Preserve idempotency key on retry");
    expect(submission.feedbackMarkdown).toContain("node-c");

    const saved = validateReview(
      JSON.parse(readFileSync(path.join(dir, ".planlens", "review.json"), "utf8")),
    );
    expect(saved.nodeSignoffs).toHaveLength(1);
    expect(saved.nodeSignoffs![0]!.nodeId).toBe("node-b");
    expect(saved.nodeSignoffs![0]!.action).toBe("rework");
  });
});
