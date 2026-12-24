import { describe, expect, it } from "vitest";
import { describeWork, listWorkByPart } from "../ui/src/home.js";
import { MESSAGES } from "../ui/src/i18n.js";
import { describeOwner } from "../ui/src/statusLines.js";
import type { OtherWork, ReconciledNode } from "../ui/src/types.js";

const { zh, en } = MESSAGES;
const nodes = ["登录", "订单", "退款", "报表"].map(
  (title, i) => ({ id: `n${i}`, title }) as ReconciledNode,
);
const work = (facts: Partial<OtherWork>): OtherWork => ({
  name: "feat/x",
  at: "2026-12-24T10:00:00.000Z",
  nodeIds: [],
  ...facts,
});

describe("what is in work, on the page", () => {
  it("is named after its last commit, with the part it belongs to and the others it changes", () => {
    const item = work({ title: "订单能导出表格", earlier: ["先加按钮"], nodeIds: ["n1"] });
    expect(describeWork(item, nodes, "zh")).toEqual({
      title: "订单能导出表格",
      steps: ["先加按钮"],
      state: "已提交，等合进来",
      detail: "属于 订单 · feat/x",
    });
    const both = work({ ...item, openFiles: 2, nodeIds: ["n1", "n0"] });
    expect(describeWork(both, nodes, "zh").detail).toBe(
      "属于 订单 · 也动到 登录 · 2 个文件还没提交 · feat/x",
    );
  });

  it("is called what whoever does it calls it, and tells the commits below", () => {
    const item = work({ task: "修登录超时", title: "等久一点", isRunning: true, nodeIds: ["n0"] });
    expect(describeWork(item, nodes, "zh")).toEqual({
      title: "修登录超时",
      steps: ["等久一点"],
      state: "正在做",
      detail: "属于 登录 · feat/x",
    });
    const asked = work({ asked: "订单页要能筛选", openFiles: 1, nodeIds: ["n1"] });
    expect(describeWork(asked, nodes, "zh")).toMatchObject({
      title: "你说的：订单页要能筛选",
      detail: "属于 订单 · 1 个文件还没提交 · feat/x",
    });
    const looking = work({ name: "", task: "查一下为什么慢", isRunning: true });
    expect(describeWork(looking, nodes, "zh")).toMatchObject({ state: "正在做", detail: "" });
  });

  it("says how much there is where nobody said what it is, and counts many parts", () => {
    const item = work({ openFiles: 3, nodeIds: ["n3", ...nodes.map(({ id }) => id)].slice(0, 4) });
    expect(describeWork(item, nodes, "zh")).toEqual({
      title: "3 个文件还没提交",
      steps: [],
      state: "正在做",
      detail: "属于 报表 · 也动到 登录、订单、退款 · feat/x",
    });
    expect(describeWork(work({ openFiles: 1 }), nodes, "en")).toMatchObject({
      title: "1 file not committed yet",
      state: "in work right now",
      detail: "on no part of the map · feat/x",
    });
  });

  it("is listed under the part it belongs to, the others only say when it changed them", () => {
    const later = work({ name: "b", at: "2026-12-24T12:00:00.000Z", nodeIds: ["n1", "n0"] });
    const first = work({ name: "a", nodeIds: ["n0", "n1"] });
    const parts = listWorkByPart([first, later]);
    expect(parts.get("n0")).toEqual({ tasks: [first], alsoAt: later.at });
    expect(parts.get("n1")).toEqual({ tasks: [later], alsoAt: first.at });
    expect(parts.get("n2")).toBeUndefined();
  });
});

it("says when a part was changed here", () => {
  const part = {
    ...nodes[0]!,
    humanState: "existing",
    changedSinceAccepted: true,
  } as ReconciledNode;
  const changed = { ...part, ownLatestMtimeMs: Date.now() - 3 * 60 * 60_000 };
  expect(describeOwner(zh, changed, "zh")).toMatchObject({ text: "已有", note: "3 小时前改过" });
  expect(describeOwner(en, changed, "en")?.note).toBe("changed 3 hours ago");
  // Without a file that is still there nobody knows when.
  expect(describeOwner(zh, part, "zh")?.note).toBe("最近改过");
});
