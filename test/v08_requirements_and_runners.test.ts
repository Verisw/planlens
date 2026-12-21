import { execFileSync, spawn } from "node:child_process";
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

function initRepo(dir: string, title: string, nodeId: string): void {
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
            title: `Node ${nodeId}`,
            summary: "Initial node",
            expectedFiles: ["src/index.ts"],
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
  if (originalRunners === undefined) {
    delete process.env.PLANLENS_RUNNERS_PATH;
  } else {
    process.env.PLANLENS_RUNNERS_PATH = originalRunners;
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("planlens v0.8 requirement inbox & pluggable multi-AI runners", () => {
  it("lists custom runners, stores inbox-only requests, rejects unavailable runners, and executes custom CLI safely", async () => {
    const regDir = makeTempDir("planlens-v08-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    // Create a harmless executable mock runner script (shell: false safe)
    const mockBin = path.join(regDir, "mock-ai-runner.mjs");
    writeFileSync(
      mockBin,
      `#!/usr/bin/env node\nconsole.log("MOCK_OK:" + (process.argv[3] || "").slice(0, 40));\n`,
    );
    chmodSync(mockBin, 0o755);

    const runnersPath = path.join(regDir, "runners.json");
    writeFileSync(
      runnersPath,
      JSON.stringify([
        {
          id: "mock-ai",
          label: "Mock AI Runner",
          bin: mockBin,
          argsTemplate: ["--task", "{{prompt}}"],
          description: "Safe test runner",
        },
        {
          id: "missing-ai",
          label: "Missing AI",
          bin: "definitely-not-installed-planlens-xyz",
          argsTemplate: ["-p", "{{prompt}}"],
        },
      ]),
    );
    process.env.PLANLENS_RUNNERS_PATH = runnersPath;

    const dir = makeTempDir("planlens-v08-repo-");
    initRepo(dir, "Req Repo", "n1");
    const server = await startServer({ cwd: dir, port: 0 });

    try {
      const runnersRes = await fetch(`${server.url}/api/runners`);
      expect(runnersRes.status).toBe(200);
      const runnersBody = (await runnersRes.json()) as {
        runners: Array<{ id: string; available: boolean }>;
        terminalWaiterCount: number;
      };
      expect(runnersBody.terminalWaiterCount).toBe(0);
      expect(runnersBody.runners.find((r) => r.id === "attached-terminal")?.available).toBe(false);
      expect(runnersBody.runners.find((r) => r.id === "mock-ai")?.available).toBe(true);
      expect(runnersBody.runners.find((r) => r.id === "missing-ai")?.available).toBe(false);
      expect(runnersBody.runners.find((r) => r.id === "inbox-only")?.available).toBe(true);

      // Reject unavailable & unknown runner
      const badRes = await fetch(`${server.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Bad",
          expectedOutcome: "Fail",
          runnerId: "missing-ai",
        }),
      });
      expect(badRes.status).toBe(400);

      // inbox-only writes requests.json + markdown prompt
      const inboxRes = await fetch(`${server.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Add custom alias",
          expectedOutcome: "Duplicate returns 409",
          dependsOnNodeIds: ["n1"],
          runnerId: "inbox-only",
        }),
      });
      expect(inboxRes.status).toBe(201);
      const inboxBody = (await inboxRes.json()) as {
        request: { id: string; status: string; promptFile: string };
      };
      expect(inboxBody.request.status).toBe("queued");
      expect(existsSync(path.join(dir, inboxBody.request.promptFile))).toBe(true);
      expect(readFileSync(path.join(dir, ".planlens", "requests.json"), "utf8")).toContain(
        "Add custom alias",
      );

      // New requirement immediately materializes on the DAG (.planlens/blueprint.json + /api/state)
      const stateAfterDepReq = (await (await fetch(`${server.url}/api/state`)).json()) as {
        nodes: Array<{ id: string; title: string; origin?: { kind: string } }>;
        edges: Array<{ from: string; to: string; label?: string }>;
      };
      expect(
        stateAfterDepReq.nodes.some(
          (n) =>
            n.id === inboxBody.request.id &&
            n.title === "Add custom alias" &&
            n.origin?.kind === "requirement",
        ),
      ).toBe(true);
      expect(
        stateAfterDepReq.edges.some((e) => e.from === "n1" && e.to === inboxBody.request.id),
      ).toBe(true);
      const savedBp = JSON.parse(
        readFileSync(path.join(dir, ".planlens", "blueprint.json"), "utf8"),
      ) as { nodes: Array<{ id: string }> };
      expect(savedBp.nodes.some((n) => n.id === inboxBody.request.id)).toBe(true);
      const generatedPrompt = readFileSync(path.join(dir, inboxBody.request.promptFile), "utf8");
      expect(generatedPrompt).toContain(`id: "${inboxBody.request.id}"`);
      expect(generatedPrompt).toContain("不要重复新增第二个节点");

      // Requirement without explicit dependsOn attaches to the current DAG leaf node
      const autoLeafRes = await fetch(`${server.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Follow-up polish",
          expectedOutcome: "Polish UI after alias",
          runnerId: "inbox-only",
        }),
      });
      expect(autoLeafRes.status).toBe(201);
      const autoLeafBody = (await autoLeafRes.json()) as {
        request: { id: string };
      };
      const stateAfterAutoLeaf = (await (await fetch(`${server.url}/api/state`)).json()) as {
        nodes: Array<{ id: string }>;
        edges: Array<{ from: string; to: string }>;
      };
      expect(
        stateAfterAutoLeaf.edges.some(
          (e) => e.from === inboxBody.request.id && e.to === autoLeafBody.request.id,
        ),
      ).toBe(true);

      // Verify semantic upstream matching + custom relationType/relationNote + parallel mode
      const semDir = makeTempDir("planlens-v102-sem-");
      initRepo(semDir, "Semantic Repo", "ui-node");
      writeFileSync(
        path.join(semDir, ".planlens", "blueprint.json"),
        JSON.stringify({
          version: "1",
          title: "Semantic Repo",
          baseRef: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: semDir,
            encoding: "utf8",
          }).trim(),
          nodes: [
            {
              id: "ui-node",
              title: "聚焦式蓝图工作台",
              summary: "优化界面样式与画布交互体验",
              expectedFiles: ["ui/src/App.tsx"],
            },
            {
              id: "orca-leaf",
              title: "多项目舰队与Orca",
              summary: "管理本地 worktree 与终端",
              expectedFiles: ["src/orca.ts"],
            },
          ],
          edges: [{ from: "ui-node", to: "orca-leaf", label: "复用视图" }],
        }),
      );
      const semServer = await startServer({ cwd: semDir, port: 0 });
      try {
        // 1. Auto-detect semantic UI match & "功能增强" (NOT hanging off orca-leaf!)
        const uiReqRes = await fetch(`${semServer.url}/api/requests`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "优化ui",
            expectedOutcome: "我希望ui整体更加美化",
            relationType: "auto",
            runnerId: "inbox-only",
          }),
        });
        expect(uiReqRes.status).toBe(201);
        const uiReqId = ((await uiReqRes.json()) as { request: { id: string } }).request.id;

        // 2. Explicit fixes + custom short relationNote
        const fixReqRes = await fetch(`${semServer.url}/api/requests`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "修复 Orca 崩溃",
            expectedOutcome: "防止断管退出",
            dependsOnNodeIds: ["orca-leaf"],
            relationType: "fixes",
            relationNote: "修复断管崩溃",
            runnerId: "inbox-only",
          }),
        });
        expect(fixReqRes.status).toBe(201);
        const fixReqId = ((await fixReqRes.json()) as { request: { id: string } }).request.id;

        // 3. Independent parallel track (0 incoming edges)
        const parReqRes = await fetch(`${semServer.url}/api/requests`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "编写部署脚本",
            expectedOutcome: "支持 Docker 一键启动",
            relationType: "parallel",
            runnerId: "inbox-only",
          }),
        });
        expect(parReqRes.status).toBe(201);
        const parReqId = ((await parReqRes.json()) as { request: { id: string } }).request.id;

        const semState = (await (await fetch(`${semServer.url}/api/state`)).json()) as {
          edges: Array<{ from: string; to: string; label?: string; rationale?: string }>;
        };

        const uiEdges = semState.edges.filter((e) => e.to === uiReqId);
        expect(uiEdges).toHaveLength(1);
        expect(uiEdges[0]?.from).toBe("ui-node");
        expect(uiEdges[0]?.label).toBe("功能增强");

        const fixEdges = semState.edges.filter((e) => e.to === fixReqId);
        expect(fixEdges).toHaveLength(1);
        expect(fixEdges[0]?.from).toBe("orca-leaf");
        expect(fixEdges[0]?.label).toBe("修复断管崩溃");
        expect(fixEdges[0]?.rationale).toContain("问题修复");

        const parEdges = semState.edges.filter((e) => e.to === parReqId);
        expect(parEdges).toHaveLength(0);
      } finally {
        await semServer.close();
      }

      // Custom CLI runner runs with shell: false and transitions to done
      const cliRes = await fetch(`${server.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Run mock AI",
          expectedOutcome: "Print MOCK_OK",
          dependsOnNodeIds: ["n1"],
          runnerId: "mock-ai",
        }),
      });
      expect(cliRes.status).toBe(201);
      const cliBody = (await cliRes.json()) as { request: { id: string } };

      let doneItem: { status: string; exitCode?: number; outputTail?: string } | undefined;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await new Promise((r) => setTimeout(r, 100));
        const listRes = await fetch(`${server.url}/api/requests`);
        const listBody = (await listRes.json()) as {
          requests: Array<{
            id: string;
            status: string;
            exitCode?: number;
            outputTail?: string;
          }>;
        };
        const found = listBody.requests.find((item) => item.id === cliBody.request.id);
        if (found && (found.status === "done" || found.status === "failed")) {
          doneItem = found;
          break;
        }
      }
      expect(doneItem?.status).toBe("done");
      expect(doneItem?.exitCode).toBe(0);
      expect(doneItem?.outputTail).toContain("MOCK_OK:# PlanLens");
    } finally {
      await server.close();
    }
  });

  it("wakes up live planlens wait on request-submitted and supports cross-port fleet proxy", async () => {
    const regDir = makeTempDir("planlens-v08-proxy-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    const dirA = makeTempDir("planlens-v08-a-");
    const dirB = makeTempDir("planlens-v08-b-");
    initRepo(dirA, "Host Repo", "n-a");
    initRepo(dirB, "Worker Repo", "n-b");

    const serverA = await startServer({ cwd: dirA, port: 0 });
    const serverB = await startServer({ cwd: dirB, port: 0 });
    const cliPath = path.resolve(process.cwd(), "dist", "cli.js");

    try {
      const fleetRes = await fetch(`${serverA.url}/api/fleet`);
      const fleetBody = (await fleetRes.json()) as {
        fleet: Array<{ workspaceId: string; blueprintTitle: string }>;
      };
      const workerB = fleetBody.fleet.find((f) => f.blueprintTitle === "Worker Repo")!;
      expect(workerB).toBeDefined();

      // Attach live `planlens wait` to Worker B
      const waitChild = spawn(
        process.execPath,
        [cliPath, "wait", "--port", String(serverB.port), "--no-open", "--timeout", "10"],
        { cwd: dirB, stdio: ["ignore", "pipe", "pipe"] },
      );

      let stdout = "";
      waitChild.stdout.setEncoding("utf8");
      waitChild.stdout.on("data", (c: string) => {
        stdout += c;
      });

      // Wait until SSE waiter registers on Worker B
      let ready = false;
      for (let i = 0; i < 40; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
        const rRes = await fetch(`${serverB.url}/api/runners`);
        const rBody = (await rRes.json()) as { terminalWaiterCount: number };
        if (rBody.terminalWaiterCount >= 1) {
          ready = true;
          break;
        }
      }
      expect(ready).toBe(true);

      // Dispatch new requirement to Worker B via Host A's single-tab proxy!
      const proxyRes = await fetch(
        `${serverA.url}/api/fleet/proxy/${encodeURIComponent(workerB.workspaceId)}/api/requests`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Proxied Feature",
            expectedOutcome: "Wake up Worker B terminal",
            dependsOnNodeIds: ["n-b"],
            runnerId: "attached-terminal",
          }),
        },
      );
      expect(proxyRes.status).toBe(201);
      const proxyBody = (await proxyRes.json()) as { deliveredToWaiters: number };
      expect(proxyBody.deliveredToWaiters).toBe(1);

      const exitCode = await new Promise<number | null>((resolve) => {
        waitChild.on("close", (code) => resolve(code));
      });
      expect(exitCode).toBe(0);
      expect(stdout).toContain("PLANLENS NEW REQUIREMENT");
      expect(stdout).toContain("Proxied Feature");
    } finally {
      await serverB.close();
      await serverA.close();
    }
  });
});
