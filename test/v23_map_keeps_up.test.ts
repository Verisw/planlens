import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findMapGap, type MapGap } from "../src/engine/mapGap.js";
import { buildResumeBrief, renderResume } from "../src/engine/resume.js";
import { buildMapPrompt } from "../src/engine/runners.js";
import { loadBlueprintFromDisk, loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "./support/compiledServer.js";
import { createMappedProject, LOGIN, MAP, type MappedProject, PLAN } from "./support/mapped.js";

let project: MappedProject;
let server: Awaited<ReturnType<typeof startServer>> | undefined;
beforeEach(() => {
  project = createMappedProject();
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  project.remove();
});

const gap = (): Promise<MapGap | undefined> =>
  findMapGap(project.dir, loadBlueprintFromDisk(project.dir), project.head());

describe("what the map does not show yet", () => {
  it("is new code of no part, once it is committed", async () => {
    expect(await gap()).toBeUndefined();
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    project.write("src/report/daily.test.ts", "export {};\n");
    project.write("src/orders/export.ts", "export const file = 1;\n");
    project.write("docs/report.md", "# Report\n");
    expect(await gap()).toBeUndefined();
    project.commit("reports");
    // What was there when it was drawn and left out, was left out on purpose.
    expect(await gap()).toEqual({ files: ["src/report/daily.ts"], gone: [], changed: [] });
  });

  it("is also a part whose code is gone, but not one that only lost a file", async () => {
    project.write("src/orders/export.ts", "export const file = 1;\n");
    project.commit("export");
    project.git("rm", "-q", "src/orders/list.ts");
    project.commit("no list");
    expect(await gap()).toBeUndefined();
    project.git("mv", "src/login", "src/account");
    project.commit("login has a new name");
    const moved = { files: ["src/account/index.ts"], gone: ["login"], changed: [] };
    expect(await gap()).toEqual(moved);
  });

  it("is also a part that is hardly what it was, but not one with a small change", async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `export const v${i} = 1;\n`);
    project.write("src/orders/list.ts", lines(20).join(""));
    project.commit("a little more");
    expect(await gap()).toBeUndefined();
    project.write("src/orders/list.ts", lines(400).join(""));
    project.commit("a lot more");
    expect(await gap()).toEqual({ files: [], gone: [], changed: ["orders"] });
  });

  it("is not what a branch lacks because the map was drawn on another one", async () => {
    project.git("checkout", "-q", "-b", "feat/refunds");
    project.write("src/refunds/index.ts", "export const refund = 1;\n");
    project.commit("refunds");
    const REFUNDS = { ...LOGIN, id: "refunds", title: "退款", expectedFiles: ["src/refunds/**"] };
    const stored = project.draw({ ...MAP, nodes: [...MAP.nodes, REFUNDS] });
    expect(stored.status, stored.stderr).toBe(0);
    project.git("checkout", "-q", "main");
    expect(await gap()).toBeUndefined();
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    project.commit("reports");
    expect(await gap()).toEqual({ files: ["src/report/daily.ts"], gone: [], changed: [] });

    // Once it is here, taking it away is news, also when it came as another commit.
    project.git("merge", "-q", "--squash", "feat/refunds");
    project.commit("refunds, squashed");
    project.git("rm", "-qr", "src/refunds");
    project.commit("no refunds");
    expect((await gap())!.gone).toEqual(["refunds"]);
  });

  it("is settled once the map was stored again, with it or without it", async () => {
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    project.write("scripts/clean.ts", "export const clean = 1;\n");
    project.commit("reports");
    const report = {
      ...LOGIN,
      id: "report",
      title: "日报",
      expectedFiles: ["src/report/**"],
    };
    const { stdout, status } = project.draw({ ...MAP, nodes: [...MAP.nodes, report] });
    expect(status, stdout).toBe(0);
    expect(stdout).toContain("画上次那张图之后新加的，这张图里也没有：scripts/clean.ts");
    expect(await gap()).toBeUndefined();
  });

  it("never hands git an option that came with somebody's plan", async () => {
    const target = path.join(project.dir, "written.txt");
    project.write(PLAN, { ...project.json(PLAN), mappedRef: `--output=${target}` });
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    project.commit("reports");
    expect(await gap()).toBeUndefined();
    renderResume(await buildResumeBrief(project.dir, { locale: "zh" }), "zh");
    expect(existsSync(target)).toBe(false);
  });

  it("is counted from the map also where a plan began long before", async () => {
    const plan = project.json<{ nodes: object[] }>(PLAN);
    const refund = { id: "refund", title: "退款", summary: "", expectedFiles: ["src/refund/**"] };
    project.write("src/refund/index.ts", "export const refund = 1;\n");
    project.write("src/chat/index.ts", "export const chat = 1;\n");
    project.write(PLAN, { ...plan, nodes: [refund], edges: [] });
    project.commit("in the middle of the plan");
    const chat = { ...LOGIN, id: "chat", title: "客服", expectedFiles: ["src/chat/**"] };
    const { stdout, stderr, status } = project.draw({ ...MAP, nodes: [...MAP.nodes, chat] });
    expect(status, stderr).toBe(0);
    expect(stdout).toContain("做好的 3 块");
    const look = async () => {
      const { nodes, blueprint } = await loadWorkspaceSnapshot(project.dir);
      const of = (id: string) => nodes.find((node) => node.id === id)!;
      const changed = nodes.filter((node) => node.changedSinceAccepted).map(({ id }) => id);
      return { base: blueprint.baseRef, chat: of("chat").humanState, changed };
    };
    // The milestone in work still counts its changes from where the plan began.
    expect(await look()).toEqual({
      base: (plan as { baseRef?: string }).baseRef,
      chat: "existing",
      changed: [],
    });
    project.write("src/chat/index.ts", "export const chat = 2;\n");
    expect((await look()).changed).toEqual(["chat"]);
  });

  it("does not matter to a plan without a map", async () => {
    const { mappedRef: _, ...plan } = loadBlueprintFromDisk(project.dir);
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    project.commit("reports");
    expect(await findMapGap(project.dir, plan, project.head())).toBeUndefined();
  });
});

describe("keeping the map up", () => {
  it("starts from the map as it is, which can be stored again unchanged", () => {
    const before = project.json<{ nodes: object[]; edges: object[] }>(PLAN);
    const { stdout, status } = project.cli(["map", "show"]);
    expect(status).toBe(0);
    const shown = JSON.parse(stdout) as typeof MAP;
    expect(shown.nodes.map(({ id }) => id)).toEqual(["login", "orders", "later"]);
    expect(project.draw(stdout).status).toBe(0);
    const after = project.json<{ nodes: object[]; edges: object[] }>(PLAN);
    expect([after.nodes, after.edges]).toEqual([before.nodes, before.edges]);
  });

  it("has nothing to start from without a map", () => {
    project.write(PLAN, { version: "1", title: "Demo", nodes: [], edges: [] });
    const { stderr, stdout, status } = project.cli(["map", "show"]);
    expect([status, stdout]).toEqual([1, ""]);
    expect(stderr).toContain("还没有图");
  });

  const hook = (event: string, payload: object) =>
    project.cli(["hook", event, "--target", "claude", "--lang", "zh"], {
      input: { session_id: "s1", cwd: project.dir, ...payload },
      env: { CLAUDE_PROJECT_DIR: project.dir },
    }).stdout;
  const ran = (command: string) =>
    hook("post-tool", {
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_use_id: command,
      tool_input: { command },
      tool_response: { stdout: "", stderr: "", interrupted: false },
    });

  it("is the turn of the agent that has just committed something new, and said once", () => {
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    expect(ran("git status")).toBe("");
    project.commit("reports");
    expect(ran("ls src")).toBe("");
    const told = ran('git add . && git commit -m "reports"');
    expect(told).toContain("src/report/daily.ts");
    expect(told).toContain("map show");
    project.write("src/report/weekly.ts", "export const weekly = 1;\n");
    project.commit("weekly");
    expect(ran("git commit -m weekly")).toBe("");

    // Stored again without them they are left out for good. What comes after that is news.
    project.draw();
    project.write("src/chat/index.ts", "export const chat = 1;\n");
    project.commit("chat");
    const again = ran("git merge feat/chat");
    expect(again).toContain("src/chat/index.ts");
    expect(again).not.toContain("daily");
  });

  it("is told to a session that begins, which then does not hear it again", () => {
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    project.commit("reports");
    const start = hook("session-start", { hook_event_name: "SessionStart", source: "startup" });
    expect(start).toContain("功能图落后于代码的地方");
    expect(start).toContain("src/report/daily.ts");
    expect(ran("git commit --amend --no-edit")).toBe("");
  });

  it("can be asked of an AI on the page, which is told what is missing", async () => {
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    project.commit("reports");
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const state = async () =>
      (await (await fetch(`${server!.url}/api/state`)).json()) as { mapGap?: MapGap };
    expect((await state()).mapGap).toEqual({
      files: ["src/report/daily.ts"],
      gone: [],
      changed: [],
    });
    project.draw();
    expect((await state()).mapGap).toBeUndefined();
  });

  it("has an AI correct the map there is instead of drawing another one", () => {
    const { nodes } = loadBlueprintFromDisk(project.dir);
    const ask = (missing?: MapGap, locale: "zh" | "en" = "zh") =>
      buildMapPrompt({ projectRoot: project.dir, headSha: "abc", nodes, gap: missing, locale });
    const update = ask({ files: ["src/report/daily.ts"], gone: ["login"], changed: ["orders"] });
    expect(update).toContain("src/report/daily.ts");
    expect(update).toContain("不在原来的地方：“登录” (login)");
    expect(update).toContain("改了很多：“订单” (orders)");
    expect(update).toMatch(/map show[^`]* > \.planlens\/map\.json/);
    expect(update).toContain("编号也不换");
    expect(ask()).not.toContain("daily");
    expect(ask()).toContain("map show");
    // The folder of this repository has a Chinese name.
    const inEnglish = ask(undefined, "en").replaceAll(process.cwd(), "");
    expect(inEnglish).not.toMatch(/\p{Script=Han}/u);
    const first = buildMapPrompt({ projectRoot: project.dir, headSha: "abc", nodes: [] });
    expect(first).not.toContain("map show");
  });
});
