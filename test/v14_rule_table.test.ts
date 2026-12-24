import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendJournalEvents, type JournalEventInput } from "../src/engine/journal.js";
import { loadRules, type RuleDraft, setRule } from "../src/engine/ruleStore.js";
import { findRule, heardLabel, heardRuleId } from "../src/engine/rules.js";
import { hashStatement } from "../src/engine/schema.js";
import { type PlanlensServer, startServer } from "../src/server/httpServer.js";
import type { RuleTable } from "../src/server/ruleTable.js";
import { createProject, type TestProject } from "./support/project.js";

const EN = { locale: "en" } as const;
const NOTE = "Posters show only the member number";

let project: TestProject;
let server: PlanlensServer;
const originalRegistry = process.env.PLANLENS_REGISTRY_PATH;

beforeEach(async () => {
  project = createProject([
    { id: "print", title: "Wall poster", summary: "Print", expectedFiles: ["poster/**"] },
  ]);
  process.env.PLANLENS_REGISTRY_PATH = `${project.dir}/.registry.json`;
  server = await startServer({ cwd: project.dir, port: 0 });
});

afterEach(async () => {
  await server.close();
  if (originalRegistry === undefined) delete process.env.PLANLENS_REGISTRY_PATH;
  else process.env.PLANLENS_REGISTRY_PATH = originalRegistry;
  project.remove();
});

async function call(route: string, body?: unknown, base = server.url) {
  const res = await fetch(`${base}${route}?lang=en`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: res.status,
    body: (await res.json()) as RuleTable & { error?: string; code?: string },
  };
}

const table = async () => (await call("/api/rules")).body;
const change = (body: object) => call("/api/rules", body);
const byAgent = (draft: Omit<RuleDraft, "source">) =>
  setRule(project.dir, { ...draft, source: "agent" }, EN).rule;
const record = (event: object) =>
  appendJournalEvents(project.dir, [event as JournalEventInput])[0]!;
const inForce = async () =>
  (await table()).rules.filter((rule) => rule.isInForce).map((rule) => rule.current.text);

/** A rule the owner wrote and an agent changed twice since. */
async function changedTwice() {
  const [rule] = (await change({ action: "set", text: "Amounts use two decimals" })).body.rules;
  const second = byAgent({ id: rule!.label, base: rule!.base, text: "Amounts use three decimals" });
  byAgent({ id: rule!.label, base: second.base, text: "Amounts use four decimals" });
  return rule!.label;
}

describe("what changed since the owner last looked", () => {
  it("is one step per rule, however often agents changed it", async () => {
    await changedTwice();
    const { recent } = await table();
    expect(recent).toHaveLength(1);
    expect(recent[0]!.before?.text).toBe("Amounts use two decimals");
    expect(recent[0]!.after.text).toBe("Amounts use four decimals");
    expect(recent[0]!.versionIds).toHaveLength(2);
  });

  it("can be taken back as a whole", async () => {
    await changedTwice();
    const [item] = (await table()).recent;
    const undone = await change({
      action: "undo",
      id: item!.label,
      base: item!.base,
      to: item!.before!.id,
    });
    expect(undone.status).toBe(200);
    expect(undone.body.recent).toEqual([]);
    expect(await inForce()).toEqual(["Amounts use two decimals"]);
  });

  it("is gone once read, until the next change", async () => {
    const label = await changedTwice();
    const [item] = (await table()).recent;
    const read = await change({ action: "seen", versionIds: [...item!.versionIds, "made-up"] });
    expect(read.body.recent).toEqual([]);
    byAgent({ id: label, base: item!.base, text: "Amounts use five decimals" });
    expect((await table()).recent[0]!.before?.text).toBe("Amounts use four decimals");
  });

  it("does not list a change that was changed back, or a rule that came and went", async () => {
    const label = await changedTwice();
    const base = (await table()).recent[0]!.base;
    byAgent({ id: label, base, text: "Amounts use two decimals" });
    const added = byAgent({ text: "Buttons are blue" });
    const retired = project.cli(["rule", "retire", added.label, "--base", added.base]);
    expect(retired.status).toBe(0);
    expect(await inForce()).toEqual(["Amounts use two decimals"]);
    expect((await table()).recent).toEqual([]);
  });

  it("shows the owner's words an agent merged, and undoing brings them back", async () => {
    record({
      kind: "signoff",
      source: "human",
      action: "accepted",
      nodeId: "print",
      title: "Wall poster",
      note: NOTE,
    });
    const [note] = (await table()).rules;
    expect(note).toMatchObject({ isInForce: true, isUnsorted: true });
    // Words the owner wrote are not a change to look at.
    expect((await table()).recent).toEqual([]);

    byAgent({ text: "Posters show a number", from: [note!.label] });
    const [item] = (await table()).recent;
    expect(item!.merged).toEqual([{ label: note!.label, text: NOTE }]);
    expect(await inForce()).toEqual(["Posters show a number"]);
    await change({ action: "undo", id: item!.label, base: item!.base, to: null });
    expect(await inForce()).toEqual([NOTE]);
  });

  it("leaves versions that disagree to the rule itself", async () => {
    const [rule] = (await change({ action: "set", text: "Amounts use two decimals" })).body.rules;
    const { id: _id, at: _at, ...version } = rule!.current;
    for (const text of ["Three decimals", "Four decimals"]) {
      record({ ...version, source: "agent", revision: 2, baseEventIds: [rule!.current.id], text });
    }
    const { recent, rules } = await table();
    expect(recent).toEqual([]);
    expect(rules[0]!.conflicts.map((item) => item.text).sort()).toEqual([
      "Four decimals",
      "Three decimals",
    ]);

    const { health } = (await (await fetch(`${server.url}/api/context?lang=en`)).json()) as {
      health: { status: string; issues: Array<{ category: string; detail: string }> };
    };
    expect(health.status).toBe("attention");
    const issue = health.issues.find((item) => item.category === "rule_conflict");
    expect(issue?.detail).toContain("Three decimals");
    expect(issue?.detail).toContain("Four decimals");
  });
});

describe("a choice whose question left the plan", () => {
  const chose = () =>
    record({
      kind: "decision",
      source: "human",
      change: "made",
      assumptionId: "A-7",
      nodeId: "gone",
      statement: "Which database?",
      statementHash: hashStatement("Which database?"),
      action: "override",
      selectedOption: "SQLite",
    });

  it("is listed until the owner has seen it, and keeps holding", async () => {
    chose();
    const [item] = (await table()).recent;
    expect(item).toMatchObject({ label: "A-7", hasLeftPlan: true, merged: [] });
    expect(item!.before).toBeUndefined();
    const read = await change({ action: "seen", versionIds: item!.versionIds });
    expect(read.body.recent).toEqual([]);
    expect(await inForce()).toEqual([expect.stringContaining("SQLite")]);
  });

  it("is dropped when the owner retires it", async () => {
    chose();
    const [item] = (await table()).recent;
    const retired = await change({ action: "retire", id: item!.label, base: item!.base });
    expect(retired.status).toBe(200);
    expect(retired.body.recent).toEqual([]);
    expect(await inForce()).toEqual([]);
  });
});

describe("rules the owner edits in the workbench", () => {
  it("are the owner's, and reach the dispatch context at once", async () => {
    const { body } = await change({ action: "set", text: "Use SQLite", paths: ["src/**"] });
    expect(body.rules[0]!.current).toMatchObject({ source: "human", paths: ["src/**"] });
    expect(project.cli(["rule", "show", body.rules[0]!.label]).stdout).toContain("Use SQLite");
    const packed = await fetch(`${server.url}/api/context?lang=en`);
    expect(JSON.stringify(await packed.json())).toContain("Use SQLite");
  });

  it("are refused with a code the page can explain", async () => {
    const [rule] = (await change({ action: "set", text: "Use SQLite" })).body.rules;
    const id = rule!.label;
    const refused = async (body: object) => {
      const { status, body: answer } = await change(body);
      return [status, answer.code];
    };
    expect(await refused({ action: "set", id, text: "Use Postgres" })).toEqual([409, "needs-base"]);
    expect(await refused({ action: "set", id, base: "0ld", text: "Use Postgres" })).toEqual([
      409,
      "stale-base",
    ]);
    expect(await refused({ action: "undo", id, to: null })).toEqual([409, "needs-base"]);
    expect(await refused({ action: "set", id: "REQ-999", base: "x", text: "y" })).toEqual([
      404,
      "unknown",
    ]);
    expect(await refused({ action: "set", text: " " })).toEqual([400, "empty"]);
    expect(await refused({ action: "set", text: "x".repeat(401) })).toEqual([400, "too-long"]);
    expect(await refused({ action: "set", text: "y", notFor: "x".repeat(1001) })).toEqual([
      400,
      "not-for-too-long",
    ]);
    expect(await refused({ action: "set", text: "y", paths: "src/**" })).toEqual([400, undefined]);
    expect(await refused({ action: "burn" })).toEqual([400, undefined]);
    expect(await refused([] as object)).toEqual([400, undefined]);
    expect(await inForce()).toEqual(["Use SQLite"]);
  });

  it("never check for a masked secret", async () => {
    const secret = "hunter2-correct-horse-battery";
    project.write(".env", `DB_PASSWORD=${secret}\n`);
    const refused = await change({ action: "set", text: "No passwords", forbid: [secret] });
    expect([refused.status, refused.body.code]).toEqual([400, "secret"]);
    const saved = await change({ action: "set", text: `Never print ${secret}` });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain(secret);
  });
});

describe("what still has to be sorted", () => {
  it("keeps an old note until the rule made of it is saved", async () => {
    const lesson = record({ kind: "lesson", source: "agent", text: "CSV needs a BOM", files: [] });
    const make = (text: string) => change({ action: "set", text, lessonId: lesson.id });
    expect((await make("x".repeat(401))).status).toBe(400);
    expect((await table()).oldLessons.map((item) => item.text)).toEqual(["CSV needs a BOM"]);

    const { body } = await make("CSV files start with a BOM");
    expect(body.oldLessons).toEqual([]);
    expect(await inForce()).toEqual(["CSV files start with a BOM"]);
    // Pressed twice, it must not become two rules.
    expect((await make("CSV files start with a BOM, always")).status).toBe(404);
  });

  it("lists what the owner said and nobody wrote down, until it is dismissed", async () => {
    const text = "From now on use tabs";
    const said = {
      kind: "rule",
      source: "human",
      ruleId: heardRuleId(text),
      label: heardLabel(text),
      revision: 1,
      baseEventIds: [],
      status: "suggested",
      title: text,
      text,
      paths: [],
    };
    record({ ...said, at: new Date(Date.now() - 3_600_000).toISOString() });
    const { forgotten, recent } = await table();
    expect(forgotten.map((item) => item.text)).toEqual([text]);
    expect(recent).toEqual([]);
    const { status, body } = await change({ action: "retire", id: forgotten[0]!.label });
    expect([status, body.forgotten]).toEqual([200, []]);
  });
});

describe("dead ends in the workbench", () => {
  it("can be added, confirmed and withdrawn", async () => {
    const send = (body: object) => call("/api/deadends", body);
    expect((await send({ action: "add", text: "Regex for CSV" })).body.code).toBe("empty");
    const added = await send({ action: "add", text: "Regex for CSV", reason: "Breaks on quotes" });
    expect(added.body.deadEnds.map((item) => item.source)).toEqual(["human"]);

    record({
      kind: "attempt",
      result: "failed",
      source: "auto",
      text: "Dropped the cache",
      files: [],
      unconfirmed: true,
    });
    const found = (await table()).deadEnds.find((item) => item.text === "Dropped the cache")!;
    const confirmed = await send({ action: "confirm", id: found.id });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.deadEnds.filter((item) => item.unconfirmed)).toEqual([]);

    for (const { id } of confirmed.body.deadEnds) await send({ action: "retract", id });
    expect((await table()).deadEnds).toEqual([]);
    expect((await send({ action: "retract", id: "made-up" })).status).toBe(404);
  });
});

describe("where rules can be changed", () => {
  it("is refused in read-only and demo mode", async () => {
    for (const mode of [{ readonly: true }, { demo: true }]) {
      const other = await startServer({ cwd: project.dir, port: 0, ...mode });
      try {
        const body = { action: "set", text: "Use SQLite" };
        expect((await call("/api/rules", body, other.url)).status).toBe(403);
        expect((await call("/api/deadends", body, other.url)).status).toBe(403);
        expect((await call("/api/rules", undefined, other.url)).body.rules).toEqual([]);
      } finally {
        await other.close();
      }
    }
  });

  it("includes projects opened from the overview", async () => {
    const other = createProject();
    const peer = await startServer({ cwd: other.dir, port: 0 });
    try {
      const { fleet } = (await (await fetch(`${server.url}/api/fleet`)).json()) as {
        fleet: { workspaceId: string; port: number }[];
      };
      const entry = fleet.find((item) => peer.url.endsWith(`:${item.port}`))!;
      const proxy = `/api/fleet/proxy/${encodeURIComponent(entry.workspaceId)}`;
      const saved = await call(`${proxy}/api/rules`, { action: "set", text: "Use SQLite" });
      expect(saved.status).toBe(200);
      expect((await call(`${proxy}/api/deadends`, { action: "burn" })).status).toBe(400);
      const stored = loadRules(other.dir, EN).rules;
      expect(findRule(stored, saved.body.rules[0]!.label)!.current.text).toBe("Use SQLite");
      expect(await inForce()).toEqual([]);
    } finally {
      await peer.close();
      other.remove();
    }
  });
});
