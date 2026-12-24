import { describe, expect, it } from "vitest";
import type { Rule } from "../src/engine/rules.js";
import { isKept } from "../src/engine/rules.js";
import { findStandingRequests } from "../src/engine/standingRequest.js";

const ruleSaying = (text: string, quote?: string): Rule => {
  const version = { id: "rule-1", at: "2026-01-01T00:00:00.000Z", status: "active", text, quote };
  return { current: version, heads: [version], versions: [version] } as unknown as Rule;
};

describe("requests that hold beyond the task at hand", () => {
  it.each([
    "以后不要用 emoji",
    "所以以后都用中文回复",
    "这次先这样，以后每次发布前都要跑测试",
    "所有页面都要支持深色模式",
    "能不能以后别再改这个文件？",
    "From now on, use pnpm.",
    "Please never push to main.",
    "Don’t touch the vendor folder again.",
    "Whenever you touch the API, update the client too.",
    "Do not ever store card numbers.",
  ])("hears %s", (sentence) => {
    expect(findStandingRequests(sentence)).toEqual([sentence]);
  });

  it.each([
    "登录以后不要跳回首页",
    "从此处开始重构",
    "每次打开都会报错",
    "这次不要再改样式了",
    "为什么每次都要刷新？",
    "按钮上写着“永远不要关机”，改短一点",
    "The build always fails on Windows.",
    "Why do we always need two clicks?",
  ])("lets %s pass", (sentence) => {
    expect(findStandingRequests(sentence)).toEqual([]);
  });

  it("does not take project memory in a prompt for the owner's words", () => {
    const memory = "<planlens-memory>\n- 以后不要用 emoji\n</planlens-memory>";
    expect(findStandingRequests(`做一个导出按钮\n\n---\n\n${memory}`)).toEqual([]);
  });
});

describe("whether a rule already says it", () => {
  it.each([
    ["不要用 emoji", "以后不要用 emoji！"],
    ["报错信息用中文", "以后报错信息都用中文"],
    ["金额保留两位小数。不要用 emoji。", "请记住，以后不要用 emoji"],
    ["Use pnpm", "From now on, please always use pnpm."],
  ])("%s covers %s", (rule, sentence) => {
    expect(isKept([ruleSaying(rule)], sentence)).toBe(true);
  });

  it("covers the words a rule was made from", () => {
    const made = ruleSaying("Commit messages hold no emoji", "以后不要用 emoji");
    expect(isKept([made], "以后不要用 emoji")).toBe(true);
  });

  it.each([
    ["报错信息用中文", "以后都用中文"],
    ["按钮要大", "以后按钮要大，颜色统一用蓝色，不要再用红色"],
    ["导出页面里，不要用 emoji", "以后不要用 emoji"],
    ["不要用红色", "以后用红色"],
    ["Never use pnpm", "Always use pnpm"],
    ["以后", "请记住"],
  ])("%s does not cover %s", (rule, sentence) => {
    expect(isKept([ruleSaying(rule)], sentence)).toBe(false);
  });
});
