import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildProjectContextSnapshot,
  compileContextPacket,
  computeContextHash,
  defaultProjectContextConfig,
  type ProjectContextConfig,
  type ProjectContextSnapshot,
} from "../src/engine/contextManager.js";
import type { WorkbenchSnapshot } from "../src/engine/reconciler.js";
import { startServer } from "../src/server/httpServer.js";

const tempDirs: string[] = [];
const originalRegistry = process.env.PLANLENS_REGISTRY_PATH;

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
  writeFileSync(path.join(dir, "src", "core.ts"), "export const v = 1;\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
  }).trim();

  mkdirSync(path.join(dir, ".planlens"), { recursive: true });
  writeFileSync(
    path.join(dir, ".planlens", "blueprint.json"),
    JSON.stringify(
      {
        version: "1",
        title: "Context Demo Repo",
        goal: "Keep all requirements aligned without hallucination or forgetting",
        baseRef: baseSha,
        source: "blueprint-json",
        nodes: [
          {
            id: "core-api",
            title: "Core API",
            summary: "Main HTTP service",
            expectedFiles: ["src/core.ts"],
            verifyCmd: "node -e 'process.exit(0)'",
            behaviorDeltas: ["Serves core endpoints on localhost"],
            assumptions: [
              {
                id: "a-bind-host",
                statement: "Bind strictly to 127.0.0.1",
                risk: "high",
                options: ["127.0.0.1 only", "0.0.0.0"],
                recommended: "127.0.0.1 only",
              },
            ],
          },
        ],
        edges: [],
      },
      null,
      2,
    ),
  );
  return baseSha;
}

function makeSyntheticSnapshot(nodeCount = 12): WorkbenchSnapshot {
  const nodes = Array.from({ length: nodeCount }, (_, idx) => ({
    id: `n-${idx + 1}`,
    title: `Milestone ${idx + 1}`,
    summary: `Implements durable capability number ${idx + 1} with strict validation and detailed behavior contracts across modules.`,
    expectedFiles: [`src/mod-${idx + 1}.ts`, `src/shared.ts`],
    verifyCmd: idx > 0 && idx % 2 === 0 ? `npm test -- mod-${idx + 1}` : undefined,
    behaviorDeltas: [
      `Adds endpoint /api/m${idx + 1} with schema checks`,
      `Logs structured telemetry for milestone ${idx + 1}`,
    ],
    status: (idx === 0
      ? "verified"
      : "not_started") as WorkbenchSnapshot["nodes"][number]["status"],
    humanState: (idx === 0
      ? "human_accepted"
      : idx === 1
        ? "needs_rework"
        : "waiting") as WorkbenchSnapshot["nodes"][number]["humanState"],
    signoffStale: idx === 0,
    reworkReasons: idx === 1 ? ["Need strict error code"] : [],
    downstreamNodeIds: [],
    matchedFiles:
      idx === 0
        ? [
            {
              path: "src/mod-1.ts",
              status: "modified" as const,
              additions: 5,
              deletions: 1,
              mtimeMs: Date.now(),
            },
          ]
        : [],
    findings: [],
    latestEvidence: null,
    evidenceStale: idx === 0,
    unmatchedExpectedGlobs: [],
    assumptionStates:
      idx === 0
        ? [
            {
              id: "a-pinned",
              statement: "Always keep local-only storage",
              risk: "high" as const,
              statementHash: "abc12345",
              state: "approved" as const,
              decision: {
                assumptionId: "a-pinned",
                nodeId: "n-1",
                statementHash: "abc12345",
                action: "approve" as const,
                selectedOption: "Local JSON only",
              },
            },
          ]
        : [],
  }));

  // Add an unfilled requirement node (no expectedFiles, no matchedFiles, no evidence)
  nodes.push({
    id: "req-unfilled",
    title: "Unfilled Idea",
    summary: "Rough requirement not yet detailed",
    expectedFiles: [],
    verifyCmd: undefined,
    behaviorDeltas: [],
    status: "not_started",
    humanState: "waiting",
    signoffStale: false,
    reworkReasons: [],
    downstreamNodeIds: [],
    matchedFiles: [],
    findings: [],
    latestEvidence: null,
    evidenceStale: false,
    unmatchedExpectedGlobs: [],
    assumptionStates: [],
  });

  return {
    blueprint: {
      version: "1",
      title: "Synthetic Project",
      goal: "Prevent drift across growing requirements",
      baseRef: "aaaaaaa",
      nodes: [],
      edges: [{ from: "n-1", to: "n-2", label: "depends" }],
    },
    review: {
      blueprintVersion: "1",
      reviewedAt: "2026-12-20T10:00:00.000Z",
      overallStatus: "approved",
      decisions: [],
      generalNotes: "Keep every response fast and deterministic.",
    },
    overallStatus: "changes_requested",
    staleReviewCount: 0,
    nodes,
    edges: [{ from: "n-1", to: "n-2", label: "depends" }],
    scopeDriftFiles: [
      {
        path: "src/unplanned.ts",
        status: "untracked",
        additions: 10,
        deletions: 0,
        mtimeMs: Date.now(),
      },
    ],
    projectEvidence: [],
    git: {
      isGitRepo: true,
      branch: "feat/context",
      headSha: "bbbbbbb1234567",
      baseRef: "aaaaaaa1234567",
      baseRefIsLiteralHead: false,
      files: [],
    },
    mode: { demo: false, readonly: false },
    summary: {
      totalNodes: nodes.length,
      verifiedCount: 1,
      failedOrDriftCount: 0,
      inProgressCount: 0,
      unverifiedCount: 0,
      notStartedCount: nodes.length - 1,
      pendingAssumptionsCount: 0,
      warningsCount: 0,
      scopeDriftCount: 1,
    },
  };
}

afterEach(() => {
  if (originalRegistry === undefined) {
    delete process.env.PLANLENS_REGISTRY_PATH;
  } else {
    process.env.PLANLENS_REGISTRY_PATH = originalRegistry;
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("planlens v1.0 context management & anti-drift engine", () => {
  it("computes deterministic contextHash sensitive to invariant and decision changes", () => {
    const baseInv = {
      id: "inv-1",
      title: "Localhost only",
      rule: "Bind only to 127.0.0.1",
      category: "architecture" as const,
      enabled: true,
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    const h1 = computeContextHash({
      goal: "Ship safely",
      baseRef: "abc123",
      invariants: [baseInv],
      lockedDecisions: [],
      acceptedContracts: [],
    });
    const h2 = computeContextHash({
      goal: "Ship safely",
      baseRef: "abc123",
      invariants: [{ ...baseInv }],
      lockedDecisions: [],
      acceptedContracts: [],
    });
    const h3 = computeContextHash({
      goal: "Ship safely",
      baseRef: "abc123",
      invariants: [{ ...baseInv, rule: "Bind to 127.0.0.1 with Host check" }],
      lockedDecisions: [],
      acceptedContracts: [],
    });
    const h4 = computeContextHash({
      goal: "Ship safely",
      baseRef: "abc123",
      invariants: [baseInv],
      lockedDecisions: [
        {
          nodeId: "n1",
          nodeTitle: "Node 1",
          assumptionId: "a1",
          statement: "Pick mode",
          action: "override",
          selectedOption: "Strict",
        },
      ],
      acceptedContracts: [],
    });
    expect(h1).toMatch(/^[0-9a-f]{8}$/);
    expect(h1).toBe(h2);
    expect(h3).not.toBe(h1);
    expect(h4).not.toBe(h1);
  });

  it("compacts Tier 3 under tight tokenBudget while keeping Tier 1 pinned and detecting drift issues", () => {
    const snapshot = makeSyntheticSnapshot(14);
    const config: ProjectContextConfig = {
      ...defaultProjectContextConfig(),
      tokenBudget: 800,
      invariants: [
        {
          id: "inv-arch",
          title: "Never break local privacy",
          rule: "Do not send workspace source code to external services.",
          category: "architecture",
          enabled: true,
          createdAt: "2026-12-20T00:00:00.000Z",
        },
      ],
    };

    const ctx = buildProjectContextSnapshot({
      snapshot,
      config,
      requests: [
        {
          id: "req-active",
          targetNodeId: "n-3",
          runnerId: "inbox-only",
          runnerLabel: "Inbox",
          status: "running",
          createdAt: "2026-12-20T10:00:00.000Z",
          updatedAt: "2026-12-20T10:05:00.000Z",
          contextHash: "00000000",
        },
      ],
      targetNodeId: "n-2",
      locale: "zh",
    });

    expect(ctx.compiledPacket.truncated).toBe(true);
    expect(ctx.compiledPacket.markdown).toContain("Never break local privacy");
    expect(ctx.compiledPacket.markdown).toContain("Local JSON only");
    expect(ctx.compiledPacket.includedSections).toContain("tier1_pinned");
    expect(ctx.compiledPacket.includedSections).toContain("tier4_guardrails");

    const cats = new Set(ctx.health.issues.map((i) => i.category));
    expect(cats.has("stale_accepted")).toBe(true);
    expect(cats.has("outdated_dispatch")).toBe(true);
    expect(cats.has("rework_active")).toBe(true);
    expect(cats.has("unfilled_node")).toBe(true);
    expect(cats.has("file_overlap")).toBe(true);
    expect(cats.has("scope_drift")).toBe(true);
    expect(cats.has("missing_verify")).toBe(true);
    expect(cats.has("budget_compacted")).toBe(true);
    expect(ctx.health.status).toBe("drifted");

    // Sanity check direct compiler helper
    const packet = compileContextPacket({
      snapshot,
      config,
      lockedDecisions: ctx.lockedDecisions,
      acceptedContracts: ctx.acceptedContracts,
      activeWork: ctx.activeWork,
      contextHash: ctx.contextHash,
      targetNodeId: "n-2",
      locale: "en",
    });
    expect(packet.markdown).toContain("[Tier 1] Pinned Project Memory");
    expect(packet.markdown).toContain("[Tier 4] Anti-Hallucination");
  });

  it("serves context APIs, injects Context Pack on dispatch, detects outdated dispatch, blocks on drift, and proxies across fleet", async () => {
    const regDir = makeTempDir("planlens-ctx-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    const hostDir = makeTempDir("planlens-ctx-host-");
    const peerDir = makeTempDir("planlens-ctx-peer-");
    initRepo(hostDir);
    initRepo(peerDir);

    const hostServer = await startServer({ cwd: hostDir, port: 0 });
    const peerServer = await startServer({ cwd: peerDir, port: 0 });
    const roServer = await startServer({ cwd: hostDir, port: 0, readonly: true });

    try {
      // Readonly mode rejects writes
      expect(
        (
          await fetch(`${roServer.url}/api/context`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ version: "1", invariants: [] }),
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${roServer.url}/api/context/sync`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
          })
        ).status,
      ).toBe(403);

      // Save invariants & sync pack
      const saveRes = await fetch(`${hostServer.url}/api/context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: "1",
          autoInjectOnDispatch: true,
          tokenBudget: 2400,
          driftPolicy: "warn",
          invariants: [
            {
              id: "inv-local",
              title: "Strict Localhost",
              rule: "Always bind HTTP server to 127.0.0.1 only.",
              category: "architecture",
              enabled: true,
            },
          ],
        }),
      });
      expect(saveRes.status).toBe(200);
      const savedCtx = (await saveRes.json()) as ProjectContextSnapshot;
      expect(savedCtx.contextPackSynced).toBe(true);
      expect(existsSync(path.join(hostDir, ".planlens", "context-pack.md"))).toBe(true);

      // Lock a boss decision in review.json -> propagates into Context Pack
      const reviewRes = await fetch(`${hostServer.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [
            {
              assumptionId: "a-bind-host",
              action: "approve",
              selectedOption: "127.0.0.1 only",
            },
          ],
        }),
      });
      expect(reviewRes.status).toBe(200);

      // Dispatch new requirement -> injects Context Pack & stamps contextHash
      const reqRes = await fetch(`${hostServer.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Rate limiter",
          expectedOutcome: "Protect local endpoints from flooding",
          dependsOnNodeIds: ["core-api"],
          runnerId: "inbox-only",
        }),
      });
      expect(reqRes.status).toBe(201);
      const reqBody = (await reqRes.json()) as {
        request: { id: string; promptFile: string; contextHash?: string };
      };
      expect(reqBody.request.contextHash).toMatch(/^[0-9a-f]{8}$/);
      const promptText = readFileSync(path.join(hostDir, reqBody.request.promptFile), "utf8");
      expect(promptText).toContain("Strict Localhost");
      expect(promptText).toContain("127.0.0.1 only");
      expect(promptText).toContain(`Context-Rev: ${reqBody.request.contextHash}`);

      // Dispatch node task -> injects target-aware context
      const nodeDispatchRes = await fetch(`${hostServer.url}/api/nodes/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeId: "core-api",
          runnerId: "inbox-only",
        }),
      });
      expect(nodeDispatchRes.status).toBe(201);
      const nodeDispatchBody = (await nodeDispatchRes.json()) as {
        request: { promptFile: string; contextHash?: string };
      };
      const nodePrompt = readFileSync(
        path.join(hostDir, nodeDispatchBody.request.promptFile),
        "utf8",
      );
      expect(nodePrompt).toContain("项目共享上下文包");
      expect(nodePrompt).toContain("Strict Localhost");

      // Mark the requirement request as running with the old hash, then update invariants
      const reqsPath = path.join(hostDir, ".planlens", "requests.json");
      const reqList = JSON.parse(readFileSync(reqsPath, "utf8")) as Array<{
        id: string;
        status: string;
        contextHash?: string;
      }>;
      const updatedReqs = reqList.map((r) =>
        r.id === reqBody.request.id ? { ...r, status: "running" } : r,
      );
      writeFileSync(reqsPath, JSON.stringify(updatedReqs, null, 2));

      const blockRes = await fetch(`${hostServer.url}/api/context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: "1",
          autoInjectOnDispatch: true,
          tokenBudget: 2400,
          driftPolicy: "block",
          invariants: [
            {
              id: "inv-local",
              title: "Strict Localhost",
              rule: "Bind 127.0.0.1 and verify Origin header strictly.",
              category: "architecture",
              enabled: true,
            },
          ],
        }),
      });
      expect(blockRes.status).toBe(200);
      const afterChange = (await blockRes.json()) as ProjectContextSnapshot;
      expect(afterChange.contextHash).not.toBe(reqBody.request.contextHash);
      expect(afterChange.health.issues.some((i) => i.category === "outdated_dispatch")).toBe(true);
      expect(afterChange.health.status).toBe("drifted");

      // Blocked by driftPolicy: "block" without forceDispatch
      const blockedRes = await fetch(`${hostServer.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Should Be Blocked",
          expectedOutcome: "Wait until drift resolved",
          runnerId: "inbox-only",
        }),
      });
      expect(blockedRes.status).toBe(409);
      const blockedBody = (await blockedRes.json()) as { code?: string };
      expect(blockedBody.code).toBe("CONTEXT_DRIFT_BLOCKED");

      // Succeeds when forceDispatch: true
      const forcedRes = await fetch(`${hostServer.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Forced Requirement",
          expectedOutcome: "Override drift gate explicitly",
          runnerId: "inbox-only",
          forceDispatch: true,
        }),
      });
      expect(forcedRes.status).toBe(201);

      // Fleet proxy supports /api/context and /api/context/sync
      const fleetBody = (await (await fetch(`${hostServer.url}/api/fleet`)).json()) as {
        fleet: Array<{ workspaceId: string; port: number }>;
      };
      const peerEntry = fleetBody.fleet.find((f) => f.port === peerServer.port)!;
      expect(peerEntry).toBeDefined();

      const proxyGet = await fetch(
        `${hostServer.url}/api/fleet/proxy/${peerEntry.workspaceId}/api/context?lang=zh`,
      );
      expect(proxyGet.status).toBe(200);
      const proxySync = await fetch(
        `${hostServer.url}/api/fleet/proxy/${peerEntry.workspaceId}/api/context/sync`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      expect(proxySync.status).toBe(200);
      const proxySyncBody = (await proxySync.json()) as ProjectContextSnapshot;
      expect(proxySyncBody.contextPackSynced).toBe(true);
    } finally {
      await roServer.close();
      await peerServer.close();
      await hostServer.close();
    }
  });

  it("runs CLI `planlens context --sync --json` and exits 0 when healthy / 2 when drifted", () => {
    const dir = makeTempDir("planlens-ctx-cli-");
    initRepo(dir);
    const cliPath = path.resolve(process.cwd(), "dist", "cli.js");

    const okOut = execFileSync(process.execPath, [cliPath, "context", "--sync", "--json"], {
      cwd: dir,
      encoding: "utf8",
    });
    const okJson = JSON.parse(okOut) as ProjectContextSnapshot;
    expect(okJson.contextHash).toMatch(/^[0-9a-f]{8}$/);
    expect(okJson.contextPackSynced).toBe(true);
    expect(existsSync(path.join(dir, ".planlens", "context-pack.md"))).toBe(true);

    // Trigger high-severity drift by marking core-api for rework in review.json
    writeFileSync(
      path.join(dir, ".planlens", "review.json"),
      JSON.stringify({
        blueprintVersion: "1",
        reviewedAt: new Date().toISOString(),
        overallStatus: "changes_requested",
        decisions: [],
        nodeSignoffs: [
          {
            nodeId: "core-api",
            action: "rework",
            note: "Fix auth header check",
            updatedAt: new Date().toISOString(),
          },
        ],
      }),
    );

    let driftedExit = 0;
    let driftedStdout = "";
    try {
      execFileSync(process.execPath, [cliPath, "context", "--json"], {
        cwd: dir,
        encoding: "utf8",
      });
    } catch (err: unknown) {
      const e = err as { status?: number; stdout?: string };
      driftedExit = e.status ?? 0;
      driftedStdout = e.stdout ?? "";
    }
    expect(driftedExit).toBe(2);
    const driftedJson = JSON.parse(driftedStdout) as ProjectContextSnapshot;
    expect(driftedJson.health.status).toBe("drifted");
    expect(driftedJson.health.issues.some((i) => i.category === "rework_active")).toBe(true);
  });

  it("supports path-scoped invariants, warm iteration folding, ADR settlement, Tier 1 45% cap, tier1_bloat audit, and cold archive writing", async () => {
    const base = makeSyntheticSnapshot(4);
    base.blueprint.iterations = [
      {
        id: "iter-1",
        label: "第 1 轮交付 · 底座",
        commitSha: "abcdef1234567",
        deliveredAt: "2026-12-20T12:00:00.000Z",
        nodeIds: ["n-1", "n-2"],
        summary: "Milestone 1、Milestone 2",
      },
    ];
    base.nodes[0]!.iterationId = "iter-1";
    base.nodes[1]!.iterationId = "iter-1";
    base.nodes[2]!.expectedFiles = ["ui/src/App.tsx"];
    base.nodes[3]!.expectedFiles = ["src/server/api.ts"];
    base.edges = [];

    const config: ProjectContextConfig = {
      ...defaultProjectContextConfig(),
      tokenBudget: 800,
      invariants: [
        {
          id: "inv-ui",
          title: "UI Design Tokens",
          rule: "Always use semantic CSS variables in React UI.",
          category: "ui",
          paths: ["ui/src/**"],
          enabled: true,
          createdAt: "2026-12-20T00:00:00.000Z",
        },
        ...Array.from({ length: 9 }, (_, i) => ({
          id: `inv-global-${i + 1}`,
          title: `Global Rule ${i + 1}`,
          rule: `Ensure consistent contract validation, strict boundary safety, and deterministic schema serialization for check number ${i + 1} across every module.`,
          category: "architecture" as const,
          enabled: true,
          createdAt: "2026-12-20T00:00:00.000Z",
        })),
      ],
    };

    // Targeting UI node includes scoped UI rule; targeting server node skips it
    const uiCtx = buildProjectContextSnapshot({
      snapshot: base,
      config,
      targetNodeId: "n-3",
      locale: "zh",
    });
    expect(uiCtx.compiledPacket.markdown).toContain("UI Design Tokens");
    expect(uiCtx.compiledPacket.skippedScopedInvariantsCount).toBeUndefined();
    expect(uiCtx.compiledPacket.foldedIterationCount).toBe(1);
    expect(uiCtx.compiledPacket.markdown).toContain(".planlens/iterations/iter-1.md");
    expect(uiCtx.compiledPacket.settledDecisionCount).toBe(1);
    expect(uiCtx.compiledPacket.tier1TrimmedCount).toBeGreaterThan(0);
    expect(uiCtx.health.issues.some((i) => i.category === "tier1_bloat")).toBe(true);

    const serverCtx = buildProjectContextSnapshot({
      snapshot: base,
      config,
      targetNodeId: "n-4",
      locale: "zh",
    });
    expect(serverCtx.compiledPacket.markdown).not.toContain("UI Design Tokens");
    expect(serverCtx.compiledPacket.skippedScopedInvariantsCount).toBe(1);

    // Cold archive written automatically on POST /api/iterations/archive
    const repoDir = makeTempDir("planlens-v108-archive-");
    initRepo(repoDir);
    writeFileSync(path.join(repoDir, "src", "core.ts"), "export const v = 2;\n");
    const server = await startServer({ cwd: repoDir, port: 0, disableAutoVerify: true });
    try {
      await fetch(`${server.url}/api/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: "core-api" }),
      });
      await fetch(`${server.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [
            {
              assumptionId: "a-bind-host",
              action: "approve",
              selectedOption: "127.0.0.1 only",
            },
          ],
          nodeSignoffs: [
            {
              nodeId: "core-api",
              action: "accepted",
              updatedAt: new Date(Date.now() + 2000).toISOString(),
            },
          ],
          submitToTerminal: false,
        }),
      });
      const archiveRes = await fetch(`${server.url}/api/iterations/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "第 1 轮交付 · 核心服务" }),
      });
      expect(archiveRes.status).toBe(200);
      const archivePath = path.join(repoDir, ".planlens", "iterations", "iter-1.md");
      expect(existsSync(archivePath)).toBe(true);
      const archiveText = readFileSync(archivePath, "utf8");
      expect(archiveText).toContain("第 1 轮交付 · 核心服务");
      expect(archiveText).toContain("Core API");
      expect(archiveText).toContain("127.0.0.1 only");
    } finally {
      await server.close();
    }
  });
});
