import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import { buildResumeBrief, renderResume } from "../src/engine/resume.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

const PLAN = ".planlens/blueprint.json";

let project: TestProject;
let server: Awaited<ReturnType<typeof startServer>> | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  project.remove();
});

const look = () => loadWorkspaceSnapshot(project.dir);
const states = async () =>
  Object.fromEntries((await look()).nodes.map(({ id, humanState }) => [id, humanState]));
const commit = (message: string) => {
  project.git("add", ".");
  project.git("commit", "-m", message);
};

const PART = { summary: "One sentence.", existing: true };
const LOGIN = { ...PART, id: "login", title: "登录", expectedFiles: ["src/login/**"] };
const ORDERS = { ...PART, id: "orders", title: "订单", expectedFiles: ["src/orders/**"] };
const REFUND = {
  ...PART,
  id: "refund",
  title: "退款",
  expectedFiles: ["src/refund/**"],
  existing: false,
};
const MAP = {
  title: "订单后台",
  goal: "店长自己查单",
  nodes: [LOGIN, ORDERS, REFUND],
  edges: [
    { from: "login", to: "orders", label: "先登录才能查单" },
    { from: "orders", to: "refund", label: "先找到订单才能退" },
  ],
};
const draw = (map: object = MAP) => project.cli(["map", "set"], { input: map });

/** An older project that has just been added: all of it is committed, and there is no plan yet. */
const openOldProject = () => {
  project = createProject();
  project.write("src/login/index.ts", "export const login = 1;\n");
  project.write("src/orders/list.ts", "export const list = 1;\n");
  project.write("src/orders/export.ts", "export const file = 1;\n");
  commit("login and orders");
  project.write(PLAN, { version: "1", title: path.basename(project.dir), nodes: [], edges: [] });
};

describe("a map of what an older project already does", () => {
  it("asks nothing of the owner, and says of nothing built that it has not begun", async () => {
    openOldProject();
    const { stdout, status } = draw();
    expect(status, stdout).toBe(0);
    expect(stdout).toContain("已有 2 块，没做完的 1 块，依赖 2 条");

    const snapshot = await look();
    expect(await states()).toEqual({ login: "existing", orders: "existing", refund: "waiting" });
    expect(snapshot.attention.now).toEqual([]);
    expect(snapshot.scopeDriftFiles).toEqual([]);
    expect(snapshot.edges).toHaveLength(2);
    const { title, goal, baseRef } = snapshot.blueprint;
    expect({ title, goal, baseRef }).toEqual({
      title: "订单后台",
      goal: "店长自己查单",
      baseRef: project.git("rev-parse", "HEAD").trim(),
    });
    expect(project.cli(["status"]).stdout).toMatch(/^没有事等你\n/);
  });

  it("marks what is changed from then on, and calls none of it outside of the plan", async () => {
    openOldProject();
    draw();
    project.write("src/orders/list.ts", "export const list = 2;\n");
    project.write("tools/seed.ts", "export const seed = 1;\n");
    const { nodes, scopeDriftFiles, attention } = await look();
    const marks = nodes.map(({ changedSinceAccepted }) => changedSinceAccepted === true);
    expect(marks).toEqual([false, true, false]);
    expect(await states()).toMatchObject({ orders: "existing", refund: "waiting" });
    expect([scopeDriftFiles, attention.now]).toEqual([[], []]);

    // While somebody builds a milestone, what lies outside of all of them shows.
    project.write("src/refund/index.ts", "export const refund = 1;\n");
    expect((await look()).scopeDriftFiles.map((file) => file.path)).toEqual(["tools/seed.ts"]);
    const plan = project.json<{ nodes: Array<{ id: string }> }>(PLAN);
    const checked = plan.nodes.map((it) =>
      it.id === "refund" ? { ...it, verifyCmd: "true" } : it,
    );
    project.write(PLAN, { ...plan, nodes: checked });
    expect(project.cli(["verify", "refund"]).status).toBe(0);
    expect(await states()).toMatchObject({ refund: "checked" });
    expect((await look()).scopeDriftFiles).toEqual([]);
  });

  it("does not get in the way of new work on the same files", async () => {
    openOldProject();
    draw();
    const plan = project.json<{ nodes: object[] }>(PLAN);
    const filter = { id: "filter", title: "按店筛选", summary: "", verifyCmd: "true" };
    const expectedFiles = ["src/orders/list.ts", "src/orders/filter.ts"];
    project.write(PLAN, { ...plan, nodes: [{ ...filter, expectedFiles }, ...plan.nodes] });
    project.write("src/orders/list.ts", "export const list = 2;\n");
    // It lists that file as well as the part does, and is the one somebody works on.
    expect(await states()).toMatchObject({ filter: "in_progress", orders: "existing" });
    const orders = (await look()).nodes.find(({ id }) => id === "orders")!;
    expect(orders.changedSinceAccepted).toBeUndefined();
    expect(orders.sharedFileUpdates).toMatchObject([{ nodeId: "filter" }]);
  });

  it("turns red when one of its parts breaks", async () => {
    openOldProject();
    const check = "node .planlens/check.cjs";
    project.write(
      ".planlens/check.cjs",
      `process.exit(require("node:fs").readFileSync("src/orders/list.ts", "utf8").includes("bug") ? 1 : 0);`,
    );
    const drawn = draw({ ...MAP, nodes: [LOGIN, { ...ORDERS, verifyCmd: check }, REFUND] });
    expect(drawn.stdout).toContain("有 1 条检查还没在这里跑过");
    expect(project.cli(["verify", "orders"]).status).toBe(0);
    expect((await look()).nodes[1]!.checks.level).toBe("self");

    project.write("src/orders/list.ts", "export const bug = 1;\n");
    expect(project.cli(["verify", "orders"]).status).not.toBe(0);
    const { attention } = await look();
    expect(attention.now).toMatchObject([{ kind: "failing", nodeId: "orders" }]);
    expect(project.cli(["status"]).stdout).toMatch(/^1 个做好的东西现在没过/);
  });

  it("tells agents what is there, without calling it accepted or open", async () => {
    openOldProject();
    draw();
    const brief = await buildResumeBrief(project.dir, { locale: "zh" });
    expect(brief.progress).toEqual({ accepted: 0, done: 0, total: 1 });
    expect(brief.openNodes.map(({ id }) => id)).toEqual(["refund"]);
    const text = renderResume(brief, "zh");
    expect(text).toContain("进度：1 个里程碑，做完 0 个");
    expect(text).toMatch(/已经做好的[\s\S]*orders：订单/);
    const delivery = await getDeliveryStatus(project.dir, await look(), "zh");
    expect([delivery.doneCount, delivery.totalNodes]).toEqual([0, 1]);
  });
});

describe("what a map may say", () => {
  const refuse = (map: object, why: string | RegExp) => {
    const before = project.json(PLAN);
    const { stderr, status } = draw(map);
    expect(status, stderr).toBe(1);
    expect(stderr).toMatch(/^没有写入。/);
    expect(stderr).toMatch(why);
    expect(project.json(PLAN)).toEqual(before);
  };
  const withNodes = (...nodes: object[]) => ({ nodes, edges: [] });

  it("is checked against the commit before anything is stored", () => {
    openOldProject();
    project.write("src/draft/new.ts", "export const draft = 1;\n");
    refuse(
      withNodes({ ...LOGIN, expectedFiles: ["src/auth/**"] }),
      /找不到这些块的代码：“登录”（src\/auth/,
    );
    refuse(withNodes({ ...LOGIN, expectedFiles: ["src/draft/**"] }), /代码还没提交/);
    refuse(withNodes({ ...LOGIN, existing: undefined }), /“登录”没有写 existing/);
    refuse(withNodes(LOGIN, LOGIN), /Duplicate node id/);
    refuse(withNodes(), /一块都没有/);
    refuse({ nodes: [LOGIN], edges: [{ from: "login", to: "pay" }] }, /unknown node "pay"/);
    const circle = { from: "orders", to: "login" };
    refuse({ ...MAP, edges: [...MAP.edges, circle] }, /绕成了圈：login → orders → login/);
    const asked = { id: "a", statement: "?", risk: "low" };
    refuse(withNodes({ ...LOGIN, assumptions: [asked] }), /不要再写 assumptions/);
    const many = Array.from({ length: 21 }, (_, i) => ({ ...LOGIN, id: `p${i}` }));
    refuse(withNodes(...many), /21 块，太多了/);
    expect(project.cli(["map", "set"], { input: "{ nodes" }).status).toBe(1);
  });

  it("names the folders it leaves out, but not tests and documents", () => {
    openOldProject();
    project.write("src/report/daily.py", "print(1)\n");
    project.write("src/report/daily.test.ts", "export {};\n");
    project.write("docs/plan.md", "- [ ] nothing\n");
    commit("reports");
    const { stdout } = draw();
    expect(stdout).toMatch(/有 3 个不在任何一块里，主要在 .*src\/report（1 个）/);
    expect(stdout).not.toContain("docs");
  });

  it("takes what is still to be built without files, and lets it be corrected", async () => {
    openOldProject();
    const { expectedFiles: _, ...vague } = REFUND;
    expect(draw(withNodes(LOGIN, vague)).status).toBe(0);
    expect((await look()).nodes[1]).toMatchObject({ expectedFiles: [], humanState: "waiting" });
    refuse(
      withNodes({ ...LOGIN, expectedFiles: undefined }),
      /“登录”已经做好了，要在 expectedFiles/,
    );

    draw(withNodes(LOGIN, { ...REFUND, title: "整单退款" }));
    expect((await look()).nodes[1]!.title).toBe("整单退款");
    // Once somebody builds it, it is a milestone like any other.
    project.write("src/refund/index.ts", "export const refund = 1;\n");
    const summary = "整单退，也能退一部分。";
    draw(withNodes(LOGIN, { ...REFUND, title: "又一个名字", summary, verifyCmd: "node -e 0" }));
    // Its examples go by the title. The rest can be corrected.
    const refund = {
      title: "整单退款",
      summary,
      verifyCmd: "node -e 0",
      humanState: "in_progress",
    };
    expect((await look()).nodes.at(-1)).toMatchObject(refund);
  });

  it("explains how to write one", () => {
    openOldProject();
    for (const args of [["map"], ["map", "set"]]) {
      const { stdout, status } = project.cli(args);
      expect([status, stdout.includes("planlens map set <<'JSON'")]).toEqual([0, true]);
    }
  });

  it("replaces an earlier map, but nothing that is open or that the owner judged", async () => {
    openOldProject();
    draw();
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const nodeSignoffs = [{ nodeId: "login", action: "rework", note: "记住我不管用" }];
    const res = await fetch(`${server.url}/api/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decisions: [], nodeSignoffs }),
    });
    expect(res.status).toBe(200);
    expect(await states()).toMatchObject({ login: "needs_rework", orders: "existing" });

    const exportPart = {
      ...PART,
      id: "export",
      title: "导出",
      expectedFiles: ["src/orders/export.ts"],
    };
    const again = draw({
      nodes: [{ ...LOGIN, title: "别的名字" }, exportPart],
      edges: [{ from: "login", to: "export" }],
    });
    expect(again.stdout).toContain("这些没有动，因为计划里已经有了：login");
    const { nodes, edges } = await look();
    // What nobody has begun goes with the old map.
    expect(nodes.map(({ id, title }) => `${id} ${title}`).sort()).toEqual([
      "export 导出",
      "login 登录",
    ]);
    expect(edges.map(({ from, to }) => `${from}>${to}`)).toEqual(["login>export"]);
  });
});

describe("a map next to a plan that is already there", () => {
  it("can say that a planned milestone builds on one of its parts", async () => {
    openOldProject();
    const plan = project.json(PLAN);
    const chat = { id: "chat", title: "客服", summary: "", expectedFiles: ["src/chat/**"] };
    project.write(PLAN, { ...plan, nodes: [chat] });
    draw({ nodes: [LOGIN, ORDERS], edges: [{ from: "orders", to: "chat" }] });
    // Drawn again, what the plan says about that milestone still holds.
    expect(draw({ nodes: [ORDERS], edges: [] }).status).toBe(0);
    const { nodes, edges } = await look();
    expect(nodes.map(({ id }) => id)).toEqual(["orders", "chat"]);
    expect(edges).toEqual([{ from: "orders", to: "chat" }]);
    // An edge to a part of the old map that is gone from the new one leads nowhere.
    draw({ nodes: [LOGIN, ORDERS], edges: [] });
    const gone = draw({ nodes: [ORDERS], edges: [{ from: "login", to: "orders" }] });
    expect(gone.stderr).toContain("连线 login → orders 里的 login 不在图上");
  });
});

describe("a claim that something was there before", () => {
  it("does not hold for new files, so that new work cannot hide behind it", async () => {
    openOldProject();
    draw();
    const plan = project.json<{ nodes: object[] }>(PLAN);
    const sneaky = { ...PART, id: "sneaky", title: "偷跑", expectedFiles: ["src/sneaky/**"] };
    project.write(PLAN, { ...plan, nodes: [...plan.nodes, sneaky] });
    project.write("src/sneaky/index.ts", "export const s = 1;\n");
    expect((await states()).sneaky).toBe("in_progress");
  });
});

describe("the button on the page", () => {
  it("hands an agent the task to draw the map, and is free again once it is stored", async () => {
    openOldProject();
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const waiting = new AbortController();
    const terminal = await fetch(`${server.url}/api/events?client=terminal`, {
      signal: waiting.signal,
    });
    expect(terminal.ok).toBe(true);
    const { runners } = (await (await fetch(`${server.url}/api/runners`)).json()) as {
      runners: Array<{ id: string; kind: string; available: boolean }>;
    };
    const inTerminal = runners.find(({ kind, available }) => available && kind === "terminal");
    expect(inTerminal).toBeDefined();
    const ask = () =>
      fetch(`${server!.url}/api/blueprint/synthesize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runnerId: inTerminal!.id, locale: "zh" }),
      });
    const sent = (await (await ask()).json()) as { request: { id: string; promptFile: string } };
    const isPlanning = async () => {
      const state = (await (await fetch(`${server!.url}/api/state`)).json()) as {
        live: { isPlanning?: boolean };
      };
      return state.live.isPlanning === true;
    };
    expect(await isPlanning()).toBe(true);
    expect((await ask()).status).toBe(409);
    expect(sent.request.promptFile).toBeTruthy();

    expect(draw().status).toBe(0);
    expect(await isPlanning()).toBe(false);
    waiting.abort();
  });
});
