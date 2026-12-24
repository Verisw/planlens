import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendJournalEvents,
  getJournalPath,
  getLocalJournalPath,
  type JournalEventInput,
  readJournal,
} from "../src/engine/journal.js";
import { eraseFromRecords, eraseRecord, findInRecords } from "../src/engine/memoryPurge.js";
import { createProject, type TestProject } from "./support/project.js";

const projects: TestProject[] = [];

function project(files: Record<string, string | object> = {}): TestProject {
  const created = createProject();
  projects.push(created);
  for (const [file, content] of Object.entries(files)) created.write(file, content);
  return created;
}

afterEach(() => {
  for (const item of projects.splice(0)) item.remove();
});

const LEAKED = 'tea "at" dawn';

function attempt(text: string): JournalEventInput {
  return { kind: "attempt", source: "agent", result: "failed", text, files: ["src/a.ts"] };
}

const names = (hits: Array<{ file: string; count: number }>, root: string) =>
  hits.map((hit) => `${path.relative(root, hit.file)}:${hit.count}`).sort();

describe("erasing a value", () => {
  it("clears every worktree, sub-project, backup and shared log", () => {
    const p = project({
      ".planlens/evidence.json": { runs: [{ id: "r1", outputTail: `x ${LEAKED} y ${LEAKED}` }] },
      ".planlens/evidence.json.corrupt-1": `{"runs":[{"outputTail":"${LEAKED}`,
      ".planlens/iterations/iter-1.md": `Used ${encodeURIComponent(LEAKED)}`,
      "pkg/.planlens/requests.json": [{ id: "q1", text: JSON.stringify({ note: LEAKED }) }],
      "src/notes.md": LEAKED,
    });
    const worktree = path.join(p.dir, "wt");
    p.git("worktree", "add", "-q", worktree);
    p.write("wt/.planlens/review-feedback.md", LEAKED);
    appendJournalEvents(p.dir, [attempt(`tried ${LEAKED}`), attempt("unrelated")]);

    const { erased, left } = eraseFromRecords(worktree, LEAKED);

    expect(names(erased, p.dir)).toEqual([
      ".git/planlens/journal.jsonl:1",
      ".planlens/evidence.json.corrupt-1:1",
      ".planlens/evidence.json:2",
      ".planlens/iterations/iter-1.md:1",
      "pkg/.planlens/requests.json:1",
      "wt/.planlens/review-feedback.md:1",
    ]);
    expect(left).toEqual({ hits: [], manual: [], unreadable: [] });
    expect(
      p.json<{ runs: Array<{ outputTail: string }> }>(".planlens/evidence.json").runs[0],
    ).toEqual({ id: "r1", outputTail: expect.stringMatching(/^x \*+ y \*+$/) });
    expect(readFileSync(path.join(p.dir, "src/notes.md"), "utf8")).toBe(LEAKED);
    const texts = readJournal(p.dir).entries.map((e) =>
      e.event.kind === "attempt" ? e.event.text : "",
    );
    expect(texts).toEqual([expect.stringMatching(/^tried \*+$/), "unrelated"]);
  });

  it("leaves decisions, ids and states to a person", () => {
    const p = project({
      ".planlens/blueprint.json": { title: LEAKED, nodes: [] },
      ".planlens/requests.json": [{ id: "req-778899", status: "failed", text: "x" }],
    });
    appendJournalEvents(p.dir, [attempt("it failed again")]);
    const before = readFileSync(path.join(p.dir, ".planlens/requests.json"), "utf8");

    expect(names(eraseFromRecords(p.dir, LEAKED).left.manual, p.dir)).toEqual([
      ".planlens/blueprint.json:1",
    ]);
    for (const value of ["778899", "failed", "status"]) {
      expect(names(eraseFromRecords(p.dir, value).left.manual, p.dir)).toContain(
        ".planlens/requests.json:1",
      );
    }
    expect(readFileSync(path.join(p.dir, ".planlens/requests.json"), "utf8")).toBe(before);
    expect(readJournal(p.dir).entries).toHaveLength(1);
  });

  it("keeps the file, so a record appended meanwhile is not lost", () => {
    const p = project();
    appendJournalEvents(p.dir, [attempt(LEAKED)]);
    const { ino, size } = statSync(getJournalPath(p.dir));
    eraseFromRecords(p.dir, LEAKED);
    expect(statSync(getJournalPath(p.dir))).toMatchObject({ ino, size });
  });
});

describe("erasing one record", () => {
  it("keeps the id and outcome, and withdraws an approach so it is not shown again", () => {
    const p = project();
    const [first, second] = appendJournalEvents(p.dir, [
      { ...attempt("secret plan"), reason: "secret reason" } as JournalEventInput,
      attempt("other"),
    ]);
    // A sandboxed session may have left the same record in the local log too.
    p.write(".planlens/memory/journal.jsonl", readFileSync(getJournalPath(p.dir), "utf8"));

    expect(eraseRecord(p.dir, first!.id)).toBe(true);

    for (const file of [getJournalPath(p.dir), getLocalJournalPath(p.dir)]) {
      expect(readFileSync(file, "utf8")).not.toContain("secret");
    }
    const journal = readJournal(p.dir);
    expect(journal.badLineCount).toBe(0);
    expect(journal.entries.map((e) => [e.event.id, Boolean(e.retracted)])).toEqual([
      [first!.id, true],
      [second!.id, false],
    ]);
    expect(journal.entries[0]!.event).toMatchObject({
      text: "[erased]",
      result: "failed",
      files: [],
    });
    expect(eraseRecord(p.dir, "mem-unknown")).toBe(false);
  });

  it("handles every kind of record, even with very short text", () => {
    const p = project();
    const events = appendJournalEvents(p.dir, [
      {
        kind: "decision",
        source: "human",
        change: "changed",
        assumptionId: "a1",
        nodeId: "core",
        statement: "q",
        statementHash: "abc",
        action: "override",
        selectedOption: "zz1",
        note: "zz2",
        previous: { action: "approve", note: "zz3" },
      },
      { kind: "lesson", source: "human", text: "zz4", files: [] },
      { kind: "milestone", source: "system", iterationId: "i1", label: "zz5", nodeIds: ["core"] },
      {
        kind: "signoff",
        source: "human",
        action: "rework",
        nodeId: "core",
        title: "zz6",
        note: "zz7",
      },
      { kind: "retract", source: "human", targetId: "mem-x", reason: "zz8" },
    ]);
    for (const event of events) expect(eraseRecord(p.dir, event.id), event.kind).toBe(true);
    expect(readFileSync(getJournalPath(p.dir), "utf8")).not.toMatch(/zz\d/);
    expect(readJournal(p.dir).badLineCount).toBe(0);
    expect(findInRecords(p.dir, "statementHash").hits).toEqual([]);
  });

  it("does not touch a half-written last line", () => {
    const p = project();
    const [event] = appendJournalEvents(p.dir, [attempt("secret plan")]);
    const file = getJournalPath(p.dir);
    writeFileSync(file, `${readFileSync(file, "utf8")}{"id":"mem-half`);
    expect(eraseRecord(p.dir, event!.id)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain('{"id":"mem-half');
  });
});

describe("planlens memory purge", () => {
  it("refuses to run for an agent", () => {
    const p = project();
    const [event] = appendJournalEvents(p.dir, [attempt("secret plan")]);
    for (const args of [
      ["memory", "purge"],
      ["memory", "purge", event!.id],
    ]) {
      const result = p.cli(args, { input: "secret plan\nyes\n" });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("a person has to run it in a terminal");
    }
    expect(readFileSync(getJournalPath(p.dir), "utf8")).toContain("secret plan");
  });
});
