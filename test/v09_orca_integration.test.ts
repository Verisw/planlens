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
import { scanChangedFiles } from "../src/engine/honestyScanner.js";
import { parseMarkdownPlan } from "../src/engine/markdownFallback.js";
import { loadRequests, type RequirementRequest, saveRequests } from "../src/engine/runners.js";
import { startServer } from "../src/server/httpServer.js";

const tempDirs: string[] = [];
const spawnedPids: number[] = [];
const originalRegistry = process.env.PLANLENS_REGISTRY_PATH;
const originalOrcaCmd = process.env.ORCA_CLI_COMMAND;

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initRepo(dir: string, title: string): void {
  mkdirSync(dir, { recursive: true });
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
            id: "n1",
            title: "Core",
            summary: "Core module",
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
  while (spawnedPids.length > 0) {
    const pid = spawnedPids.pop()!;
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // already exited
    }
  }
  if (originalRegistry === undefined) {
    delete process.env.PLANLENS_REGISTRY_PATH;
  } else {
    process.env.PLANLENS_REGISTRY_PATH = originalRegistry;
  }
  if (originalOrcaCmd === undefined) {
    delete process.env.ORCA_CLI_COMMAND;
  } else {
    process.env.ORCA_CLI_COMMAND = originalOrcaCmd;
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("planlens v0.9 orca workspace & terminal integration", () => {
  it("integrates Orca status, fleet enrichment, Orca-managed runners, project attach, and project create", async () => {
    const regDir = makeTempDir("planlens-v09-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    const repoDir = makeTempDir("planlens-v09-main-");
    const peerDir = makeTempDir("planlens-v09-peer-");
    const createdWtDir = path.join(regDir, "new-orca-wt");
    const localParentDir = makeTempDir("planlens-v09-local-parent-");
    initRepo(repoDir, "Host Orca Repo");
    initRepo(peerDir, "Peer Orca Repo");
    initRepo(createdWtDir, "Created Orca WT");

    // Safe mock `orca` CLI executable (JSON contract matching Orca v1.4.x)
    const mockOrca = path.join(regDir, "mock-orca.mjs");
    writeFileSync(
      mockOrca,
      `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const cmd = args.slice(0, 2).join(" ");
if (args[0] === "status") {
  console.log(JSON.stringify({ ok: true, result: { app: { running: true }, runtime: { state: "ready", appVersion: "1.4.315-mock" } } }));
} else if (cmd === "repo list") {
  console.log(JSON.stringify({ ok: true, result: { repos: [{ id: "repo-1", displayName: "DemoRepo", path: ${JSON.stringify(repoDir)} }] } }));
} else if (cmd === "worktree list") {
  console.log(JSON.stringify({ ok: true, result: { worktrees: [
    { id: "repo-1::host", repoId: "repo-1", path: ${JSON.stringify(repoDir)}, branch: "refs/heads/main", displayName: "main", isArchived: false },
    { id: "repo-1::peer", repoId: "repo-1", path: ${JSON.stringify(peerDir)}, branch: "refs/heads/feat/peer", displayName: "feat/peer", isArchived: false }
  ] } }));
} else if (cmd === "terminal list") {
  console.log(JSON.stringify({ ok: true, result: { terminals: [
    { handle: "term_1", worktreeId: "repo-1::host", worktreePath: ${JSON.stringify(repoDir)}, title: "claude", connected: true, agentIdentity: "claude", verdict: "live" },
    { handle: "term_2", worktreeId: "repo-1::peer", worktreePath: ${JSON.stringify(peerDir)}, title: "codex", connected: true, agentIdentity: "codex", verdict: "live" }
  ] } }));
} else if (cmd === "worktree create") {
  console.log(JSON.stringify({ ok: true, result: { worktree: { id: "repo-1::new", path: ${JSON.stringify(createdWtDir)}, branch: "refs/heads/feat/new" } } }));
} else if (cmd === "agent models") {
  console.log(JSON.stringify({ ok: true, result: [
    { agent: "claude", models: [{ id: "claude-opus-4-6", label: "Claude Opus 4.6", isDefault: true }] },
    { agent: "codex", models: [{ id: "gpt-6-luna", label: "GPT-6 Luna", isDefault: true }] }
  ] }));
} else if (cmd === "agent launch") {
  appendFileSync(${JSON.stringify(path.join(regDir, "orca-launch-args.log"))}, args.join(" ") + "\\n");
  console.log(JSON.stringify({ ok: true, result: { launch: { outcome: { kind: "terminal", handle: "term_mock_99" }, receipt: { detail: "Opened Orca codex terminal" } } } }));
} else if (cmd === "worktree activate") {
  console.log(JSON.stringify({ ok: true, result: { activated: true } }));
} else {
  console.log(JSON.stringify({ ok: false, error: "unexpected: " + args.join(" ") }));
}
`,
    );
    chmodSync(mockOrca, 0o755);
    process.env.ORCA_CLI_COMMAND = mockOrca;

    const server = await startServer({ cwd: repoDir, port: 0 });
    try {
      // 1. /api/orca/status returns repos, worktrees, and live terminal metadata
      const orcaRes = await fetch(`${server.url}/api/orca/status`);
      expect(orcaRes.status).toBe(200);
      const orcaBody = (await orcaRes.json()) as {
        available: boolean;
        appVersion: string;
        worktrees: Array<{
          displayName: string;
          liveTerminalCount: number;
          liveAgents: string[];
          attachedPort?: number;
        }>;
      };
      expect(orcaBody.available).toBe(true);
      expect(orcaBody.appVersion).toBe("1.4.315-mock");
      const hostWt = orcaBody.worktrees.find((w) => w.displayName === "main");
      expect(hostWt?.liveTerminalCount).toBe(1);
      expect(hostWt?.liveAgents).toEqual(["claude"]);
      expect(hostWt?.attachedPort).toBe(server.port);

      // 2. /api/fleet enriches current worker with Orca metadata
      const fleetRes = await fetch(`${server.url}/api/fleet`);
      const fleetBody = (await fleetRes.json()) as {
        fleet: Array<{
          orcaWorktreeId?: string;
          orcaTerminalCount?: number;
          orcaAgents?: string[];
        }>;
      };
      expect(fleetBody.fleet[0]?.orcaWorktreeId).toBe("repo-1::host");
      expect(fleetBody.fleet[0]?.orcaTerminalCount).toBe(1);
      expect(fleetBody.fleet[0]?.orcaAgents).toEqual(["claude"]);

      // 3. /api/runners includes Orca-managed runners with live probed models and dispatches --model cleanly
      const runnersRes = await fetch(`${server.url}/api/runners`);
      const runnersBody = (await runnersRes.json()) as {
        orcaAvailable: boolean;
        runners: Array<{
          id: string;
          kind: string;
          available: boolean;
          supportsModelSelection?: boolean;
          models?: Array<{ id: string; label: string }>;
        }>;
      };
      expect(runnersBody.orcaAvailable).toBe(true);
      const orcaCodex = runnersBody.runners.find((r) => r.id === "orca-codex");
      expect(orcaCodex?.available).toBe(true);
      expect(orcaCodex?.supportsModelSelection).toBe(true);
      expect(orcaCodex?.models?.some((m) => m.id === "gpt-6-luna")).toBe(true);

      const reqRes = await fetch(`${server.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "Run in Orca",
          expectedOutcome: "Codex opens inside Orca terminal",
          runnerId: "orca-codex",
          model: "gpt-6-luna",
        }),
      });
      expect(reqRes.status).toBe(201);
      const reqBody = (await reqRes.json()) as {
        request: { status: string; model?: string; outputTail?: string };
      };
      expect(reqBody.request.status).toBe("dispatched");
      expect(reqBody.request.model).toBe("gpt-6-luna");
      expect(reqBody.request.outputTail).toContain("Opened Orca codex terminal");
      const launchLog = readFileSync(path.join(regDir, "orca-launch-args.log"), "utf8");
      expect(launchLog).toContain("--model gpt-6-luna");

      // 4. /api/orca/activate succeeds
      const actRes = await fetch(`${server.url}/api/orca/activate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: repoDir }),
      });
      expect(actRes.status).toBe(200);

      // 5. /api/projects/attach spawns a live worker for peerDir and registers it immediately
      const attachRes = await fetch(`${server.url}/api/projects/attach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: peerDir }),
      });
      expect(attachRes.status).toBe(201);
      const attachBody = (await attachRes.json()) as {
        workspaceId: string;
        port: number;
        pid?: number;
        alreadyRunning: boolean;
      };
      expect(attachBody.alreadyRunning).toBe(false);
      expect(attachBody.port).toBeGreaterThan(0);
      if (attachBody.pid) spawnedPids.push(attachBody.pid);

      const postAttachFleetRes = await fetch(`${server.url}/api/fleet`);
      expect(postAttachFleetRes.status).toBe(200);
      const postAttachFleetBody = (await postAttachFleetRes.json()) as {
        fleet: Array<{ workspaceId: string; port: number }>;
      };
      expect(
        postAttachFleetBody.fleet.some(
          (w) => w.workspaceId === attachBody.workspaceId && w.port === attachBody.port,
        ),
      ).toBe(true);

      // 5b. Detached worker must survive activity logging (no EPIPE crash)
      const proxyReqRes = await fetch(
        `${server.url}/api/fleet/proxy/${attachBody.workspaceId}/api/requests`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Activity survival test",
            expectedOutcome: "Worker must stay alive",
            runnerId: "inbox-only",
          }),
        },
      );
      expect(proxyReqRes.status).toBe(201);

      const proxySynthRes = await fetch(
        `${server.url}/api/fleet/proxy/${attachBody.workspaceId}/api/blueprint/synthesize`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runnerId: "orca-claude" }),
        },
      );
      expect(proxySynthRes.status).toBe(201);

      writeFileSync(
        path.join(peerDir, "src", "index.ts"),
        "export const ok = true;\n// trigger fs.watch activity\n",
      );
      await new Promise((resolve) => setTimeout(resolve, 350));

      const afterActivityFleetRes = await fetch(`${server.url}/api/fleet`);
      expect(afterActivityFleetRes.status).toBe(200);
      const afterActivityFleetBody = (await afterActivityFleetRes.json()) as {
        fleet: Array<{ workspaceId: string; port: number }>;
      };
      expect(
        afterActivityFleetBody.fleet.some(
          (w) => w.workspaceId === attachBody.workspaceId && w.port === attachBody.port,
        ),
      ).toBe(true);

      const afterActivityStateRes = await fetch(
        `${server.url}/api/fleet/proxy/${attachBody.workspaceId}/api/state`,
      );
      expect(afterActivityStateRes.status).toBe(200);
      if (attachBody.pid) {
        expect(() => process.kill(attachBody.pid!, 0)).not.toThrow();
      }

      // 6. /api/projects/create (orca-worktree) spawns worker for created worktree
      const wtCreateRes = await fetch(`${server.url}/api/projects/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "orca-worktree",
          repoId: "repo-1",
          name: "feat-demo",
          goal: "Test Orca worktree creation",
        }),
      });
      expect(wtCreateRes.status).toBe(201);
      const wtCreateBody = (await wtCreateRes.json()) as {
        port: number;
        pid?: number;
        worktreeId: string;
      };
      expect(wtCreateBody.worktreeId).toBe("repo-1::new");
      if (wtCreateBody.pid) spawnedPids.push(wtCreateBody.pid);

      // 7. /api/projects/create (local-folder) creates folder, git repo, starter blueprint, and spawns worker
      const localRes = await fetch(`${server.url}/api/projects/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "local-folder",
          parentDir: localParentDir,
          name: "my-fresh-app",
          title: "My Fresh App",
          goal: "Build from scratch",
        }),
      });
      expect(localRes.status).toBe(201);
      const localBody = (await localRes.json()) as {
        port: number;
        pid?: number;
        path: string;
      };
      expect(existsSync(path.join(localBody.path, "README.md"))).toBe(true);
      expect(existsSync(path.join(localBody.path, ".planlens", "blueprint.json"))).toBe(true);
      if (localBody.pid) spawnedPids.push(localBody.pid);

      // 8. POST /api/blueprint/synthesize dispatches via mock Orca runner cleanly
      const synthRes = await fetch(`${server.url}/api/blueprint/synthesize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runnerId: "orca-claude" }),
      });
      expect(synthRes.status).toBe(201);
      const synthBody = (await synthRes.json()) as {
        request: { title: string; status: string };
      };
      expect(synthBody.request.title).toBe("AI 整理白话蓝图");
      expect(synthBody.request.status).toBe("dispatched");
    } finally {
      await server.close();
    }
  });

  it("strips ---, blockquotes, and Create: file dumps in markdownFallback and sets origin", () => {
    const bp = parseMarkdownPlan(
      `# Demo Plan\n\n## Task 1: Core Engine\n\n---\n> Context note\n- Create: \`src/a.ts\`, \`src/b.ts\`\n- Modify: \`src/c.ts\`\n- Handles safe execution\n`,
      { sourcePath: "docs/plans/demo.md" },
    );
    const node = bp.nodes[0]!;
    expect(node.expectedFiles).toEqual(["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(node.summary).not.toContain("Create:");
    expect(node.summary).not.toContain("---");
    expect(node.summary).toBe("Handles safe execution");
    expect(node.origin?.sourceRef).toBe("docs/plans/demo.md");
  });

  it("preserves branch merge-base in synthesize prompt and warns against retrospective assumptions", async () => {
    const dir = makeTempDir("planlens-v094-synth-");
    mkdirSync(path.join(dir, "src"), { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@planlens.local"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "PlanLens Test"], { cwd: dir });
    writeFileSync(path.join(dir, "src", "base.ts"), "export const base = 1;\n");
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-m", "base on main"], { cwd: dir });
    const mergeBaseSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();

    execFileSync("git", ["checkout", "-b", "feat/multi-commit"], { cwd: dir });
    writeFileSync(path.join(dir, "src", "early.ts"), "export const early = 1;\n");
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-m", "early feature"], { cwd: dir });
    writeFileSync(path.join(dir, "src", "late.ts"), "export const late = 2;\n");
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-m", "late feature"], { cwd: dir });
    const headSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    expect(headSha).not.toBe(mergeBaseSha);

    const server = await startServer({ cwd: dir, port: 0 });
    try {
      const res = await fetch(`${server.url}/api/blueprint/synthesize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runnerId: "inbox-only" }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        request: { promptFile?: string };
      };
      expect(body.request.promptFile).toBeTruthy();
      const prompt = readFileSync(path.join(dir, body.request.promptFile!), "utf8");
      expect(prompt).toContain(`baseRef: "${mergeBaseSha}"`);
      expect(prompt).not.toContain(`baseRef: "${headSha}"`);
      expect(prompt).toContain("src/early.ts");
      expect(prompt).toContain("src/late.ts");
      expect(prompt).toContain("严禁为已经写完并提交进代码的模块编造历史性");
    } finally {
      await server.close();
    }
  });

  it("skips files carrying planlens-ignore-file pragma while still flagging normal files", async () => {
    const dir = makeTempDir("planlens-v094-ignore-");
    mkdirSync(path.join(dir, "src"), { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: dir });
    execFileSync("git", ["config", "user.email", "test@planlens.local"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "PlanLens Test"], { cwd: dir });
    writeFileSync(path.join(dir, "src", "init.ts"), "export const x = 0;\n");
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
    const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();

    writeFileSync(
      path.join(dir, "src", "fixture.ts"),
      "/* planlens-ignore-file */\n// TODO: fixture string\nexport const mockVal = 1;\n",
    );
    writeFileSync(
      path.join(dir, "src", "real.ts"),
      "// TODO: real unfinished work\nexport const realVal = 2;\n",
    );
    const findings = await scanChangedFiles(
      dir,
      [
        {
          path: "src/fixture.ts",
          status: "untracked",
          additions: 3,
          deletions: 0,
          mtimeMs: Date.now(),
        },
        {
          path: "src/real.ts",
          status: "untracked",
          additions: 2,
          deletions: 0,
          mtimeMs: Date.now(),
        },
      ],
      baseSha,
    );
    expect(findings.some((f) => f.path === "src/fixture.ts")).toBe(false);
    expect(findings.some((f) => f.path === "src/real.ts" && f.marker.includes("TODO"))).toBe(true);
  });

  it("persists Orca terminal handles, auto-closes on re-dispatch and acceptance, supports manual GC, and prunes dropped prompt files", async () => {
    const regDir = makeTempDir("planlens-v106-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    const repoDir = makeTempDir("planlens-v106-repo-");
    initRepo(repoDir, "Terminal GC Repo");
    // Give n1 an implementation diff so it can transition to human_accepted on sign-off
    writeFileSync(
      path.join(repoDir, "src", "index.ts"),
      "export const ok = true;\nexport const gc = 1;\n",
    );

    const logFile = path.join(regDir, "orca-calls.log");
    const counterFile = path.join(regDir, "orca-counter.txt");
    writeFileSync(counterFile, "0");

    const mockOrca = path.join(regDir, "mock-orca-gc.mjs");
    writeFileSync(
      mockOrca,
      `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const cmd = args.slice(0, 2).join(" ");
appendFileSync(${JSON.stringify(logFile)}, args.join(" ") + "\\n");
if (args[0] === "status") {
  console.log(JSON.stringify({ ok: true, result: { app: { running: true }, runtime: { state: "ready", appVersion: "1.4.315-mock" } } }));
} else if (cmd === "repo list") {
  console.log(JSON.stringify({ ok: true, result: { repos: [{ id: "repo-gc", displayName: "GCRepo", path: ${JSON.stringify(repoDir)} }] } }));
} else if (cmd === "worktree list") {
  console.log(JSON.stringify({ ok: true, result: { worktrees: [{ id: "repo-gc::main", repoId: "repo-gc", path: ${JSON.stringify(repoDir)}, branch: "refs/heads/main", displayName: "main", isArchived: false }] } }));
} else if (cmd === "terminal list") {
  console.log(JSON.stringify({ ok: true, result: { terminals: [] } }));
} else if (cmd === "agent launch") {
  const n = Number(readFileSync(${JSON.stringify(counterFile)}, "utf8")) + 1;
  writeFileSync(${JSON.stringify(counterFile)}, String(n));
  const handle = "term_gc_" + n;
  console.log(JSON.stringify({ ok: true, result: { launch: { outcome: { kind: "terminal", handle }, receipt: { detail: "Opened " + handle } } } }));
} else if (cmd === "terminal close") {
  const idx = args.indexOf("--terminal");
  const handle = idx >= 0 ? args[idx + 1] : "";
  console.log(JSON.stringify({ ok: true, result: { closed: handle } }));
} else {
  console.log(JSON.stringify({ ok: false, error: "unexpected: " + args.join(" ") }));
}
`,
    );
    chmodSync(mockOrca, 0o755);
    process.env.ORCA_CLI_COMMAND = mockOrca;

    const server = await startServer({ cwd: repoDir, port: 0 });
    try {
      // 1. Dispatch a new requirement -> persists handle term_gc_1 as alive
      const reqRes = await fetch(`${server.url}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "GC Feature",
          expectedOutcome: "Verify auto GC closes terminal on acceptance",
          runnerId: "orca-claude",
        }),
      });
      expect(reqRes.status).toBe(201);
      const reqBody = (await reqRes.json()) as {
        request: RequirementRequest;
      };
      expect(reqBody.request.orcaTerminalHandle).toBe("term_gc_1");
      expect(reqBody.request.terminalState).toBe("alive");

      // 2. Dispatch on existing node n1 -> handle term_gc_2
      const d1Res = await fetch(`${server.url}/api/nodes/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: "n1", runnerId: "orca-claude" }),
      });
      expect(d1Res.status).toBe(201);
      const d1Body = (await d1Res.json()) as { request: RequirementRequest };
      expect(d1Body.request.orcaTerminalHandle).toBe("term_gc_2");

      // 3. Re-dispatch same node n1 -> handle term_gc_3 AND auto-closes superseded term_gc_2
      const d2Res = await fetch(`${server.url}/api/nodes/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: "n1", runnerId: "orca-claude" }),
      });
      expect(d2Res.status).toBe(201);
      const d2Body = (await d2Res.json()) as { request: RequirementRequest };
      expect(d2Body.request.orcaTerminalHandle).toBe("term_gc_3");

      let stored = loadRequests(repoDir);
      const oldD1 = stored.find((r) => r.id === d1Body.request.id)!;
      expect(oldD1.terminalState).toBe("closed");
      expect(oldD1.terminalCloseReason).toBe("superseded_by_redispatch");

      // 4. Accept node n1 via POST /api/review -> auto-closes term_gc_3 (node_accepted)
      const reviewRes = await fetch(`${server.url}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: [],
          nodeSignoffs: [
            {
              nodeId: "n1",
              action: "accepted",
              updatedAt: new Date(Date.now() + 5000).toISOString(),
            },
          ],
          generalNotes: "",
          submitToTerminal: false,
        }),
      });
      expect(reviewRes.status).toBe(200);
      const reviewBody = (await reviewRes.json()) as {
        reapedTerminals?: Array<{ handle: string; reason: string; ok: boolean }>;
        nodes: Array<{
          id: string;
          activeExecution?: { terminalState?: string; orcaTerminalHandle?: string };
        }>;
      };
      expect(
        reviewBody.reapedTerminals?.some(
          (r) => r.handle === "term_gc_3" && r.reason === "node_accepted" && r.ok,
        ),
      ).toBe(true);
      const n1After = reviewBody.nodes.find((n) => n.id === "n1")!;
      expect(n1After.activeExecution?.terminalState).toBe("closed");

      stored = loadRequests(repoDir);
      const acceptedReq = stored.find((r) => r.id === d2Body.request.id)!;
      expect(acceptedReq.terminalState).toBe("closed");
      expect(acceptedReq.terminalCloseReason).toBe("node_accepted");
      expect(acceptedReq.status).toBe("done");

      // 5. Manual GC closes remaining owned term_gc_1 (manual_gc)
      const gcRes = await fetch(`${server.url}/api/terminals/gc`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: reqBody.request.id }),
      });
      expect(gcRes.status).toBe(200);
      const gcBody = (await gcRes.json()) as {
        reaped: Array<{ handle: string; reason: string; ok: boolean }>;
      };
      expect(gcBody.reaped).toHaveLength(1);
      expect(gcBody.reaped[0]?.handle).toBe("term_gc_1");
      expect(gcBody.reaped[0]?.reason).toBe("manual_gc");

      // Unknown / unowned handle is never touched
      const calls = readFileSync(logFile, "utf8");
      expect(calls).toContain("terminal close --terminal term_gc_2 --tab --json");
      expect(calls).toContain("terminal close --terminal term_gc_3 --tab --json");
      expect(calls).toContain("terminal close --terminal term_gc_1 --tab --json");

      // 6. Prompt file GC when trimming past 50 requests
      const overflowList: RequirementRequest[] = [];
      for (let i = 0; i < 52; i++) {
        const id = `req-gc-${i}`;
        const rel = `.planlens/request-${id}.md`;
        writeFileSync(path.join(repoDir, rel), `# Prompt ${i}\n`);
        overflowList.push({
          id,
          title: `Req ${i}`,
          expectedOutcome: "test",
          dependsOnNodeIds: [],
          runnerId: "inbox-only",
          runnerLabel: "Inbox",
          status: "queued",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          promptFile: rel,
        });
      }
      saveRequests(repoDir, overflowList);
      expect(existsSync(path.join(repoDir, ".planlens/request-req-gc-0.md"))).toBe(true);
      expect(existsSync(path.join(repoDir, ".planlens/request-req-gc-49.md"))).toBe(true);
      expect(existsSync(path.join(repoDir, ".planlens/request-req-gc-50.md"))).toBe(false);
      expect(existsSync(path.join(repoDir, ".planlens/request-req-gc-51.md"))).toBe(false);
    } finally {
      await server.close();
    }
  });
});
