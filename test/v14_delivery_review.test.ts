import { readdirSync, utimesSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalName } from "../src/engine/hookInstall.js";
import { appendJournalEvents } from "../src/engine/journal.js";
import { addProjectMemory } from "../src/engine/newWorktree.js";
import { buildResumeBrief, renderResume, renderSubagentBrief } from "../src/engine/resume.js";
import { loadRules, retireRule, setRule } from "../src/engine/ruleStore.js";
import { listTold, ruleIndexLine, ruleLine } from "../src/engine/ruleText.js";
import { answerSessionHook, answerToolHook } from "../src/engine/sessionDelivery.js";
import { listDeliveries, SESSIONS_FOLDER } from "../src/engine/sessionState.js";
import { findStandingRequests } from "../src/engine/standingRequest.js";
import { createProject, type TestProject } from "./support/project.js";
import { sizeOf } from "./support/texts.js";

vi.mock("../src/engine/resume.js", async (original) => {
  const real = await original<typeof import("../src/engine/resume.js")>();
  return { ...real, buildResumeBrief: vi.fn(real.buildResumeBrief) };
});

const EN = { locale: "en" as const };
const FAILURE = "Tried a global cache";
const TASK = "Export invoices as CSV";

let project: TestProject;

beforeEach(() => {
  project = createProject([
    {
      ...{ id: "core", title: "Core storage", summary: "Persist invoices" },
      ...{ expectedFiles: ["src/**"], look: ["Open an invoice"] },
    },
  ]);
  addFailure(FAILURE, ["src/core.ts"]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  project.remove();
});

function addFailure(text: string, files: string[], reason?: string): void {
  appendJournalEvents(project.dir, [
    { kind: "attempt", result: "failed", source: "agent", text, files, reason },
  ]);
}

const callOf = (terminal: TerminalName, payload: Record<string, unknown>) => ({
  root: project.dir,
  home: project.dir,
  terminal,
  payload,
  ...EN,
});

function textOf(answer: Record<string, unknown> | null): string {
  const output = answer?.hookSpecificOutput as { additionalContext: string } | undefined;
  const steps = answer?.injectSteps as
    | Array<{ systemMessage: { systemMessage: string } }>
    | undefined;
  return output?.additionalContext ?? steps?.[0]?.systemMessage.systemMessage ?? "";
}

const send = async (terminal: TerminalName, payload: Record<string, unknown>) =>
  textOf(await answerSessionHook(callOf(terminal, payload)));

const start = (source: string, session = "s1", terminal: TerminalName = "claude") =>
  send(terminal, { hook_event_name: "SessionStart", source, session_id: session });

const edit = async (file = "src/core.ts", session = "s1") =>
  textOf(
    await answerToolHook(
      callOf("claude", { hook_event_name: "PostToolUse", session_id: session }),
      [file],
    ),
  );

const ask = (steps: number, extra: Record<string, unknown> = {}) =>
  send("antigravity", { conversationId: "v1", initialNumSteps: steps, ...extra });

/** Makes every mark look `ms` older, as if that much time had passed. */
function passTime(ms: number): void {
  const parent = path.join(project.dir, SESSIONS_FOLDER);
  const at = new Date(Date.now() - ms);
  for (const session of readdirSync(parent)) {
    if (session === ".gitignore") continue;
    for (const mark of readdirSync(path.join(parent, session))) {
      utimesSync(path.join(parent, session, mark), at, at);
    }
  }
}

const addRule = (text: string, paths: string[] = []) =>
  setRule(project.dir, { source: "human", text, paths }, EN).rule;

describe("a session that was started for a task", () => {
  beforeEach(() => {
    const at = new Date().toISOString();
    project.write(".planlens/requests.json", [
      {
        id: "req-1",
        title: TASK,
        expectedOutcome: "A CSV download",
        dependsOnNodeIds: [],
        runnerId: "claude",
        runnerLabel: "Claude",
        status: "running",
        createdAt: at,
        updatedAt: at,
      },
    ]);
    vi.stubEnv("PLANLENS_DISPATCH", "req-1");
  });

  it("is the only one that is taken for it", async () => {
    expect(await start("startup")).toContain("For the full project status run");
    // Started by the first one, or by a person in the same terminal later on.
    for (const [session, terminal] of [
      ["s2", "claude"],
      ["s3", "codex"],
    ] as const) {
      const other = await start("startup", session, terminal);
      expect(other).toContain(FAILURE);
      expect(other).not.toContain(TASK);
    }
    expect(await start("compact", "s2")).not.toContain(TASK);
    expect(await start("compact")).toContain(TASK);
  });

  it("no longer has the task once it was cleared", async () => {
    await start("startup");
    expect(await start("clear")).not.toContain(TASK);
    expect(await start("compact")).not.toContain(TASK);
  });
});

describe("a hook that was stopped before it had an answer", () => {
  const stopNext = () => vi.mocked(buildResumeBrief).mockRejectedValueOnce(new Error("stopped"));

  it.each([
    ["claude", () => start("startup")],
    ["antigravity", () => ask(0)],
  ] as const)(
    "does not count as a delivery to %s, and the next one makes up for it",
    async (terminal, begin) => {
      stopNext();
      await expect(begin()).rejects.toThrow("stopped");
      expect(listDeliveries(project.dir)).toEqual({});
      passTime(60_000);
      expect(await begin()).toContain(FAILURE);
      expect(Object.keys(listDeliveries(project.dir))).toEqual([terminal]);
    },
  );

  it("is made up for as soon as somebody writes or the agent goes on, but only once", async () => {
    const write = (session: string) =>
      send("claude", { hook_event_name: "UserPromptSubmit", prompt: "Go on", session_id: session });
    const goOn = { s1: () => write("s1"), s2: () => edit("pkg/deep/util.ts", "s2") };
    for (const [session, next] of Object.entries(goOn)) {
      stopNext();
      await expect(start("compact", session)).rejects.toThrow("stopped");
      // It could still be at it, for as long as the terminal waits.
      expect(await next()).toBe("");
      passTime(20_000);
      expect(await next()).toBe("");
      passTime(60_000);
      expect(await next()).toContain(FAILURE);
      expect(await next()).toBe("");
      expect(Object.keys(listDeliveries(project.dir))).toEqual(["claude"]);

      // Where that is too slow as well, nobody has to wait for it with every step.
      stopNext();
      await expect(start("compact", session)).rejects.toThrow("stopped");
      passTime(60_000);
      stopNext();
      await expect(next()).rejects.toThrow("stopped");
      passTime(60_000);
      expect(await next()).toBe("");
    }
  });

  it("does not hold up every call of Antigravity, which asks before each of them", async () => {
    for (const steps of [0, 1]) {
      stopNext();
      await expect(ask(steps)).rejects.toThrow("stopped");
      passTime(60_000);
    }
    expect(await ask(2)).toBe("");
    // The next part of a long conversation begins anew.
    expect(await ask(400)).toContain(FAILURE);
  });

  it("is made up for to a helper with what a helper gets", async () => {
    const helper = { session_id: "s1", agent_id: "a1", agent_type: "general-purpose" };
    stopNext();
    await expect(send("claude", { hook_event_name: "SubagentStart", ...helper })).rejects.toThrow(
      "stopped",
    );
    passTime(60_000);
    const call = callOf("claude", { hook_event_name: "PostToolUse", ...helper });
    expect(textOf(await answerToolHook(call, []))).toMatch(/^# Project Memory/);
  });

  it("leaves the brief after a compaction for the next hook", async () => {
    const gemini = (event: string) => send("gemini", { hook_event_name: event, session_id: "g1" });
    await gemini("PreCompress");
    stopNext();
    await expect(gemini("BeforeAgent")).rejects.toThrow("stopped");
    passTime(60_000);
    expect(await gemini("BeforeAgent")).toContain(FAILURE);
    expect(await gemini("BeforeAgent")).toBe("");
  });
});

describe("what the owner writes to Antigravity", () => {
  const HEARD = "# The Owner May Have Asked for Something Lasting";
  const words = { lastUserInput: "From now on every button is blue." };

  it("is heard once, although every call of the turn repeats it", async () => {
    expect(await ask(0, words)).toContain(HEARD);
    passTime(60_000);
    expect(await ask(3, words)).toBe("");
    expect(await ask(5, { lastUserInput: "From now on every link is green." })).toContain(HEARD);
  });

  it("is not taken from a helper conversation, where an agent writes", async () => {
    const helper = { ...words, conversationId: "v2", rootConversationId: "v1" };
    expect(await ask(0, helper)).not.toContain(HEARD);
    expect(loadRules(project.dir, EN).rules).toEqual([]);
  });
});

describe("a rule that a session already knows", () => {
  it("is taken back when it is retired, whatever file is edited", async () => {
    const rule = addRule("Every amount is shown with tax", ["pkg/**"]);
    expect(await start("startup")).toContain("shown with tax");
    expect(await edit()).toBe("");
    retireRule(project.dir, { id: rule.label, base: rule.base, source: "human" }, EN);
    const notes = await edit();
    expect(notes).toContain(rule.label);
    expect(notes).toContain("no longer follow it");
    expect(await edit()).toBe("");
    // A session that never heard of it has nothing to forget.
    expect(await edit("src/core.ts", "s2")).not.toContain(rule.label);
  });

  it("comes again when it changes, whatever file is edited", async () => {
    const rule = addRule("Every amount is shown with tax", ["pkg/**"]);
    await start("startup");
    const change = { source: "human" as const, id: rule.label, base: rule.base };
    setRule(project.dir, { ...change, text: "Every amount is shown without tax" }, EN);
    expect(await edit()).toContain("shown without tax");
    expect(await edit("pkg/deep/util.ts")).toBe("");
  });

  it("is replaced by the one it was merged into", async () => {
    const old = addRule("Every amount is shown with tax", ["pkg/**"]);
    await start("startup");
    const merged = setRule(
      project.dir,
      {
        source: "human",
        text: "Amounts and totals include tax",
        paths: ["pkg/**"],
        from: [`${old.label}@${old.base}`],
      },
      EN,
    ).rule;
    const notes = await edit();
    expect(notes).toContain(`${old.label} is now part of ${merged.label}`);
    expect(notes).toContain("Amounts and totals include tax");
    expect(await edit()).toBe("");
  });
});

describe("what a session has read", () => {
  it("does not come again with the first edit", async () => {
    addFailure("Tried a second cache", ["src/core.ts"], "It was never emptied");
    const brief = await start("startup");
    expect(brief).toContain(FAILURE);
    expect(brief).toContain("It was never emptied");
    expect(await edit()).toBe("");
  });

  it("does not include a rule of which it only saw the title", () => {
    const rule = addRule(`Prices are rounded. ${"Half a cent goes up. ".repeat(10)}`);
    expect(listTold([rule], ruleIndexLine(rule))).toEqual([]);
    expect(listTold([rule], ruleLine(rule, "en"))).toEqual([rule]);
  });

  it("can hold one note that is longer than the usual room", async () => {
    const long = "word ".repeat(78).trim();
    const rule = addRule(`First ${long}`, ["src/**"]);
    const names = ["Second", "Third", "Fourth", "Fifth"];
    // Written on four branches at once, so that all of these versions are shown.
    for (const name of names) {
      appendJournalEvents(project.dir, [
        {
          kind: "rule",
          source: "human",
          ruleId: rule.ruleId,
          label: rule.label,
          revision: rule.current.revision + 1,
          baseEventIds: [rule.current.id],
          status: "active",
          title: name,
          text: `${name} ${long}`,
          paths: ["src/**"],
        },
      ]);
    }
    const notes = await edit();
    expect(notes.length).toBeGreaterThan(1_500);
    for (const name of names) expect(notes).toContain(`${name} word`);
  });
});

describe("the memory that starts a new worktree", () => {
  it("is marked, so that its rules are not taken for new words of the owner", async () => {
    addRule("From now on every amount is shown with tax");
    const prompt = await addProjectMemory("From now on use pnpm.", project.dir, EN);
    expect(prompt).toMatch(/^From now on use pnpm\.\n\n---\n\n<planlens-memory>\n/);
    expect(prompt).toMatch(/\n<\/planlens-memory>$/);
    expect(prompt).toContain("shown with tax");
    expect(findStandingRequests(prompt)).toEqual(["From now on use pnpm."]);
  });
});

describe("the commands a brief names", () => {
  const many = (count: number, size: number) => {
    for (let i = 0; i < count; i++) addFailure(`Approach ${i} ${"x".repeat(size)}`, []);
  };
  const run = (args: string[]) => project.cli(args).stdout;

  it("list what the section leaves out, in the language of the session", async () => {
    many(20, 300);
    const text = renderResume(await buildResumeBrief(project.dir, EN), "en");
    expect(text).toMatch(/- \d+ more, run `deadend list`/);
    expect(text).toMatch(/`node "[^"]+" <command> --lang en --project "[^"]+"`/);
    expect(run(["deadend", "list", "--lang", "en"])).toContain("Approach 0 ");
  });

  it("are explained only where one is named, and helpers stay within their room", async () => {
    const plain = renderResume(await buildResumeBrief(project.dir, EN), "en");
    expect(plain).not.toContain("<command>");
    many(20, 300);
    const helper = renderSubagentBrief(await buildResumeBrief(project.dir, EN), "en");
    expect(helper).toContain("<command>");
    expect(sizeOf(helper)).toBeLessThanOrEqual(2_500);
  });

  it("point to the list that has the full text", async () => {
    addFailure(`Long ${"y".repeat(900)}`, ["src/core.ts"]);
    const notes = await edit();
    expect(notes).toContain("full text in `deadend list`");
    expect(notes).toContain('<command> --lang en --project "');
  });

  it("answer in English when the session is in English, and in Chinese without a flag", async () => {
    const english = renderResume(await buildResumeBrief(project.dir, EN), "en");
    expect(english).toContain(`--lang en --project "${project.dir}"`);
    const chinese = renderResume(await buildResumeBrief(project.dir, { locale: "zh" }), "zh");
    expect(chinese).not.toContain("--lang");
  });

  it("uses all the room when everything fits", async () => {
    const brief = await buildResumeBrief(project.dir, EN);
    const text = renderResume(brief, "en");
    expect(text).not.toMatch(/more, run/);
  });
});
