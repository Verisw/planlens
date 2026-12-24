import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadProjectContextConfig,
  saveProjectContextConfig,
} from "../src/engine/contextManager.js";
import {
  appendJournalEvents,
  getJournalPath,
  type JournalEventInput,
} from "../src/engine/journal.js";
import { eraseFromRecords } from "../src/engine/memoryPurge.js";
import { maintainProjectMemory } from "../src/engine/projectMemory.js";
import {
  eraseRule,
  loadRules,
  type RuleDraft,
  retireRule,
  setRule,
  undoRule,
} from "../src/engine/ruleStore.js";
import { findRule, isInForce, listConflicts, type Rule } from "../src/engine/rules.js";
import { hashStatement } from "../src/engine/schema.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { createProject, type TestProject } from "./support/project.js";

const EN = { locale: "en" } as const;
const QUESTION = "Which database?";
const NOTE = "Every message to a customer is in Chinese";
const TOKEN = `ghp_${"a1B2c3D4e5".repeat(4)}`;
const PASSWORD = "Harbor-Lantern-42x";

const node = (id: string, extra: object = {}) => ({
  id,
  title: id,
  type: "backend",
  summary: "",
  expectedFiles: [`src/${id}/**`],
  ...extra,
});
const QUESTIONS = { assumptions: [{ id: "A-1", statement: QUESTION, risk: "high" }] };

let project: TestProject;

beforeEach(() => {
  project = createProject([node("core", QUESTIONS), node("print")]);
});

afterEach(() => project.remove());

const rules = (): Rule[] => loadRules(project.dir, EN).rules;
const rule = (name: string): Rule => {
  const found = findRule(rules(), name);
  if (!found) throw new Error(`no rule ${name}: ${rules().map((item) => item.label)}`);
  return found;
};
const inForce = (): string[] =>
  rules()
    .filter(isInForce)
    .map((item) => item.current.text);
const set = (draft: Partial<RuleDraft>) => setRule(project.dir, { source: "agent", ...draft }, EN);
const retire = ({ label, base }: Rule) =>
  retireRule(project.dir, { id: label, base, source: "human" }, EN);
const journalText = () => readFileSync(getJournalPath(project.dir), "utf8");
const codeOf = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
  return "accepted";
};

const signoff = (nodeId: string, note: string, day: number, noteScope?: "standing" | "once") =>
  appendJournalEvents(project.dir, [
    {
      kind: "signoff",
      source: "human",
      action: "accepted",
      nodeId,
      title: nodeId,
      note,
      at: `2026-01-0${day}T00:00:00.000Z`,
      ...(noteScope ? { noteScope } : {}),
    } as JournalEventInput,
  ]);

const decide = (selectedOption: string, decidedAt: string, note?: string) =>
  project.write(".planlens/review.json", {
    blueprintVersion: "1",
    reviewedAt: decidedAt,
    overallStatus: "approved",
    decisions: [
      {
        assumptionId: "A-1",
        nodeId: "core",
        statementHash: hashStatement(QUESTION),
        action: "override",
        selectedOption,
        decidedAt,
        ...(note ? { note } : {}),
      },
    ],
  });

const invariant = (parts: object) =>
  project.write(".planlens/context.json", {
    version: "1",
    invariants: [
      {
        id: "INV-1",
        title: "Money",
        rule: "Money is kept in cents.",
        category: "quality",
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        ...parts,
      },
    ],
  });

describe("a secret given as a banned word", () => {
  it("is refused instead of being written down", () => {
    project.write(".env", `API_TOKEN=${PASSWORD}\n`);
    for (const word of [TOKEN, PASSWORD, "[redacted]"]) {
      expect(codeOf(() => set({ text: "Do not use the old token", forbid: [word] }))).toBe(
        "secret",
      );
    }
    expect(rules()).toEqual([]);
    set({ text: "No eval", forbid: ["eval("] });
    expect(journalText()).not.toContain(TOKEN);
  });
});

describe("the owner's words on a milestone", () => {
  it("stay a rule when another milestone with the same words was about this time only", () => {
    signoff("core", NOTE, 1);
    signoff("print", NOTE, 2);
    signoff("print", NOTE, 3, "once");
    expect(inForce()).toEqual([NOTE]);
    signoff("core", NOTE, 4, "once");
    expect(inForce()).toEqual([]);
  });

  it("do not come back when a value in them is erased or becomes a known secret", () => {
    signoff("core", `The login is ${PASSWORD}`, 1);
    signoff("print", `Never print ${PASSWORD}`, 2);
    const [dropped, sorted] = rules() as [Rule, Rule];
    retire(dropped);
    set({ text: "Read the login from the environment", from: [sorted.label] });
    const expected = ["Read the login from the environment"];
    expect(inForce()).toEqual(expected);

    project.write(".env", `LOGIN_PASSWORD=${PASSWORD}\n`);
    expect(inForce()).toEqual(expected);
    expect(rules()).toHaveLength(3);

    project.write(".env", "");
    eraseFromRecords(project.dir, PASSWORD);
    expect(journalText()).not.toContain(PASSWORD);
    expect(inForce()).toEqual(expected);
    expect(rules()).toHaveLength(3);
  });

  it("hold again when the owner repeats them after they were dropped", () => {
    signoff("core", NOTE, 1);
    retire(rules()[0]!);
    expect(inForce()).toEqual([]);
    const later = new Date(Date.now() + 60_000).toISOString();
    const [said] = appendJournalEvents(project.dir, [
      {
        kind: "signoff",
        source: "human",
        action: "accepted",
        nodeId: "print",
        title: "print",
        note: NOTE,
        at: later,
      },
    ]);
    expect(inForce()).toEqual([NOTE]);
    expect(rules()).toHaveLength(1);
    // Still one history, so it can be changed and dropped as usual.
    const again = rules()[0]!;
    expect(again.versions.map((version) => version.status)).toEqual([
      "active",
      "retired",
      "active",
    ]);
    expect(said?.kind).toBe("signoff");
  });

  it("are not sent twice when repeated while the rule made of them holds", () => {
    signoff("core", NOTE, 1);
    const made = set({ text: "Customer messages: Chinese", from: [rules()[0]!.label] }).rule;
    const say = (minutes: number) =>
      appendJournalEvents(project.dir, [
        {
          kind: "signoff",
          source: "human",
          action: "accepted",
          nodeId: "print",
          title: "print",
          note: NOTE,
          at: new Date(Date.now() + minutes * 60_000).toISOString(),
        },
      ]);
    say(1);
    expect(inForce()).toEqual(["Customer messages: Chinese"]);
    retire(rule(made.label));
    say(2);
    expect(inForce()).toEqual([NOTE]);
  });
});

describe("a rule from the old rules file", () => {
  it("stays off when only its title is edited", () => {
    invariant({});
    retire(rule("INV-1"));
    invariant({ title: "Amounts" });
    expect(inForce()).toEqual([]);
    expect(listConflicts(rule("INV-1"))).toEqual([]);
  });

  it("is not replaced by an empty list while the file cannot be read", () => {
    const broken = '{"invariants":[{"id":"INV-1",';
    project.write(".planlens/context.json", broken);
    const config = loadProjectContextConfig(project.dir);
    expect(config.loadError).toBeTruthy();
    expect(() => saveProjectContextConfig(project.dir, { ...config, tokenBudget: 9000 })).toThrow();
    expect(readFileSync(`${project.dir}/.planlens/context.json`, "utf8")).toBe(broken);
  });
});

describe("a decision", () => {
  it("keeps the worked-out rule and its banned words when the owner only adds a remark", () => {
    decide("SQLite", "2026-01-01T00:00:00.000Z");
    set({ id: "A-1", base: rule("A-1").base, text: "Only SQLite", forbid: ["from 'pg'"] });
    const later = new Date(Date.now() + 60_000).toISOString();
    decide("SQLite", later, "Keep it to one file");

    const both = listConflicts(rule("A-1")).map((version) => version.text);
    expect(both).toHaveLength(2);
    expect(both).toContain("Only SQLite");
    expect(both.join()).toContain("Keep it to one file");

    const settled = set({
      id: "A-1",
      base: rule("A-1").base,
      text: "Only SQLite, in one file",
    }).rule;
    expect(settled.current.forbid).toEqual(["from 'pg'"]);
    expect(listConflicts(rule("A-1"))).toEqual([]);
  });

  it("goes back to the worked-out rule when the owner goes back to that choice", () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    decide("SQLite", "2026-01-01T00:00:00.000Z");
    set({ id: "A-1", base: rule("A-1").base, text: "Only SQLite" });
    decide("Postgres", at(1));
    expect(inForce()).toEqual([expect.stringContaining("Postgres")]);
    decide("SQLite", at(2));
    expect(inForce()).toEqual(["Only SQLite"]);
    expect(listConflicts(rule("A-1"))).toEqual([]);
  });

  it("holds after its delivered milestone is gone, and not when it was never delivered", async () => {
    const replaceBlueprint = (nodes: object[]) =>
      project.write(".planlens/blueprint.json", { version: "1", title: "Demo", nodes, edges: [] });
    const upkeep = async () =>
      expect(maintainProjectMemory(project.dir, await loadWorkspaceSnapshot(project.dir))).toEqual(
        [],
      );

    decide("SQLite", "2026-01-01T00:00:00.000Z");
    await upkeep();
    replaceBlueprint([node("print")]);
    expect(inForce()).toEqual([expect.stringContaining("SQLite")]);

    replaceBlueprint([node("core", { ...QUESTIONS, iterationId: "iter-1" })]);
    await upkeep();
    // The next plan may use the same number for another question.
    const other = { assumptions: [{ id: "A-1", statement: "Which colour?", risk: "high" }] };
    replaceBlueprint([node("poster", other)]);
    expect(inForce()).toEqual([expect.stringContaining("SQLite")]);
    expect(rule("A-1").current.paths).toEqual(["src/core/**"]);
  });
});

describe("taking back a change", () => {
  it("is refused without the version it was read at, so a newer change by the owner survives", () => {
    const first = set({ text: "Written by an agent" }).rule;
    set({ id: first.label, base: first.base, text: "Changed by an agent" });
    const seen = rule(first.label).base;
    set({ id: first.label, base: seen, text: "Changed by the owner", source: "human" });
    const undo = (base?: string) =>
      codeOf(() => undoRule(project.dir, { id: first.label, base, source: "agent" }, EN));
    expect(undo()).toBe("needs-base");
    expect(undo(seen)).toBe("stale-base");
    expect(inForce()).toEqual(["Changed by the owner"]);
    expect(undo(rule(first.label).base)).toBe("accepted");
    expect(inForce()).toEqual(["Changed by an agent"]);
  });
});

describe("erasing a rule for good", () => {
  it("stops sending a rule kept in another file, and names the files that still hold it", () => {
    invariant({ rule: "The partner is called Moonrise Trading" });
    const { left } = eraseRule(project.dir, "INV-1", EN);
    expect(left.map((file) => file.split("/").at(-1))).toEqual(["context.json"]);
    expect(inForce()).toEqual([]);
    expect(journalText()).not.toContain("Moonrise");
  });

  it("does the same for a decision", () => {
    decide("Moonrise Cloud", "2026-01-01T00:00:00.000Z");
    const { left } = eraseRule(project.dir, "A-1", EN);
    expect(left.map((file) => file.split("/").at(-1)).sort()).toEqual([
      "blueprint.json",
      "review.json",
    ]);
    expect(inForce()).toEqual([]);
    expect(journalText()).not.toContain("Moonrise");
  });

  it("leaves nothing behind for a rule that only the journal holds", () => {
    const made = set({ text: "The partner is called Moonrise Trading" }).rule;
    set({ id: made.label, base: made.base, text: "Never name Moonrise Trading" });
    expect(eraseRule(project.dir, made.label, EN).left).toEqual([]);
    expect(rules().filter(isInForce)).toEqual([]);
    expect(journalText()).not.toContain("Moonrise");
  });
});

/** What the review page writes into the history when the owner answers. */
const answered = (
  action: "approve" | "override" | "reject",
  extra: { selectedOption?: string; note?: string; statement?: string } = {},
  dir = project.dir,
) => {
  const { statement = QUESTION, ...value } = extra;
  appendJournalEvents(dir, [
    {
      kind: "decision",
      source: "human",
      change: "made",
      assumptionId: "A-1",
      nodeId: "core",
      statement,
      statementHash: hashStatement(statement),
      action,
      ...value,
    },
  ]);
};
const plan = (nodes: object[], dir = project.dir) => {
  mkdirSync(path.join(dir, ".planlens"), { recursive: true });
  writeFileSync(
    path.join(dir, ".planlens/blueprint.json"),
    JSON.stringify({ version: "1", title: "Demo", nodes, edges: [] }),
  );
};

describe("a decision that left the plan", () => {
  it.each([
    ["chose another option", "override", { selectedOption: "SQLite" }],
    ["approved with a remark", "approve", { note: "Keep it to one file" }],
  ] as const)("keeps holding when the owner %s", (_case, action, extra) => {
    answered(action, extra);
    plan([node("print")]);
    const [text] = Object.values(extra);
    expect(inForce()).toEqual([expect.stringContaining(text!)]);
    expect(rule("A-1")).toMatchObject({ hasLeftPlan: true, current: { paths: [] } });
  });

  it.each(["approve", "reject"] as const)("is not kept after a plain %s", (action) => {
    answered("override", { selectedOption: "SQLite" });
    answered(action);
    plan([node("print")]);
    expect(inForce()).toEqual([]);
  });

  it("holds while the reworded question is open, and gives way to its answer", () => {
    const statement = "Which store keeps the orders?";
    answered("override", { selectedOption: "SQLite" });
    plan([node("core", { assumptions: [{ id: "A-1", statement, risk: "high" }] })]);
    expect(inForce()).toEqual([expect.stringContaining("SQLite")]);
    answered("override", { selectedOption: "Postgres", statement });
    expect(inForce()).toEqual([expect.stringContaining("Postgres")]);
    expect(rule("A-1").hasLeftPlan).toBeUndefined();
  });

  it("is the business of the worktree where the owner made it", () => {
    const copy = `${project.dir}-copy`;
    project.git("worktree", "add", copy);
    try {
      plan([node("print")]);
      plan([node("print")], copy);
      answered("override", { selectedOption: "SQLite" });
      expect(inForce()).toHaveLength(1);
      expect(loadRules(copy, EN).rules).toEqual([]);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("stays dropped when another worktree answered the same question differently", () => {
    const copy = `${project.dir}-copy`;
    project.git("worktree", "add", copy);
    try {
      plan([node("print")]);
      answered("override", { selectedOption: "SQLite" });
      answered("override", { selectedOption: "Postgres" }, copy);
      expect(inForce()).toEqual([expect.stringContaining("SQLite")]);
      retire(rule("A-1"));
      expect(inForce()).toEqual([]);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });

  it("is not reported as gone while the plan still asks it, or cannot be read", () => {
    answered("approve", { note: "Keep it to one file" });
    expect(inForce()).toEqual([expect.stringContaining("one file")]);
    expect(rule("A-1").hasLeftPlan).toBeUndefined();
    writeFileSync(path.join(project.dir, ".planlens/blueprint.json"), "{ broken");
    expect(inForce()).toEqual([expect.stringContaining("one file")]);
    expect(rule("A-1").hasLeftPlan).toBeUndefined();
  });

  it("stays erased", () => {
    answered("override", { selectedOption: "Moonrise Cloud" });
    plan([node("print")]);
    eraseRule(project.dir, "A-1", EN);
    expect(inForce()).toEqual([]);
    expect(journalText()).not.toContain("Moonrise");
  });

  it("is not listed next to the project rule it was made into", () => {
    answered("override", { selectedOption: "SQLite" });
    plan([node("print")]);
    invariant({ rule: "Only SQLite", promotedFromDecisionId: "A-1" });
    expect(inForce()).toEqual(["Only SQLite"]);
  });
});

describe("merging a rule into another", () => {
  /** A rule that changed after somebody read it. */
  const changed = () => {
    const first = set({ text: "Exports are quoted" }).rule;
    set({ id: first.label, base: first.base, text: "Exports are quoted, headers too" });
    return { label: first.label, read: first.base };
  };
  const merge = (from: string) => set({ text: "All exports are quoted", from: [from] });

  it("is refused unless its newest text was read, which then survives", () => {
    const { label, read } = changed();
    expect(codeOf(() => merge(label))).toBe("needs-base");
    expect(codeOf(() => merge(`${label}@${read}`))).toBe("stale-base");
    expect(codeOf(() => merge("REQ-999@abc"))).toBe("unknown");
    expect(inForce()).toEqual(["Exports are quoted, headers too"]);
    expect(codeOf(() => merge(`${label}@ ${rule(label).base.toUpperCase()} `))).toBe("accepted");
    expect(inForce()).toEqual(["All exports are quoted"]);
  });

  it("splits a rule that was merged before into another one as well", () => {
    set({ text: "Exports are quoted and dated" });
    const both = rule("REQ-001").base;
    set({ text: "Exports are quoted", from: [`REQ-001@${both}`] });
    const after = `REQ-001@${rule("REQ-001").base}`;
    expect(codeOf(() => set({ text: "Exports are dated", from: [after] }))).toBe("accepted");
  });

  it("needs no version for the owner's own words", () => {
    signoff("core", NOTE, 1);
    expect(codeOf(() => merge(rules()[0]!.label))).toBe("accepted");
  });

  it("finds a rule whose name holds an @", () => {
    invariant({ id: "money@v2" });
    const { base } = rule("money@v2");
    expect(codeOf(() => merge("money@v2"))).toBe("needs-base");
    expect(codeOf(() => merge(`money@v2@${base}`))).toBe("accepted");
  });

  it("tells the command exactly what to pass", () => {
    const { label, read } = changed();
    const run = (from: string) =>
      project.cli(["rule", "set", "All exports are quoted", "--from", from, "--lang", "en"]);
    for (const from of [label, `${label}@${read}`]) {
      const refused = run(from);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("headers too");
      expect(refused.stderr).toContain(`--from ${label}@${rule(label).base}`);
    }
    const [, argument] = /--from (\S+@\w+)/.exec(run(label).stderr)!;
    expect(run(argument!).status).toBe(0);
    expect(inForce()).toEqual(["All exports are quoted"]);
  });

  it("is offered with the right argument for rules that look similar", () => {
    const old = set({ text: "Every export file is quoted in full" }).rule;
    signoff("core", "Every export file is quoted in full, always", 1);
    const words = rules().find((item) => item.origin === "note")!;
    const added = ["rule", "set", "Every export file is quoted in full today", "--lang", "en"];
    const { stdout } = project.cli(added);
    expect(stdout).toContain(`--from ${old.label}@${old.base}`);
    expect(stdout).toContain(`--from ${words.label}`);
    expect(stdout).not.toContain(`--from ${words.label}@`);
  });
});

describe("an exception that is too long", () => {
  const save = (length: number) => set({ text: "Use UTC", notFor: "x".repeat(length) });

  it("is refused with nothing written instead of being cut", () => {
    expect(codeOf(() => save(1001))).toBe("not-for-too-long");
    expect(rules()).toEqual([]);
    expect(save(1000).rule.current.notFor).toHaveLength(1000);
  });

  it("is explained by the command", () => {
    const args = ["rule", "set", "Use UTC", "--not-for", "x".repeat(1001)];
    expect(project.cli([...args, "--lang", "en"]).stderr).toContain("1001 characters");
    expect(project.cli(args).stderr).toContain("1001 个字");
  });
});
