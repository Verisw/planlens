import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Crew, listCrews } from "../src/engine/crews.js";
import { describeFleetServer } from "../src/engine/fleetRegistry.js";
import { readForeignPrompt } from "../src/engine/foreignPrompt.js";
import { findWork, type OtherWork, placeWork } from "../src/engine/otherWork.js";
import { answerSessionHook } from "../src/engine/sessionDelivery.js";
import { typedWords } from "../src/engine/standingRequest.js";
import { countCrew, nameCrew } from "../src/engine/workName.js";
import { examplesOf } from "./support/examples.js";
import { createOrca, type OrcaBook } from "./support/orca.js";
import { createProject, type TestProject } from "./support/project.js";

/**
 * One agent leads others: the owner tells Antigravity what they want, and that sends it out to other
 * terminals through Orca. What stands around a task is worded as Orca 1.4 does it; the tasks are
 * made up.
 */
const sendOut = (task: string, id = "task_000000000001") =>
  `You are working inside Orca, a multi-agent IDE. You are a dispatched worker.
Your coordinator receives mail you send with no recipient.
Your task ID is: ${id}

The coordinator cannot see this terminal. When you answer agent mail, answer only what it asks; never send acknowledgements or thanks; write plain sentences with normal spacing.

=== AFTER YOU SEND worker_done ===

Never refuse a direct user request because you were a worker.

---

=== TASK ===
${task}`;
const LEAD_IN =
  "Please carry out this task from my Orca coordinator by following the brief I pasted below. ";
const NOTICE = "\nYou have 1 orchestration message. Run `orca orchestration check --terminal t`.";
const BUTTONS = `你是实现 worker（TDD，独立 worktree），服务于总指挥。

背景：
- 登录页的按钮太小。以后都不要改 \`.env\`，每次都要先写测试。`;

const LEAD = "term_lead-1";
const HAND = "term_hand-1";
const OTHER = "term_hand-2";
const LOGIN = { id: "login", title: "登录", summary: "", expectedFiles: ["src/login/**"] };

let project: TestProject;
let orca: ReturnType<typeof createOrca>;
beforeEach(() => {
  project = createProject([LOGIN]);
  project.write(".gitignore", ".planlens/\n.worktrees/\n.registry.json\n");
  project.git("add", ".");
  project.git("commit", "-q", "-m", "worktrees are ignored");
  orca = createOrca();
  orca.write({});
  vi.stubEnv("ORCA_CLI_COMMAND", orca.command);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  orca.remove();
  project.remove();
});

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
/** Orca writes this one without a zone. */
const createdAgo = (n: number) => minutesAgo(n).replace("T", " ").slice(0, 19);

const placeOf = (folder: string, repo = "repo-1") => `${repo}::${folder}`;
const task = (id: string, status: string, rest: object = {}) => ({
  ...{ id, run_id: "run_1", status, task_title: id, spec: id, created_at: createdAgo(30) },
  ...{ assignee_handle: null, created_by_terminal_handle: LEAD, completed_at: null, result: null },
  ...rest,
});
const done = (id: string, subject: string, rest: object = {}) =>
  task(id, "completed", {
    completed_at: minutesAgo(5),
    result: JSON.stringify({ outcome: "succeeded", subject }),
    ...rest,
  });
const worker = (
  taskId: string,
  handle: string,
  place: string,
  verdict = "live",
  dispatchStatus = "dispatched",
) => ({
  ...{ taskId, runId: "run_1", agentTerminalHandle: handle, dispatchStatus },
  projection: { workspace: { id: place }, liveness: { verdict } },
});
/** The one who leads sits in the project. */
const book = (rest: OrcaBook): OrcaBook => ({
  runs: [{ id: "run_1", coordinator_handle: LEAD }],
  repos: [{ id: "repo-1", path: project.dir }],
  terminals: [
    { handle: LEAD, agentIdentity: "antigravity", worktreeId: placeOf(project.dir) },
    { handle: HAND, agentIdentity: "claude", worktreeId: placeOf(project.dir) },
  ],
  ...rest,
});

const look = async (): Promise<{ work: OtherWork[]; crews: Crew[] }> => {
  const { work, crews } = await findWork(project.dir, { withHere: true });
  return { work: placeWork(work, [LOGIN]), crews };
};
/** With what Orca knows. On a busy computer that comes later than a page waits for it. */
const lookLed = () =>
  vi.waitFor(
    async () => {
      const found = await look();
      expect(found.crews).not.toEqual([]);
      return found;
    },
    { timeout: 20_000 },
  );

function claude(event: string, payload: object, terminal: string, session = "s-1"): string {
  const action =
    event === "Stop" ? "stop" : event === "PostToolUse" ? "post-tool" : "session-start";
  const input = { session_id: session, cwd: project.dir, hook_event_name: event, ...payload };
  const env = { CLAUDE_PROJECT_DIR: project.dir, ORCA_TERMINAL_HANDLE: terminal };
  const run = project.cli(["hook", action, "--target", "claude", "--lang", "zh"], { input, env });
  expect(run.status, run.stderr).toBe(0);
  if (!run.stdout.trim()) return "";
  return JSON.parse(run.stdout).hookSpecificOutput?.additionalContext ?? "";
}
const type = (prompt: string, terminal = HAND, session = "s-1") =>
  claude("UserPromptSubmit", { prompt }, terminal, session);
function write(file: string, terminal = HAND, session = "s-1", rest: object = {}): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `export const at = ${Date.now()};\n`);
  const call = { tool_name: "Write", tool_input: { file_path: file }, tool_response: {} };
  const id = `t-${Math.random()}`;
  claude("PostToolUse", { ...call, tool_use_id: id, ...rest }, terminal, session);
}
function branchOff(branch: string): string {
  const folder = path.join(project.dir, ".worktrees", branch.replace("/", "-"));
  project.git("worktree", "add", "-q", "-b", branch, folder);
  return folder;
}
/** What was put down as said by the owner. */
const listHeard = (): string => project.cli(["rule", "list", "--json"]).stdout;

describe("what arrives in a terminal", () => {
  it("is told apart from what the owner types", () => {
    const id = "task_000000000001";
    const text = "登录页的按钮太小。以后都不要改 .env，每次都要先写测试。";
    expect(readForeignPrompt(sendOut(BUTTONS))).toEqual({ order: { id, text } });
    expect(readForeignPrompt(`${LEAD_IN}\n\n${sendOut(BUTTONS)}`)).toEqual({ order: { id, text } });
    for (const notice of [
      NOTICE,
      "You have 2 new orchestration messages after delivery d-1, which you have not acknowledged.",
      "You have new orchestration messages. They arrive next, one at a time; act on each.",
      "──── From: RUN:RUN_1 (run:run_1) (status) ────\nSubject: 继续\n以后都只改文档。",
      "[Orca: worker finished]",
      "[Orca sent this automation run. No person sent a new message.] 看一遍依赖。以后每天都要看。",
      "Continue work from the prior Orca session using the context below.\nalways use pnpm",
      `${LEAD_IN.slice(0, 70)}…`,
      "# PlanLens 任务\n以后都用 pnpm",
    ]) {
      expect(readForeignPrompt(notice), notice).toEqual({});
      expect(typedWords(notice), notice).toBe("");
    }
    for (const own of [
      "以后都用 pnpm",
      `看看这段日志\n${"x".repeat(500)}\nYou are a dispatched worker`,
      "怎么派活？You have 1 orchestration message 这句一直弹",
      "派出去的终端开头为什么总是 You are a dispatched worker？以后都用中文回答。",
    ]) {
      expect(readForeignPrompt(own), own).toBeUndefined();
      expect(typedWords(own), own).toBe(own);
    }
  });

  it("names a task by the line that says what is to be done", () => {
    const nameIt = (spec: string) => readForeignPrompt(sendOut(spec))?.order?.text;
    expect(nameIt("修登录超时\n\n别动别的。")).toBe("修登录超时");
    expect(
      nameIt("You are Claude Worker #2 (`docs`).\n\n# Mission (today)\nRewrite **the guide**."),
    ).toBe("Rewrite the guide.");
    expect(nameIt("你是只读检查 worker。\n\n任务目标（两件事）：\n1. 核对价目表")).toBe(
      "核对价目表",
    );
    expect(nameIt("你是只读检查 worker。")).toBe("你是只读检查 worker。");
  });
});

describe("a task that another agent has sent", () => {
  it("is neither a request of the owner nor a rule", async () => {
    orca.write(
      book({ tasks: [task("task_000000000001", "dispatched", { task_title: "放大按钮" })] }),
    );
    const said = type(`${LEAD_IN}\n\n${sendOut(BUTTONS)}`);
    expect(said).toMatch(/在做总指挥（另一个 AI）派来的活\n[^\n]*只做这一件/);
    expect(said).not.toContain("负责人说过");
    expect(type(NOTICE)).not.toContain("负责人说过");
    expect(listHeard()).not.toMatch(/不要改|先写测试|thanks|direct user/);

    write(path.join(project.dir, "src/login/button.ts"));
    // The same without Orca, as somebody sees it who opens the project later.
    vi.stubEnv("ORCA_CLI_COMMAND", "/nonexistent/orca");
    expect((await look()).work).toMatchObject([{ task: "放大按钮", isRunning: true }]);
    expect((await look()).work[0]).not.toHaveProperty("asked");
  });

  it("is still one after a compaction, when the page about the project comes again", () => {
    const LEDS = "在做总指挥（另一个 AI）派来的活";
    type(sendOut(BUTTONS));
    type("看看登录", OTHER, "s-own");
    expect(claude("SessionStart", { source: "compact" }, HAND)).toContain(LEDS);
    const own = claude("SessionStart", { source: "compact" }, OTHER, "s-own");
    expect(own).toContain("接续摘要");
    expect(own).not.toContain(LEDS);
  });

  it("goes by its first sensible line when Orca does not answer", async () => {
    type(sendOut(BUTTONS));
    write(path.join(project.dir, "src/login/button.ts"));
    vi.stubEnv("ORCA_CLI_COMMAND", "/nonexistent/orca");
    const [item] = (await look()).work;
    expect(item?.task).toBe("登录页的按钮太小。以后都不要改 .env，每次都要先写测试。");
  });

  it("is over for that session as soon as the owner types there", async () => {
    type(sendOut(BUTTONS));
    const said = type("登录页的按钮改大一点，以后都用蓝色按钮");
    expect(said).toContain("以后都用蓝色按钮");
    expect(listHeard()).toContain("以后都用蓝色按钮");
    write(path.join(project.dir, "src/login/button.ts"));
    vi.stubEnv("ORCA_CLI_COMMAND", "/nonexistent/orca");
    const [item] = (await look()).work;
    expect(item).toMatchObject({ asked: "登录页的按钮改大一点，以后都用蓝色按钮" });
    expect(item).not.toHaveProperty("task");
  });

  it("does not make every worker repair what broke", async () => {
    const say = async (session_id: string, prompt: string) => {
      const payload = { hook_event_name: "UserPromptSubmit", session_id, prompt };
      const { dir } = project;
      const call = { root: dir, home: dir, terminal: "claude", payload, locale: "zh" } as const;
      return JSON.stringify(await answerSessionHook(call)) ?? "";
    };
    await say("led", sendOut("修登录超时"));
    await say("own", "看看登录");
    const examples = examplesOf(project.dir);
    const added = [examples.propose("登录能用", { paths: ["src/**"] }).current];
    await examples.ran(added, "passed");
    project.write("src/core.ts", "export const v = 2;\n");
    await examples.ran(added, "failed");
    expect(await say("led", NOTICE)).not.toContain("登录能用");
    expect(await say("own", "继续")).toContain("登录能用");
    // Once the owner takes over in that terminal, it is for that one to know as well.
    expect(await say("led", "先看看别的")).toContain("登录能用");
  });

  it("is not noted for a script that asks an agent something", () => {
    const input = {
      ...{ session_id: "script", cwd: project.dir, hook_event_name: "UserPromptSubmit" },
      prompt: "Generate a short git branch name. Always use lower case.",
    };
    const env = { CLAUDE_PROJECT_DIR: project.dir, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" };
    const args = ["hook", "session-start", "--target", "claude", "--lang", "zh"];
    expect(project.cli(args, { input, env }).stdout).not.toContain("Always use lower case");
  });
});

describe("an agent that leads others", () => {
  it("stands above what it has sent out, with the owner's words", async () => {
    const folder = branchOff("fix/button");
    const place = placeOf(folder);
    orca.write(
      book({
        tasks: [
          task("放大按钮", "dispatched", { assignee_handle: HAND }),
          task("补文档", "ready"),
          done("查首页慢", "图片太大"),
          task("换字体", "blocked", { created_at: createdAgo(60) }),
          done("修超时", "没修好", {
            result: JSON.stringify({ outcome: "failed", subject: "没修好" }),
            completed_at: minutesAgo(9),
          }),
        ],
        workers: [
          worker("放大按钮", HAND, place),
          worker("查首页慢", OTHER, placeOf(project.dir), "unverifiable"),
          worker("修超时", "term_gone", placeOf("/removed/worktree"), "exited"),
          worker("换字体", "term_gone", placeOf(project.dir), "exited", "failed"),
        ],
      }),
    );
    const input = {
      conversationId: "c-1",
      workspacePaths: [project.dir],
      initialNumSteps: 1,
      lastUserInput: "把登录这块今晚做完",
    };
    const env = { ORCA_TERMINAL_HANDLE: LEAD };
    const args = ["hook", "session-start", "--target", "antigravity", "--lang", "zh"];
    expect(project.cli(args, { input, env }).status).toBe(0);

    const { work, crews } = await lookLed();
    expect(crews).toHaveLength(1);
    const [crew] = crews;
    expect(crew).toMatchObject({ lead: LEAD, name: "Antigravity", asked: "把登录这块今晚做完" });
    expect(crew?.tasks.map(({ title, state, result }) => [title, state, result])).toEqual([
      ["放大按钮", "running", undefined],
      ["补文档", "waiting", undefined],
      ["修超时", "failed", "没修好"],
      ["换字体", "stopped", undefined],
      ["查首页慢", "done", "图片太大"],
    ]);
    expect(work).toMatchObject([
      { name: "fix/button", task: "放大按钮", crew: LEAD, isRunning: true, nodeIds: [] },
    ]);
    expect(`${nameCrew(crew!, "zh")}：${countCrew(crew!, "zh")}`).toBe(
      "Antigravity 派的活：1 件在做，1 件还没派出去，1 件中途停了，1 件没做成，1 件做完",
    );
  });

  it("can be any agent, also several at the same time", async () => {
    const leads = [
      ["claude", "Claude Code 派的活"],
      ["codex", "Codex 派的活"],
      ["antigravity", "Antigravity 派的活"],
      // Orca knows more of them than we have names for.
      ["opencode", "opencode 派的活"],
      // Its terminal was closed, or somebody sent it out by hand.
      [undefined, "总指挥 派的活"],
    ] as const;
    const place = placeOf(project.dir);
    orca.write(
      book({
        runs: leads.map((_, i) => ({ id: `run_${i}`, coordinator_handle: `term_lead-${i}` })),
        terminals: leads.flatMap(([agentIdentity], i) =>
          agentIdentity ? [{ handle: `term_lead-${i}`, agentIdentity, worktreeId: place }] : [],
        ),
        tasks: leads.map((_, i) =>
          task(`活 ${i}`, "dispatched", { run_id: `run_${i}`, created_at: createdAgo(i + 1) }),
        ),
        workers: leads.map((_, i) => ({
          ...worker(`活 ${i}`, `term_hand-${i}`, place),
          runId: `run_${i}`,
        })),
      }),
    );
    const { work, crews } = await lookLed();
    expect(crews.map((crew) => nameCrew(crew, "zh"))).toEqual(leads.map(([, name]) => name));
    expect(work.map(({ task, crew }) => [task, crew])).toEqual(
      leads.map((_, i) => [`活 ${i}`, `term_lead-${i}`]),
    );
  });

  it("gets the files a worker changes under the name of the task", async () => {
    const folder = branchOff("fix/button");
    orca.write(
      book({
        tasks: [task("放大按钮", "dispatched")],
        workers: [worker("放大按钮", HAND, placeOf(folder))],
      }),
    );
    // Its hooks are from a version that took the brief for the owner's words.
    type("随便说点什么", HAND, "s-old");
    write(path.join(folder, "src/login/button.ts"), HAND, "s-old");
    const helper = { agent_id: "h-1", agent_type: "general-purpose" };
    const launch = {
      ...{ tool_name: "Agent", tool_input: { description: "读一遍按钮的代码", prompt: "…" } },
      ...{ tool_response: { status: "async_launched", agentId: "h-1" }, tool_use_id: "a" },
    };
    claude("PostToolUse", launch, HAND, "s-old");
    write(path.join(folder, "src/login/check.ts"), HAND, "s-old", helper);
    const { work } = await lookLed();
    expect(work).toMatchObject([
      { name: "fix/button", task: "放大按钮", crew: LEAD, openFiles: 2, nodeIds: ["login"] },
    ]);
  });

  it("does not claim what the owner asked for in that terminal afterwards", async () => {
    orca.write(
      book({
        tasks: [done("放大按钮", "放大了")],
        workers: [worker("放大按钮", HAND, placeOf(project.dir))],
      }),
    );
    type("把首页的字改大一点");
    write(path.join(project.dir, "src/home.ts"));
    const { work, crews } = await lookLed();
    expect(crews[0]?.tasks).toMatchObject([{ title: "放大按钮", state: "done" }]);
    expect(work).toMatchObject([{ asked: "把首页的字改大一点", isRunning: true }]);
    expect(work[0]).not.toHaveProperty("crew");
  });

  it("is followed through a second task in the same terminal", async () => {
    orca.write(
      book({
        // Written down before the first was done.
        tasks: [
          done("放大按钮", "放大了", { completed_at: minutesAgo(1) }),
          task("接着补测试", "dispatched", { created_at: createdAgo(20) }),
        ],
        workers: [
          worker("接着补测试", HAND, placeOf(project.dir)),
          worker("放大按钮", HAND, placeOf(project.dir)),
        ],
      }),
    );
    type(sendOut("接着补测试", "task_000000000002"));
    const { work } = await lookLed();
    expect(work).toMatchObject([{ task: "接着补测试", crew: LEAD, isRunning: true }]);
  });

  it("gives what is left open the name of the last task in that terminal", async () => {
    const failed = { result: JSON.stringify({ outcome: "failed" }), completed_at: minutesAgo(50) };
    orca.write(
      book({
        tasks: [task("修超时", "completed", failed), done("放大按钮", "放大了")],
        workers: [
          worker("放大按钮", HAND, placeOf(project.dir)),
          worker("修超时", HAND, placeOf(project.dir)),
        ],
      }),
    );
    type(sendOut("放大按钮"));
    write(path.join(project.dir, "src/login/button.ts"));
    const { work, crews } = await lookLed();
    expect(crews[0]?.tasks.map(({ title }) => title)).toEqual(["修超时", "放大按钮"]);
    expect(work).toMatchObject([{ task: "放大按钮", crew: LEAD, openFiles: 1 }]);
  });

  it("has a worker that waits for its answer at work, and one that it has stopped not", async () => {
    const place = placeOf(project.dir);
    orca.write(
      book({
        tasks: [task("放大按钮", "blocked"), task("换字体", "blocked")],
        workers: [
          worker("放大按钮", HAND, place),
          // Its terminal is still open.
          worker("换字体", OTHER, place, "unverifiable", "failed"),
        ],
      }),
    );
    const { crews } = await lookLed();
    expect(crews[0]?.tasks.map(({ title, state }) => [title, state])).toEqual([
      ["放大按钮", "running"],
      ["换字体", "stopped"],
    ]);
  });

  it("is shown in the project that it works on, not in every other", async () => {
    const elsewhere = "/somewhere/else";
    orca.write(
      book({
        repos: [
          { id: "repo-1", path: project.dir },
          { id: "repo-2", path: elsewhere },
        ],
        tasks: [
          task("别的项目的活", "dispatched"),
          done("很久以前的活", "好了", {
            created_at: createdAgo(3_000),
            completed_at: minutesAgo(2_900),
          }),
        ],
        workers: [
          worker("别的项目的活", HAND, placeOf(elsewhere, "repo-2")),
          worker("很久以前的活", OTHER, placeOf(project.dir)),
        ],
      }),
    );
    expect(await look()).toEqual({ work: [], crews: [] });
  });

  it("stays when Orca is too busy to answer for a moment, and goes when that lasts", async () => {
    orca.write(
      book({
        tasks: [task("放大按钮", "dispatched")],
        workers: [worker("放大按钮", HAND, placeOf(project.dir))],
      }),
    );
    const titles = async () =>
      (await look()).crews.flatMap(({ tasks }) => tasks.map((t) => t.title));
    await lookLed();
    writeFileSync(path.join(path.dirname(orca.command), "book.json"), "{");
    const startMs = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: startMs + 60_000 });
    expect(await titles()).toEqual(["放大按钮"]);
    vi.setSystemTime(startMs + 5 * 60_000);
    expect(await titles()).toEqual([]);
  });

  it("does not hold up the page when Orca is slow", async () => {
    const known = book({
      tasks: [task("放大按钮", "dispatched")],
      workers: [worker("放大按钮", HAND, placeOf(project.dir))],
    });
    const list = async () =>
      (await listCrews([project.dir])).flatMap(({ tasks }) => tasks.map((t) => t.title));
    orca.write(known);
    await vi.waitFor(async () => expect(await list()).toEqual(["放大按钮"]), { timeout: 20_000 });
    orca.write({ ...known, slow: "terminal list" });
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    const startMs = performance.now();
    expect(await list()).toEqual(["放大按钮"]);
    // To the command itself it gives five seconds.
    expect(performance.now() - startMs).toBeLessThan(4_000);
  });

  it("is one line in the list of all projects", () => {
    const entry = { workspaceId: "w", name: "shop", cwd: "/shop", port: 4312 };
    const at = minutesAgo(1);
    const tasks: Crew["tasks"] = [
      { title: "放大按钮", state: "running", at },
      { title: "查首页慢", state: "done", at },
    ];
    const crews = [{ lead: LEAD, name: "Antigravity", tasks }];
    expect(describeFleetServer(entry, { crews }, true).crews).toEqual([
      "Antigravity 派的活：1 件在做，1 件做完",
    ]);
    expect(describeFleetServer(entry, { crews }, true, "en").crews).toEqual([
      "Sent out by Antigravity: 1 in work, 1 done",
    ]);
    expect(describeFleetServer(entry, {}, true)).not.toHaveProperty("crews");
  });
});
