import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../src/server/httpServer.js";

const tempDirs: string[] = [];
const originalRegistry = process.env.PLANLENS_REGISTRY_PATH;
const originalRunners = process.env.PLANLENS_RUNNERS_PATH;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initRepo(dir: string): { baseSha: string } {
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
        title: "Lifecycle Demo",
        goal: "Test full development lifecycle",
        baseRef: baseSha,
        source: "blueprint-json",
        nodes: [
          {
            id: "n1",
            title: "Core Logic",
            summary: "Implement core logic",
            expectedFiles: ["src/core.ts"],
            verifyCmd: "node -e 'process.exit(0)'",
            behaviorDeltas: ["Exports version constant"],
          },
        ],
        edges: [],
      },
      null,
      2,
    ),
  );
  return { baseSha };
}

afterEach(() => {
  if (originalRegistry === undefined) {
    delete process.env.PLANLENS_REGISTRY_PATH;
  } else {
    process.env.PLANLENS_REGISTRY_PATH = originalRegistry;
  }
  if (originalRunners === undefined) {
    delete process.env.PLANLENS_RUNNERS_PATH;
  } else {
    process.env.PLANLENS_RUNNERS_PATH = originalRunners;
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("planlens v1.0 full development lifecycle", () => {
  it("runs requirement -> active execution -> node dispatch -> review dispatch -> batch verify -> local commit", async () => {
    const regDir = makeTempDir("planlens-v10-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    // Goes on until somebody has seen it at work, however long the computer takes, then succeeds.
    const mockRunner = path.join(regDir, "mock-runner.mjs");
    const seen = path.join(regDir, "seen");
    writeFileSync(
      mockRunner,
      `#!/usr/bin/env node
import { existsSync } from "node:fs";
const timer = setInterval(() => {
  if (!existsSync(${JSON.stringify(seen)})) return;
  clearInterval(timer);
  console.log("RUNNER_DONE:" + (process.argv[3] || "").slice(0, 32));
}, 50);
`,
    );
    chmodSync(mockRunner, 0o755);

    const runnersPath = path.join(regDir, "runners.json");
    writeFileSync(
      runnersPath,
      JSON.stringify([
        {
          id: "mock-ai",
          label: "Mock Lifecycle AI",
          bin: mockRunner,
          argsTemplate: ["--prompt", "{{prompt}}"],
          description: "Safe mock AI runner",
        },
      ]),
    );
    process.env.PLANLENS_RUNNERS_PATH = runnersPath;

    const dir = makeTempDir("planlens-v10-repo-");
    const peerDir = makeTempDir("planlens-v10-peer-");
    initRepo(dir);
    initRepo(peerDir);

    const server = await startServer({ cwd: dir, port: 0 });
    const peerServer = await startServer({ cwd: peerDir, port: 0 });

    try {
      // 1. POST /api/requests with active runner promotes new DAG node to `in_progress` immediately
      const reqRes = await fetch(`${server.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "UI Polish",
          expectedOutcome: "Cleaner cards and spacing",
          dependsOnNodeIds: ["n1"],
          runnerId: "mock-ai",
        }),
      });
      expect(reqRes.status).toBe(201);
      const reqBody = (await reqRes.json()) as {
        request: { id: string; status: string };
      };
      expect(reqBody.request.status).toBe("running");

      const stateAfterReq = (await (await fetch(`${server.url}/api/state`)).json()) as {
        nodes: Array<{
          id: string;
          humanState: string;
          activeExecution?: { requestId: string; runnerId: string; status: string };
          timeline?: Array<{ kind: string; summary: string }>;
        }>;
      };
      const newNode = stateAfterReq.nodes.find((n) => n.id === reqBody.request.id);
      expect(newNode).toBeDefined();
      expect(newNode?.humanState).toBe("in_progress");
      expect(newNode?.activeExecution?.runnerId).toBe("mock-ai");
      expect(newNode?.timeline?.some((ev) => ev.kind === "dispatch")).toBe(true);
      writeFileSync(seen, "");

      // 2. POST /api/nodes/dispatch works directly and via fleet proxy
      const dispatchRes = await fetch(`${server.url}/api/nodes/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeId: "n1",
          runnerId: "inbox-only",
          extraInstruction: "Add strict edge validation",
        }),
      });
      expect(dispatchRes.status).toBe(201);
      const dispatchBody = (await dispatchRes.json()) as {
        request: { targetNodeId: string; promptFile: string };
      };
      expect(dispatchBody.request.targetNodeId).toBe("n1");
      const nodePrompt = readFileSync(path.join(dir, dispatchBody.request.promptFile), "utf8");
      expect(nodePrompt).toContain("Add strict edge validation");
      expect(nodePrompt).toContain('id: "n1"');

      const fleetRes = (await (await fetch(`${server.url}/api/fleet`)).json()) as {
        fleet: Array<{ workspaceId: string; port: number }>;
      };
      const peerEntry = fleetRes.fleet.find((f) => f.port === peerServer.port)!;
      expect(peerEntry).toBeDefined();
      const proxiedDispatch = await fetch(
        `${server.url}/api/fleet/proxy/${peerEntry.workspaceId}/api/nodes/dispatch`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nodeId: "n1", runnerId: "inbox-only" }),
        },
      );
      expect(proxiedDispatch.status).toBe(201);

      // 3. Edit src/core.ts to mark implementation, then review with dispatchRunnerId
      writeFileSync(path.join(dir, "src", "core.ts"), "export const v = 2;\n");
      const reviewRes = await fetch(`${server.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [],
          nodeSignoffs: [
            {
              nodeId: "n1",
              action: "rework",
              note: "Ensure v2 export is tested",
            },
          ],
          submitToTerminal: true,
          locale: "zh",
          dispatchRunnerId: "inbox-only",
        }),
      });
      expect(reviewRes.status).toBe(200);
      const reviewBody = (await reviewRes.json()) as {
        delivery?: {
          dispatch?: { status: string; requestId?: string };
        };
      };
      expect(reviewBody.delivery?.dispatch?.status).toBe("inbox");
      expect(reviewBody.delivery?.dispatch?.requestId).toBeTruthy();

      // 4. Batch verify all nodes with verifyCmd
      const verifyAllRes = await fetch(`${server.url}/api/verify/all`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(verifyAllRes.status).toBe(200);
      expect(await verifyAllRes.json()).toEqual({ ranCount: 1, failedCount: 0 });
      expect(existsSync(path.join(dir, ".planlens", "evidence.json"))).toBe(true);

      // 5. GET /api/delivery/status sees uncommitted src/core.ts (excluding .planlens/) and blockers
      const delStatusRes = await fetch(`${server.url}/api/delivery/status?lang=zh`);
      expect(delStatusRes.status).toBe(200);
      const delStatus = (await delStatusRes.json()) as {
        readyToDeliver: boolean;
        blockers: string[];
        uncommittedFiles: Array<{ path: string }>;
        suggestedCommitMessage: string;
        deliverySummaryMarkdown: string;
      };
      expect(delStatus.readyToDeliver).toBe(false);
      expect(delStatus.blockers.length).toBeGreaterThan(0);
      expect(delStatus.uncommittedFiles.map((f) => f.path)).toEqual(["src/core.ts"]);
      expect(delStatus.suggestedCommitMessage).toContain("feat(");
      expect(delStatus.deliverySummaryMarkdown).toContain("Lifecycle Demo");

      // 6. POST /api/delivery/commit creates a local commit excluding .planlens/
      const commitRes = await fetch(`${server.url}/api/delivery/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "feat: bump core to v2" }),
      });
      expect(commitRes.status).toBe(200);
      const commitBody = (await commitRes.json()) as {
        commitSha: string;
        delivery: { uncommittedFiles: Array<{ path: string }>; aheadCommitCount: number };
      };
      expect(commitBody.commitSha).toMatch(/^[0-9a-f]{40}$/);
      expect(commitBody.delivery.uncommittedFiles).toEqual([]);
      expect(commitBody.delivery.aheadCommitCount).toBe(1);

      const committedFiles = execFileSync(
        "git",
        ["show", "--name-only", "--pretty=format:", commitBody.commitSha],
        { cwd: dir, encoding: "utf8" },
      )
        .split(/\r?\n/)
        .filter(Boolean);
      expect(committedFiles).toEqual(["src/core.ts"]);
    } finally {
      writeFileSync(seen, "");
      await server.close();
      await peerServer.close();
    }
  });

  it("rejects delivery commit, node dispatch, and batch verify in readonly mode", async () => {
    const dir = makeTempDir("planlens-v10-ro-");
    initRepo(dir);
    const server = await startServer({ cwd: dir, port: 0, readonly: true });
    try {
      const r1 = await fetch(`${server.url}/api/nodes/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: "n1", runnerId: "inbox-only" }),
      });
      expect(r1.status).toBe(403);

      const r2 = await fetch(`${server.url}/api/verify/all`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(r2.status).toBe(403);

      const r3 = await fetch(`${server.url}/api/delivery/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "nope" }),
      });
      expect(r3.status).toBe(403);
    } finally {
      await server.close();
    }
  });

  it("seals accepted nodes on delivery commit & archive and auto-reverifies edited accepted nodes", async () => {
    const dir = makeTempDir("planlens-v107-iter-");
    initRepo(dir);
    writeFileSync(path.join(dir, "src", "core.ts"), "export const v = 2;\n");

    const server = await startServer({
      cwd: dir,
      port: 0,
      autoVerifyQuietMs: 200,
      isBusy: () => false,
    });
    try {
      // 1. Accept n1 after passing verify
      const verifyRes = await fetch(`${server.url}/api/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: "n1" }),
      });
      expect(verifyRes.status).toBe(200);

      const acceptRes = await fetch(`${server.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [],
          nodeSignoffs: [{ nodeId: "n1", action: "accepted", updatedAt: new Date().toISOString() }],
          submitToTerminal: false,
        }),
      });
      expect(acceptRes.status).toBe(200);

      // 2. Delivery commit seals n1 into iter-1 and advances baseRef to commitSha
      const commitRes = await fetch(`${server.url}/api/delivery/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "feat: deliver core iteration 1" }),
      });
      expect(commitRes.status).toBe(200);
      const commitBody = (await commitRes.json()) as {
        commitSha: string;
        sealedIteration: { id: string; nodeIds: string[]; commitSha?: string } | null;
        snapshot: {
          blueprint: { baseRef?: string; iterations?: Array<{ id: string }> };
          nodes: Array<{ id: string; iterationId?: string; humanState: string }>;
        };
      };
      expect(commitBody.sealedIteration).toBeTruthy();
      expect(commitBody.sealedIteration?.id).toBe("iter-1");
      expect(commitBody.sealedIteration?.nodeIds).toEqual(["n1"]);
      expect(commitBody.sealedIteration?.commitSha).toBe(commitBody.commitSha);
      expect(commitBody.snapshot.blueprint.baseRef).toBe(commitBody.commitSha);
      expect(commitBody.snapshot.nodes.find((n) => n.id === "n1")?.humanState).toBe(
        "human_accepted",
      );

      // 3. Edit src/core.ts -> n1 stays accepted, and the background check verifies the new code with zero manual clicks
      await new Promise((resolve) => setTimeout(resolve, 60));
      writeFileSync(path.join(dir, "src", "core.ts"), "export const v = 3;\n");

      let reverified = false;
      // The check waits until the code has been still for a while.
      for (let i = 0; i < 80; i++) {
        const stRes = await fetch(`${server.url}/api/state`);
        const st = (await stRes.json()) as {
          nodes: Array<{
            id: string;
            humanState: string;
            status: string;
          }>;
        };
        const n1 = st.nodes.find((n) => n.id === "n1")!;
        expect(n1.humanState).toBe("human_accepted");
        if (n1.status === "verified") {
          reverified = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      expect(reverified).toBe(true);

      // 4. Add a second accepted node via blueprint & seal via POST /api/iterations/archive
      const bpPath = path.join(dir, ".planlens", "blueprint.json");
      const bp = JSON.parse(readFileSync(bpPath, "utf8")) as {
        nodes: Array<Record<string, unknown>>;
        edges: Array<Record<string, unknown>>;
      };
      bp.nodes.push({
        id: "n2",
        title: "Second",
        summary: "Second milestone",
        expectedFiles: ["src/second.ts"],
      });
      bp.edges.push({ from: "n1", to: "n2", label: "extends" });
      writeFileSync(bpPath, JSON.stringify(bp, null, 2));
      writeFileSync(path.join(dir, "src", "second.ts"), "export const s = 2;\n");

      const accept2Res = await fetch(`${server.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [],
          nodeSignoffs: [
            {
              nodeId: "n1",
              action: "accepted",
              updatedAt: new Date(Date.now() + 2000).toISOString(),
            },
            {
              nodeId: "n2",
              action: "accepted",
              updatedAt: new Date(Date.now() + 2000).toISOString(),
            },
          ],
          submitToTerminal: false,
        }),
      });
      expect(accept2Res.status).toBe(200);

      const archiveRes = await fetch(`${server.url}/api/iterations/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "第 2 轮交付" }),
      });
      expect(archiveRes.status).toBe(200);
      const archiveBody = (await archiveRes.json()) as {
        iteration: { id: string; label: string; nodeIds: string[] };
      };
      expect(archiveBody.iteration.id).toBe("iter-2");
      expect(archiveBody.iteration.label).toBe("第 2 轮交付");
      expect(archiveBody.iteration.nodeIds).toEqual(["n2"]);
    } finally {
      await server.close();
    }
  });
});
