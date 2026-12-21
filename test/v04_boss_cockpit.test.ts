import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { validateBlueprint } from "../src/engine/schema.js";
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
  writeFileSync(path.join(dir, "src", "index.ts"), "export const ok = true;\n");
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

describe("planlens v0.4 boss cockpit", () => {
  it("validates tryIt schema and executes POST /api/try-it safely with stdin & env", async () => {
    const dir = makeTempDir("planlens-v04-tryit-");
    const baseSha = initRepo(dir);
    const bp = {
      version: "1",
      title: "Try-It Repo",
      baseRef: baseSha,
      nodes: [
        {
          id: "n-calc",
          title: "Calc",
          summary: "Echoes stdin and env",
          expectedFiles: ["src/index.ts"],
          tryIt: {
            label: "Try Echo",
            description: "Runs real script with input",
            cmd: `node -e 'const fs=require("fs"); const s=fs.readFileSync(0,"utf8"); console.log(JSON.stringify({stdin:s, env:process.env.PLANLENS_TRY_INPUT}));'`,
            presets: [{ label: "Sample", input: '{"x":42}', expectedHint: "x=42" }],
          },
        },
      ],
      edges: [],
    };
    expect(() => validateBlueprint(bp)).not.toThrow();

    mkdirSync(path.join(dir, ".planlens"), { recursive: true });
    writeFileSync(path.join(dir, ".planlens", "blueprint.json"), JSON.stringify(bp, null, 2));

    const server = await startServer({ cwd: dir, port: 0 });
    try {
      // Rejects arbitrary client cmd
      const badRes = await fetch(`${server.url}/api/try-it`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: "n-calc", cmd: "whoami" }),
      });
      expect(badRes.status).toBe(400);

      // Runs declared tryIt cmd with stdin + PLANLENS_TRY_INPUT
      const okRes = await fetch(`${server.url}/api/try-it`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: "n-calc", input: '{"x":99}' }),
      });
      expect(okRes.status).toBe(200);
      const data = (await okRes.json()) as {
        exitCode: number;
        stdout: string;
        durationMs: number;
      };
      expect(data.exitCode).toBe(0);
      expect(JSON.parse(data.stdout)).toEqual({
        stdin: '{"x":99}',
        env: '{"x":99}',
      });
      expect(data.durationMs).toBeGreaterThanOrEqual(0);
    } finally {
      await server.close();
    }

    // Readonly blocks POST /api/try-it with 403
    const roServer = await startServer({ cwd: dir, port: 0, readonly: true });
    try {
      const roRes = await fetch(`${roServer.url}/api/try-it`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: "n-calc", input: "x" }),
      });
      expect(roRes.status).toBe(403);
    } finally {
      await roServer.close();
    }
  });

  it("registers multiple live worktrees in fleet registry, sorts urgent first, and unregisters on close", async () => {
    const regDir = makeTempDir("planlens-v04-reg-");
    process.env.PLANLENS_REGISTRY_PATH = path.join(regDir, "registry.json");

    const dirQuiet = makeTempDir("planlens-v04-quiet-");
    const dirUrgent = makeTempDir("planlens-v04-urgent-");
    const shaQ = initRepo(dirQuiet);
    const shaU = initRepo(dirUrgent);

    mkdirSync(path.join(dirQuiet, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(dirQuiet, ".planlens", "blueprint.json"),
      JSON.stringify({
        version: "1",
        title: "Quiet Repo",
        baseRef: shaQ,
        nodes: [{ id: "q1", title: "Q1", summary: "Idle", expectedFiles: ["src/missing.ts"] }],
        edges: [],
      }),
    );

    mkdirSync(path.join(dirUrgent, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(dirUrgent, ".planlens", "blueprint.json"),
      JSON.stringify({
        version: "1",
        title: "Urgent Repo",
        baseRef: shaU,
        nodes: [
          {
            id: "u1",
            title: "U1",
            summary: "Needs decision",
            expectedFiles: ["src/index.ts"],
            assumptions: [{ id: "a1", statement: "Pick one", risk: "high", options: ["A", "B"] }],
          },
        ],
        edges: [],
      }),
    );

    const serverQuiet = await startServer({ cwd: dirQuiet, port: 0 });
    const serverUrgent = await startServer({ cwd: dirUrgent, port: 0 });
    try {
      const fleetRes = await fetch(`${serverQuiet.url}/api/fleet`);
      expect(fleetRes.status).toBe(200);
      const { fleet } = (await fleetRes.json()) as {
        fleet: Array<{ port: number; isCurrent: boolean; attentionCount: number }>;
      };
      expect(fleet).toHaveLength(2);
      // Urgent non-current peer sorts before current quiet repo
      expect(fleet[0]!.port).toBe(serverUrgent.port);
      expect(fleet[0]!.isCurrent).toBe(false);
      expect(fleet[0]!.attentionCount).toBe(1);
      expect(fleet[1]!.port).toBe(serverQuiet.port);
      expect(fleet[1]!.isCurrent).toBe(true);
    } finally {
      await serverUrgent.close();
    }

    const afterCloseRes = await fetch(`${serverQuiet.url}/api/fleet`);
    const afterClose = (await afterCloseRes.json()) as {
      fleet: Array<{ port: number }>;
    };
    expect(afterClose.fleet.map((f) => f.port)).toEqual([serverQuiet.port]);
    await serverQuiet.close();
  });

  it("serves safe workspace image artifacts and blocks traversal or non-image extensions", async () => {
    const dir = makeTempDir("planlens-v04-art-");
    initRepo(dir);
    mkdirSync(path.join(dir, ".planlens", "artifacts"), { recursive: true });
    // Minimal valid 1x1 PNG bytes
    const pngBytes = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
      "hex",
    );
    writeFileSync(path.join(dir, ".planlens", "artifacts", "shot.png"), pngBytes);

    const server = await startServer({ cwd: dir, port: 0 });
    try {
      const ok = await fetch(
        `${server.url}/api/artifact?path=${encodeURIComponent(".planlens/artifacts/shot.png")}`,
      );
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toBe("image/png");
      const received = Buffer.from(await ok.arrayBuffer());
      expect(received.equals(pngBytes)).toBe(true);

      const badExt = await fetch(
        `${server.url}/api/artifact?path=${encodeURIComponent("src/index.ts")}`,
      );
      expect(badExt.status).toBe(400);

      const traversal = await fetch(
        `${server.url}/api/artifact?path=${encodeURIComponent("../../etc/passwd.png")}`,
      );
      expect(traversal.status).toBe(400);
    } finally {
      await server.close();
    }
  });
});
