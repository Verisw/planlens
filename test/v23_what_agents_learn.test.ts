import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildResumeBrief, renderResume } from "../src/engine/resume.js";
import { createMappedProject, LOGIN, type MappedProject, PLAN } from "./support/mapped.js";

let project: MappedProject;
beforeEach(() => {
  project = createMappedProject();
});
afterEach(() => project.remove());

const learn = async (root = project.dir, locale: "zh" | "en" = "zh") =>
  renderResume(await buildResumeBrief(root, { locale }), locale);
const lineOf = (text: string, id: string) =>
  text.split("\n").find((line) => line.startsWith(`> - ${id}：`));

describe("what an agent learns about the project when it begins", () => {
  it("is what it consists of, where that is and what builds on what", async () => {
    const text = await learn();
    expect(lineOf(text, "login")).toBe("> - login：登录。One sentence.（代码：src/login/**）");
    expect(lineOf(text, "orders")).toContain("（建在 login 上；代码：src/orders/**）");
    expect(await learn(project.dir, "en")).toContain("(builds on login; code: src/orders/**)");
  });

  it("does not count as begun or asked for what only the map calls still to be built", async () => {
    const text = await learn();
    expect(lineOf(text, "later")).toBeUndefined();
    expect(text).toContain("下一步：没有正在做的，等负责人提新需求。");
    expect(text).toMatch(
      /- 报表 \(later\): 未开始\n做了一半和未开始的，写的是画图那天的情况，动手前先看/,
    );
  });

  it("is compared with the code as it is, also before a commit", async () => {
    project.write("src/orders/list.ts", "export const list = 2;\n");
    project.git("mv", "src/login", "src/account");
    const text = await learn();
    expect(lineOf(text, "orders")).toMatch(/代码：src\/orders\/\*\*；之后改过）$/);
    expect(lineOf(text, "login")).toContain("这里没有它的代码");
    expect(lineOf(text, "login")).not.toContain("src/login");
    expect(text).toMatch(/说明和依赖写于 \d{4}-\d\d-\d\d，标着“之后改过”的，以代码为准/);
  });

  it("is the same in another worktree, compared with the code there", async () => {
    const folder = path.join(project.dir, ".worktrees/other");
    project.git("worktree", "add", "-q", "-b", "feat/other", folder);
    project.git("-C", folder, "rm", "-q", "-r", "src/orders");
    const text = await learn(folder);
    expect(text).toContain("# 接续摘要: 订单后台");
    expect(lineOf(text, "login")).toMatch(/代码：src\/login\/\*\*）$/);
    expect(lineOf(text, "orders")).toContain("这里没有它的代码");
    // The map is brought up to date where it is kept.
    expect(text).not.toContain("功能图落后于代码的地方");
    expect(lineOf(await learn(), "orders")).toMatch(/代码：src\/orders\/\*\*）$/);
  });

  it("is no more than the names where nobody can compare it", async () => {
    rmSync(path.join(project.dir, ".git"), { recursive: true });
    const text = await learn();
    expect(lineOf(text, "orders")).toBe("> - orders：订单");
    expect(text).not.toContain("代码位置刚核对过");
  });

  it("calls changed only what is not as it was when the map was drawn", async () => {
    // Long after the branch left the main one, as in most projects that somebody works on.
    project.git("checkout", "-q", "-b", "dev");
    project.write("src/login/index.ts", "export const login = 2;\n");
    project.write("src/orders/export.ts", "export const file = 1;\n");
    project.commit("before the map");
    expect(project.draw().status).toBe(0);
    const folder = path.join(project.dir, ".worktrees/other");
    project.git("worktree", "add", "-q", "-b", "feat/other", folder);
    for (const root of [project.dir, folder]) expect(await learn(root)).not.toContain("；之后改过");

    project.write(".worktrees/other/src/orders/new.ts", "export const n = 1;\n");
    const text = await learn(folder);
    expect(lineOf(text, "orders")).toMatch(/；之后改过）$/);
    expect(lineOf(text, "login")).not.toContain("之后改过");
    expect(await learn()).not.toContain("；之后改过");
  });

  it("tells of a finished milestone no more than its name, because nobody keeps its words up", async () => {
    const plan = project.json<{ nodes: object[] }>(PLAN);
    const report = { id: "report", title: "日报", summary: "每天自动生成。", verifyCmd: "true" };
    const nodes = [...plan.nodes, { ...report, expectedFiles: ["src/report/**"] }];
    project.write("src/report/daily.ts", "export const daily = 1;\n");
    project.write(PLAN, { ...plan, nodes });
    expect(project.cli(["verify", "report"]).status).toBe(0);
    const text = await learn();
    expect(text).toMatch(
      /> - orders：[^\n]+\n以前做完的里程碑，新的在前。[^\n]+\n> - report：日报\n/,
    );
    expect(text).not.toContain("每天自动生成");

    // Without a map its place is all there is to tell about the code.
    project.write(PLAN, { ...plan, nodes: nodes.slice(-1), edges: [] });
    expect(lineOf(await learn(), "report")).toBe("> - report：日报（代码：src/report/**）");
  });

  it("is also what is done elsewhere, so that nobody does it twice", async () => {
    const folder = path.join(project.dir, ".worktrees/export");
    project.git("worktree", "add", "-q", "-b", "feat/export", folder);
    project.write(".worktrees/export/src/orders/export.ts", "export const file = 1;\n");
    project.git("-C", folder, "add", ".");
    project.git("-C", folder, "commit", "-q", "-m", "feat: 订单能导出表格");
    const text = await learn();
    expect(text).toMatch(
      /## 别的分支正在做，还没合进来\n- 订单能导出表格（feat\/export，刚刚）：src\/orders\/export\.ts/,
    );
    expect(await learn(folder)).not.toContain("别的分支正在做");
  });

  it("is only the names where there is no room for more", async () => {
    const folder = `src/login/${"deep/".repeat(14)}`;
    project.write(`${folder}a.ts`, "export const a = 1;\n");
    project.commit("deep");
    const many = Array.from({ length: 20 }, (_, i) => ({
      ...LOGIN,
      id: `part-${i}`,
      title: `第 ${i} 块${"长".repeat(40)}`,
      expectedFiles: [`${folder}**`, `${folder}*.ts`, `${folder}a.ts`],
    }));
    const at = project.head();
    project.write(PLAN, {
      ...project.json(PLAN),
      nodes: many,
      edges: [],
      baseRef: at,
      mappedRef: at,
    });
    const text = await learn();
    expect(text.length).toBeLessThanOrEqual(9_000);
    expect(lineOf(text, "part-0")).toBeDefined();
    expect(lineOf(text, "part-19")).toBe(`> - part-19：第 19 块${"长".repeat(40)}`);
  });
});
