import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { proposeExamples } from "../src/engine/exampleStore.js";
import type { ExampleView } from "../src/engine/exampleViews.js";
import { type PlanlensServer, startServer } from "../src/server/httpServer.js";
import { createProject, type TestProject } from "./support/project.js";

const NODE = { id: "core", title: "Core", summary: "The core", expectedFiles: ["src/core.ts"] };
const HELLO = { title: "Says hi", run: `node -e "console.log('hi')"`, expect: { equals: "hi" } };

let project: TestProject;
const servers: PlanlensServer[] = [];
const registry = process.env.PLANLENS_REGISTRY_PATH;

beforeAll(() => {
  project = createProject([NODE]);
  process.env.PLANLENS_REGISTRY_PATH = `${project.dir}/.registry.json`;
});
afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.close();
});
afterAll(() => {
  if (registry === undefined) delete process.env.PLANLENS_REGISTRY_PATH;
  else process.env.PLANLENS_REGISTRY_PATH = registry;
  project.remove();
});

async function serve(options: { demo?: boolean; readonly?: boolean; cwd?: string } = {}) {
  const server = await startServer({
    cwd: project.dir,
    port: 0,
    disableAutoVerify: true,
    ...options,
  });
  servers.push(server);
  return server;
}

interface Answer {
  status: number;
  examples: ExampleView[];
  code?: string;
}

async function call(url: string, body?: object): Promise<Answer> {
  const res = await fetch(url, body ? { method: "POST", body: JSON.stringify(body) } : {});
  return { status: res.status, ...((await res.json()) as Omit<Answer, "status">) };
}

/** What was started in the background shows up in the table later. */
async function until(url: string, isThere: (examples: ExampleView[]) => boolean) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const { examples } = await call(url);
    if (isThere(examples)) return examples;
    if (Date.now() > deadline) throw new Error(JSON.stringify(examples, null, 2));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const named = (examples: ExampleView[], title: string) =>
  examples.find((example) => example.title === title)!;

describe("example API", () => {
  it("confirms what was read and then runs it, without running anything for a mere read", async () => {
    proposeExamples(project.dir, [
      {
        title: HELLO.title,
        check: { run: HELLO.run, expect: HELLO.expect },
        source: "agent",
      },
    ]);
    const server = await serve();
    const api = `${server.url}/api/examples`;
    const [proposed] = (await call(api)).examples;
    expect(proposed).toMatchObject({ isConfirmed: false, state: "not-run" });
    const id = proposed!.exampleId;

    const late = await call(api, { action: "confirm", items: [{ id, base: "00000000" }] });
    expect(late).toMatchObject({ status: 409, code: "stale-base" });
    expect((await call(api)).examples[0]).toMatchObject({ isConfirmed: false, state: "not-run" });

    const done = await call(api, { action: "confirm", items: [{ id, base: proposed!.base }] });
    expect(done.status).toBe(200);
    expect(done.examples[0]!.isConfirmed).toBe(true);
    await until(api, ([example]) => example!.state === "passed");
  });

  it("sets, keeps a proposal beside it, runs what is out of date and takes examples away", async () => {
    const server = await serve();
    const api = `${server.url}/api/examples`;
    const missing = await call(api, { action: "set", ...HELLO, title: "x", nodeId: "nope" });
    expect(missing).toMatchObject({ status: 404, code: "unknown" });
    const again = await call(api, { action: "set", ...HELLO });
    expect(again).toMatchObject({ status: 409, code: "unchanged" });

    const count = `node -e "console.log(require('fs').readFileSync('src/core.ts','utf8').length)"`;
    const added = await call(api, {
      action: "set",
      title: "Length",
      run: count,
      expect: { contains: ["20"] },
      nodeId: "core",
    });
    expect(named(added.examples, "Length")).toMatchObject({
      isConfirmed: true,
      paths: ["src/core.ts"],
      about: { nodeId: "core", title: "Core" },
    });
    await until(api, (now) => named(now, "Length").state === "passed");

    const writes = `node -e "require('fs').writeFileSync('src/out.txt', String(Math.random()))"`;
    await call(api, { action: "set", title: "Writes", run: writes, expect: {} });
    const before = await until(api, (now) => named(now, "Writes").whyNot === "writes");

    const length = named(before, "Length");
    const { exampleId: id } = length;
    const [next] = proposeExamples(project.dir, [
      { title: "Other", check: { run: "echo 1", expect: { equals: "1" } }, source: "agent" },
    ]);
    const { changeExample } = await import("../src/engine/exampleStore.js");
    changeExample(project.dir, {
      id,
      base: length.base,
      check: { run: count, expect: { contains: ["999"] } },
      source: "agent",
    });

    project.write("src/core.ts", "export const value = 2;\n");
    const ran = await call(api, { action: "run" });
    expect(ran.status).toBe(200);
    const now = named(ran.examples, "Length");
    expect(now).toMatchObject({ state: "failed", proposal: { state: "failed" } });
    expect(named(ran.examples, "Other").state).toBe("passed");
    expect(named(ran.examples, "Writes").result?.at).toBe(named(before, "Writes").result?.at);
    const state = (await (await fetch(`${server.url}/api/state`)).json()) as {
      live: { recentActivity: Array<{ kind: string }> };
    };
    expect(state.live.recentActivity.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining(["verify_start", "verify_done"]),
    );

    // The explanations in a state are texts, so it is asked for in a language.
    const explained = async (lang: string) => {
      const res = await fetch(`${server.url}/api/state?lang=${lang}`);
      const { examples } = (await res.json()) as { examples: ExampleView[] };
      return named(examples, "Length").result?.explanation ?? "";
    };
    expect(await explained("en")).toContain("should contain");
    expect(await explained("zh")).toContain("应该有");

    const manual = await call(api, { action: "manual-only", id, base: now.base, value: true });
    expect(named(manual.examples, "Length").whyNot).toBe("manual");
    const refused = named(manual.examples, "Length");
    const dropped = await call(api, { action: "drop", id, base: refused.base, what: "proposal" });
    expect(named(dropped.examples, "Length").proposal).toBeUndefined();
    const other = named(dropped.examples, "Other");
    expect(other.exampleId).toBe(next!.example.exampleId);
    const gone = await call(api, {
      action: "drop",
      id: other.exampleId,
      base: other.base,
      what: "example",
    });
    expect(gone.examples.map(({ title }) => title)).not.toContain("Other");
    expect((await call(api, { action: "run", ids: ["EX-999"] })).status).toBe(404);
  });

  it("ends a run when the server closes", async () => {
    const server = await serve();
    const slow = `node -e "setTimeout(() => {}, 60000)"`;
    const started = Date.now();
    await call(`${server.url}/api/examples`, {
      action: "set",
      title: "Slow",
      run: slow,
      expect: {},
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await servers.pop()!.close();
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("changes nothing when read-only or in the demo, which has examples of its own", async () => {
    const change = { action: "set", ...HELLO, title: "No" };
    const readonly = await serve({ readonly: true });
    const demo = await serve({ demo: true });
    for (const server of [readonly, demo]) {
      expect((await call(`${server.url}/api/examples`, change)).status).toBe(403);
    }
    const shown = (await call(`${demo.url}/api/examples`)).examples;
    expect(new Set(shown.map(({ state }) => state)).size).toBeGreaterThan(1);
    expect(shown.some(({ caught, isConfirmed }) => caught && !isConfirmed)).toBe(true);
    expect(shown.some(({ advice, result }) => advice && result?.explanation)).toBe(true);
    expect(shown.some(({ kind }) => kind === "http")).toBe(true);
  });

  it("is reached through the overview proxy", async () => {
    const other = createProject();
    try {
      const target = await serve({ cwd: other.dir });
      const overview = await serve();
      const { workspace } = (await (await fetch(`${target.url}/api/state`)).json()) as {
        workspace: { id: string };
      };
      const api = `${overview.url}/api/fleet/proxy/${workspace.id}/api/examples`;
      const done = await call(api, { action: "set", ...HELLO });
      expect(done).toMatchObject({ status: 200, examples: [{ title: HELLO.title }] });
      expect((await call(api)).examples).toHaveLength(1);
      // Let the run in the background end before its folder goes.
      await until(api, ([example]) => example!.state === "passed");
    } finally {
      while (servers.length > 0) await servers.pop()!.close();
      other.remove();
    }
  });
});
