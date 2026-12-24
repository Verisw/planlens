import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type Blueprint, hashStatement, validateReview } from "../src/engine/schema.js";
import { type PlanlensServer, startServer } from "../src/server/httpServer.js";

const tempDirs: string[] = [];
const activeServers: PlanlensServer[] = [];

function createTempDir(prefix = "planlens-server-"): string {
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

function initTempGitRepo(): string {
  const dir = createTempDir("planlens-repo-");
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "Test User");
  git(dir, "config", "user.email", "test@example.com");
  writeFileSync(path.join(dir, "README.md"), "# Temp Repo\n", "utf8");
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "src", "feature.ts"), "export const value = 1;\n", "utf8");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "initial commit");
  return dir;
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function rawHttpRequest(params: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: params.port,
        method: params.method,
        path: params.path,
        headers: params.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (params.body !== undefined) {
      req.write(params.body);
    }
    req.end();
  });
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

describe("httpServer", () => {
  it("demo server binds to 127.0.0.1, serves /api/state, updates in-memory review, and serves /api/diff", async () => {
    const cwd = createTempDir();
    const server = trackServer(await startServer({ cwd, port: 0, demo: true }));

    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
    expect(server.port).toBeGreaterThan(0);

    const stateRes = await fetch(`${server.url}/api/state`);
    expect(stateRes.status).toBe(200);
    const state = (await stateRes.json()) as {
      mode: { demo: boolean; readonly: boolean };
      blueprint: Blueprint;
      overallStatus: string;
      nodes: Array<{ id: string }>;
    };
    expect(state.mode).toEqual({ demo: true, readonly: false });
    expect(state.blueprint.title).toBe("Checkout Payment Retry");
    expect(state.nodes.length).toBeGreaterThan(0);
    expect(state.overallStatus).toBe("pending_review");

    const diffRes = await fetch(
      `${server.url}/api/diff?file=${encodeURIComponent("src/payments/retryPolicy.ts")}`,
    );
    expect(diffRes.status).toBe(200);
    const diffBody = (await diffRes.json()) as { file: string; diff: string };
    expect(diffBody.file).toBe("src/payments/retryPolicy.ts");
    expect(diffBody.diff).toContain("computeRetryDecision");

    const timeoutStatement =
      "Per-attempt HTTP timeout should be 4000ms so worst-case checkout latency stays under 15s.";
    const reviewRes = await fetch(`${server.url}/api/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decisions: [
          {
            assumptionId: "a-timeout-budget",
            nodeId: "gateway-client",
            statementHash: hashStatement(timeoutStatement),
            action: "override",
            selectedOption: "2500ms per attempt (max ~8.9s)",
            note: "Tighter budget for mobile users",
          },
        ],
        generalNotes: "Updated in demo mode",
      }),
    });
    expect(reviewRes.status).toBe(200);
    const reviewState = (await reviewRes.json()) as {
      overallStatus: string;
      review: { generalNotes?: string; decisions: Array<{ assumptionId: string; action: string }> };
    };
    expect(reviewState.overallStatus).toBe("changes_requested");
    expect(reviewState.review.generalNotes).toBe("Updated in demo mode");
    expect(
      reviewState.review.decisions.some(
        (d) => d.assumptionId === "a-timeout-budget" && d.action === "override",
      ),
    ).toBe(true);

    // Ensure subsequent GET /api/state reflects the in-memory update and nothing was written to disk
    const updatedRes = await fetch(`${server.url}/api/state`);
    const updated = (await updatedRes.json()) as { overallStatus: string };
    expect(updated.overallStatus).toBe("changes_requested");

    // A verdict can be taken back there as well.
    const verdictAfter = async (changes: object) => {
      const body = JSON.stringify({ decisions: [], ...changes });
      const res = await fetch(`${server.url}/api/review`, { method: "POST", body });
      const { nodes } = (await res.json()) as {
        nodes: Array<{ id: string; humanSignoff?: { action: string } }>;
      };
      return nodes.find(({ id }) => id === "retry-policy")?.humanSignoff?.action;
    };
    const nodeId = "retry-policy";
    expect(await verdictAfter({ nodeSignoffs: [{ nodeId, action: "accepted" }] })).toBe("accepted");
    expect(await verdictAfter({ clearNodeSignoffs: [{ nodeId }] })).toBeUndefined();
    expect(existsSync(path.join(cwd, ".planlens", "review.json"))).toBe(false);
  });

  it("POST /api/verify rejects non-localhost Origin with 403, rejects demo/readonly mode with 403, and rejects arbitrary cmd in body with 400", async () => {
    // 1. Demo mode rejects POST /api/verify with 403
    const demoDir = createTempDir();
    const demoServer = trackServer(await startServer({ cwd: demoDir, port: 0, demo: true }));
    const demoVerify = await fetch(`${demoServer.url}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "retry-policy" }),
    });
    expect(demoVerify.status).toBe(403);

    // 2. Real repo in readonly mode rejects POST /api/verify and POST /api/review with 403
    const repoDir = initTempGitRepo();
    const baseSha = git(repoDir, "rev-parse", "HEAD");
    const blueprint: Blueprint = {
      version: "1.0",
      title: "Verify Security Test",
      baseRef: baseSha,
      nodes: [
        {
          id: "core",
          title: "Core",
          summary: "Core module",
          expectedFiles: ["src/feature.ts"],
          verifyCmd: `node -e "console.log('verified-ok')"`,
        },
        {
          id: "no-cmd",
          title: "No Cmd",
          summary: "No verify command",
          expectedFiles: ["README.md"],
        },
      ],
      edges: [],
    };
    mkdirSync(path.join(repoDir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(repoDir, ".planlens", "blueprint.json"),
      JSON.stringify(blueprint, null, 2),
      "utf8",
    );

    const readonlyServer = trackServer(
      await startServer({ cwd: repoDir, port: 0, readonly: true }),
    );
    const roVerify = await fetch(`${readonlyServer.url}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "core" }),
    });
    expect(roVerify.status).toBe(403);
    const roReview = await fetch(`${readonlyServer.url}/api/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decisions: [] }),
    });
    expect(roReview.status).toBe(403);
    await readonlyServer.close();
    activeServers.pop();

    // 3. Normal real server security checks
    const realServer = trackServer(await startServer({ cwd: repoDir, port: 0 }));

    // Non-localhost Origin -> 403
    const evilOriginRes = await rawHttpRequest({
      port: realServer.port,
      method: "POST",
      path: "/api/verify",
      headers: {
        Host: `127.0.0.1:${realServer.port}`,
        Origin: "https://evil.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nodeId: "core" }),
    });
    expect(evilOriginRes.status).toBe(403);

    // Loaded by another website, which sends no Origin -> 403
    const crossSiteRes = await rawHttpRequest({
      port: realServer.port,
      method: "GET",
      path: "/api/state",
      headers: { Host: `127.0.0.1:${realServer.port}`, "Sec-Fetch-Site": "cross-site" },
    });
    expect(crossSiteRes.status).toBe(403);

    // A link on another website may still open the page itself
    const linkRes = await rawHttpRequest({
      port: realServer.port,
      method: "GET",
      path: "/",
      headers: {
        Host: `127.0.0.1:${realServer.port}`,
        "Sec-Fetch-Site": "cross-site",
        "Sec-Fetch-Mode": "navigate",
        "Sec-Fetch-Dest": "document",
      },
    });
    expect(linkRes.status).not.toBe(403);

    // Non-localhost Host -> 403
    const evilHostRes = await rawHttpRequest({
      port: realServer.port,
      method: "POST",
      path: "/api/verify",
      headers: {
        Host: "evil.example.com",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nodeId: "core" }),
    });
    expect(evilHostRes.status).toBe(403);

    // Arbitrary cmd in body -> 400
    const cmdInjectionRes = await fetch(`${realServer.url}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "core", cmd: "echo pwned" }),
    });
    expect(cmdInjectionRes.status).toBe(400);

    // Unknown nodeId -> 400
    const unknownNodeRes = await fetch(`${realServer.url}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "does-not-exist" }),
    });
    expect(unknownNodeRes.status).toBe(400);

    // Node without verifyCmd -> 400
    const noCmdRes = await fetch(`${realServer.url}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nodeId: "no-cmd" }),
    });
    expect(noCmdRes.status).toBe(400);

    // Valid { nodeId } executes blueprint's exact verifyCmd
    const okRes = await rawHttpRequest({
      port: realServer.port,
      method: "POST",
      path: "/api/verify",
      headers: {
        Host: `localhost:${realServer.port}`,
        Origin: `http://localhost:${realServer.port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ nodeId: "core" }),
    });
    expect(okRes.status).toBe(200);
    const okBody = JSON.parse(okRes.body) as {
      run: { nodeId: string; cmd: string; exitCode: number; outputTail: string };
    };
    expect(okBody.run.nodeId).toBe("core");
    expect(okBody.run.cmd).toBe(blueprint.nodes[0]!.verifyCmd);
    expect(okBody.run.exitCode).toBe(0);
    expect(okBody.run.outputTail).toContain("verified-ok");
    expect(existsSync(path.join(repoDir, ".planlens", "evidence.json"))).toBe(true);
  });

  it("GET /api/diff rejects path traversal (../etc/passwd) with 400", async () => {
    const cwd = createTempDir();
    const server = trackServer(await startServer({ cwd, port: 0, demo: true }));

    const traversal = await fetch(
      `${server.url}/api/diff?file=${encodeURIComponent("../etc/passwd")}`,
    );
    expect(traversal.status).toBe(400);

    const nestedTraversal = await fetch(
      `${server.url}/api/diff?file=${encodeURIComponent("src/../../etc/passwd")}`,
    );
    expect(nestedTraversal.status).toBe(400);

    const absolutePath = await fetch(
      `${server.url}/api/diff?file=${encodeURIComponent("/etc/passwd")}`,
    );
    expect(absolutePath.status).toBe(400);

    const missingFile = await fetch(`${server.url}/api/diff`);
    expect(missingFile.status).toBe(400);
  });

  it("real temp repo POST /api/review writes valid .planlens/review.json atomically and auto-computes overallStatus", async () => {
    const repoDir = initTempGitRepo();
    const baseSha = git(repoDir, "rev-parse", "HEAD");
    const statementA = "Keep API backwards-compatible with v1 clients.";
    const statementB = "Persist audit records for 90 days.";

    const blueprint: Blueprint = {
      version: "2.0",
      title: "Audit Log Rollout",
      baseRef: baseSha,
      nodes: [
        {
          id: "api",
          title: "API Layer",
          summary: "Emit audit events",
          expectedFiles: ["src/feature.ts"],
          assumptions: [
            {
              id: "a-compat",
              statement: statementA,
              risk: "high",
            },
            {
              id: "a-retention",
              statement: statementB,
              risk: "medium",
            },
          ],
        },
      ],
      edges: [],
    };
    mkdirSync(path.join(repoDir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(repoDir, ".planlens", "blueprint.json"),
      JSON.stringify(blueprint, null, 2),
      "utf8",
    );

    const server = trackServer(await startServer({ cwd: repoDir, port: 0 }));

    // Approve first assumption -> overallStatus should remain pending_review
    const partialRes = await fetch(`${server.url}/api/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decisions: [
          {
            assumptionId: "a-compat",
            nodeId: "api",
            statementHash: hashStatement(statementA),
            action: "approve",
          },
        ],
        generalNotes: "First decision",
      }),
    });
    expect(partialRes.status).toBe(200);
    const partialBody = (await partialRes.json()) as { overallStatus: string };
    expect(partialBody.overallStatus).toBe("pending_review");

    const reviewPath = path.join(repoDir, ".planlens", "review.json");
    expect(existsSync(reviewPath)).toBe(true);
    const partialReview = validateReview(JSON.parse(readFileSync(reviewPath, "utf8")));
    expect(partialReview.overallStatus).toBe("pending_review");
    expect(partialReview.blueprintVersion).toBe("2.0");
    expect(partialReview.decisions).toHaveLength(1);

    // Approve second assumption -> overallStatus should auto-compute as approved
    const fullRes = await fetch(`${server.url}/api/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decisions: [
          {
            assumptionId: "a-retention",
            nodeId: "api",
            statementHash: hashStatement(statementB),
            action: "approve",
          },
        ],
        generalNotes: "Looks good",
      }),
    });
    expect(fullRes.status).toBe(200);
    const fullBody = (await fullRes.json()) as { overallStatus: string };
    expect(fullBody.overallStatus).toBe("approved");

    const fullReview = validateReview(JSON.parse(readFileSync(reviewPath, "utf8")));
    expect(fullReview.overallStatus).toBe("approved");
    expect(fullReview.decisions).toHaveLength(2);
    expect(fullReview.generalNotes).toBe("Looks good");

    // Rejecting non-localhost Origin on POST /api/review
    const badOrigin = await rawHttpRequest({
      port: server.port,
      method: "POST",
      path: "/api/review",
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Origin: "https://attacker.local",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ decisions: [] }),
    });
    expect(badOrigin.status).toBe(403);
  });

  it("retries port + 1 on EADDRINUSE, broadcasts SSE updates, and serves static UI with SPA fallback", async () => {
    const cwd = createTempDir();
    const uiDir = createTempDir("planlens-ui-");
    writeFileSync(
      path.join(uiDir, "index.html"),
      "<!doctype html><html><body>SPA Root</body></html>",
      "utf8",
    );
    mkdirSync(path.join(uiDir, "assets"), { recursive: true });
    writeFileSync(path.join(uiDir, "assets", "app.js"), "console.log('planlens');", "utf8");

    const first = trackServer(await startServer({ cwd, port: 0, demo: true, uiDistDir: uiDir }));
    const second = trackServer(
      await startServer({ cwd, port: first.port, demo: true, uiDistDir: uiDir }),
    );
    expect(second.port).toBe(first.port + 1);

    // Static asset MIME type
    const jsRes = await fetch(`${first.url}/assets/app.js`);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-type")).toContain("javascript");
    expect(await jsRes.text()).toContain("planlens");

    // SPA fallback for client route
    const spaRes = await fetch(`${first.url}/nodes/retry-policy`);
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get("content-type")).toContain("text/html");
    expect(await spaRes.text()).toContain("SPA Root");

    // Unknown API route returns 404 JSON (not SPA index.html)
    const api404 = await fetch(`${first.url}/api/nonexistent`);
    expect(api404.status).toBe(404);

    // SSE stream receives update event when POST /api/review triggers broadcast
    const receivedEvent = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for SSE update event")),
        3000,
      );
      const req = http.get(`${first.url}/api/events`, (res) => {
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toContain("text/event-stream");
        let buf = "";
        res.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          if (buf.includes("event: update")) {
            clearTimeout(timeout);
            req.destroy();
            resolve(buf);
          }
        });
        // Trigger a review mutation once connected
        fetch(`${first.url}/api/review`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ decisions: [], generalNotes: "ping" }),
        }).catch(reject);
      });
      req.on("error", (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    expect(receivedEvent).toContain("event: update");
    expect(receivedEvent).toContain('"ts":');
  });

  it("enforces Host/Origin guards on GET /api/* routes and rejects wrong localhost port Origin on POST /api/review", async () => {
    const cwd = createTempDir();
    const server = trackServer(await startServer({ cwd, port: 0, demo: true }));

    const badHostState = await rawHttpRequest({
      port: server.port,
      method: "GET",
      path: "/api/state",
      headers: { Host: "evil.example.com" },
    });
    expect(badHostState.status).toBe(403);

    const badOriginState = await rawHttpRequest({
      port: server.port,
      method: "GET",
      path: "/api/state",
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Origin: "https://evil.example.com",
      },
    });
    expect(badOriginState.status).toBe(403);

    const badHostDiff = await rawHttpRequest({
      port: server.port,
      method: "GET",
      path: `/api/diff?file=${encodeURIComponent("src/payments/retryPolicy.ts")}`,
      headers: { Host: "evil.example.com" },
    });
    expect(badHostDiff.status).toBe(403);

    const badOriginDiff = await rawHttpRequest({
      port: server.port,
      method: "GET",
      path: `/api/diff?file=${encodeURIComponent("src/payments/retryPolicy.ts")}`,
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Origin: "https://evil.example.com",
      },
    });
    expect(badOriginDiff.status).toBe(403);

    const wrongPort = server.port === 3000 ? 3001 : 3000;
    const wrongPortReview = await rawHttpRequest({
      port: server.port,
      method: "POST",
      path: "/api/review",
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Origin: `http://localhost:${wrongPort}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ decisions: [] }),
    });
    expect(wrongPortReview.status).toBe(403);

    const portlessOriginReview = await rawHttpRequest({
      port: server.port,
      method: "POST",
      path: "/api/review",
      headers: {
        Host: `127.0.0.1:${server.port}`,
        Origin: "http://127.0.0.1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ decisions: [] }),
    });
    expect(portlessOriginReview.status).toBe(403);
  });

  it("returns 500 JSON error when .planlens/evidence.json is corrupt", async () => {
    const repoDir = initTempGitRepo();
    const baseSha = git(repoDir, "rev-parse", "HEAD");
    mkdirSync(path.join(repoDir, ".planlens"), { recursive: true });
    writeFileSync(
      path.join(repoDir, ".planlens", "blueprint.json"),
      JSON.stringify({
        version: "1.0",
        title: "Corrupt Evidence Test",
        baseRef: baseSha,
        nodes: [],
        edges: [],
      }),
      "utf8",
    );
    writeFileSync(path.join(repoDir, ".planlens", "evidence.json"), "{not valid json", "utf8");

    const server = trackServer(await startServer({ cwd: repoDir, port: 0 }));
    const res = await fetch(`${server.url}/api/state`);
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("evidence.json");
  });
});
