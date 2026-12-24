import { readdirSync, utimesSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendJournalEvents } from "../src/engine/journal.js";
import { hashStatement } from "../src/engine/schema.js";
import { listDeliveries, SESSIONS_FOLDER } from "../src/engine/sessionState.js";
import { createProject, type TestProject } from "./support/project.js";

const STATEMENT = "Invoices are stored in SQLite";
const NODES = [
  {
    id: "core",
    title: "Core storage",
    summary: "Persist invoices",
    expectedFiles: ["src/**"],
    look: ["Open an invoice"],
    assumptions: [{ id: "db", statement: STATEMENT, risk: "high" }],
  },
];
const BRIEF_TITLE = "# Resume Brief: Demo";
const FAILURE = "Tried a global cache";
const NOTES_TITLE = "# Project Records About the Files You Just Edited";

let project: TestProject;

beforeEach(() => {
  project = createProject(NODES);
  appendJournalEvents(project.dir, [
    {
      kind: "attempt",
      result: "failed",
      source: "agent",
      nodeId: "core",
      text: FAILURE,
      files: ["src/core.ts"],
    },
  ]);
});

afterEach(() => project.remove());

function decide(note: string): void {
  project.write(".planlens/review.json", {
    blueprintVersion: "1",
    reviewedAt: "2026-12-20T00:00:00.000Z",
    overallStatus: "approved",
    decisions: [
      {
        assumptionId: "db",
        nodeId: "core",
        statementHash: hashStatement(STATEMENT),
        action: "override",
        note,
        decidedAt: "2026-12-20T00:00:00.000Z",
      },
    ],
  });
}

function hook(
  action: "session-start" | "post-tool",
  terminal: string,
  payload: object,
  env: Record<string, string> = {},
): string {
  const result = project.cli(["hook", action, "--target", terminal, "--lang", "en"], {
    input: { cwd: project.dir, ...payload },
    env,
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

function contextOf(stdout: string): string {
  if (!stdout) return "";
  return JSON.parse(stdout).hookSpecificOutput.additionalContext;
}

const start = (source: string, session = "s1", env = {}) =>
  contextOf(
    hook(
      "session-start",
      "claude",
      { hook_event_name: "SessionStart", source, session_id: session },
      env,
    ),
  );

const edit = (session = "s1", id = `${Math.random()}`) =>
  contextOf(
    hook("post-tool", "claude", {
      hook_event_name: "PostToolUse",
      session_id: session,
      tool_use_id: id,
      tool_name: "Edit",
      tool_input: { file_path: path.join(project.dir, "src/core.ts") },
      tool_response: {},
    }),
  );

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

describe("the brief at the start of a session", () => {
  it.each(["startup", "resume", "clear", "compact"])("comes with source %s", (source) => {
    const text = start(source);
    expect(text).toContain(BRIEF_TITLE);
    expect(text).toContain(FAILURE);
  });

  it("is sent once when the hook is installed twice, and again later on", () => {
    expect(start("resume")).toContain(FAILURE);
    expect(start("resume")).toBe("");
    expect(start("resume", "s2")).toContain(FAILURE);
    passTime(60_000);
    expect(start("resume")).toContain(FAILURE);
  });

  it("is only a pointer for a dispatched session, until that session forgets its task", () => {
    const at = new Date().toISOString();
    project.write(".planlens/requests.json", [
      {
        id: "req-1",
        title: "Export invoices as CSV",
        expectedOutcome: "A CSV download",
        dependsOnNodeIds: [],
        runnerId: "claude",
        runnerLabel: "Claude",
        status: "running",
        createdAt: at,
        updatedAt: at,
      },
    ]);
    const env = { PLANLENS_DISPATCH: "req-1" };
    const pointer = start("startup", "s1", env);
    expect(pointer).toContain("For the full project status run");
    expect(pointer).not.toContain(FAILURE);

    const compacted = start("compact", "s1", env);
    expect(compacted).toContain(FAILURE);
    expect(compacted).toContain("Export invoices as CSV");

    const cleared = start("clear", "s1", env);
    expect(cleared).toContain(FAILURE);
    expect(cleared).not.toContain("Export invoices as CSV");
  });

  it("reaches helper agents that write code, not those that look things up", () => {
    const helper = (type: string, id: string) =>
      contextOf(
        hook("session-start", "claude", {
          hook_event_name: "SubagentStart",
          session_id: "s1",
          agent_id: id,
          agent_type: type,
        }),
      );
    expect(helper("Explore", "a0")).toBe("");
    const text = helper("general-purpose", "a1");
    expect(text).toContain(FAILURE);
    expect(text.length).toBeLessThanOrEqual(2_500);
    expect(helper("general-purpose", "a1")).toBe("");
    expect(helper("general-purpose", "a2")).toContain(FAILURE);
  });

  it("answers Codex under the name of the event that asked", () => {
    for (const event of ["SessionStart", "SubagentStart"]) {
      const answer = JSON.parse(
        hook("session-start", "codex", {
          hook_event_name: event,
          session_id: "c1",
          agent_id: event,
        }),
      );
      expect(answer.hookSpecificOutput.hookEventName).toBe(event);
      expect(answer.hookSpecificOutput.additionalContext).toContain(FAILURE);
    }
  });

  it("comes back once after Gemini CLI compacts", () => {
    const send = (event: string) =>
      hook("session-start", "gemini", { hook_event_name: event, session_id: "g1" });
    expect(send("BeforeAgent")).toBe("");
    expect(send("PreCompress")).toBe("");
    const answer = JSON.parse(send("BeforeAgent"));
    expect(answer.hookSpecificOutput.hookEventName).toBe("BeforeAgent");
    expect(answer.hookSpecificOutput.additionalContext).toContain(FAILURE);
    expect(send("BeforeAgent")).toBe("");
  });

  it("records when each terminal last received it", () => {
    expect(listDeliveries(project.dir)).toEqual({});
    start("startup");
    const deliveries = listDeliveries(project.dir);
    expect(Object.keys(deliveries)).toEqual(["claude"]);
    expect(Date.now() - Date.parse(deliveries.claude ?? "")).toBeLessThan(60_000);
  });
});

describe("records about a file that was just edited", () => {
  it("come once per session, and again when the decision changes", () => {
    decide("Use SQLite in WAL mode");
    const first = edit();
    expect(first).toContain(NOTES_TITLE);
    expect(first).toContain(FAILURE);
    expect(first).toContain("WAL mode");
    expect(edit()).toBe("");

    decide("Use Postgres after all");
    const changed = edit();
    expect(changed).toContain("Postgres");
    expect(changed).not.toContain(FAILURE);
    expect(edit("s2")).toContain(FAILURE);
  });

  it("come again after the session was compacted, in the brief", () => {
    expect(edit()).toContain(FAILURE);
    expect(start("compact")).toContain(FAILURE);
    expect(edit()).toBe("");
  });

  it("stay short, and the rest comes with later edits", () => {
    appendJournalEvents(
      project.dir,
      Array.from({ length: 12 }, (_, i) => ({
        kind: "attempt" as const,
        result: "failed" as const,
        source: "agent" as const,
        text: `Approach ${i} ${"x".repeat(180)}`,
        files: ["src/core.ts"],
      })),
    );
    const first = edit();
    const second = edit();
    expect(first.length).toBeLessThan(2_000);
    expect(first).toContain("Approach 11 ");
    expect(second).toContain("Approach ");
    expect(second).not.toContain("Approach 11 ");
  });

  it("are not sent for files nobody recorded anything about", () => {
    const stdout = hook("post-tool", "claude", {
      hook_event_name: "PostToolUse",
      session_id: "s1",
      tool_use_id: "t1",
      tool_name: "Edit",
      tool_input: { file_path: path.join(project.dir, "pkg/deep/util.ts") },
      tool_response: {},
    });
    expect(stdout).toBe("");
  });
});

describe("Antigravity, which only listens before a model call", () => {
  const ask = (steps: number, extra: object = {}) => {
    const answer = JSON.parse(
      hook("session-start", "antigravity", {
        hookEventName: "PreInvocation",
        conversationId: "v1",
        initialNumSteps: steps,
        workspacePaths: [project.dir],
        ...extra,
      }),
    );
    return (answer.injectSteps?.[0]?.systemMessage.systemMessage as string | undefined) ?? "";
  };

  it("gets the brief once, again in a long conversation, and again the next day", () => {
    expect(ask(0)).toContain(FAILURE);
    expect(ask(5)).toBe("");
    expect(ask(405)).toContain(FAILURE);
    expect(ask(410)).toBe("");
    passTime(13 * 60 * 60 * 1000);
    expect(ask(415)).toContain(FAILURE);
  });

  it("gets a short brief in a helper conversation", () => {
    const text = ask(0, { conversationId: "v2", rootConversationId: "v1" });
    expect(text).toContain(FAILURE);
    expect(text.length).toBeLessThanOrEqual(2_500);
  });

  it("gets the records about an edited file with its next call", () => {
    ask(0);
    decide("Use Postgres after all");
    const answer = hook("post-tool", "antigravity", {
      hookEventName: "PostToolUse",
      conversationId: "v1",
      workspacePaths: [project.dir],
      toolCall: { name: "edit_file", args: { Path: path.join(project.dir, "src/core.ts") } },
      error: "",
    });
    expect(JSON.parse(answer)).toEqual({});
    const notes = ask(6);
    expect(notes).toContain(NOTES_TITLE);
    expect(notes).toContain("Use Postgres after all");
    expect(ask(7)).toBe("");
  });
});
