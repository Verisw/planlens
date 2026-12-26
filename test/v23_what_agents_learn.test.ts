import { rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildResumeBrief, renderResume } from "../src/engine/resume.js";
import { createMappedProject, LOGIN, type MappedProject, ORDERS, PLAN } from "./support/mapped.js";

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

  describe("in a worktree of its own", () => {
    const REFUND = {
      ...{ id: "refund", title: "退款", summary: "选中订单就能退。", existing: false },
      ...{
        missing: "还没接到订单页",
        expectedFiles: ["src/orders/refund.ts"],
        verifyCmd: "node -e 0",
      },
    };
    const REPORT = {
      ...{ id: "report", title: "日报", summary: "每天早上发一份。", existing: false },
      missing: "等店长定要看哪些数",
    };
    const LIST = { ...ORDERS, expectedFiles: ["src/orders/list.ts"] };
    let folder: string;
    const openWorktree = () => project.git("worktree", "add", "-q", "-b", "feat/other", folder);
    const openPart = (text: string) => text.split("## 未完成的里程碑\n")[1]?.split("\n\n")[0];

    beforeEach(() => {
      folder = path.join(project.dir, ".worktrees/other");
      project.write("src/orders/refund.ts", "export const refund = 1;\n");
      project.commit("refunds");
    });

    it("is also what nobody has finished, and what is missing there", async () => {
      expect(project.draw({ nodes: [LOGIN, LIST, REFUND, REPORT], edges: [] }).status).toBe(0);
      openWorktree();
      const [here, there] = [await learn(), await learn(folder)];
      for (const text of [here, there]) {
        expect(text).toContain(
          "进度：2 个里程碑，做完 0 个，其中负责人验收过 0 个\n下一步：没有正在做的",
        );
        expect(openPart(text)).toContain(
          "- 退款 (refund): 做了一半 - 还没接到订单页\n- 日报 (report): 未开始 - 等店长定要看哪些数\n",
        );
        expect(lineOf(text, "refund")).toBeUndefined();
      }
      // The code may be another one there.
      expect(openPart(there)).toContain(
        `计划和图存在 ${project.dir}（分支 main），这里的代码可能不一样。\n`,
      );
      expect(openPart(there)).toMatch(/画图那天的情况[^\n]*先看代码/);
      expect(openPart(here)).not.toContain("计划和图存在");
      expect(await learn(folder, "en")).toMatch(
        /- 退款 \(refund\): half finished - [^\n]*\n[^\n]*\n[^\n]*kept in \S+ \(branch main\)\. The code/,
      );
    });

    it("counts as built what a check has finished since the map was drawn", async () => {
      const draw = (refund: object) =>
        expect(project.draw({ nodes: [LOGIN, LIST, refund], edges: [] }).status).toBe(0);
      draw(REFUND);
      draw({ ...REFUND, existing: true, missing: undefined });
      openWorktree();
      expect(openPart(await learn(folder))).toContain("- 退款 (refund): 没做完\n");
      expect(project.cli(["verify", "refund"]).status).toBe(0);
      const [here, there] = [await learn(), await learn(folder)];
      for (const text of [here, there]) {
        expect(text).toContain("进度：1 个里程碑，做完 1 个");
        expect(text).not.toContain("## 未完成的里程碑");
        expect(lineOf(text, "refund")).toContain(
          "退款。选中订单就能退。（代码：src/orders/refund.ts）",
        );
      }
    });

    it("is what the owner planned as well, and what they sent back", async () => {
      const step = (id: string, title: string) => ({
        id,
        title,
        summary: "",
        expectedFiles: [`src/${id}/**`],
      });
      const nodes = [step("menu", "菜单"), step("stock", "库存"), step("print", "打印")];
      project.write(PLAN, { version: "1", title: "小店", nodes, edges: [] });
      const at = new Date().toISOString();
      const nodeSignoffs = [
        { nodeId: "menu", action: "accepted", updatedAt: at },
        { nodeId: "stock", action: "rework", note: "少一列单位", updatedAt: at },
      ];
      const review = { blueprintVersion: "1", reviewedAt: at, overallStatus: "changes_requested" };
      project.write(".planlens/review.json", { ...review, decisions: [], nodeSignoffs });
      openWorktree();
      const text = await learn(folder);
      expect(text).toContain("# 接续摘要: 小店");
      expect(text).toContain("进度：3 个里程碑，做完 1 个，其中负责人验收过 1 个");
      expect(openPart(text)).toContain(
        "- 库存 (stock): 没做完 - 负责人打回过：少一列单位\n- 打印 (print): 没做完\n",
      );
      expect(text).toContain("\n> - menu：菜单");

      // What is planned here comes first, and only that can be the next step.
      const own = { version: "1", title: "小店", nodes: [step("label", "标签")], edges: [] };
      project.write(".worktrees/other/src/label/a.ts", "export const a = 1;\n");
      project.write(`.worktrees/other/${PLAN}`, own);
      const both = await learn(folder);
      expect(both).toMatch(/进度：4 个里程碑，做完 1 个[^\n]*\n下一步：标签 \(label\)/);
      expect(openPart(both)).toMatch(/^- 标签 \(label\)/);

      // Where it cannot be read, nobody is told that all is done.
      project.write(".planlens/review.json", "{");
      expect(await learn(folder)).toMatch(/## 告警\n- 项目的计划和图在另一个工作区里，没读出来/);
    });

    it("is the same as there also for a part that somebody only claims to exist", async () => {
      expect(project.draw({ nodes: [LOGIN, LIST], edges: [] }).status).toBe(0);
      const plan = project.json<{ nodes: object[] }>(PLAN);
      const claimed = { ...LOGIN, id: "search", title: "搜索", expectedFiles: ["src/search/**"] };
      project.write(PLAN, { ...plan, nodes: [...plan.nodes, claimed] });
      openWorktree();
      for (const root of [project.dir, folder]) {
        const text = await learn(root);
        expect(text).toContain("进度：1 个里程碑，做完 0 个");
        expect(openPart(text)).toContain("- 搜索 (search)");
        expect(lineOf(text, "search")).toBeUndefined();
      }
    });

    it("is not that nothing is open where the plan cannot be read", async () => {
      openWorktree();
      project.write(PLAN, `${JSON.stringify(project.json(PLAN))},`);
      const problem = /没读出来[^\n]*blueprint\.json/;
      expect(await learn(folder)).toMatch(problem);
      for (const args of [["map", "show"], ["status"]]) {
        const { stdout, stderr } = project.cli(args, { cwd: folder });
        expect(stdout + stderr).toMatch(problem);
        expect(stdout + stderr).not.toContain("还没有图");
      }
    });

    it("says where the map and the rest of the project are, when asked there", () => {
      openWorktree();
      const ask = (...args: string[]) => {
        const { stdout, stderr } = project.cli(args, { cwd: folder });
        return stdout + stderr;
      };
      expect(ask("map", "show")).toContain(`map show --project "${project.dir}"`);
      expect(ask("map", "show")).not.toContain("还没有图");
      expect(ask("status")).toContain(`status --project "${project.dir}"`);
      expect(project.cli(["status"]).stdout).not.toContain("--project");
    });
  });

  it("is that nobody has recorded anything, where PlanLens has only just been set up", async () => {
    const drawn = project.json(PLAN);
    project.write(PLAN, { version: "1", title: "小店", nodes: [], edges: [] });
    const folder = path.join(project.dir, ".worktrees/other");
    project.git("worktree", "add", "-q", "-b", "feat/other", folder);
    for (const root of [project.dir, folder]) {
      const text = await learn(root);
      expect(text).toMatch(
        /\n进度：还没有记录[^\n]*要看代码和提交记录。\n负责人想看清[^\n]* map --project "/,
      );
      expect(text).toContain("\n下一步：没有记着要做的事");
      expect(text).not.toMatch(/0 个里程碑|没有未完成/);
      const english = await learn(root, "en");
      expect(english).toMatch(/\nProgress: not recorded\.[^\n]*\n[^\n]*draw a map/);
      expect(english).not.toMatch(/0 of 0|No open milestones/);
    }
    project.write(PLAN, drawn as object);
    for (const root of [project.dir, folder]) expect(await learn(root)).not.toContain("还没有记录");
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
