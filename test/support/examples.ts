import { hashCovered, readCode } from "../../src/engine/codeHash.js";
import {
  type ExampleRun,
  noteAsked,
  recordRun,
  resultKey,
  updateResult,
} from "../../src/engine/exampleResults.js";
import {
  changeExample,
  confirmExamples,
  type ExampleDraft,
  loadExamples,
  proposeExamples,
} from "../../src/engine/exampleStore.js";
import { type Example, findExample } from "../../src/engine/examples.js";
import type { ExampleEvent } from "../../src/engine/journal.js";
import { notePass } from "../../src/engine/passNotes.js";

const EXPECT = { equals: "right" };
const FAILED: Partial<ExampleRun> = {
  output: "wrong",
  difference: { kind: "equals", line: 1, expected: "right", actual: "wrong" },
};

/** The examples of a test project. `cwd` is for another worktree of it. */
export function examplesOf(dir: string) {
  const find = (name: string): Example => findExample(loadExamples(dir).examples, name)!;
  return {
    find,
    propose: (title: string, extra: Partial<ExampleDraft> = {}, cwd = dir): Example =>
      proposeExamples(cwd, [
        { title, check: { run: `print ${title}`, expect: EXPECT }, source: "agent", ...extra },
      ])[0]!.example,
    confirm: (name: string, cwd = dir): Example =>
      confirmExamples(cwd, [{ id: name, base: find(name).base }])[0]!,
    /** An agent writes down another wording of it. */
    reword: (name: string, run: string, quote?: string): ExampleEvent =>
      changeExample(dir, {
        id: name,
        base: find(name).base,
        source: "agent",
        check: { run, expect: EXPECT },
        ...(quote ? { quote } : {}),
      }).proposal!,
    /** Stores what a run on the code as it is now would have stored. */
    ran: async (versions: ExampleEvent[], outcome: "passed" | "failed", why = FAILED) => {
      const code = (await readCode(dir))!;
      const at = new Date().toISOString();
      for (const version of versions) {
        const run: ExampleRun = {
          outcome,
          at,
          durationMs: 1,
          codeId: code.id,
          ownId: hashCovered(code, version.paths),
          output: "right",
          ...(outcome === "passed" ? {} : why),
        };
        noteAsked(dir, version);
        updateResult(dir, resultKey(version), (record) =>
          recordRun(record, run, { isAsked: true }),
        );
      }
      if (outcome === "passed") await notePass(dir, versions.map(resultKey), code);
    },
  };
}
