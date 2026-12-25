import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askGit } from "../src/engine/codeHash.js";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import { findMapGap } from "../src/engine/mapGap.js";
import { isNewlyUsed, listUnused } from "../src/engine/mapUse.js";
import { buildResumeBrief, renderMapGap, renderResume } from "../src/engine/resume.js";
import { buildMapPrompt } from "../src/engine/runners.js";
import { loadBlueprintFromDisk, loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "./support/compiledServer.js";
import { createMappedProject, LOGIN, type MappedProject, ORDERS } from "./support/mapped.js";

/** Its code is committed and its own test passes, but the program never gets there. */
const STUCK = {
  id: "refund",
  title: "退款",
  summary: "选中订单就能退。",
  existing: false,
  missing: "接口写好了，还没接到订单页",
  expectedFiles: ["src/orders/refund.ts"],
  verifyCmd: "node -e 0",
};
/** Only the documents speak of it. */
const PLANNED = {
  id: "report",
  title: "报表",
  summary: "每天早上发一份。",
  existing: false,
  missing: "等店长定要看哪些数",
};
const IN_USE = { ...ORDERS, expectedFiles: ["src/orders/list.ts"] };
const EDGES = [{ from: "orders", to: "refund" }];

let project: MappedProject;
beforeEach(() => {
  project = createMappedProject();
  project.write("src/orders/refund.ts", "export const refund = 1;\n");
  project.write("test/refund.test.ts", 'import { refund } from "../src/orders/refund";\n');
  project.write("docs/refund.md", "refund: accepted, ready\n");
  project.commit("refunds");
});
afterEach(() => {
  vi.unstubAllEnvs();
  project.remove();
});

const map = (...nodes: object[]) => ({ nodes, edges: [] });
const draw = (refund: object = STUCK) =>
  project.draw({ nodes: [LOGIN, IN_USE, refund, PLANNED], edges: EDGES });
const look = () => loadWorkspaceSnapshot(project.dir);
const states = async () =>
  Object.fromEntries((await look()).nodes.map(({ id, humanState }) => [id, humanState]));
const gap = () => findMapGap(project.dir, loadBlueprintFromDisk(project.dir), project.head());

describe("a part that has code, but that nobody can use yet", () => {
  it("is neither there nor new, and says what is missing, though its test passes", async () => {
    const { stdout, status } = draw();
    expect(status, stdout).toBe(0);
    expect(stdout).toContain("已有 2 块，没做完的 2 块");
    expect(stdout).toMatch(/有 1 条检查还没在这里跑过[^\n]* verify refund /);
    expect(project.cli(["verify", "refund"]).status).toBe(0);

    expect(await states()).toEqual({
      login: "existing",
      orders: "existing",
      refund: "unfinished",
      report: "waiting",
    });
    const report = project.cli(["status"]).stdout;
    expect(report).toMatch(/做了一半 +refund \(退款\)[^\n]*\n +< 接口写好了，还没接到订单页\n/);
    expect(report).toMatch(/未开始 +report \(报表\)[^\n]*\n +< 等店长定要看哪些数\n/);

    // Nobody works on it, so it asks for nothing, and other work is not outside of a plan.
    project.write("tools/seed.ts", "export const seed = 1;\n");
    const snapshot = await look();
    expect([snapshot.attention.now, snapshot.scopeDriftFiles]).toEqual([[], []]);
    const delivery = await getDeliveryStatus(project.dir, snapshot, "zh");
    expect(delivery.blockers.join()).toContain("还有 2 个没做完：退款、报表");
  });

  it("has begun, also without a check, and when it is no source code", async () => {
    project.write("deploy/release.yml", "on: push\n");
    project.commit("a workflow");
    const { verifyCmd: _, ...bare } = STUCK;
    const deploy = { ...bare, id: "deploy", title: "发布", expectedFiles: ["deploy/**"] };
    const { stdout, status } = project.draw(map(LOGIN, IN_USE, bare, deploy));
    expect(status, stdout).toBe(0);
    const { nodes } = await look();
    const lines = nodes.map(({ id, humanState, checks }) => [id, humanState, checks.level]);
    expect(lines.slice(2)).toEqual([
      ["refund", "unfinished", "none"],
      ["deploy", "unfinished", "none"],
    ]);
  });

  it("is told to agents as open, not as built, and not as the next thing to do", async () => {
    draw();
    project.cli(["verify", "refund"]);
    const brief = await buildResumeBrief(project.dir, { locale: "zh" });
    expect(brief.openNodes).toMatchObject([
      { id: "refund", state: "unfinished", reason: STUCK.missing },
      { id: "report", state: "waiting", reason: PLANNED.missing },
    ]);
    expect(brief.nextStep.nodeId).toBeUndefined();
    const text = renderResume(brief, "zh");
    // Once for all of them.
    expect(text.split("写的是画图那天的情况")).toHaveLength(2);
    const [, built = ""] = text.split("已经做好的");
    expect(built).toContain("orders：订单");
    expect(built).not.toContain("refund");
  });

  it("goes to an AI with what is missing, and with how to say that it is finished", async () => {
    draw();
    project.cli(["verify", "refund"]);
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    const server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const send = async (nodeId: string) => {
      const res = await fetch(`${server.url}/api/nodes/dispatch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeId, runnerId: "inbox-only", locale: "zh" }),
      });
      const { request } = (await res.json()) as { request: { promptFile: string } };
      return readFileSync(path.resolve(project.dir, request.promptFile), "utf8");
    };
    try {
      const stuck = await send("refund");
      expect(stuck).toContain(`画图那天的情况：${STUCK.missing}`);
      expect(stuck).toMatch(/把 `refund` 的 existing 改成 true、去掉 missing/);
      // Who builds the rest knows what it stands on, and nobody takes it for built.
      const later = await send("report");
      expect(later).toContain(`画图那天的情况：${PLANNED.missing}`);
      expect(later).not.toContain("去掉 missing");
      expect(later).toMatch(/\[refund\] [^\n]*还差：接口写好了，还没接到订单页/);
    } finally {
      await server.close();
    }
  });

  it("is done when its checks say so, once the map misses nothing any more", async () => {
    draw();
    const at = new Date().toISOString();
    const request = { id: "req-1", targetNodeId: "refund", title: "退款", expectedOutcome: "" };
    const sent = { dependsOnNodeIds: [], runnerId: "x", runnerLabel: "X", status: "dispatched" };
    const requests = [{ ...request, ...sent, createdAt: at, updatedAt: at }];
    project.write(".planlens/requests.json", requests);
    expect(await states()).toMatchObject({ refund: "in_progress" });
    project.write("src/orders/list.ts", 'export * from "./refund";\n');
    project.commit("a button for refunds");
    const { missing: _, verifyCmd, ...done } = STUCK;
    // This comes from the AI at work, whose word alone does not finish anything.
    const { stdout } = draw({ ...done, existing: true });
    expect(stdout).toContain("已有 2 块，没做完的 1 块");
    expect(stdout).toContain("另外 1 块是接着做完的：“退款”。算不算做完由检查说了算");
    project.write(".planlens/requests.json", []);
    const bare = (await look()).nodes.find(({ id }) => id === "refund")!;
    expect(bare).toMatchObject({ humanState: "in_progress", openBecause: { noCheck: true } });

    draw({ ...done, verifyCmd, existing: true });
    expect(project.cli(["verify", "refund"]).status).toBe(0);
    expect(await states()).toMatchObject({ refund: "checked" });
    const built = renderResume(await buildResumeBrief(project.dir, { locale: "zh" }), "zh");
    expect(built).toMatch(/已经做好的[\s\S]*refund：退款。选中订单就能退。/);
  });

  it("keeps its changes in sight until then", async () => {
    draw();
    project.write("src/orders/refund.ts", "export const refund = 2; // TODO: rounding\n");
    project.commit("refunds, with a button");
    const { missing: _, ...done } = STUCK;
    draw({ ...done, existing: true });
    expect(project.cli(["verify", "refund"]).status).toBe(0);
    const refund = (await look()).nodes.find(({ id }) => id === "refund")!;
    expect(refund.humanState).toBe("checked");
    expect(refund.matchedFiles.map(({ path: file }) => file)).toEqual(["src/orders/refund.ts"]);
    expect(refund.findings.map(({ marker }) => marker)).toEqual(["TODO"]);
  });

  it("is a milestone like any other when nobody had begun it", async () => {
    const report = { ...PLANNED, expectedFiles: ["src/report/**"], verifyCmd: "node -e 0" };
    const store = (it: object) => project.draw(map(LOGIN, IN_USE, it));
    store(report);
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    expect(await states()).toMatchObject({ report: "in_progress" });
    expect(project.cli(["verify", "report"]).status).toBe(0);
    const ofReport = async () => (await look()).nodes.find(({ id }) => id === "report")!;
    // What the map said about it is over, whoever stores it again.
    expect(await ofReport()).toMatchObject({ humanState: "checked" });
    expect((await ofReport()).missing).toBeUndefined();
    project.commit("a report every morning");
    const { missing: _, ...work } = report;
    const shown = JSON.parse(project.cli(["map", "show"]).stdout) as { nodes: object[] };
    expect(shown.nodes.at(-1)).toMatchObject(work);
    expect(shown.nodes.at(-1)).not.toHaveProperty("missing");
    for (const again of [
      map(LOGIN, IN_USE, report),
      shown,
      map(LOGIN, IN_USE, { ...work, existing: true }),
    ]) {
      expect(project.draw(again).status).toBe(0);
      expect(await ofReport()).toMatchObject({ humanState: "checked" });
      expect((await ofReport()).missing).toBeUndefined();
    }
    // Something else can turn out to be missing.
    store({ ...report, missing: "没人收到" });
    expect(await ofReport()).toMatchObject({ humanState: "unfinished", missing: "没人收到" });
  });

  it("stays open when all of its code belongs to a part in use", async () => {
    const off = { ...STUCK, missing: "默认关着", expectedFiles: IN_USE.expectedFiles };
    draw(off);
    expect(project.cli(["verify", "refund"]).status).toBe(0);
    project.write("src/orders/list.ts", "export const list = 2;\n");
    project.commit("a change to the list");
    const refund = (await look()).nodes.find(({ id }) => id === "refund")!;
    expect(refund).toMatchObject({ humanState: "waiting", missing: "默认关着" });
    const brief = await buildResumeBrief(project.dir, { locale: "zh" });
    const [, built = ""] = renderResume(brief, "zh").split("已经做好的");
    expect(built).not.toContain("refund");
    // There is no work of its own that anybody could check.
    const { missing: _, ...on } = off;
    expect(draw({ ...on, existing: true }).stdout).toContain("已有 3 块，没做完的 1 块");
    expect(await states()).toMatchObject({ refund: "existing" });
  });

  it("is believed where nobody can look at the commit the map was drawn from", async () => {
    draw();
    const plan = project.json<object>(".planlens/blueprint.json");
    project.write(".planlens/blueprint.json", { ...plan, mappedRef: "0".repeat(40) });
    expect(await states()).toMatchObject({ orders: "existing", refund: "unfinished" });
    rmSync(path.join(project.dir, ".git"), { recursive: true });
    expect(await states()).toMatchObject({ orders: "existing", refund: "unfinished" });
  });

  it("is told apart from what is there also after the owner sent it back", async () => {
    draw();
    const at = new Date().toISOString();
    const sentBack = { nodeId: "refund", action: "rework", note: "金额不对", updatedAt: at };
    project.write(".planlens/review.json", {
      blueprintVersion: "1",
      reviewedAt: at,
      overallStatus: "changes_requested",
      decisions: [],
      nodeSignoffs: [sentBack],
    });
    const { missing: _, ...done } = STUCK;
    const { stdout } = draw({ ...done, existing: true });
    expect(stdout).toContain("已有 2 块，没做完的 1 块");
    expect(stdout).toContain("另外 1 块是接着做完的：“退款”");
    const refund = (await look()).nodes.find(({ id }) => id === "refund")!;
    expect(refund.missing).toBeUndefined();
    expect(refund.humanState).not.toBe("existing");
  });
});

describe("when somebody goes on with a half finished part", () => {
  it("has the map looked at again, also when only other code was changed", async () => {
    draw();
    project.write("src/login/index.ts", "export const login = 2;\n");
    project.commit("something else");
    expect(await gap()).toBeUndefined();

    project.write("src/orders/list.ts", 'export * from "./refund";\n');
    project.commit("a button for refunds");
    const wired = await gap();
    expect(wired).toEqual({ files: [], gone: [], changed: ["refund"] });

    const { nodes } = loadBlueprintFromDisk(project.dir);
    const { mapGap } = await buildResumeBrief(project.dir, { locale: "zh" });
    expect(renderMapGap(mapGap!, project.dir, "zh")).toMatch(
      /退款 \(refund\) 画图时没做完：“接口写好了，还没接到订单页”，之后有人接着做了/,
    );
    const prompt = buildMapPrompt({
      projectRoot: project.dir,
      headSha: project.head(),
      nodes,
      gap: wired,
    });
    expect(prompt).toMatch(/画图时没做完，之后有人接着做了：“退款” \(refund\)，当时“接口写好了/);
  });

  it("does not mistake a common word for it, nor fall over a very large change", async () => {
    project.write("src/refunds/index.ts", "export const all = 1;\n");
    project.commit("a folder of its own");
    draw({ ...STUCK, expectedFiles: ["src/refunds/**"] });
    project.write("src/orders/list.ts", "export const at = [1].map((_, index) => index);\n");
    project.commit("numbered");
    expect(await gap()).toBeUndefined();
    project.write("src/orders/list.ts", 'export * from "../refunds";\n');
    project.commit("a button for refunds");
    expect(await gap()).toMatchObject({ changed: ["refund"] });

    const changed = Array.from({ length: 30_000 }, (_, i) => `src/${"long".repeat(10)}/${i}.ts`);
    const commits = { from: project.head(), to: project.head() };
    const part = { ...STUCK, expectedFiles: ["src/refunds/**"] };
    const asked = isNewlyUsed(project.dir, part, {
      ...commits,
      changed,
      code: ["src/refunds/a.ts"],
    });
    expect(await asked).toBe(false);
    // More than the system takes on a command line.
    const { exitCode } = await askGit(project.dir, ["grep", "-e", "x".repeat(5_000_000)]);
    expect(exitCode).toBeNull();
  });

  it("does so as well when its own code was changed, however little", async () => {
    draw();
    project.write("src/orders/refund.ts", "export const refund = 2;\n");
    project.commit("rounding");
    expect(await gap()).toEqual({ files: [], gone: [], changed: ["refund"] });
  });
});

describe("what a map may call there", () => {
  const refuse = (nodes: object[], why: RegExp) => {
    const { stderr, status } = project.draw(map(...nodes));
    expect(status, stderr).toBe(1);
    expect(stderr).toMatch(why);
  };

  it("is not what has something missing, and open code needs a word on it", () => {
    refuse([{ ...STUCK, existing: true }], /“退款”写了 missing，就是还用不上/);
    const { missing: _, ...silent } = STUCK;
    refuse([silent], /代码却已经在提交里了：“退款”/);
    // It only says where the work will be. That code belongs to a part in use.
    const planned = { ...silent, expectedFiles: IN_USE.expectedFiles };
    expect(project.draw(map(IN_USE, planned)).status).toBe(0);
  });

  it("does not keep the files of a half that was split off", () => {
    const hint = (stdout: string) => /会显示成“未开始”：([^。]*)。/.exec(stdout)?.[1];
    const wide = { ...IN_USE, expectedFiles: ["src/orders/**"] };
    expect(hint(project.draw(map(wide, STUCK)).stdout)).toBe("“退款”");
    expect(hint(project.draw(map(IN_USE, STUCK)).stdout)).toBeUndefined();
    // Nothing of it is written, or nobody said where.
    expect(hint(project.draw(map(IN_USE, PLANNED)).stdout)).toBe("“报表”");
  });

  it("is questioned when nothing but tests and texts mentions it", () => {
    const { missing: _, ...claimed } = { ...STUCK, existing: true };
    const alone = /除了测试没有别的代码提到：[^\n]*“退款”/;
    expect(project.draw(map(claimed)).stdout).toMatch(alone);
    project.write("src/orders/list.ts", 'export * from "./refund";\n');
    project.commit("a button for refunds");
    expect(project.draw(map(claimed)).stdout).not.toMatch(alone);
  });

  it("knows a part by its folder too, unless that holds others as well", () => {
    project.write("src/billing/index.ts", "export const bill = 1;\n");
    project.write("src/main.ts", 'export * from "./billing";\n');
    project.commit("billing");
    const billing = { ...LOGIN, id: "billing", title: "账单", expectedFiles: ["src/billing/**"] };
    const { stdout } = project.draw(map(LOGIN, billing));
    expect(stdout).toMatch(/除了测试没有别的代码提到：“登录”。/);
  });

  it("is not questioned where looking through all files would take too long", async () => {
    const part = { ...STUCK, existing: true };
    const files = ["src/orders/refund.ts", "src/orders/list.ts"];
    const ask = (limitMs?: number) =>
      listUnused(project.dir, [part], {
        files,
        code: files,
        ...(limitMs === 0 ? { limitMs } : {}),
      });
    expect(await ask()).toEqual([part]);
    expect(await ask(0)).toEqual([]);
  });

  it("is explained by whether it can be used, and shown with an example of what cannot", () => {
    const { stdout } = project.cli(["map"]);
    expect(stdout).toContain("现在就用得上才写 true");
    expect(stdout).toContain('"missing": "');
  });
});
