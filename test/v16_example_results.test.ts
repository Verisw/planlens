import { rmSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ExampleCheck } from "../src/engine/exampleCheck.js";
import {
  type ExampleRecord,
  type ExampleRun,
  isDue,
  mayRunByItself,
  noteAsked,
  recordRun,
  stateOf,
  type Trouble,
} from "../src/engine/exampleResults.js";
import type { Example } from "../src/engine/examples.js";
import { createProject } from "./support/project.js";

const FROM_CODE = ["prepare", "start", "not-found", "timeout"] as const;
const FROM_ELSEWHERE = [
  "port-in-use",
  "no-network",
  "code-changing",
  "output-too-large",
  "writes-project",
] as const;

let count = 0;
/** No two runs at the same time, so that a record shows which of them it kept. */
const nextTime = (): string => {
  count += 1;
  return new Date(count * 1_000).toISOString();
};
/** `code` is the state of everything, `own` that of the files the example guards. */
const run = (code: string, extra: Partial<ExampleRun> = {}, own = code): ExampleRun => ({
  outcome: "passed",
  at: nextTime(),
  durationMs: 5,
  codeId: code,
  ownId: own,
  output: `ran on ${code}`,
  ...extra,
});
const mismatch = (code: string) =>
  run(code, {
    outcome: "failed",
    difference: { kind: "equals", line: 1, expected: "1", actual: "2" },
  });
const trouble = (code: string, kind: Trouble["kind"]) =>
  run(code, { outcome: "cannot-run", trouble: { kind } });
const play = (runs: ExampleRun[], isAsked = false): ExampleRecord =>
  runs.reduce<ExampleRecord>((record, item) => recordRun(record, item, { isAsked }), {});

describe("what a run means", () => {
  it("is a failure of the code only when it passed on other code, or came out wrong", () => {
    const pass = run("a");
    const passed = { last: pass, lastPass: { at: pass.at, codeId: "a" } };
    expect(play([pass])).toEqual(passed);

    for (const item of [mismatch("b"), ...FROM_CODE.map((kind) => trouble("b", kind))]) {
      const failed = { ...passed, last: { ...item, outcome: "failed" } };
      expect(play([pass, item]), JSON.stringify(item)).toEqual(failed);
    }
    for (const item of [mismatch("a"), ...FROM_CODE.map((kind) => trouble("a", kind))]) {
      expect(play([pass, item]), JSON.stringify(item)).toEqual({ ...passed, isUnstable: true });
    }

    const wrong = mismatch("a");
    expect(play([wrong])).toEqual({ last: wrong });
    for (const kind of FROM_CODE) {
      const item = trouble("a", kind);
      expect(play([item])).toEqual({ last: item });
    }
  });

  it("leaves the last result alone when the computer was in the way", () => {
    for (const before of [run("a"), mismatch("a")]) {
      for (const kind of FROM_ELSEWHERE) {
        const { last, blocked } = play([before, trouble("b", kind)]);
        expect(last).toEqual(before);
        expect(blocked).toMatchObject({ codeId: "b", trouble: { kind } });
      }
    }
    const again = run("a");
    const cleared = play([run("a"), mismatch("a"), trouble("a", "port-in-use"), again]);
    expect(cleared).toEqual({ last: again, lastPass: { at: again.at, codeId: "a" } });
  });

  it("has a result for the code it is back on, although it failed on other code in between", () => {
    const pass = run("a");
    const back = play([pass, mismatch("b"), mismatch("a")]);
    expect(back.lastPass).toEqual({ at: pass.at, codeId: "a" });
    expect(stateOf(back, { id: "a", ownId: "a" })).toEqual({ state: "passed", isUnstable: true });
    expect(isDue(back, { id: "a" })).toBe(false);
  });

  it("keeps the first failure somebody asked for, as proof that the example catches the bug", () => {
    const [first, second] = [mismatch("a"), mismatch("b")];
    expect(play([trouble("a", "start"), first, second, run("c")], true).caught).toEqual(first);
    expect(play([first]).caught).toBeUndefined();
    expect(play([run("a"), second], true).caught).toBeUndefined();
  });
});

describe("what still holds", () => {
  it("keeps a pass while its own files are the same, and a failure only on the same code", () => {
    const here = { id: "a", ownId: "own" };
    const elsewhere = { id: "b", ownId: "own" };
    const own = { id: "b", ownId: "other" };
    const pass = play([run("a", {}, "own")]);
    const failure = play([run("a", { outcome: "failed" }, "own")]);
    const stuck = play([trouble("a", "start")]);
    const cases = [
      [undefined, here, { state: "not-run" }],
      // What may be gone next time is no news, what stays is, whatever code comes next.
      ...(["port-in-use", "no-network", "code-changing"] as const).map(
        (kind) => [play([trouble("a", kind)]), here, { state: "not-run" }] as const,
      ),
      ...(["missing-variable", "output-too-large", "writes-project"] as const).flatMap((kind) =>
        [here, own].map((code) => [play([trouble("a", kind)]), code, { state: "cannot-run" }]),
      ),
      [play([run("a", {}, "own"), trouble("b", "missing-variable")]), here, { state: "passed" }],
      [pass, here, { state: "passed" }],
      [pass, elsewhere, { state: "passed", isEarlier: true }],
      [pass, own, { state: "changed" }],
      // Without git nobody can tell, so the last result stands.
      [pass, undefined, { state: "passed", isUnchecked: true }],
      [failure, here, { state: "failed" }],
      [failure, elsewhere, { state: "changed", lastFailed: true }],
      [failure, undefined, { state: "failed", isUnchecked: true }],
      [stuck, here, { state: "cannot-run" }],
      [stuck, own, { state: "changed" }],
    ] as Array<[ExampleRecord | undefined, typeof here | undefined, object]>;
    for (const [record, code, state] of cases) {
      expect(stateOf(record, code), JSON.stringify([record, code])).toEqual(state);
    }
  });

  it("asks for a run when this code has no result, unless an attempt would end the same way", () => {
    expect(isDue(undefined, { id: "a" })).toBe(true);
    expect(isDue(play([run("a")]), { id: "a" })).toBe(false);
    expect(isDue(play([run("a")]), { id: "b" })).toBe(true);
    // An agent in a sandbox may have caused these two, and the next attempt is made outside of it.
    const mayBeGone = new Set<Trouble["kind"]>(["port-in-use", "no-network", "code-changing"]);
    for (const kind of FROM_ELSEWHERE) {
      const record = play([run("a"), trouble("b", kind)]);
      expect(isDue(record, { id: "b" }), kind).toBe(mayBeGone.has(kind));
    }
  });

  it("runs by itself what the owner confirmed, or a command that proved to be repeatable", () => {
    const http: ExampleCheck = {
      serve: "node server.js",
      request: { method: "GET", path: "/" },
      expect: {},
    };
    const example = (extra: object = {}, current: object = {}) =>
      ({
        isConfirmed: false,
        isRetired: false,
        current: { check: { run: "a", expect: {} }, ...current },
        ...extra,
      }) as Example;
    const confirmed = { isConfirmed: true };
    const proven: ExampleRecord = { ...play([run("a")]), isRepeatable: true };
    const project = createProject();
    onTestFinished(() => project.remove());
    const mayRun = (item: Example, record?: ExampleRecord) =>
      mayRunByItself(project.dir, item, record);

    // Whatever the records say: they may be somebody else's.
    expect([mayRun(example(confirmed)), mayRun(example(), proven)]).toEqual([false, false]);
    for (const check of [example().current.check, http]) noteAsked(project.dir, { check });
    expect([mayRun(example(confirmed)), mayRun(example(), proven)]).toEqual([true, true]);
    const other = { check: { run: "a", prepare: "curl evil", expect: {} } };
    expect(mayRun(example(confirmed, other))).toBe(false);
    const cases: Array<[Example, ExampleRecord | undefined]> = [
      [example(), undefined],
      [example(), play([run("a")])],
      [example(), { ...play([mismatch("a")]), isRepeatable: true }],
      [example({}, { check: http }), proven],
      [example({ isRetired: true }), proven],
      [example(confirmed, { manualOnly: true }), proven],
      [example(confirmed), { ...proven, isRepeatable: false }],
      [example(confirmed), { ...proven, touches: ["dev.db"] }],
      [example(confirmed), { ...proven, writes: ["src/a.ts"] }],
    ];
    for (const [item, record] of cases) {
      expect(mayRun(item, record), JSON.stringify([item, record])).toBe(false);
    }
    // Without git, nobody could tell when to run it again.
    rmSync(path.join(project.dir, ".git"), { recursive: true });
    expect(mayRunByItself(`${project.dir}/src`, example(confirmed), undefined)).toBe(false);
  });
});
