import { execFile } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { type PlanlensServer, startServer } from "../src/server/httpServer.js";
import { createProject, type TestProject } from "./support/project.js";

const CHANGES = ["/api/review", "/api/rules", "/api/examples"];

let project: TestProject;
let server: PlanlensServer;
let overview: PlanlensServer;
let demo: PlanlensServer;
let target = "";
const registry = process.env.PLANLENS_REGISTRY_PATH;

beforeAll(async () => {
  project = createProject();
  process.env.PLANLENS_REGISTRY_PATH = `${project.dir}/.registry.json`;
  server = await startServer({ cwd: project.dir, port: 0 });
  overview = await startServer({ cwd: project.dir, port: 0, readonly: false });
  demo = await startServer({ cwd: project.dir, port: 0, demo: true });
  const state = await send(server, "GET", "/api/state");
  target = (JSON.parse(state.body) as { workspace: { id: string } }).workspace.id;
});
afterAll(async () => {
  for (const running of [server, overview, demo]) await running.close();
  if (registry === undefined) delete process.env.PLANLENS_REGISTRY_PATH;
  else process.env.PLANLENS_REGISTRY_PATH = registry;
  project.remove();
});

/** Without `fetch`, to which the test setup adds the Origin of the page. */
function send(
  { port }: PlanlensServer,
  method: string,
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (part) => {
        body += part;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on("error", reject);
    req.end(method === "GET" ? undefined : "{}");
  });
}

const originOf = ({ port }: PlanlensServer) => ({ Origin: `http://127.0.0.1:${port}` });

describe("who may change things", () => {
  it("refuses changes that do not come from the page, directly and through the proxy", async () => {
    const proxied = CHANGES.map((path) => `/api/fleet/proxy/${target}${path}`);
    for (const [running, paths] of [
      [server, CHANGES],
      [overview, proxied],
      [demo, [...CHANGES, ...proxied]],
    ] as const) {
      for (const url of paths) {
        const res = await send(running, "POST", url);
        expect(res.status, url).toBe(403);
        expect(res.body, url).toContain("网页");
      }
    }
    for (const path of CHANGES) {
      const fromPage = [originOf(server), { "Sec-Fetch-Site": "same-origin" }];
      for (const headers of fromPage) {
        expect((await send(server, "POST", path, headers)).status, path).not.toBe(403);
      }
    }
    // The demo stays unchanged even when its own page asks the overview to.
    for (const path of proxied) {
      expect((await send(demo, "POST", path, originOf(demo))).status, path).toBe(403);
    }
  });

  it("still lets the command line report what it does", async () => {
    // Not `project.cli`, which would block the server in this process.
    const cli = path.join(inject("compiledDir"), "cli.js");
    const args = [cli, "note", "working on it", "--port", String(server.port)];
    const { stdout } = await promisify(execFile)(process.execPath, args, { cwd: project.dir });
    expect(stdout).toContain("working on it");
  });

  it("cannot be framed by another site", async () => {
    for (const path of ["/", "/api/state", `/api/fleet/proxy/${target}/api/state`]) {
      const { headers } = await send(overview, "GET", path);
      expect(headers["x-frame-options"], path).toBe("DENY");
      expect(headers["content-security-policy"], path).toBe("frame-ancestors 'none'");
    }
  });
});
