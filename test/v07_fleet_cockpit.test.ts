import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "./support/compiledServer.js";

const tempDirs: string[] = [];
const originalRegistry = process.env.PLANLENS_REGISTRY_PATH;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initRepo(dir: string, title: string, nodeId: string, nodeTitle: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@planlens.local"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "PlanLens Test"], { cwd: dir });
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "src", "index.ts"), "export const ok = true;\n");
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
        title,
        baseRef: baseSha,
        nodes: [
          {
            id: nodeId,
            title: nodeTitle,
            summary: `Summary for ${nodeTitle}`,
            expectedFiles: ["src/index.ts"],
            assumptions: [
              {
                id: `a-${nodeId}`,
                statement: `Decide for ${nodeTitle}?`,
                risk: "high",
                options: ["Opt A", "Opt B"],
                recommended: "Opt A",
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
}

afterEach(() => {
  if (originalRegistry === undefined) {
    delete process.env.PLANLENS_REGISTRY_PATH;
  } else {
    process.env.PLANLENS_REGISTRY_PATH = originalRegistry;
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("planlens v0.7 route-c fleet cockpit & single-tab proxy", () => {
  it("enriches GET /api/fleet with attentionItems and proxies state/review across workspaces safely", async () => {
    const regDir = makeTempDir("planlens-v07-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    const dirA = makeTempDir("planlens-v07-a-");
    const dirB = makeTempDir("planlens-v07-b-");
    initRepo(dirA, "Alpha Service", "n-alpha", "Alpha Node");
    initRepo(dirB, "Beta Service", "n-beta", "Beta Node");

    const serverA = await startServer({ cwd: dirA, port: 0 });
    const serverB = await startServer({ cwd: dirB, port: 0 });

    try {
      const fleetRes = await fetch(`${serverA.url}/api/fleet`);
      expect(fleetRes.status).toBe(200);
      const fleetBody = (await fleetRes.json()) as {
        fleet: Array<{
          workspaceId: string;
          blueprintTitle: string;
          totalNodes: number;
          acceptedCount: number;
          attentionItems: Array<{ nodeId: string; title: string }>;
        }>;
      };
      expect(fleetBody.fleet).toHaveLength(2);
      const betaEntry = fleetBody.fleet.find((f) => f.blueprintTitle === "Beta Service");
      expect(betaEntry).toBeDefined();
      expect(betaEntry!.totalNodes).toBe(1);
      expect(betaEntry!.doneCount).toBe(0);
      expect(betaEntry!.attentionItems.map((i) => i.nodeId)).toEqual(["n-beta"]);

      // Proxy GET /api/state to Beta through Alpha
      const proxiedStateRes = await fetch(
        `${serverA.url}/api/fleet/proxy/${encodeURIComponent(betaEntry!.workspaceId)}/api/state`,
      );
      expect(proxiedStateRes.status).toBe(200);
      const proxiedState = (await proxiedStateRes.json()) as {
        blueprint: { title: string };
      };
      expect(proxiedState.blueprint.title).toBe("Beta Service");

      // Proxy POST /api/review to Beta through Alpha
      const proxiedReviewRes = await fetch(
        `${serverA.url}/api/fleet/proxy/${encodeURIComponent(betaEntry!.workspaceId)}/api/review`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            decisions: [{ assumptionId: "a-n-beta", action: "approve", note: "via proxy" }],
            nodeSignoffs: [],
            generalNotes: "reviewed from fleet cockpit",
            submitToTerminal: false,
          }),
        },
      );
      expect(proxiedReviewRes.status).toBe(200);

      // Verify Beta persisted the review directly
      const directBetaRes = await fetch(`${serverB.url}/api/state`);
      const directBetaState = (await directBetaRes.json()) as {
        review?: { generalNotes?: string };
      };
      expect(directBetaState.review?.generalNotes).toBe("reviewed from fleet cockpit");

      // Reject unknown workspace ID and disallowed proxy path with 404
      const unknownWsRes = await fetch(`${serverA.url}/api/fleet/proxy/nonexistent/api/state`);
      expect(unknownWsRes.status).toBe(404);

      const disallowedRes = await fetch(
        `${serverA.url}/api/fleet/proxy/${encodeURIComponent(betaEntry!.workspaceId)}/api/activity`,
      );
      expect(disallowedRes.status).toBe(404);
    } finally {
      await serverB.close();
      await serverA.close();
    }
  });

  it("lets a read-only overview look at other projects, not change them", async () => {
    const regDir = makeTempDir("planlens-v07-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");
    const dirA = makeTempDir("planlens-v07-a-");
    const dirB = makeTempDir("planlens-v07-b-");
    initRepo(dirA, "Alpha Service", "n-alpha", "Alpha Node");
    initRepo(dirB, "Beta Service", "n-beta", "Beta Node");
    const overview = await startServer({ cwd: dirA, port: 0, readonly: true });
    const writable = await startServer({ cwd: dirB, port: 0 });

    try {
      const { fleet } = (await (await fetch(`${overview.url}/api/fleet`)).json()) as {
        fleet: Array<{ workspaceId: string; blueprintTitle: string }>;
      };
      const { workspaceId } = fleet.find((item) => item.blueprintTitle === "Beta Service")!;
      const send = (route: string, body?: object) =>
        fetch(`${overview.url}/api/fleet/proxy/${encodeURIComponent(workspaceId)}${route}`, {
          ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
          headers: { "Content-Type": "application/json" },
        });

      expect((await send("/api/rules", { action: "set", text: "Use SQLite" })).status).toBe(403);
      expect((await send("/api/review", { decisions: [], generalNotes: "hi" })).status).toBe(403);
      const table = await send("/api/rules");
      expect(table.status).toBe(200);
      expect(((await table.json()) as { rules: unknown[] }).rules).toEqual([]);
      expect(existsSync(path.join(dirB, ".planlens", "review.json"))).toBe(false);
    } finally {
      await writable.close();
      await overview.close();
    }
  });

  it("supports POST /api/projects/detach without deleting project files or killing the test process", async () => {
    const regDir = makeTempDir("planlens-v07-detach-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    const dirA = makeTempDir("planlens-v07-detach-a-");
    const dirB = makeTempDir("planlens-v07-detach-b-");
    initRepo(dirA, "Alpha Detach", "n-alpha", "Alpha Node");
    initRepo(dirB, "Beta Detach", "n-beta", "Beta Node");

    let selfDetached = false;
    const serverA = await startServer({
      cwd: dirA,
      port: 0,
      onSelfDetach: () => {
        selfDetached = true;
      },
    });
    const serverB = await startServer({ cwd: dirB, port: 0 });
    const demoServer = await startServer({ cwd: dirA, port: 0, demo: true });

    try {
      const fleetRes = await fetch(`${serverA.url}/api/fleet`);
      const fleetBody = (await fleetRes.json()) as {
        fleet: Array<{ workspaceId: string; blueprintTitle: string; port: number }>;
      };
      const alpha = fleetBody.fleet.find((f) => f.blueprintTitle === "Alpha Detach");
      const beta = fleetBody.fleet.find((f) => f.blueprintTitle === "Beta Detach");
      expect(alpha).toBeDefined();
      expect(beta).toBeDefined();

      // Demo mode rejects detach with 403
      const demoRes = await fetch(`${demoServer.url}/api/projects/detach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: alpha!.workspaceId }),
      });
      expect(demoRes.status).toBe(403);

      // Unknown workspace returns 404
      const missingRes = await fetch(`${serverA.url}/api/projects/detach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: "does-not-exist" }),
      });
      expect(missingRes.status).toBe(404);

      // Self detach invokes onSelfDetach, returns peer redirectUrl, unregisters, keeps files
      const detachRes = await fetch(`${serverA.url}/api/projects/detach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: alpha!.workspaceId }),
      });
      expect(detachRes.status).toBe(200);
      const detachBody = (await detachRes.json()) as {
        detached: boolean;
        workspaceId: string;
        selfShutdown: boolean;
        redirectUrl: string | null;
      };
      expect(detachBody.detached).toBe(true);
      expect(detachBody.workspaceId).toBe(alpha!.workspaceId);
      expect(detachBody.selfShutdown).toBe(true);
      expect(detachBody.redirectUrl).toBe(`http://127.0.0.1:${beta!.port}/`);

      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(selfDetached).toBe(true);
      expect(existsSync(path.join(dirA, "src", "index.ts"))).toBe(true);
      expect(existsSync(path.join(dirA, ".planlens", "blueprint.json"))).toBe(true);

      const afterFleetRes = await fetch(`${serverB.url}/api/fleet`);
      const afterFleet = (await afterFleetRes.json()) as {
        fleet: Array<{ workspaceId: string }>;
      };
      expect(afterFleet.fleet.map((f) => f.workspaceId)).toEqual([beta!.workspaceId]);

      // /api/projects/browse is blocked with 403 in demo mode (never pops GUI during tests)
      const demoBrowseRes = await fetch(`${demoServer.url}/api/projects/browse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(demoBrowseRes.status).toBe(403);

      // /api/projects/attach rejects missing directories cleanly
      const missingAttachRes = await fetch(`${serverB.url}/api/projects/attach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: path.join(regDir, "nonexistent-folder-xyz") }),
      });
      expect(missingAttachRes.status).toBe(400);

      // /api/projects/attach attaches a standalone non-Orca folder and returns basename label
      const standaloneDir = makeTempDir("planlens-standalone-");
      initRepo(standaloneDir, "Standalone");
      const attachRes = await fetch(`${serverB.url}/api/projects/attach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: standaloneDir }),
      });
      expect(attachRes.status).toBe(201);
      const attachBody = (await attachRes.json()) as {
        workspaceId: string;
        port: number;
        pid?: number;
        label?: string;
      };
      expect(attachBody.port).toBeGreaterThan(0);
      expect(attachBody.label).toBe(path.basename(standaloneDir));
      if (attachBody.pid) {
        try {
          process.kill(attachBody.pid, "SIGTERM");
        } catch {
          // ignore if already exited
        }
      }
    } finally {
      await demoServer.close();
      await serverB.close();
      await serverA.close();
    }
  });
});
