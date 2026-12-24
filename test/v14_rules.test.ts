import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendJournalEvents, getJournalPath, readJournal } from "../src/engine/journal.js";
import { runRuleCommand } from "../src/engine/ruleCommands.js";
import {
  loadRules,
  markSeen,
  type RuleDraft,
  type RuleProblem,
  recordHeard,
  retireRule,
  setRule,
  undoRule,
} from "../src/engine/ruleStore.js";
import { findRule, isInForce, isUnsorted, listConflicts, type Rule } from "../src/engine/rules.js";
import { hashStatement } from "../src/engine/schema.js";

const EN = { locale: "en" } as const;
const STATEMENT = "Should exports be quoted?";

let dir: string;

const put = (file: string, value: unknown) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(
    path.join(dir, file),
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  );
};

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "planlens-rules-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  put(".planlens/blueprint.json", {
    version: "1",
    title: "Demo",
    nodes: [
      {
        id: "n1",
        title: "Export orders",
        type: "backend",
        summary: "",
        expectedFiles: ["src/export/**"],
        assumptions: [{ id: "A-1", statement: STATEMENT, risk: "high" }],
      },
    ],
    edges: [],
  });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rules = () => {
  const loaded = loadRules(dir, EN);
  expect(loaded.warnings).toEqual([]);
  return loaded.rules;
};
const rule = (name: string): Rule => {
  const found = findRule(rules(), name);
  if (!found) throw new Error(`no rule ${name}: ${rules().map((item) => item.label)}`);
  return found;
};
const inForce = () =>
  rules()
    .filter(isInForce)
    .map((item) => item.current.text);
const set = (draft: Partial<RuleDraft>) => setRule(dir, { source: "agent", ...draft }, EN);
const change = (id: string, text: string) => set({ id, base: rule(id).base, text });
const journalSize = () => readJournal(dir).events.length;

const refused = (work: () => unknown): RuleProblem => {
  const before = journalSize();
  try {
    work();
  } catch (error) {
    expect(journalSize()).toBe(before);
    return error as RuleProblem;
  }
  throw new Error("expected the change to be refused");
};

const decide = (selectedOption: string, decidedAt: string, extra: object = {}) =>
  put(".planlens/review.json", {
    blueprintVersion: "1",
    reviewedAt: decidedAt,
    overallStatus: "approved",
    decisions: [
      {
        assumptionId: "A-1",
        nodeId: "n1",
        statementHash: hashStatement(STATEMENT),
        action: "override",
        selectedOption,
        decidedAt,
        ...extra,
      },
    ],
  });
const invariant = (rule: string) =>
  put(".planlens/context.json", {
    version: "1",
    invariants: [
      {
        id: "INV-1",
        title: "Money",
        rule,
        category: "quality",
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
const note = (text: string, extra: object = {}) =>
  appendJournalEvents(dir, [
    {
      kind: "signoff",
      source: "human",
      action: "accepted",
      nodeId: "n1",
      title: "Export orders",
      note: text,
      ...extra,
    },
  ]);

describe("rules from every place in one table", () => {
  it("does not make up a date for an old answer that has none", () => {
    const show = (locale: "zh" | "en") =>
      runRuleCommand({
        root: dir,
        typedIn: dir,
        locale,
        subcommand: "show",
        rest: ["A-1"],
        flags: {},
      }).output;
    decide("Always quote", "2026-02-01T00:00:00.000Z");
    expect(show("en")).toContain("Last change: 2026-02-01, written by the owner");
    decide("Always quote", "2026-02-01T00:00:00.000Z", { decidedAt: undefined });
    expect(show("en")).toContain("Last change: undated, written by the owner");
    expect(show("zh")).toContain("最近一次改动：日期未知，负责人写的");
  });

  it("lists old rules, decisions, notes and lessons quoting the owner without writing", () => {
    invariant("Money is kept in cents.");
    decide("Always quote", "2026-02-01T00:00:00.000Z");
    note("Dates are ISO 8601. Never localise them.");
    appendJournalEvents(dir, [
      { kind: "lesson", source: "agent", text: "负责人要求：文件名用英文", files: ["src/a.ts"] },
      { kind: "lesson", source: "agent", text: "vitest needs --run in CI", files: [] },
    ]);
    const size = journalSize();

    expect(inForce()).toEqual([
      "Money is kept in cents.",
      `${STATEMENT} → chose instead: Always quote`,
      "Dates are ISO 8601. Never localise them.",
      "负责人要求：文件名用英文",
    ]);
    expect(journalSize()).toBe(size);
    expect(rule("INV-1").current.title).toBe("Money");
    expect(rule("A-1").current.paths).toEqual(["src/export/**"]);
    // Where only titles fit, the title has to say what was chosen, in the words of the page.
    expect(rule("A-1").current.title).toContain("→ chose instead: Always quote");
    decide("", "2026-02-01T00:00:00.000Z", { action: "reject", note: "太乱" });
    const rejected = findRule(loadRules(dir, { locale: "zh" }).rules, "A-1")!;
    expect(rejected.current.title).toBe("Should exports be quoted → 驳回：太乱");
    expect(rules().filter(isUnsorted)).toHaveLength(2);
  });

  it("keeps a note marked for this time only, and an older rework note, out of the rules", () => {
    note("Skip the header row this once", { noteScope: "once" });
    note("The total is off by one", { action: "rework" });
    note("Totals always include tax", { action: "rework", noteScope: "standing" });
    expect(inForce()).toEqual(["Totals always include tax"]);
  });

  it("counts the same words as one rule and drops them when the owner withdraws them", () => {
    note("Use ISO dates");
    const [second] = note("Use ISO dates", { nodeId: "n2", title: "Import" });
    expect(inForce()).toEqual(["Use ISO dates"]);
    for (const event of readJournal(dir).events) {
      appendJournalEvents(dir, [{ kind: "retract", source: "human", targetId: event.id }]);
    }
    expect(second).toBeDefined();
    expect(inForce()).toEqual([]);
  });
});

describe("writing a rule", () => {
  it("numbers new rules and keeps the name through every change", () => {
    expect(set({ text: "Quote every field. Even numbers." }).rule).toMatchObject({
      label: "REQ-001",
      current: { title: "Quote every field", paths: [], revision: 1 },
    });
    expect(set({ text: "Use UTC", paths: ["src/time/**"] }).rule.label).toBe("REQ-002");

    const { rule: changed, before } = change("req-001", "Quote text fields only");
    expect(before?.text).toBe("Quote every field. Even numbers.");
    expect(changed).toMatchObject({
      label: "REQ-001",
      current: { title: "Quote text fields only", revision: 2 },
    });
    expect(rule("REQ-002").current.paths).toEqual(["src/time/**"]);
  });

  it("keeps what a change does not mention", () => {
    set({
      text: "No console.log",
      title: "Logging",
      paths: ["src/**"],
      forbid: ["console.log"],
      notFor: "scripts/",
      quote: "别再打日志了",
    });
    expect(change("REQ-001", "Log through the logger").rule.current).toMatchObject({
      title: "Logging",
      paths: ["src/**"],
      forbid: ["console.log"],
      notFor: "scripts/",
      quote: "别再打日志了",
    });
    const base = rule("REQ-001").base;
    const { current } = set({ id: "REQ-001", base, paths: ["**"], forbid: [], notFor: "" }).rule;
    expect(current.paths).toEqual([]);
    expect(current.forbid).toBeUndefined();
    expect(current.notFor).toBeUndefined();
  });

  it("refuses a change written against text that has moved on", () => {
    set({ text: "Retry twice" });
    const { base } = rule("REQ-001");
    change("REQ-001", "Retry three times");

    expect(refused(() => set({ id: "REQ-001", text: "Never retry" }))).toMatchObject({
      code: "needs-base",
      rule: { current: { text: "Retry three times" } },
    });
    expect(refused(() => set({ id: "REQ-001", base, text: "Never retry" }))).toMatchObject({
      code: "stale-base",
      rule: { current: { text: "Retry three times" } },
    });
  });

  it("refuses what would be lost or never shown, and writes nothing", () => {
    set({ text: "Use UTC" });
    const codeOf = (draft: Partial<RuleDraft>) => refused(() => set(draft)).code;
    expect(codeOf({ text: "  " })).toBe("empty");
    expect(codeOf({ text: "长".repeat(401) })).toBe("too-long");
    expect(codeOf({ text: "a", paths: ["src/{a,b}/**"] })).toBe("bad-path");
    expect(codeOf({ text: "a", paths: ["../other/**"] })).toBe("bad-path");
    expect(codeOf({ text: "a", forbid: ["/[/"] })).toBe("bad-forbid");
    expect(codeOf({ text: "a", from: ["REQ-9"] })).toBe("unknown");
    expect(codeOf({ text: "Use UTC" })).toBe("unchanged");
    expect(set({ text: "长".repeat(400) }).rule.label).toBe("REQ-002");
  });

  it("goes to the local file when an agent may not write inside .git", () => {
    put(".git/planlens", "not a folder");
    expect(set({ text: "Use UTC" }).rule.label).toBe("REQ-001");
    expect(set({ text: "Use ISO dates" }).rule.label).toBe("REQ-002");
    expect(inForce()).toEqual(["Use UTC", "Use ISO dates"]);
  });

  it("names the broken file instead of claiming a rule does not exist", () => {
    put(".planlens/review.json", "{ broken");
    const problem = refused(() => set({ id: "A-1", base: "12345678", text: "Always quote" }));
    expect(problem.code).toBe("unreadable");
    expect(problem.detail).toContain("review.json");
    // A new requirement is still kept.
    expect(set({ text: "Use UTC" }).rule.label).toBe("REQ-001");
  });

  it("refuses to write when the journal cannot be read", () => {
    mkdirSync(getJournalPath(dir), { recursive: true });
    expect(refused(() => set({ text: "Use UTC" })).code).toBe("unreadable");
  });
});

describe("merging the owner's words into a rule", () => {
  const LONG = `Export dates as ISO. ${"Column order follows the header. ".repeat(20)}`;

  it("stops sending the words, keeps them as the quote, and brings them back on undo", () => {
    note(LONG);
    const name = rules()[0]!.label;
    const { rule: made, merged } = set({ text: "Export ISO dates", from: [name] });
    expect(merged[0]?.current.text).toBe(LONG.trim());
    expect(made.current.quote).toContain("Export dates as ISO.");
    expect(inForce()).toEqual(["Export ISO dates"]);
    expect(rule(name).replacedBy).toBe("REQ-001");

    // A long note may hold several rules.
    set({ text: "Keep the column order", from: [name] });
    expect(inForce()).toEqual(["Export ISO dates", "Keep the column order"]);

    undoRule(dir, { id: "REQ-002", base: rule("REQ-002").base, source: "human" }, EN);
    expect(inForce()).toEqual(["Export ISO dates"]);
    undoRule(dir, { id: "REQ-001", base: rule("REQ-001").base, source: "human" }, EN);
    expect(inForce()).toEqual([LONG.trim()]);
  });

  it("does not bring the words back when the rule is retired", () => {
    note("Use ISO dates");
    const { rule: made } = set({ text: "Dates are ISO", from: [rules()[0]!.label] });
    retireRule(dir, { id: made.label, base: made.base, source: "agent" }, EN);
    expect(inForce()).toEqual([]);
    undoRule(dir, { id: made.label, base: rule(made.label).base, source: "human" }, EN);
    expect(inForce()).toEqual(["Dates are ISO"]);
  });

  it("points to the rule that took over when someone changes the old one", () => {
    set({ text: "Use ISO dates" });
    set({ text: "Use UTC" });
    set({
      id: "REQ-002",
      base: rule("REQ-002").base,
      text: "ISO, in UTC",
      from: [`REQ-001@${rule("REQ-001").base}`],
    });
    expect(refused(() => change("REQ-001", "Use local dates"))).toMatchObject({
      code: "replaced",
      detail: "REQ-002",
    });
  });
});

describe("two versions of one rule", () => {
  const changeElsewhere = (id: string, text: string) => {
    const { ruleId, label, current } = rule(id);
    return () =>
      appendJournalEvents(dir, [
        {
          kind: "rule",
          source: "agent",
          ruleId,
          label,
          revision: current.revision + 1,
          baseEventIds: [current.id],
          status: "active",
          title: text,
          text,
          paths: [],
        },
      ]);
  };

  it("keeps both until somebody settles them", () => {
    set({ text: "Retry twice" });
    const writeOther = changeElsewhere("REQ-001", "Retry five times");
    change("REQ-001", "Retry three times");
    writeOther();

    expect(listConflicts(rule("REQ-001")).map((version) => version.text)).toEqual(
      expect.arrayContaining(["Retry three times", "Retry five times"]),
    );
    expect(
      refused(() =>
        undoRule(dir, { id: "REQ-001", base: rule("REQ-001").base, source: "human" }, EN),
      ).code,
    ).toBe("conflict");
    // Choosing one of the two as it is settles it too.
    change("REQ-001", rule("REQ-001").current.text);
    expect(listConflicts(rule("REQ-001"))).toEqual([]);
    expect(rule("REQ-001").heads).toHaveLength(1);
  });

  it("does not swap the names of two rules that were numbered alike", () => {
    set({ text: "Use UTC" });
    appendJournalEvents(dir, [
      {
        kind: "rule",
        source: "agent",
        ruleId: "rule:other",
        label: "REQ-001",
        revision: 1,
        baseEventIds: [],
        status: "active",
        title: "Quote fields",
        text: "Quote fields",
        paths: [],
      },
    ]);
    expect(rule("REQ-001-2").current.text).toBe("Quote fields");
    change("REQ-001-2", "Quote text fields");
    expect(rule("REQ-001").current.text).toBe("Use UTC");
    expect(rule("REQ-001-2").current.text).toBe("Quote text fields");
  });

  it("shows both when the old rules file changes after an agent changed the rule", () => {
    invariant("Money is kept in cents.");
    change("INV-1", "Money is kept in cents, as integers.");
    expect(inForce()).toEqual(["Money is kept in cents, as integers."]);
    invariant("Money is kept in millicents.");
    expect(listConflicts(rule("INV-1"))).toHaveLength(2);
  });

  it("restores the text a rule had in the old rules file even after that file is gone", () => {
    invariant("Money is kept in cents.");
    change("INV-1", "Money is a decimal string.");
    rmSync(path.join(dir, ".planlens/context.json"));
    undoRule(dir, { id: "INV-1", base: rule("INV-1").base, source: "human" }, EN);
    expect(inForce()).toEqual(["Money is kept in cents."]);
  });
});

describe("a decision the owner changes", () => {
  it("wins over what an agent wrote before it", () => {
    decide("Always quote", "2026-02-01T00:00:00.000Z");
    change("A-1", "Quote every field in every export");
    expect(inForce()).toEqual(["Quote every field in every export"]);

    decide("Never quote", new Date(Date.now() + 1000).toISOString());
    expect(inForce()).toEqual([`${STATEMENT} → chose instead: Never quote`]);
    expect(listConflicts(rule("A-1"))).toEqual([]);
  });

  it("comes back after it was merged into another rule", () => {
    decide("Always quote", "2026-02-01T00:00:00.000Z");
    set({ text: "Exports are quoted", from: [`A-1@${rule("A-1").base}`] });
    expect(inForce()).toEqual(["Exports are quoted"]);
    decide("Never quote", "2026-03-01T00:00:00.000Z");
    expect(inForce()).toContain(`${STATEMENT} → chose instead: Never quote`);
  });
});

describe("something the owner said while working", () => {
  it("waits outside the rules until an agent writes it down or drops it", () => {
    const hear = (...sentences: string[]) => recordHeard(dir, sentences, EN);
    const [first, second] = hear("以后不要用 emoji", "以后都用中文回复");
    const size = journalSize();
    expect(hear("以后不要用 emoji")).toEqual([first]);
    expect(journalSize()).toBe(size);
    expect(inForce()).toEqual([]);

    const { rule: made } = set({ id: first!.label, text: "Commit messages hold no emoji" });
    expect(made).toMatchObject({ label: "REQ-001", current: { quote: "以后不要用 emoji" } });
    expect(rule(first!.label).replacedBy).toBe("REQ-001");
    expect(hear("以后不要用 emoji")).toEqual([]);

    retireRule(dir, { id: second!.label, source: "human" }, EN);
    expect(rule(second!.label).current.status).toBe("retired");
    expect(hear("以后都用中文回复")).toEqual([]);
    expect(inForce()).toEqual(["Commit messages hold no emoji"]);
  });

  it("records which versions the owner has looked at", () => {
    const { rule: made } = set({ text: "Use UTC" });
    markSeen(dir, [made.current.id]);
    expect(readJournal(dir).events.at(-1)).toMatchObject({
      kind: "seen",
      targetIds: [made.current.id],
    });
  });
});
