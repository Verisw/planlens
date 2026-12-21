import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { formatReviewFeedback, formatTerminalBanner } from "../src/engine/feedback.js";
import { type Blueprint, hashStatement } from "../src/engine/schema.js";
import {
  type PlanlensServer,
  type ReviewSubmissionEvent,
  startServer,
} from "../src/server/httpServer.js";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(TEST_DIR, "..", "dist", "cli.js");

const tempDirs: string[] = [];
const activeServers: PlanlensServer[] = [];

function createTempDir(prefix = "planlens-stream-"): string {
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

function initRepoWithBlueprint(verifyCmd?: string): {
  dir: string;
  baseSha: string;
  statement: string;
} {
  const dir = createTempDir("planlens-stream-repo-");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Test User");
  git(dir, "config", "user.email", "test@example.com");
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "src", "app.ts"), "export const v = 1;\n", "utf8");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "initial");
  const baseSha = git(dir, "rev-parse", "HEAD");
  const statement = "Use direct SSE feedback without copy-paste.";
  const bp: Blueprint = {
    version: "1.0",
    title: "Live Feedback Blueprint",
    baseRef: baseSha,
    nodes: [
      {
        id: "stream-node",
        title: "Streaming Node",
        summary: "Stream output and feedback directly.",
        expectedFiles: ["src/app.ts"],
        ...(verifyCmd ? { verifyCmd } : {}),
        assumptions: [
          {
            id: "a-stream",
            statement,
            risk: "medium",
            options: ["SSE direct push", "Manual copy"],
            recommended: "SSE direct push",
          },
        ],
      },
    ],
    edges: [],
  };
  mkdirSync(path.join(dir, ".planlens"), { recursive: true });
  writeFileSync(path.join(dir, ".planlens", "blueprint.json"), JSON.stringify(bp, null, 2), "utf8");
  return { dir, baseSha, statement };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop()!;
    await server.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("streaming feedback & terminal wait", () => {
  it("formats review feedback markdown in zh and en with terminal banner", async () => {
    const cwd = createTempDir();
    const server = trackServer(await startServer({ cwd, port: 0, demo: true }));
    const stateRes = await fetch(`${server.url}/api/state`);
    const snap = (await stateRes.json()) as Parameters<typeof formatReviewFeedback>[0];

    const zhMd = formatReviewFeedback(snap, "zh");
    expect(zhMd).toContain("# PlanLens 评审反馈：");
    expect(zhMd).toContain("## 评审决策");

    const enMd = formatReviewFeedback(snap, "en");
    expect(enMd).toContain("# PlanLens Review Feedback:");
    expect(enMd).toContain("## Review Decisions");

    const banner = formatTerminalBanner({
      submissionId: "sub-1",
      submittedAt: "2026-12-19T20:00:00.000Z",
      overallStatus: "approved",
      feedbackMarkdown: zhMd,
      feedbackPath: ".planlens/review-feedback.md",
    });
    expect(banner).toContain("PLANLENS HUMAN REVIEW");
    expect(banner).toContain("Saved file: .planlens/review-feedback.md");
    expect(banner).toContain(zhMd.trim());
  });

  it("submitToTerminal writes review-feedback.md, invokes callback, broadcasts SSE, and keeps demo zero-disk-write", async () => {
    const { dir, statement } = initRepoWithBlueprint();
    const callbacks: ReviewSubmissionEvent[] = [];
    const server = trackServer(
      await startServer({
        cwd: dir,
        port: 0,
        onReviewSubmitted: (evt) => callbacks.push(evt),
      }),
    );

    const ssePromise = new Promise<ReviewSubmissionEvent>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for review-submitted SSE")),
        4000,
      );
      const req = http.get(`${server.url}/api/events?client=terminal`, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buf += chunk;
          if (buf.includes("event: connected")) {
            // Trigger review submission only after waiter is registered
            fetch(`${server.url}/api/review`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                decisions: [
                  {
                    assumptionId: "a-stream",
                    nodeId: "stream-node",
                    statementHash: hashStatement(statement),
                    action: "override",
                    selectedOption: "SSE direct push",
                    note: "确认直接回传终端",
                  },
                ],
                generalNotes: "体验不错",
                submitToTerminal: true,
                locale: "zh",
              }),
            }).catch(reject);
          }
          if (buf.includes("event: review-submitted")) {
            const match = /event: review-submitted\ndata: ([^\n]+)/.exec(buf);
            if (match) {
              clearTimeout(timeout);
              req.destroy();
              resolve(JSON.parse(match[1]) as ReviewSubmissionEvent);
            }
          }
        });
      });
      req.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    const received = await ssePromise;
    expect(received.overallStatus).toBe("changes_requested");
    expect(received.deliveredToWaiters).toBe(1);
    expect(received.feedbackPath).toBe(".planlens/review-feedback.md");
    expect(received.feedbackMarkdown).toContain("确认直接回传终端");
    expect(callbacks).toHaveLength(1);
    expect(existsSync(path.join(dir, ".planlens", "review-feedback.md"))).toBe(true);
    expect(readFileSync(path.join(dir, ".planlens", "review-feedback.md"), "utf8")).toContain(
      "体验不错",
    );

    // Demo mode must stay strictly zero-disk-write even with submitToTerminal
    const demoDir = createTempDir("planlens-demo-zero-");
    const demoServer = trackServer(await startServer({ cwd: demoDir, port: 0, demo: true }));
    const demoRes = await fetch(`${demoServer.url}/api/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decisions: [],
        generalNotes: "demo note",
        submitToTerminal: true,
        locale: "zh",
      }),
    });
    expect(demoRes.status).toBe(200);
    const demoBody = (await demoRes.json()) as {
      delivery?: { feedbackPath?: string };
    };
    expect(demoBody.delivery).toBeDefined();
    expect(demoBody.delivery?.feedbackPath).toBeUndefined();
    expect(existsSync(path.join(demoDir, ".planlens"))).toBe(false);
  });

  it("streams verify-chunk events over SSE and supports POST /api/activity guards", async () => {
    const cmd = `node -e "console.log('chunk-one'); setTimeout(() => console.log('chunk-two'), 40);"`;
    const { dir } = initRepoWithBlueprint(cmd);
    const server = trackServer(await startServer({ cwd: dir, port: 0 }));

    // Activity note works and appears in /api/state live.recentActivity
    const noteRes = await fetch(`${server.url}/api/activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Working on streaming", nodeId: "stream-node" }),
    });
    expect(noteRes.status).toBe(200);
    const stateRes = await fetch(`${server.url}/api/state`);
    const state = (await stateRes.json()) as {
      live: { recentActivity: Array<{ kind: string; message: string }> };
    };
    expect(
      state.live.recentActivity.some(
        (e) => e.kind === "agent_note" && e.message === "Working on streaming",
      ),
    ).toBe(true);

    // Rejects invalid empty note
    const badNote = await fetch(`${server.url}/api/activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "   " }),
    });
    expect(badNote.status).toBe(400);

    // Streams verify-chunk events live
    const chunks = await new Promise<string>((resolve, reject) => {
      const collected: string[] = [];
      const timeout = setTimeout(
        () => reject(new Error(`Timed out waiting for verify chunks: ${collected.join("")}`)),
        5000,
      );
      const req = http.get(`${server.url}/api/events`, (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (data: string) => {
          buf += data;
          while (true) {
            const idx = buf.indexOf("\n\n");
            if (idx === -1) break;
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            if (frame.includes("event: connected")) {
              fetch(`${server.url}/api/verify`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ nodeId: "stream-node" }),
              }).catch(reject);
            }
            const m = /event: verify-chunk\ndata: ([^\n]+)/.exec(frame);
            if (m) {
              const payload = JSON.parse(m[1]) as { chunk: string };
              collected.push(payload.chunk);
              const joined = collected.join("");
              if (joined.includes("chunk-one") && joined.includes("chunk-two")) {
                clearTimeout(timeout);
                req.destroy();
                resolve(joined);
                return;
              }
            }
          }
        });
      });
      req.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
    expect(chunks).toContain("chunk-one");
    expect(chunks).toContain("chunk-two");
  });

  it("planlens wait attaches to running server, prints review JSON to stdout, and exits 0", async () => {
    const { dir, statement } = initRepoWithBlueprint();
    const server = trackServer(await startServer({ cwd: dir, port: 0 }));

    const child = spawn(
      process.execPath,
      [CLI_PATH, "wait", "--port", String(server.port), "--json", "--timeout", "10"],
      {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    // Poll until terminal listener is attached
    const deadline = Date.now() + 4000;
    let attached = false;
    while (Date.now() < deadline) {
      const res = await fetch(`${server.url}/api/state`);
      const body = (await res.json()) as {
        live: { terminalWaiterCount: number };
      };
      if (body.live.terminalWaiterCount === 1) {
        attached = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    expect(attached, `waiter never attached; stderr=${stderr}`).toBe(true);

    const submitRes = await fetch(`${server.url}/api/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decisions: [
          {
            assumptionId: "a-stream",
            nodeId: "stream-node",
            statementHash: hashStatement(statement),
            action: "approve",
          },
        ],
        generalNotes: "LGTM from browser",
        submitToTerminal: true,
        locale: "zh",
      }),
    });
    expect(submitRes.status).toBe(200);

    const exitCode = await new Promise<number | null>((resolve) => {
      child.on("exit", (code) => resolve(code));
    });
    expect(exitCode).toBe(0);

    const parsed = JSON.parse(stdout) as ReviewSubmissionEvent;
    expect(parsed.overallStatus).toBe("approved");
    expect(parsed.deliveredToWaiters).toBe(1);
    expect(parsed.feedbackMarkdown).toContain("LGTM from browser");
  });
});
