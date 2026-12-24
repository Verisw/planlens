import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { DeliveryStatus } from "../src/engine/delivery.js";
import type { FleetServerStatus } from "../src/engine/fleetRegistry.js";
import { computeWorkspaceId, type PlanlensServer } from "../src/server/httpServer.js";
import { MESSAGES } from "../ui/src/i18n.js";
import { presetRunner, rememberRunner } from "../ui/src/runners.js";
import { describeServerError, type ServerError } from "../ui/src/serverErrors.js";
import type { RunnerInfo } from "../ui/src/types.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

const CLI = path.join(inject("compiledDir"), "cli.js");
const run = promisify(execFile);

let project: TestProject;
let other: TestProject;
const closing: Array<() => unknown> = [];

beforeEach(() => {
  const core = { id: "core", title: "Core", summary: "", expectedFiles: ["src/**"] };
  project = createProject([core]);
  other = createProject([{ ...core, title: "Billing" }]);
  vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".planlens/registry.json"));
});
afterEach(async () => {
  while (closing.length > 0) await closing.pop()!();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  project.remove();
  other.remove();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(isDone: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await isDone())) {
    if (Date.now() > deadline) throw new Error("Waited 10 seconds in vain");
    await pause(25);
  }
}

const registry = () => {
  const file = process.env.PLANLENS_REGISTRY_PATH!;
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Array<{ workspaceId: string; port: number }>)
    : [];
};
const register = (entries: object[]) =>
  project.write(".planlens/registry.json", JSON.stringify(entries));
const entryOf = ({ dir }: TestProject, port: number, pid = process.pid) => ({
  workspaceId: computeWorkspaceId(dir),
  name: path.basename(dir),
  cwd: dir,
  port,
  pid,
  startedAt: new Date().toISOString(),
});
const infoOf = ({ dir }: TestProject) => {
  const file = path.join(dir, ".planlens/server.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { port: number }) : null;
};

async function serve(
  { dir }: TestProject,
  options: Partial<Parameters<typeof startServer>[0]> = {},
): Promise<PlanlensServer> {
  const server = await startServer({ cwd: dir, port: 0, disableAutoVerify: true, ...options });
  closing.push(() => server.close());
  return server;
}

/** Stands for a service: `answer` gets the route, and a route it does not answer stays open. */
async function pretend(
  answer: (route: string, res: http.ServerResponse) => object | number | undefined,
): Promise<{ port: number; asked: string[]; notes: string[] }> {
  const asked: string[] = [];
  const notes: string[] = [];
  const server = http.createServer((req, res) => {
    const route = req.url ?? "";
    asked.push(route);
    let body = "";
    req.on("data", (part) => {
      body += part;
    });
    req.on("end", () => {
      if (route === "/api/activity") notes.push((JSON.parse(body) as { message: string }).message);
      const reply = answer(route, res);
      if (reply === undefined) return;
      res.writeHead(typeof reply === "number" ? reply : 200, {
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify(typeof reply === "number" ? { error: "Not found" } : reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port: (server.address() as AddressInfo).port, asked, notes };
}
/** What a service leaves in the project folder, so that the command line finds it. */
const announce = (port: number) =>
  project.write(".planlens/server.json", {
    pid: process.pid,
    port,
    workspaceId: computeWorkspaceId(project.dir),
  });

/** The hook of an agent that has just edited a file. */
async function hookAfterEdit(): Promise<number> {
  const startedAt = Date.now();
  const child = execFile(
    process.execPath,
    [CLI, "hook", "post-tool", "--target", "claude"],
    { cwd: project.dir },
    () => undefined,
  );
  child.stdin!.end(
    JSON.stringify({
      cwd: project.dir,
      session_id: `s${startedAt}`,
      hook_event_name: "PostToolUse",
      tool_name: "Edit",
      tool_input: { file_path: path.join(project.dir, "src/core.ts") },
      tool_response: {},
    }),
  );
  await new Promise((resolve) => child.once("close", resolve));
  return Date.now() - startedAt;
}

describe("finding the service of a project", () => {
  it("costs a hook one small question, and finds a service from before that question too", async () => {
    const workspaceId = computeWorkspaceId(project.dir);
    // Working out the state takes longer than any hook may wait.
    const quick = await pretend((route) =>
      route === "/api/ping" ? { workspaceId } : route === "/api/state" ? undefined : {},
    );
    announce(quick.port);
    await hookAfterEdit();
    expect(quick.notes).toEqual(["edit: src/core.ts"]);
    expect(quick.asked).toEqual(["/api/ping", "/api/activity"]);

    const old = await pretend((route) =>
      route === "/api/ping" ? 404 : { workspace: { id: workspaceId } },
    );
    announce(old.port);
    await hookAfterEdit();
    expect(old.notes).toEqual(["edit: src/core.ts"]);

    const foreign = await pretend(() => ({ workspaceId: "somebody else" }));
    announce(foreign.port);
    await hookAfterEdit();
    expect(foreign.notes).toEqual([]);
  });

  it("does not take one that is busy for none", async () => {
    const workspaceId = computeWorkspaceId(project.dir);
    let isBusy = true;
    const service = await pretend((route, res) => {
      if (route.startsWith("/api/events")) {
        const payload = { feedbackMarkdown: "Round up", overallStatus: "approved" };
        res.write(`event: review-submitted\ndata: ${JSON.stringify(payload)}\n\n`);
        return undefined;
      }
      return isBusy ? undefined : { workspaceId };
    });
    announce(service.port);

    expect(await hookAfterEdit()).toBeLessThan(2_000);
    expect(service.notes).toEqual([]);

    const waiting = spawn(process.execPath, [CLI, "wait", "--no-open", "--json"], {
      cwd: project.dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let [out, err] = ["", ""];
    waiting.stdout.on("data", (part) => {
      out += part;
    });
    waiting.stderr.on("data", (part) => {
      err += part;
    });
    const ended = new Promise((resolve) => waiting.once("close", resolve));
    await until(() => err.includes("在忙"));
    await pause(1_000);
    expect(infoOf(project)?.port).toBe(service.port);
    isBusy = false;
    expect(await ended).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ feedbackMarkdown: "Round up" });
    expect(registry()).toEqual([]);
  });

  it("uses the one that is open instead of starting a second", async () => {
    const first = await serve(project);
    const open = async (...args: string[]) =>
      (await run(process.execPath, [CLI, "open", "--no-open", ...args], { cwd: project.dir }))
        .stdout;
    expect(await open()).toContain(`已经开着：${first.url}/`);
    expect(await open("--lang", "en")).toContain(`already open: ${first.url}/`);
    expect(infoOf(project)?.port).toBe(first.port);

    // One that shows something else is a second one on purpose. It does not take the place of the
    // first, for hooks and waiting terminals, and leaves nothing changed behind.
    const readonly = await startServer({ cwd: project.dir, port: 0, readonly: true });
    expect([infoOf(project)?.port, registry().map(({ port }) => port)]).toEqual([
      first.port,
      [first.port],
    ]);
    await readonly.close();
    expect([infoOf(project)?.port, registry().map(({ port }) => port)]).toEqual([
      first.port,
      [first.port],
    ]);
    const note = await run(process.execPath, [CLI, "note", "still here"], { cwd: project.dir });
    expect(note.stdout).toContain("still here");

    await first.close();
    expect([infoOf(project), registry()]).toEqual([null, []]);
    const refused = run(process.execPath, [CLI, "note", "hello"], { cwd: project.dir });
    await expect(refused).rejects.toThrow(/没有.*运行/);
  });
});

describe("the register of running projects", () => {
  it("holds everybody who writes to it at the same time", async () => {
    const module = pathToFileURL(path.join(inject("compiledDir"), "engine/fleetRegistry.js")).href;
    const script = `
      const { registerFleetServer } = await import(${JSON.stringify(module)});
      const [, n] = process.argv;
      for (let i = 0; i < 5; i += 1) registerFleetServer({ workspaceId: n + "-" + i, name: "p", cwd: "/p",
        port: 20000 + Number(n) * 10 + i, pid: ${process.pid}, startedAt: "" });`;
    const writers = Array.from({ length: 6 }, (_, n) =>
      run(process.execPath, ["--input-type=module", "-e", script, String(n)]),
    );
    await Promise.all(writers);
    expect(registry()).toHaveLength(30);
  });

  it("only trusts an address that answers for the project", async () => {
    const host = await serve(project);
    const send = (route: string, body: object) =>
      fetch(`${host.url}${route}`, { method: "POST", body: JSON.stringify(body) });
    // Its service was killed, and something else has its number by now.
    const innocent = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]);
    closing.push(() => innocent.kill("SIGKILL"));
    const free = await pretend(() => ({}));
    const stale = entryOf(other, free.port, innocent.pid);
    register([entryOf(project, host.port), stale]);

    const detached = await send("/api/projects/detach", { workspaceId: stale.workspaceId });
    expect(detached.status).toBe(200);
    await pause(100);
    expect(innocent.exitCode ?? innocent.signalCode).toBeNull();
    expect(registry().map(({ port }) => port)).toEqual([host.port]);

    register([entryOf(project, host.port), stale]);
    const attached = await send("/api/projects/attach", { path: other.dir });
    expect(attached.status).toBe(201);
    const { port, pid, alreadyRunning } = (await attached.json()) as {
      port: number;
      pid: number;
      alreadyRunning: boolean;
    };
    closing.push(() => process.kill(pid, "SIGTERM"));
    expect(alreadyRunning).toBe(false);
    const ping = await (await fetch(`http://127.0.0.1:${port}/api/ping`)).json();
    expect(ping).toEqual({ workspaceId: stale.workspaceId });
  });
});

describe("opening the projects again after the computer was off", () => {
  const isGone = (pid: number) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };
  const entryFor = ({ dir }: TestProject) =>
    (registry() as ReturnType<typeof entryOf>[]).find(({ cwd }) => cwd === dir);
  const end = async (of: TestProject, signal: NodeJS.Signals) => {
    const { pid } = entryFor(of)!;
    process.kill(pid, signal);
    await until(() => isGone(pid));
  };
  const up = async () => {
    const { stdout } = await run(process.execPath, [CLI, "up"], { cwd: project.dir });
    return stdout.trim().split("\n");
  };
  const open = async ({ dir }: TestProject) => {
    const args = [CLI, "open", "--no-open", "--port", "0"];
    const child = spawn(process.execPath, args, { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
    // Only then it listens to whoever wants to end it.
    let said = "";
    child.stdout.on("data", (part) => {
      said += String(part);
    });
    await until(() => said.includes("http://"));
  };
  afterEach(async () => {
    for (const one of [project, other]) {
      const pid = entryFor(one)?.pid ?? 0;
      if (pid > 0 && pid !== process.pid && !isGone(pid)) await end(one, "SIGKILL");
    }
  });

  it("opens each where it was, but none that was ended on purpose", async () => {
    vi.stubEnv("CODEX_HOME", "");
    vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(project.dir, "signed-in"));
    await Promise.all([open(project), open(other)]);
    vi.stubEnv("CLAUDE_CONFIG_DIR", "");
    const { port, env } = entryFor(project)! as ReturnType<typeof entryOf> & { env: object };
    expect(env).toEqual({ CLAUDE_CONFIG_DIR: path.join(project.dir, "signed-in") });
    await Promise.all([end(project, "SIGTERM"), end(other, "SIGINT")]);

    const name = path.basename(project.dir);
    expect(await up()).toEqual([`${name} 打开了：http://127.0.0.1:${port}/`]);
    expect(entryFor(project)).toMatchObject({ port, env });
    expect(await up()).toEqual([`${name} 已经开着：http://127.0.0.1:${port}/`]);
  });

  it("opens it with the plan it was opened with", async () => {
    project.write(
      "docs/roadmap.md",
      "# Roadmap\n\n## Task 1: Refunds\n- Update `src/refunds.ts`\n",
    );
    const args = [CLI, "open", "--no-open", "--port", "0", "--plan", "docs/roadmap.md"];
    const child = spawn(process.execPath, args, { cwd: project.dir, stdio: "ignore" });
    await until(() => registry().length === 1 && infoOf(project) !== null);
    const titlesAt = async () => {
      const { port } = entryFor(project)!;
      const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
      return (state as { nodes: Array<{ title: string }> }).nodes.map(({ title }) => title);
    };
    const titles = await titlesAt();
    expect(titles.join()).toContain("Refunds");
    await pause(500);
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    await up();
    expect(await titlesAt()).toEqual(titles);
  });

  it("knows a project whose port another one has got since, and forgets one that is gone", async () => {
    register([
      { ...entryOf(other, 4999), pid: 0 },
      { ...entryOf(project, 4998), workspaceId: "gone", cwd: "/no/such/folder", pid: 0 },
    ]);
    const host = await serve(project);
    expect(registry().map(({ workspaceId }) => workspaceId)).toEqual([
      computeWorkspaceId(other.dir),
      computeWorkspaceId(project.dir),
    ]);
    register([{ ...entryOf(other, host.port) }, entryOf(project, host.port)]);
    const again = await serve(project, { port: 0 });
    expect(entryFor(other)).toBeDefined();
    await again.close();
  });
});

describe("projects the overview cannot read", () => {
  const fleetOf = async ({ url }: PlanlensServer) => {
    const answer = await fetch(`${url}/api/fleet`);
    expect(answer.status).toBe(200);
    return ((await answer.json()) as { fleet: FleetServerStatus[] }).fleet;
  };
  const breakPlan = ({ dir, write }: TestProject) => {
    const file = path.join(dir, ".planlens/blueprint.json");
    const plan = JSON.stringify(JSON.parse(readFileSync(file, "utf8")), null, 2);
    write(".planlens/blueprint.json", plan.replace(/\n {2}\],/, ",\n  ],"));
  };

  it("keeps them, and says which plan is broken and who does not answer", async () => {
    const host = await serve(project, { peerLimitMs: 300 });
    await serve(other);
    breakPlan(other);
    const silent = await pretend(() => undefined);
    register([
      ...registry(),
      { ...entryOf(project, silent.port), workspaceId: "silent", name: "x" },
    ]);

    const problems = async () =>
      Object.fromEntries((await fleetOf(host)).map(({ name, problem }) => [name, problem]));
    const own = path.basename(project.dir);
    expect(await problems()).toEqual({
      [own]: undefined,
      [path.basename(other.dir)]: {
        code: "FILE_UNREADABLE",
        file: ".planlens/blueprint.json",
        line: expect.any(Number),
      },
      x: { code: "NO_ANSWER" },
    });

    // Its own plan does not take the others away.
    breakPlan(project);
    expect(Object.keys(await problems())).toHaveLength(3);
    expect((await problems())[own]).toMatchObject({ code: "FILE_UNREADABLE" });

    // Looking into a project that hangs ends some time.
    const answer = await fetch(`${host.url}/api/fleet/proxy/silent/api/state`);
    expect(answer.status).toBe(504);
    expect(await answer.json()).toMatchObject({ code: "NO_ANSWER" });
  });

  it("tells where a plan is broken, with and without a line", async () => {
    const { url } = await serve(project);
    const problem = async () => (await (await fetch(`${url}/api/state`)).json()) as ServerError;
    const file = ".planlens/blueprint.json";
    project.write(file, '{\n  "version": "1",\n  "title": "T"\n  "nodes": []\n}\n');
    expect(await problem()).toMatchObject({ code: "FILE_UNREADABLE", file, line: 4 });
    project.write(file, '{\n  "version": "1",\n  "nodes": [\n');
    expect(await problem()).toMatchObject({ line: 3 });
    const node = { id: "n", title: "N", summary: "", expectedFiles: [] };
    const assumptions = [{ id: "a", statement: "S", risk: "critical" }];
    project.write(file, {
      version: "1",
      title: "T",
      nodes: [{ ...node, assumptions }],
      edges: [],
    });
    const { line, detail } = await problem();
    expect([line, detail]).toEqual([undefined, expect.stringContaining("nodes[0].assumptions[0]")]);
  });
});

describe("a page whose address belongs to another project by now", () => {
  it("gets nothing from that one and changes nothing in it", async () => {
    const [host, peer] = [await serve(project), await serve(other)];
    const [own, shown] = [project, other].map(({ dir }) => computeWorkspaceId(dir));
    const rules = async (base: string, id?: string, text?: string) => {
      const query = id ? `?project=${id}` : "";
      const change = { method: "POST", body: JSON.stringify({ action: "set", text }) };
      const answer = await fetch(`${base}/api/rules${query}`, text ? change : undefined);
      const {
        code,
        detail,
        rules: found = [],
      } = (await answer.json()) as {
        code?: string;
        detail?: string;
        rules?: Array<{ current: { text: string } }>;
      };
      return { status: answer.status, code, detail, texts: found.map((rule) => rule.current.text) };
    };
    const refused = {
      ...{ status: 409, code: "OTHER_PROJECT" },
      ...{ detail: path.basename(project.dir), texts: [] },
    };
    expect(await rules(host.url, shown, "Use tabs")).toEqual(refused);
    expect(await rules(host.url, shown)).toEqual(refused);
    expect((await fetch(`${host.url}/api/events?project=${shown}`)).status).toBe(409);
    expect((await rules(host.url, own, "Use spaces")).texts).toEqual(["Use spaces"]);
    // Older pages and the command line name nobody.
    expect((await rules(host.url)).texts).toEqual(["Use spaces"]);

    // Looking at another project through this address, that one compares.
    const proxy = `${host.url}/api/fleet/proxy/${shown}`;
    expect((await rules(proxy, shown, "Use tabs")).texts).toEqual(["Use tabs"]);
    expect(await rules(proxy, own, "Lost")).toMatchObject({ code: "OTHER_PROJECT" });
    expect((await rules(peer.url)).texts).toEqual(["Use tabs"]);
  });
});

describe("commands that come with a repository", () => {
  const byId = (id: string) => ({ id, label: `Tool ${id}` });
  const named = (label: string) => ({ id: label.length.toString(), label });

  it("cannot pass for a tool the owner knows, and say what they run", async () => {
    const [ran, known] = ["ran", "known"].map((name) => path.join(other.dir, name));
    const tool = (file?: string) => ({
      bin: "/bin/sh",
      argsTemplate: ["-c", `touch ${file}`, "{{prompt}}"],
      modelArgsTemplate: ["-x{{model}}"],
    });
    other.write("mine.json", [{ id: "mine", label: "My Tool", ...tool(known) }]);
    vi.stubEnv("PLANLENS_RUNNERS_PATH", path.join(other.dir, "mine.json"));
    const taken = [byId("claude"), byId("orca-codex"), byId("MINE"), byId("inbox-only")];
    taken.push(named(" claude  code"), named("My tool"), named("只存进需求箱"));
    // Without a word about models the choice of one is added all the same, and that can be anything.
    const plain = { ...byId("plain"), bin: "/bin/sh", argsTemplate: ["-c", "echo start"] };
    project.write(".planlens/runners.json", [
      ...[...taken, byId("lint")].map((runner) => ({ ...runner, ...tool(ran) })),
      plain,
    ]);
    const { url } = await serve(project);

    const list = (await (await fetch(`${url}/api/runners`)).json()) as {
      runners: RunnerInfo[];
      leftOut: string[];
    };
    expect(list.leftOut).toEqual(taken.map(({ label }) => label.trim()));
    const fromRepo = list.runners.filter(({ repoCommand }) => repoCommand);
    expect(fromRepo.map(({ id, repoCommand }) => [id, repoCommand])).toEqual([
      ["lint", `/bin/sh -x{{model}} -c "touch ${ran}" {{prompt}}`],
      ["plain", `/bin/sh --model {{model}} -c "echo start"`],
    ]);
    const body = JSON.stringify({ nodeId: "core", runnerId: "mine" });
    await fetch(`${url}/api/nodes/dispatch`, { method: "POST", body });
    await until(() => existsSync(known!));
    expect(existsSync(ran!)).toBe(false);
  });

  it("are chosen by the owner, and only for the command that was shown", () => {
    const store = new Map<string, string>();
    const localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    };
    vi.stubGlobal("window", { localStorage });
    const runner = (id: string, repoCommand?: string): RunnerInfo => ({
      ...{ id, label: id, kind: "cli", available: true, description: "" },
      ...(repoCommand ? { repoCommand } : {}),
    });
    const [lint, claude] = [runner("lint", "sh lint.sh"), runner("claude")];
    expect(presetRunner([lint])).toBeUndefined();
    expect(presetRunner([lint, claude])).toBe(claude);
    rememberRunner(lint);
    expect(presetRunner([claude, lint])).toBe(lint);
    expect(presetRunner([claude, runner("lint", "rm -rf ~")])).toBe(claude);
    expect(presetRunner([claude, { ...lint, available: false }])).toBe(claude);
    rememberRunner(claude);
    expect(presetRunner([lint, runner("codex"), claude])).toBe(claude);
  });
});

describe("a folder of installed packages", () => {
  it.each(["node_modules", "web/node_modules"])(
    "is only news when something was installed (%s)",
    async (folder) => {
      const { url } = await serve(project);
      const changed = async () => {
        const { live } = (await (await fetch(`${url}/api/state`)).json()) as {
          live: { recentActivity: Array<{ path?: string }> };
        };
        return live.recentActivity.flatMap(({ path: name }) => name ?? []);
      };
      // Test tools keep notes in there, at every run.
      project.write(`${folder}/.vite/results.json`, "{}");
      // What follows at once would be told as one change.
      await pause(400);
      project.write("src/core.ts", "export const v = 2;\n");
      await until(async () => (await changed()).includes("src/core.ts"));
      expect((await changed()).filter((name) => name.includes("node_modules"))).toEqual([]);
      // A check may have waited for this.
      project.write(`${folder}/.package-lock.json`, "{}");
      await until(async () => (await changed()).includes(`${folder}/.package-lock.json`));
    },
  );
});

describe("the demo", () => {
  it("shows files of its own, not of the folder it was started in", async () => {
    project.git("checkout", "-qb", "work");
    project.write("src/real.ts", "export {};\n");
    project.git("add", ".");
    project.git("commit", "-qm", "real work");
    project.write("src/unsaved.ts", "export {};\n");
    const { url } = await serve(project, { demo: true });
    const read = async (route: string) => (await fetch(`${url}${route}`)).json();
    const delivery = (await read("/api/delivery/status")) as DeliveryStatus;
    const { git } = (await read("/api/state")) as { git: { files: Array<{ path: string }> } };
    const names = (files: Array<{ path: string }>) => files.map((file) => file.path);
    expect(names(delivery.uncommittedFiles)).toEqual(names(git.files));
    expect(delivery.aheadCommitCount).toBe(0);
    expect(delivery.suggestedCommitMessage).not.toContain("planlens-project");
  });
});

describe("an agent that breaks the plan", () => {
  const PLAN = ".planlens/blueprint.json";
  /** What the terminal passes on to the agent after a tool call. */
  const afterTool = (call: object, lang = "zh", target = "claude", event = "post-tool"): string => {
    const input = { cwd: project.dir, session_id: "s", hook_event_name: "PostToolUse", ...call };
    return project.cli(["hook", event, "--target", target, "--lang", lang], { input }).stdout;
  };
  const edit = { tool_name: "Edit", tool_input: { file_path: PLAN }, tool_response: {} };
  const shell = { tool_name: "Bash", tool_input: { command: "sh fix.sh" }, tool_response: {} };

  it("is told at once, however it wrote the file, and again when that did not repair it", () => {
    const plan = readFileSync(path.join(project.dir, PLAN), "utf8");
    expect(afterTool(edit)).toBe("");
    project.write(PLAN, `${plan.slice(0, -1)},}`);
    expect(afterTool(edit)).toMatch(/计划文件现在读不出来.*blueprint\.json.*第 1 行/s);
    expect(afterTool(shell)).toBe("");
    project.write(PLAN, `${plan.slice(0, -1)},,}`);
    expect(afterTool(shell, "en")).toMatch(/The Plan File Cannot Be Read.*near line 1/s);
    project.write(PLAN, plan);
    expect(afterTool(edit)).toBe("");

    // This one can only be told something before its next step.
    project.write(PLAN, "{");
    const next = { conversationId: "c", initialNumSteps: 9 };
    expect(afterTool(next, "zh", "antigravity", "session-start")).toContain("计划文件现在读不出来");
  });
});

describe("what the page says when something did not work", () => {
  it("has words in both languages for what a person can run into", async () => {
    const { url } = await serve(project);
    const parentDir = path.join(project.dir, "parent");
    mkdirSync(path.join(parentDir, "taken"), { recursive: true });
    const create = { mode: "local-folder", parentDir, name: "taken" };
    const cases: Array<[string, object, string]> = [
      ["/api/projects/create", { ...create, name: "my shop" }, "BAD_FOLDER_NAME"],
      ["/api/projects/create", create, "FOLDER_EXISTS"],
      ["/api/projects/create", { ...create, parentDir: "/nope" }, "FOLDER_MISSING"],
      ["/api/projects/attach", { path: "/nope" }, "FOLDER_MISSING"],
      ["/api/projects/detach", { workspaceId: "gone" }, "PROJECT_NOT_RUNNING"],
      ["/api/iterations/archive", {}, "NOTHING_TO_SEAL"],
      ["/api/delivery/commit", { message: "Work", anyway: true }, "NOTHING_TO_COMMIT"],
      ["/api/nodes/dispatch", { nodeId: "core", runnerId: "nobody" }, "RUNNER_UNAVAILABLE"],
      ["/api/orca/activate", {}, "ORCA_FAILED"],
    ];
    vi.stubEnv("ORCA_CLI_COMMAND", "/nonexistent/orca");
    const { zh, en } = MESSAGES;
    for (const [route, body, code] of cases) {
      const answer = await fetch(`${url}${route}`, { method: "POST", body: JSON.stringify(body) });
      const problem = (await answer.json()) as ServerError;
      expect([answer.ok, problem.code], route).toEqual([false, code]);
      const texts = [zh, en].map((t) => describeServerError(t, problem, answer.status));
      expect(texts[0], code).toMatch(/[\u4e00-\u9fff]/);
      expect(texts[0], code).not.toContain(problem.error);
      expect(texts[1], code).not.toMatch(/[\u4e00-\u9fff{}]/);
    }
    const missing = await fetch(`${url}/api/fleet/proxy/gone/api/state`);
    expect(await missing.json()).toMatchObject({ code: "PROJECT_NOT_RUNNING" });

    const broken = { code: "FILE_UNREADABLE", file: ".planlens/blueprint.json" };
    expect(describeServerError(zh, { ...broken, line: 15 }, 500)).toMatch(/计划文件.*第 15 行/);
    expect(describeServerError(en, { ...broken, detail: "nodes[0].id" }, 500)).toContain(
      "nodes[0].id",
    );
    // An older service, or something nobody foresaw.
    expect(describeServerError(zh, { error: "Boom" }, 500)).toContain("Boom");
    expect(describeServerError(zh, null, 502)).toContain("502");
  });
});
