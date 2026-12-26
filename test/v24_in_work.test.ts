import { mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDemoSnapshot, createDemoWork } from "../src/engine/demoData.js";
import { describeFleetServer } from "../src/engine/fleetRegistry.js";
import { findWork, type OtherWork, placeWork } from "../src/engine/otherWork.js";
import { markProject } from "../src/engine/projectRoot.js";
import { isAgentAtWork, SESSIONS_FOLDER } from "../src/engine/sessionState.js";
import { typedWords } from "../src/engine/standingRequest.js";
import { createProject, type TestProject } from "./support/project.js";

/** What the hooks of Claude Code send, as it was written down on 2026-12-24 with 2.1.357. */
const SESSION = { session_id: "s-1", transcript_path: "/tmp/s-1.jsonl" };
const LOGIN = { id: "login", title: "登录", summary: "", expectedFiles: ["src/login/**"] };
const ORDERS = { id: "orders", title: "订单", summary: "", expectedFiles: ["src/orders/**"] };

let project: TestProject;
beforeEach(() => {
  project = createProject([LOGIN, ORDERS]);
  project.write(".gitignore", ".planlens/\n.worktrees/\n");
  project.write("src/login/index.ts", "export const v = 1;\n");
  project.git("add", ".");
  project.git("commit", "-q", "-m", "worktrees are ignored");
});
afterEach(() => project.remove());

function hook(action: "session-start" | "post-tool" | "stop", event: string, payload: object) {
  const input = { ...SESSION, cwd: project.dir, hook_event_name: event, ...payload };
  const env = { CLAUDE_PROJECT_DIR: project.dir };
  const run = project.cli(["hook", action, "--target", "claude", "--lang", "zh"], { input, env });
  expect(run.status, run.stderr).toBe(0);
}
const ask = (prompt: string, rest: object = {}) =>
  hook("session-start", "UserPromptSubmit", { prompt, ...rest });
const callTool = (name: string, input: object, response: object = {}, helper?: string) =>
  hook("post-tool", "PostToolUse", {
    tool_name: name,
    tool_input: input,
    tool_response: response,
    tool_use_id: `t-${Math.random()}`,
    ...(helper ? { agent_id: helper, agent_type: "general-purpose" } : {}),
  });
const sendOut = (helper: string, description: string, status = "async_launched") =>
  callTool("Agent", { description, prompt: "…" }, { status, agentId: helper });
const end = (helper: string) =>
  hook("stop", "SubagentStop", { agent_id: helper, agent_type: "general-purpose" });

function branchOff(branch: string): string {
  const folder = path.join(project.dir, ".worktrees", branch.replace("/", "-"));
  project.git("worktree", "add", "-q", "-b", branch, folder);
  return folder;
}
/** Written like an agent does, with the hook that follows. */
function edit(file: string, helper?: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `export const at = ${Date.now()};\n`);
  callTool("Write", { file_path: file, content: "…" }, { filePath: file }, helper);
}
const list = async (withHere = true): Promise<OtherWork[]> =>
  placeWork((await findWork(project.dir, { withHere })).work, [LOGIN, ORDERS]);

describe("what the page knows about somebody at work", () => {
  it("is the task a helper was sent out with, from its first file until it is merged", async () => {
    const folder = branchOff("fix/login");
    ask("登录那边老是超时，修一下");
    sendOut("a1", "修登录超时");
    edit(path.join(folder, "src/login/index.ts"), "a1");
    expect(await list()).toMatchObject([
      { name: "fix/login", task: "修登录超时", isRunning: true, openFiles: 1, nodeIds: ["login"] },
    ]);

    project.git("-C", folder, "commit", "-qam", "fix: 等久一点再算超时");
    end("a1");
    // Who sent it out goes on, until it stops as well.
    expect(await list()).toMatchObject([
      { asked: "登录那边老是超时，修一下", isRunning: true, nodeIds: [] },
      { name: "fix/login" },
    ]);
    hook("stop", "Stop", {});
    const [done, ...others] = await list();
    expect(others).toEqual([]);
    expect(done).toMatchObject({ task: "修登录超时", title: "等久一点再算超时" });
    expect(done).not.toHaveProperty("isRunning");
    expect(done).not.toHaveProperty("openFiles");

    project.git("merge", "-q", "fix/login");
    expect(await list()).toEqual([]);
  });

  it("is not the task of somebody who only reads there", async () => {
    const folder = branchOff("feat/export");
    sendOut("writer", "订单能导出");
    sendOut("reader", "检查导出写得对不对");
    edit(path.join(folder, "src/orders/export.ts"), "writer");
    const run = (command: string, helper: string) =>
      callTool("Bash", { command }, { stdout: "", stderr: "" }, helper);
    run(`cd ${folder} && git log --oneline | head`, "reader");
    const taskThere = async () => (await list()).find(({ name }) => name === "feat/export")?.task;
    expect(await taskThere()).toBe("订单能导出");
    // A commit is not only looking.
    run(`cd ${folder} && git add -A && git commit -m "导出"`, "reader");
    expect(await taskThere()).toBe("检查导出写得对不对");
  });

  it("is there before a file is written, and gone when nothing came of it", async () => {
    sendOut("a2", "查一下为什么慢");
    expect(await list()).toMatchObject([{ task: "查一下为什么慢", isRunning: true, nodeIds: [] }]);
    // An agent that reads about the project at its start is told nothing about itself.
    expect(await list(false)).toEqual([]);
    end("a2");
    expect(await list()).toEqual([]);
    // One that was waited for is over when it is heard of.
    sendOut("a3", "看一眼文档", "completed");
    expect(await list()).toEqual([]);
  });

  it("is what the owner asked for where nobody else was sent out", async () => {
    ask("订单页要能按日期筛选");
    edit(path.join(project.dir, "src/orders/filter.ts"));
    ask("继续");
    const [here] = await list();
    expect(here).toMatchObject({
      isHere: true,
      asked: "订单页要能按日期筛选",
      nodeIds: ["orders"],
    });
    expect(here).toMatchObject({ name: "main", openFiles: 1, isRunning: true });
    expect(await list(false)).toEqual([]);
  });

  it("is not what a helper did there before, once somebody else writes", async () => {
    sendOut("a4", "修登录超时");
    edit(path.join(project.dir, "src/login/index.ts"), "a4");
    end("a4");
    project.git("commit", "-qam", "等久一点");
    // Later, as `utimes` has it: the marks of the helper are from an hour ago.
    const folder = path.join(project.dir, SESSIONS_FOLDER);
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) utimesSync(path.join(entry.parentPath, entry.name), hourAgo, hourAgo);
    }
    ask("订单要能导出成表格");
    edit(path.join(project.dir, "src/orders/export.ts"));
    const [here, ...others] = await list();
    expect(others).toEqual([]);
    expect(here).toMatchObject({ asked: "订单要能导出成表格", nodeIds: ["orders"] });
    expect(here).not.toHaveProperty("task");
  });

  it("is there once, also when a script goes on writing for the agent", async () => {
    ask("登录那边老是超时，修一下");
    edit(path.join(project.dir, "src/login/index.ts"));
    const look = { tool_name: "Bash", tool_input: { command: "node gen.mjs" }, tool_use_id: "g" };
    hook("post-tool", "PostToolUse", { ...look, tool_response: { stdout: "" } });
    // It wrote there itself an hour ago. Since then only its script does.
    const folder = path.join(project.dir, SESSIONS_FOLDER);
    const hourAgo = new Date(Date.now() - 60 * 60_000);
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      if (entry.name.startsWith("at-")) utimesSync(file, hourAgo, hourAgo);
    }
    writeFileSync(path.join(project.dir, "src/login/made.ts"), "export const v = 1;\n");
    const [here, ...others] = await list();
    expect(others).toEqual([]);
    expect(here).toMatchObject({
      asked: "登录那边老是超时，修一下",
      isRunning: true,
      openFiles: 2,
    });
  });

  it("does not become somebody's by a look at it", async () => {
    const folder = branchOff("feat/export");
    writeFileSync(path.join(folder, "src/login/index.ts"), "export const v = 2;\n");
    project.git("-C", folder, "commit", "-qam", "导出做完了");
    ask("登录页为什么会闪一下？");
    callTool("Bash", { command: `git -C ${folder} log --oneline` }, { stdout: "", stderr: "" });
    const [question, done, ...others] = await list();
    expect(others).toEqual([]);
    expect(question).toMatchObject({
      asked: "登录页为什么会闪一下？",
      isRunning: true,
      nodeIds: [],
    });
    expect(done).toMatchObject({ name: "feat/export", title: "导出做完了" });
    expect(done).not.toHaveProperty("isRunning");
    expect(done).not.toHaveProperty("asked");
  });

  it("shows both sessions that share a folder", async () => {
    ask("登录那边老是超时，修一下");
    edit(path.join(project.dir, "src/login/index.ts"));
    ask("订单为什么这么慢？", { session_id: "s-2" });
    const look = {
      tool_name: "Bash",
      tool_input: { command: "ls" },
      tool_response: { stdout: "" },
    };
    hook("post-tool", "PostToolUse", { session_id: "s-2", tool_use_id: "look", ...look });
    const asked = (await list()).map((item) => item.asked);
    expect(asked.sort()).toEqual(["登录那边老是超时，修一下", "订单为什么这么慢？"].sort());
  });

  it("ends with the turn, also when that ended in a worktree inside of the project", async () => {
    // As installing the hooks does, so that every worktree knows what it belongs to.
    markProject(project.dir);
    const folder = branchOff("feat/export");
    ask("订单要能导出成表格");
    const file = path.join(folder, "src/login/index.ts");
    writeFileSync(file, "export const v = 3;\n");
    const write = { tool_name: "Write", tool_input: { file_path: file }, tool_response: {} };
    hook("post-tool", "PostToolUse", { cwd: folder, tool_use_id: "w", ...write });
    expect(isAgentAtWork(folder) && isAgentAtWork(project.dir)).toBe(true);
    expect(await list()).toMatchObject([{ name: "feat/export", asked: "订单要能导出成表格" }]);
    project.git("-C", folder, "commit", "-qam", "导出");
    hook("stop", "Stop", { cwd: folder });
    expect(isAgentAtWork(folder) || isAgentAtWork(project.dir)).toBe(false);
    project.git("merge", "-q", "feat/export");
    expect(await list()).toEqual([]);
  });

  it("holds no token that only its shape gives away", async () => {
    const token = `ghp_${"aB3dE5fG7hJ9kL1mN2pQ4rS6tU8vW0xY1zA3"}`;
    ask(`部署一下，我的 token 是 ${token}，数据库密码是 hunter-22!x`);
    edit(path.join(project.dir, "src/login/index.ts"));
    const [{ asked = "" } = {}] = await list();
    expect(asked).toMatch(/^部署一下/);
    expect(asked).not.toMatch(/ghp_|hunter/);
  });

  it("holds no pasted text and no secret", async () => {
    project.write(".env", "API_KEY=sk-live-4242424242424242\n");
    ask("用 sk-live-4242424242424242 试一下登录\n```\n一大段日志\n```\n<x-note>别人的话</x-note>");
    edit(path.join(project.dir, "src/login/index.ts"));
    const [{ asked = "" } = {}] = await list();
    expect(asked).toMatch(/^用 .+ 试一下登录$/);
    expect(asked).not.toContain("4242");
    const folder = path.join(project.dir, SESSIONS_FOLDER);
    const files = readdirSync(folder, { recursive: true, withFileTypes: true });
    const texts = files
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"));
    expect(texts.join("\n")).toContain("试一下登录");
    expect(texts.join("\n")).not.toMatch(/4242|一大段日志|别人的话/);
  });
});

it("belongs to the part that has most of its code", async () => {
  const folder = branchOff("feat/both");
  for (const file of ["orders/a.ts", "orders/b.ts", "login/index.ts"]) {
    mkdirSync(path.join(folder, "src/orders"), { recursive: true });
    writeFileSync(path.join(folder, "src", file), "export const x = 2;\n");
  }
  project.git("-C", folder, "add", ".");
  project.git("-C", folder, "commit", "-q", "-m", "先做一半");
  writeFileSync(path.join(folder, "src/orders/a.ts"), "export const x = 3;\n");
  project.git("-C", folder, "commit", "-qam", "再做一半");
  expect(await list()).toMatchObject([
    { title: "再做一半", earlier: ["先做一半"], nodeIds: ["orders", "login"] },
  ]);
});

it("is in the list of all projects by name, part and time", () => {
  const entry = { workspaceId: "w", name: "shop", cwd: "/shop", port: 4312 };
  const at = "2026-12-24T19:00:00.000Z";
  const otherWork: OtherWork[] = [
    {
      name: "fix/login",
      task: "修登录超时",
      title: "等久一点",
      isRunning: true,
      at,
      nodeIds: ["login"],
    },
    { name: "main", isHere: true, openFiles: 2, at, nodeIds: ["orders", "login"] },
    { name: "feat/x", title: "换个写法", at, nodeIds: [] },
  ];
  const { inWork } = describeFleetServer(entry, { nodes: [LOGIN, ORDERS], otherWork }, true);
  expect(inWork).toEqual([
    { title: "修登录超时", part: "登录", at, isRunning: true },
    { title: "2 个文件还没提交", part: "订单", at, isRunning: true },
    { title: "换个写法", at, isRunning: false },
  ]);
});

it("can be seen in the demo, in both languages", () => {
  const known = new Set(createDemoSnapshot().nodes.map(({ id }) => id));
  const [zh, en] = [createDemoWork("zh"), createDemoWork("en")];
  const parts = zh.otherWork.flatMap(({ nodeIds }) => nodeIds);
  expect(parts.filter((id) => !known.has(id))).toEqual([]);
  expect(JSON.stringify(zh)).toMatch(/\p{Script=Han}/u);
  expect(JSON.stringify(en)).not.toMatch(/\p{Script=Han}/u);
});

it("finds what was typed around a huge paste without delay", () => {
  const paste = "const pick = <T,>(items: Array<Map<string, T>>): T => items[0];\n".repeat(6_000);
  const startedMs = Date.now();
  const words = typedWords(`看看这段为什么慢\n${paste}\n别改接口`);
  expect(Date.now() - startedMs).toBeLessThan(1_000);
  expect(words).toContain("看看这段为什么慢");
  expect(words).toContain("别改接口");
});
