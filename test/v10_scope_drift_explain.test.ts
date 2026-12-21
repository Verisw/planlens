import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../src/server/httpServer.js";

const tempDirs: string[] = [];
const originalRegistry = process.env.PLANLENS_REGISTRY_PATH;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGit(dir: string): string {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@planlens.local"], {
    cwd: dir,
  });
  execFileSync("git", ["config", "user.name", "PlanLens Test"], { cwd: dir });
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "src", "index.ts"), "export const v = 1;\n");
  writeFileSync(path.join(dir, "src", "AGENTS.md"), "# Rules\n- Old rule\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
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

describe("planlens v1.0.1 explainable scope drift", () => {
  it("explains committed co-changed drift with commit rationale and suggests owning node", async () => {
    const dir = makeTempDir("planlens-drift-commit-");
    const baseSha = initGit(dir);

    mkdirSync(path.join(dir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(dir, ".planlens", "blueprint.json"),
      JSON.stringify({
        version: "1",
        title: "Commit Drift Repo",
        baseRef: baseSha,
        source: "blueprint-json",
        nodes: [
          {
            id: "core-node",
            title: "Core Logic",
            summary: "Main engine",
            expectedFiles: ["src/index.ts"],
          },
        ],
        edges: [],
      }),
    );

    // Modify both planned src/index.ts and unplanned src/AGENTS.md in one commit
    writeFileSync(path.join(dir, "src", "index.ts"), "export const v = 2;\n");
    writeFileSync(
      path.join(dir, "src", "AGENTS.md"),
      "# Rules\n- Sync AGENTS.md with new Risk.PIVOT rule\n",
    );
    execFileSync("git", ["add", "src/index.ts", "src/AGENTS.md"], { cwd: dir });
    execFileSync(
      "git",
      [
        "commit",
        "-m",
        "feat(core): add Risk.PIVOT enum",
        "-m",
        "- Sync AGENTS.md for the newly added Risk.PIVOT policy.",
      ],
      { cwd: dir },
    );

    const server = await startServer({ cwd: dir, port: 0 });
    try {
      const res = await fetch(
        `${server.url}/api/scope/explain?file=${encodeURIComponent("src/AGENTS.md")}&lang=zh`,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        causedBySummary: string;
        reasonSummary: string;
        commits: Array<{
          subject: string;
          matchedReasonLine?: string;
          coChangedNodeIds: string[];
        }>;
        suggestedNodeId?: string;
        diff: string;
      };
      expect(body.commits.length).toBe(1);
      expect(body.commits[0]?.subject).toContain("Risk.PIVOT");
      expect(body.commits[0]?.matchedReasonLine).toContain("AGENTS.md");
      expect(body.commits[0]?.coChangedNodeIds).toContain("core-node");
      expect(body.causedBySummary).toContain("Risk.PIVOT");
      expect(body.reasonSummary).toContain("AGENTS.md");
      expect(body.suggestedNodeId).toBe("core-node");
      expect(body.diff).toContain("Risk.PIVOT");
    } finally {
      await server.close();
    }
  });

  it("explains uncommitted reverse-referenced module drift, works via fleet proxy, and resolves on accept", async () => {
    const regDir = makeTempDir("planlens-drift-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    const hostDir = makeTempDir("planlens-drift-host-");
    const workerDir = makeTempDir("planlens-drift-worker-");
    const hostBase = initGit(hostDir);
    const workerBase = initGit(workerDir);

    mkdirSync(path.join(hostDir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(hostDir, ".planlens", "blueprint.json"),
      JSON.stringify({
        version: "1",
        title: "Host",
        baseRef: hostBase,
        nodes: [{ id: "h1", title: "Host Node", summary: "Host", expectedFiles: ["src/index.ts"] }],
        edges: [],
      }),
    );

    mkdirSync(path.join(workerDir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(workerDir, ".planlens", "blueprint.json"),
      JSON.stringify({
        version: "1",
        title: "Worker",
        baseRef: workerBase,
        nodes: [
          {
            id: "billing-node",
            title: "Billing Engine",
            summary: "Totals and invoices",
            expectedFiles: ["src/index.ts"],
          },
        ],
        edges: [],
      }),
    );

    // Uncommitted new unplanned helper directly imported by billing-node's src/index.ts
    writeFileSync(
      path.join(workerDir, "src", "helper.ts"),
      "export function computeTotal(a: number, b: number) { return a + b; }\n",
    );
    writeFileSync(
      path.join(workerDir, "src", "index.ts"),
      'import { computeTotal } from "./helper.js";\nexport const v = computeTotal(1, 2);\n',
    );

    const hostServer = await startServer({ cwd: hostDir, port: 0 });
    const workerServer = await startServer({ cwd: workerDir, port: 0 });
    try {
      const fleetRes = (await (await fetch(`${hostServer.url}/api/fleet`)).json()) as {
        fleet: Array<{ workspaceId: string; port: number }>;
      };
      const workerEntry = fleetRes.fleet.find((f) => f.port === workerServer.port)!;
      expect(workerEntry).toBeDefined();

      const res = await fetch(
        `${hostServer.url}/api/fleet/proxy/${workerEntry.workspaceId}/api/scope/explain?file=${encodeURIComponent("src/helper.ts")}&lang=zh`,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        causedBySummary: string;
        reasonSummary: string;
        changeHighlights: string[];
        referencedBy: Array<{ fromFile: string; nodeId?: string }>;
        suggestedNodeId?: string;
      };
      expect(
        body.referencedBy.some((r) => r.fromFile === "src/index.ts" && r.nodeId === "billing-node"),
      ).toBe(true);
      expect(body.changeHighlights.some((h) => h.includes("computeTotal"))).toBe(true);
      expect(body.causedBySummary).toContain("src/index.ts");
      expect(body.reasonSummary).toContain("computeTotal");
      expect(body.suggestedNodeId).toBe("billing-node");

      // Accepting into suggested node resolves scope drift cleanly
      const acceptRes = await fetch(`${workerServer.url}/api/scope/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: "src/helper.ts", nodeId: body.suggestedNodeId }),
      });
      expect(acceptRes.status).toBe(200);
      const acceptState = (await acceptRes.json()) as {
        summary: { scopeDriftCount: number };
      };
      expect(acceptState.summary.scopeDriftCount).toBe(0);
    } finally {
      await hostServer.close();
      await workerServer.close();
    }
  });
});
