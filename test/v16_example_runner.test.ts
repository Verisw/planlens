import { chmodSync, existsSync, readFileSync, renameSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCode } from "../src/engine/codeHash.js";
import { readExampleInput } from "../src/engine/exampleCheck.js";
import { isDue, loadResults, resultKey } from "../src/engine/exampleResults.js";
import { runExamples } from "../src/engine/exampleRunner.js";
import { proposeExamples } from "../src/engine/exampleStore.js";
import type { Example } from "../src/engine/examples.js";
import { explainRun, loadExampleViews } from "../src/engine/exampleViews.js";
import { findEnvValue } from "../src/engine/knownSecrets.js";
import { locateGuards } from "../src/engine/passNotes.js";
import { openSessionState, WORKED } from "../src/engine/sessionState.js";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;
let dir: string;

beforeEach(() => {
  project = createProject();
  dir = project.dir;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  project.remove();
});

const add = (raw: object): Example => {
  const input = readExampleInput(dir, { title: "An example", ...raw });
  return proposeExamples(dir, [{ ...input, source: "agent" }])[0]!.example;
};
type Options = Partial<Parameters<typeof runExamples>[2]>;
const run = (examples: Example[], options: Options = {}) =>
  runExamples(
    dir,
    examples.map((example) => ({ example, version: example.current })),
    { isAsked: false, ...options },
  );
const runOne = async (example: Example, options: Options = {}) =>
  (await run([example], options))[0]!;

/** Commands note here that they ran. Git does not look there, so it is no change to the code. */
const NOTES = ".planlens/notes";
const notes = () => {
  const file = path.join(dir, NOTES);
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};
const note = (text: string) => `echo ${text} >> ${NOTES}`;

const until = async (condition: () => boolean) => {
  while (!condition()) await new Promise((resolve) => setTimeout(resolve, 10));
};
const listenOn = (port: number, onData = (_data: Buffer) => {}): Promise<net.Server> =>
  new Promise((resolve) => {
    const server = net.createServer((socket) => socket.on("data", onData));
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
const close = (server: net.Server) => new Promise((resolve) => server.close(resolve));
const freePort = async () => {
  const server = await listenOn(0);
  const { port } = server.address() as net.AddressInfo;
  await close(server);
  return port;
};
const isListening = (port: number) =>
  fetch(`http://localhost:${port}/`).then(
    () => true,
    () => false,
  );

describe("what a run says about the code", () => {
  it("turns red when the code breaks, whichever way it breaks", async () => {
    const right = "console.log(100);\n";
    const server = `require("node:http").createServer((_, res) => res.end("100"))
      .listen(process.env.PORT);\n`;
    project.write(".gitignore", ".planlens/\ndist/\n");
    project.write("cli.cjs", right);
    project.write("loop.cjs", right);
    project.write("server.cjs", server);
    project.write("export.sh", "#!/bin/sh\necho 100\n");
    chmodSync(path.join(dir, "export.sh"), 0o755);
    project.git("add", "-A");
    project.git("commit", "--no-verify", "-qm", "code");
    const expect100 = { expect: { equals: "100" } };
    const build = "node --check cli.cjs && mkdir -p dist && cp cli.cjs dist/";
    const examples = [
      add({ prepare: build, run: "node dist/cli.cjs", ...expect100 }),
      add({ serve: "node server.cjs", request: { path: "/" }, ...expect100 }),
      add({ run: "node loop.cjs", timeoutSec: 1, ...expect100 }),
      add({ run: "./export.sh", ...expect100 }),
    ];
    const outcomes = (results: Awaited<ReturnType<typeof run>>) =>
      results.map(({ record: { last } }) => `${last?.outcome} ${last?.trouble?.kind ?? ""}`.trim());
    expect(outcomes(await run(examples))).toEqual(["passed", "passed", "passed", "passed"]);
    // Whatever worktree has this commit has these examples as its guard.
    const other = path.join(dir, ".planlens/other");
    project.git("worktree", "add", "-q", other);
    const guards = examples.map(({ current }) => ({ key: resultKey(current), hasPassed: false }));
    const found = await locateGuards(other, guards, async () => undefined, { mayNote: false });
    expect(guards.map(({ key }) => found.get(key)?.isHere)).toEqual([true, true, true, true]);

    project.write("cli.cjs", "console.log(100;\n");
    project.write(
      "server.cjs",
      `console.log("  at least 1 order");\nrequire("./gone.cjs");\n${server}`,
    );
    // More than is ever compared, but above all it does not end.
    const loop =
      'const print = () => process.stdout.write("100".repeat(10_000), print);\nprint();\n';
    project.write("loop.cjs", loop);
    renameSync(path.join(dir, "export.sh"), path.join(dir, "export-orders.sh"));
    const broken = await run(examples, { isAsked: true });
    expect(outcomes(broken)).toEqual([
      "failed prepare",
      "failed start",
      "failed timeout",
      "failed not-found",
    ]);
    // Whoever only looks at the run must not take a broken build for something to skip.
    expect(broken.map(({ run }) => run?.outcome)).toEqual(Array(4).fill("failed"));
    // The stack trace that follows would push the reason out of sight.
    const reason = broken[1]!.record.last?.trouble?.detail;
    expect(reason).toMatch(/at least 1 order[\s\S]*Cannot find module '\.\/gone\.cjs'/);
    expect(reason).not.toMatch(/\n\s+at /);
  });

  it("meets the new code although the example starts a server of its own", async () => {
    const port = await freePort();
    project.write(
      "server.cjs",
      `const code = require("node:fs").readFileSync("src/core.ts", "utf8");
       require("node:http").createServer((_, res) => res.end(code)).listen(${port}, "127.0.0.1");`,
    );
    project.write(
      "ask.cjs",
      `const ask = () => fetch("http://127.0.0.1:${port}/").then((res) => res.text())
         .then(console.log, () => setTimeout(ask, 20));
       ask();`,
    );
    const example = add({
      run: "node server.cjs & node ask.cjs",
      expect: { equals: "export const v = 1;" },
    });
    expect((await runOne(example)).run?.outcome).toBe("passed");
    project.write("src/core.ts", "export const v = 2;\n");
    expect((await runOne(example, { isAsked: true })).run).toMatchObject({
      outcome: "failed",
      difference: { actual: "export const v = 2;" },
    });
    expect(await isListening(port)).toBe(false);
  });

  it("takes 126 and 127 for a command that is missing, unless they should come out", async () => {
    const [missing, wanted] = await run([
      add({ run: "exit 126" }),
      add({ run: "exit 127", expect: { exitCode: 127, equals: "" } }),
    ]);
    expect(missing!.run).toMatchObject({ outcome: "cannot-run", trouble: { kind: "not-found" } });
    expect(wanted!.run?.outcome).toBe("passed");
  });

  it("counts a failure nobody watched only when it happens twice in a row", async () => {
    project.write(
      "flaky.cjs",
      `const fs = require("node:fs");
       fs.appendFileSync("${NOTES}", "ran\\n");
       const failures = Number(fs.readFileSync(".planlens/failures", "utf8"));
       fs.writeFileSync(".planlens/failures", String(failures - 1));
       console.log(failures > 0 ? "wrong" : "right");`,
    );
    const example = add({ run: "node flaky.cjs", expect: { equals: "right" } });
    const runWith = async (failures: number, options?: Options) => {
      project.write(".planlens/failures", String(failures));
      const { record } = await runOne(example, options);
      return [record.last?.outcome, record.isUnstable, notes().length];
    };
    expect(await runWith(1)).toEqual(["passed", true, 2]);
    expect(await runWith(0)).toEqual(["passed", undefined, 3]);
    project.write("src/core.ts", "export const v = 2;\n");
    expect(await runWith(2)).toEqual(["failed", undefined, 5]);
    project.write("src/core.ts", "export const v = 3;\n");
    expect(await runWith(1, { isAsked: true })).toEqual(["failed", undefined, 6]);
  });
});

describe("what a run changes", () => {
  it("names local data, and notices an example that cannot run twice", async () => {
    project.write(".gitignore", ".planlens/\nusers.db\n");
    project.write(
      "register.sh",
      'grep -qs ada users.db && { echo "name is taken"; exit 1; }; echo ada >> users.db; echo welcome\n',
    );
    const register = add({ run: "sh register.sh", expect: { equals: "welcome" } });
    const visit = add({ run: "echo visit >> users.db; echo ok", expect: { equals: "ok" } });
    const [once, always] = await run([register, visit], { isAsked: true });
    expect(once).toMatchObject({
      run: { outcome: "passed" },
      record: { last: { outcome: "passed" }, touches: ["users.db"], isRepeatable: false },
      repeat: { difference: { expected: "welcome", actual: "name is taken" } },
    });
    expect(always!.record).toMatchObject({ touches: ["users.db"], isRepeatable: true });
    expect(always!.repeat).toBeUndefined();

    // It fails before it writes anything, which does not make it harmless.
    project.write("register.sh", "echo broken; exit 1\n");
    expect((await runOne(register)).record).toMatchObject({
      last: { outcome: "failed" },
      touches: ["users.db"],
    });
    project.write("register.sh", "echo welcome\n");
    expect((await runOne(register)).record.touches).toBeUndefined();
  });

  it("blames an example for a changed project only when that happens every time", async () => {
    const stamp = `${note("ran")}; node -p "process.hrtime.bigint()"`;
    const same = add({ run: `${stamp} > report.txt`, expect: { equals: "" } });
    const other = add({ run: `${stamp} > "$$.txt"`, expect: { equals: "" } });
    for (const [i, example] of [same, other].entries()) {
      const { record } = await runOne(example);
      expect(notes()).toHaveLength(2 * (i + 1));
      expect(record.blocked?.trouble.kind).toBe("writes-project");
      expect(record.writes).toEqual([expect.stringMatching(/^[\w-]+\.txt$/)]);
      expect(record.last).toBeUndefined();
    }
  });

  it("does not blame an example for what others do to the project meanwhile", async () => {
    // Stands for somebody at work: with every run it goes on to the next of these steps.
    const during = (name: string, steps: string[]) => {
      const cases = steps.map((step, i) => `${i + 1}) ${step};;`).join(" ");
      const count = `${note(name)}; n=$(grep -c ${name} ${NOTES})`;
      return add({ run: `${count}; case $n in ${cases} esac; echo ok`, expect: { equals: "ok" } });
    };
    const edit = (file: string) => `echo "$n" >> ${file}`;

    const once = await runOne(during("once", [edit("src/core.ts")]), { isAsked: true });
    expect(once.record).toMatchObject({
      last: { outcome: "passed", codeId: (await readCode(dir))!.id },
      isRepeatable: true,
    });
    expect(once.record.writes).toBeUndefined();

    project.write(".gitignore", ".planlens/\nlocal.db\n");
    const first = during("first", [`${edit("src/core.ts")}; echo 1 >> local.db`]);
    expect((await runOne(first)).record.touches).toBeUndefined();

    // The result stands for the code it began on, so it runs again on what came out of the edits.
    const busy = during("busy", [edit("src/core.ts"), edit("pkg/deep/util.ts")]);
    const { record } = await runOne(busy);
    expect(record).toMatchObject({ last: { outcome: "passed" } });
    expect(record.writes).toBeUndefined();
    expect(isDue(record, (await readCode(dir))!)).toBe(true);

    // It passes, then somebody breaks the code: that says nothing about running it twice.
    const breaks = during("breaks", ["true", `${edit("src/core.ts")}; exit 1`, "exit 1"]);
    const broken = await runOne(breaks, { isAsked: true });
    expect(broken.record.last?.outcome).toBe("passed");
    expect(broken.record.isRepeatable).toBeUndefined();
    expect(broken.repeat).toBeUndefined();
  });
});

describe("what keeps an example from running by itself", () => {
  const LOCAL = ".planlens/\ndev.db\ndev.db-*\nconfig.txt\n";
  /** Changes it as long as `work` goes on, like a server or an editor that is open. */
  const whileWriting = async <T>(file: string, work: () => Promise<T>): Promise<T> => {
    let count = 0;
    const timer = setInterval(() => project.write(file, `${++count}\n`), 100);
    try {
      return await work();
    } finally {
      clearInterval(timer);
    }
  };
  const marksOf = ({ record }: Awaited<ReturnType<typeof runOne>>) => [
    record.last?.outcome,
    record.touches ?? record.writes,
    record.isRepeatable,
  ];
  const asked = { isAsked: true };

  it("is not what others write meanwhile, nor what opening a database leaves behind", async () => {
    project.write(".gitignore", LOCAL);
    const reads = add({
      run: "test -e dev.db-wal || : > dev.db-wal; echo $$ > dev.db-shm; echo 3",
      expect: { equals: "3" },
    });
    expect(marksOf(await runOne(reads, asked))).toEqual(["passed", undefined, true]);
    const slow = add({ run: "sleep 0.3; echo ok", expect: { equals: "ok" } });
    for (const file of ["dev.db", "src/app.ts"]) {
      const result = await whileWriting(file, () => runOne(slow, asked));
      expect(marksOf(result), file).toEqual(["passed", undefined, true]);
    }
  });

  it("is not the work of an agent, as long as one is at it and does not wait for the run", async () => {
    const example = add({ run: "echo $$ > src/app.ts; echo ok", expect: { equals: "ok" } });
    openSessionState(dir, "claude", "s")!.raise(WORKED);
    const { record } = await runOne(example, asked);
    expect(record).toMatchObject({ blocked: { trouble: { kind: "code-changing" } } });
    expect(record.writes).toBeUndefined();
    // The next quiet moment is a reason to try again.
    expect(isDue(record, (await readCode(dir))!)).toBe(true);

    // This one was started by the agent, which does nothing else until it is over.
    const own = await runOne(example, { ...asked, isAgentWaiting: true });
    expect(own.record).toMatchObject({ writes: ["src/app.ts"] });
    expect(own.run?.trouble?.kind).toBe("writes-project");
  });

  it("goes away once the reason has", async () => {
    project.write(".gitignore", LOCAL);
    project.write("count.sh", "echo x >> dev.db; grep -c x dev.db\n");
    const example = add({ run: "sh count.sh", expect: { equals: "1" } });
    expect(marksOf(await runOne(example, asked))).toEqual(["passed", ["dev.db"], false]);
    project.write("count.sh", "echo 1\n");
    expect(marksOf(await runOne(example, asked))).toEqual(["passed", undefined, true]);
  });
});

describe("a result that changes while the code stays the same", () => {
  it("is a failure when it happens twice, because git does not see everything", async () => {
    project.write(".gitignore", ".planlens/\nconfig.txt\n");
    project.write("config.txt", "tax 110\n");
    const example = add({ run: `${note("ran")}; cat config.txt`, expect: { equals: "tax 110" } });
    expect((await runOne(example, { isAsked: true })).record.isRepeatable).toBe(true);
    const passed = notes().length;
    project.write("config.txt", "tax 100\n");
    const { run: result, record } = await runOne(example, { isAsked: true });
    expect([result?.outcome, record.last?.outcome, record.isUnstable]).toEqual([
      "failed",
      "failed",
      undefined,
    ]);
    expect(notes().length - passed).toBe(2);
    const explain = (locale: "zh" | "en") => explainRun(result!, locale);
    expect(explain("zh")).toMatch(/^代码没变，可能是配置、本地数据或编译产物变了：第 1 行应该是/);
    expect(explain("en")).toMatch(/^The code is the same, .* Line 1 should be/);
    project.write("config.txt", "tax 110\n");
    expect((await runOne(example, { isAsked: true })).record.last?.outcome).toBe("passed");
  });

  it("is chance when the next try passes", async () => {
    project.write(".planlens/next", "1");
    const flaky = "n=$(cat .planlens/next); echo 1 > .planlens/next; echo $n";
    const example = add({ run: flaky, expect: { equals: "1" } });
    await runOne(example, { isAsked: true });
    project.write(".planlens/next", "0");
    const { record } = await runOne(example, { isAsked: true });
    expect(record).toMatchObject({ last: { outcome: "passed" }, isUnstable: true });
  });
});

describe("the preparation", () => {
  it("is done again when another one came in between, which may have replaced its work", async () => {
    project.write(".gitignore", ".planlens/\nbuild.txt\n");
    const build = (text: string, run = "cat build.txt") =>
      add({
        prepare: `${note("built")}; echo ${text} > build.txt`,
        run,
        expect: { equals: text },
      });
    const examples = [build("zh"), build("en"), build("zh", "head -1 build.txt")];
    const results = await run(examples, { isAsked: true });
    expect(results.map(({ run }) => run?.outcome)).toEqual(["passed", "passed", "passed"]);
    // Each of them ran twice, and only the change of the preparation called for another build.
    expect(notes()).toHaveLength(3);
  });

  it("is done once for the same code and again for other code", async () => {
    project.write(".gitignore", ".planlens/\nbuild.info\n");
    const prepare = `${note("prepared")}; echo built >> build.info`;
    const print = (text: string, before = "true") =>
      add({ prepare, run: `${before}; echo ${text}`, expect: { equals: text } });
    const change = "test -e .planlens/changed || echo 2 > src/core.ts; touch .planlens/changed";
    await run([print("a"), print("b")]);
    expect(notes()).toHaveLength(1);
    const results = await run([print("c"), print("d", change), print("e")]);
    expect(results.map(({ run }) => run?.outcome)).toEqual(["passed", "passed", "passed"]);
    expect(notes()).toHaveLength(3);
    // What the preparation writes is not what the example does.
    expect(results.map(({ record }) => record.touches)).toEqual([undefined, undefined, undefined]);
  });

  it("fills the temporary folder for every run", async () => {
    const example = add({
      prepare: 'echo 7 > "$PLANLENS_TMP/in"',
      run: 'cat "$PLANLENS_TMP/in"',
      expect: { equals: "7" },
    });
    expect((await runOne(example, { isAsked: true })).record.isRepeatable).toBe(true);
  });
});

describe("when it has to end early", () => {
  it("finishes the preparation, cuts off the command and records nothing", async () => {
    const steps = (name: string) => `${note(`${name}-begins`)}; sleep 1; ${note(`${name}-ends`)}`;
    const result = { expect: { equals: "" } };
    const examples = [
      add({ prepare: steps("prepare"), run: steps("never"), ...result }),
      add({ run: steps("run"), ...result }),
    ];
    for (const [i, example] of examples.entries()) {
      const stop = new AbortController();
      const onWait = vi.fn();
      const running = run([example, examples[0]!], { stop: stop.signal, onWait });
      await until(() => notes().length === 1 + i * 2);
      stop.abort();
      // Only a preparation keeps whoever wants to stop waiting, and they hear about it at once.
      expect(onWait).toHaveBeenCalledTimes(i === 0 ? 1 : 0);
      expect((await running).map((item) => item.run)).toEqual([undefined, undefined]);
    }
    expect(notes()).toEqual(["prepare-begins", "prepare-ends", "run-begins"]);
    expect(loadResults(dir).size).toBe(0);
  });

  it("keeps what is certain when the second run is cut off", async () => {
    const cutOff = async (name: string, first: string, options: Options) => {
      const isFirst = `test $(grep -c ${name} ${NOTES}) = 1`;
      const example = add({ run: `${note(name)}; ${isFirst} && ${first}; sleep 5` });
      const stop = new AbortController();
      const running = runOne(example, { ...options, stop: stop.signal });
      await until(() => notes().filter((line) => line === name).length === 2);
      stop.abort();
      const { run: result, record } = await running;
      return [result?.outcome, record.last?.outcome, record.isRepeatable];
    };
    // Somebody who asked has an answer. In the background one failure is none yet.
    expect(await cutOff("asked", "exit 0", { isAsked: true })).toEqual([
      "passed",
      "passed",
      undefined,
    ]);
    expect(await cutOff("alone", "exit 1", {})).toEqual([undefined, undefined, undefined]);
  });

  it("starts no example after the time is up", async () => {
    const [slow, next] = [add({ run: "sleep 0.3" }), add({ run: note("late") })];
    const told: string[] = [];
    const results = await run([slow, next], {
      budgetMs: 100,
      onStart: ({ example }) => told.push(`${example.label} starts`),
      onEnd: ({ example, run }) => void told.push(`${example.label} ${run?.outcome}`),
    });
    expect(results.map((result) => result.run?.outcome)).toEqual(["passed", undefined]);
    expect(told).toEqual(["EX-001 starts", "EX-001 passed"]);
    expect(notes()).toEqual([]);
  });
});

describe("the surroundings of a command", () => {
  it("are the same whoever runs it: no agent, no colours, a new folder, no input", async () => {
    const hints = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_SANDBOX", "GEMINI_CLI"];
    hints.push("CURSOR_TRACE_ID", "ANTIGRAVITY_AGENT", "AGENT", "AI_AGENT", "REPL_ID");
    for (const name of hints) vi.stubEnv(name, "1");
    vi.stubEnv("FORCE_COLOR", "3");
    project.write(
      "look.cjs",
      `const fs = require("node:fs");
       const { PLANLENS_TMP: tmp, NO_COLOR, FORCE_COLOR, PLANLENS_CHECKING } = process.env;
       const hints = ${JSON.stringify(hints)}.filter((name) => name in process.env);
       const input = fs.readFileSync(0, "utf8");
       const left = fs.readdirSync(tmp);
       console.log(JSON.stringify({ hints, NO_COLOR, FORCE_COLOR, PLANLENS_CHECKING, left, input }));
       fs.appendFileSync("${NOTES}", tmp + "\\n");
       fs.writeFileSync(tmp + "/out.csv", "1");
       console.error("wrote " + tmp + "/out.csv");`,
    );
    const json = {
      hints: [],
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      PLANLENS_CHECKING: dir,
      left: [],
      input: "",
    };
    // The folder has another name every time, so it is shown the way it is written in a command.
    const stderr = ["wrote $PLANLENS_TMP/out.csv"];
    const quiet = add({ run: "node look.cjs", expect: { json, stderr } });
    const input = "活着\n";
    const fed = add({ run: "node look.cjs", input, expect: { json: { ...json, input }, stderr } });
    const results = await run([quiet, fed]);
    expect(results.map((result) => result.run?.difference)).toEqual([undefined, undefined]);
    // Here the error output is what the example is about, so whoever confirms it has to see it.
    expect(results[0]!.run?.output).toContain(stderr[0]);
    expect(new Set(notes()).size).toBe(2);
    expect(notes().filter((folder) => existsSync(folder))).toEqual([]);
  });

  it("include what an .env file says, for names the command uses", async () => {
    project.write(".env", "SHOP_HOST=file\nSHOP_USER=file\nSHOP_MODE=file\n");
    vi.stubEnv("SHOP_USER", "shell");
    const example = add({
      prepare: 'test "$SHOP_HOST" = file',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax is the point
      run: "echo ${SHOP_HOST} $SHOP_USER ${SHOP_PORT:-80}; env | grep SHOP_MODE || true",
      expect: { equals: "file shell 80" },
    });
    expect((await runOne(example)).run).toMatchObject({ outcome: "passed" });
  });

  it("compares all of the output with its secrets, and keeps neither", async () => {
    const red = add({ run: "printf '\\033[31mred\\033[0m'", expect: { equals: "red" } });
    expect((await runOne(red)).run).toMatchObject({ outcome: "passed", output: "red" });

    project.write(".env", "API_KEY=blue-river-morning-tea\n");
    const print = "node -p \"require('node:fs').readFileSync('.env', 'utf8')\"";
    const secret = await run([
      add({ run: print, expect: { contains: ["river-morning"] } }),
      add({ run: `${print} && false`, expect: { equals: "nothing" } }),
    ]);
    expect(secret.map(({ run }) => run?.outcome)).toEqual(["passed", "failed"]);
    expect(JSON.stringify(secret)).not.toContain("river-morning-tea");

    project.write("long.cjs", 'process.stdout.write("x".repeat(9 * 1024 * 1024) + "end");\n');
    const long = add({ run: "node long.cjs", expect: { contains: ["end"] } });
    const { run: result, record } = await runOne(long);
    expect(result).toMatchObject({ trouble: { kind: "output-too-large" } });
    expect(record.last).toBeUndefined();
  });
});

describe("the reason of a failure", () => {
  it("is what the program said when it ended, before what is missing then", async () => {
    project.write("export.cjs", 'import nothing from "nowhere;\n');
    const example = add({ run: "node export.cjs", expect: { equals: "1001" } });
    const { run: result } = await runOne(example, { isAsked: true });
    expect(explainRun(result!, "zh")).toMatch(
      /^程序出错退出：SyntaxError: .+。第 1 行应该是 "1001"/,
    );
    expect(explainRun(result!, "en")).toMatch(/^The program ended with an error: SyntaxError: /);

    // It should end like that, and then a difference is only that.
    project.write("export.cjs", 'console.error("No such date"); process.exitCode = 1;\n');
    const wrongDate = { exitCode: 1, equals: "", stderr: ["Not a date"] };
    const refuses = add({ run: "node export.cjs abc", expect: wrongDate });
    const { run: refused } = await runOne(refuses, { isAsked: true });
    expect(refused?.crash).toBeUndefined();
    // Whoever confirms this one should see how it ends, although nobody asked for that.
    const quiet = add({ run: "node export.cjs xyz", expect: { exitCode: 1, equals: "" } });
    expect((await runOne(quiet)).run).toMatchObject({ outcome: "passed", errors: "No such date" });
  });
});

describe("a service and a request", () => {
  const SERVER = `
    const http = require("node:http");
    http.createServer(async (req, res) => {
      let body = "";
      for await (const part of req) body += part;
      const { method, url, headers } = req;
      if (url === "/crash") throw new Error("no table named orders");
      if (url === "/slow") return;
      if (url === "/old") return res.writeHead(302, { location: "/new" }).end();
      const { host, "content-type": type } = headers;
      const isKnown = headers.authorization === "Bearer open-sesame";
      const from = Buffer.from(headers["x-from"] ?? "", "latin1").toString();
      res.writeHead(201).end(JSON.stringify({ method, url, host, isKnown, type, from, body }));
    }).listen(process.env.PORT, "localhost");`;
  const service = (port?: number) => ({ serve: "node server.cjs", ...(port ? { port } : {}) });

  beforeEach(() => project.write("server.cjs", SERVER));

  it("sends the request as it is written, with what $NAME stands for", async () => {
    const port = await freePort();
    vi.stubEnv("DEMO_USER", "a&b");
    project.write(".env", "DEMO_TOKEN=old\n");
    project.write(".env.local", "DEMO_TOKEN=open-sesame\n");
    const request = {
      method: "DELETE",
      path: '/orders?q=活着&done=%E6%B4%BB&user=$DEMO_USER&f={"a":1}&p=100%',
      headers: { Authorization: "Bearer $DEMO_TOKEN", "X-From": "上海" },
      body: { price: "$5", name: "$DEMO_USER", raw: "$$DEMO_USER" },
    };
    const json = {
      method: "DELETE",
      url: "/orders?q=%E6%B4%BB%E7%9D%80&done=%E6%B4%BB&user=a%26b&f=%7B%22a%22:1%7D&p=100%25",
      host: `localhost:${port}`,
      isKnown: true,
      type: "application/json",
      from: "上海",
      body: '{"price":"$5","name":"a&b","raw":"$DEMO_USER"}',
    };
    const text = { ...request, headers: { "Content-Type": "text/csv" }, body: "$DEMO_USER,1" };
    const results = await run([
      add({ ...service(port), request, expect: { status: 201, json } }),
      add({
        ...service(),
        request: text,
        expect: { status: 201, json: { type: "text/csv", body: "a&b,1" } },
      }),
      add({
        serve: "sleep 0.5 && node server.cjs &",
        request: { path: "/old" },
        expect: { status: 302 },
      }),
    ]);
    expect(results.map(({ run }) => [run?.outcome, run?.difference])).toEqual([
      ["passed", undefined],
      ["passed", undefined],
      ["passed", undefined],
    ]);
    expect(await isListening(port)).toBe(false);
  });

  it("tells what the service printed when no answer comes", async () => {
    const [crash, slow] = await run(
      [
        add({ ...service(), request: { path: "/crash" }, expect: { equals: "[]" } }),
        add({ ...service(), request: { path: "/slow" }, timeoutSec: 1 }),
      ],
      { isAsked: true },
    );
    expect(crash!.run?.difference).toEqual({ kind: "status", expected: 200 });
    expect(crash!.run?.output).toContain("no table named orders");
    expect(crash!.record.caught).toEqual(crash!.run);
    expect(slow!.run?.trouble).toEqual({ kind: "timeout", detail: "1" });
  });

  it("has as long to start as the example says, and is not blamed for a port it cannot have", async () => {
    const second = await freePort();
    const start = `setTimeout(() => require("node:http")
      .createServer((_, res) => res.end("ok")).listen(process.env.PORT), 300);`;
    project.write("server.cjs", start);
    const answers = { ...service(), request: { path: "/" }, expect: { equals: "ok" } };
    // A hundred seconds go by in one.
    const { now } = Date;
    const begun = now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => begun + (now() - begun) * 100);
    const [patient, hasty] = await run(
      [add({ ...answers, timeoutSec: 600 }), add({ ...answers, timeoutSec: 1 })],
      { isAsked: true },
    );
    clock.mockRestore();
    expect([patient!.run?.outcome, hasty!.run?.trouble?.kind]).toEqual(["passed", "start"]);

    project.write(
      "server.cjs",
      `${start}\nrequire("node:http").createServer().listen(${second}, "127.0.0.1");`,
    );
    const other = await listenOn(second);
    const { run: result } = await runOne(add({ ...answers, timeoutSec: 90 }), { isAsked: true });
    await close(other);
    expect(result).toMatchObject({ trouble: { kind: "port-in-use", detail: String(second) } });
  });

  it("finds a value in the nearest .env file, in a worktree also in the main checkout", () => {
    project.write(".env", "NEAR=main\nFAR=main\n");
    project.write("pkg/deep/.env", "FAR=deep\nDEEP=deep\n");
    project.git("worktree", "add", "-q", path.join(dir, "wt"));
    project.write("wt/.env", "NEAR=own\n");
    const lookUp = (name: string) => findEnvValue(path.join(dir, "wt"), name);
    expect(["NEAR", "FAR", "DEEP", "NONE"].map(lookUp)).toEqual(["own", "main", "deep", undefined]);
  });

  it("keeps the earlier result when something here is in the way", async () => {
    const port = await freePort();
    vi.stubEnv("DEMO_TOKEN", "open-sesame");
    const example = add({
      ...service(port),
      prepare: "echo built >> .planlens/builds.txt",
      request: { path: "/", headers: { Authorization: "$DEMO_TOKEN" } },
      expect: { status: 201 },
      paths: ["server.cjs"],
    });
    const { last } = (await runOne(example)).record;
    expect(last?.outcome).toBe("passed");
    const builds = () => readFileSync(path.join(dir, ".planlens/builds.txt"), "utf8");
    const built = builds();
    project.write("src/core.ts", "export const v = 2;\n");
    const blockedBy = async () => {
      const { record } = await runOne(example, { isAsked: true });
      expect(record.last).toEqual(last);
      return record.blocked?.trouble;
    };

    const received: Buffer[] = [];
    const other = await listenOn(port, (data) => received.push(data));
    expect(await blockedBy()).toEqual({ kind: "port-in-use", detail: String(port) });
    expect(received).toEqual([]);
    expect(builds()).toBe(built);
    await close(other);
    const { views } = await loadExampleViews(dir, { locale: "en" });
    expect(views).toMatchObject([
      { state: "passed", isEarlier: true, blocked: { explanation: expect.any(String) } },
    ]);

    vi.stubEnv("DEMO_TOKEN", undefined);
    expect(await blockedBy()).toEqual({ kind: "missing-variable", detail: "DEMO_TOKEN" });
    vi.stubEnv("DEMO_TOKEN", "open-sesame");

    const { listen } = net.Server.prototype;
    let allowed = 0;
    const spy = vi.spyOn(net.Server.prototype, "listen");
    spy.mockImplementation(function (this: net.Server, ...args: unknown[]) {
      allowed -= 1;
      if (allowed >= 0) return listen.apply(this, args as Parameters<typeof listen>);
      const refusal = Object.assign(new Error("not permitted"), { code: "EPERM" });
      setImmediate(() => this.emit("error", refusal));
      return this;
    });
    expect(await blockedBy()).toEqual({ kind: "no-network", detail: "EPERM" });
    // In the way of the second run only, which then says nothing about running it twice.
    allowed = 1;
    const fresh = add({ ...service(), request: { path: "/old" }, expect: { status: 302 } });
    const { run: result, record, repeat } = await runOne(fresh, { isAsked: true });
    expect([result?.outcome, record.isRepeatable, repeat]).toEqual([
      "passed",
      undefined,
      undefined,
    ]);
    spy.mockRestore();

    // Somebody else takes the port while the service starts, and the service gives up.
    project.write("stranger.cjs", `${SERVER}\nsetTimeout(process.exit, 5_000);`);
    project.write(
      "server.cjs",
      `const options = { detached: true, stdio: "ignore" };
       require("node:child_process").spawn(process.execPath, ["stranger.cjs"], options).unref();
       const giveUp = () => fetch("http://localhost:${port}/").then(process.exit, () => setTimeout(giveUp, 20));
       giveUp();`,
    );
    expect(await blockedBy()).toEqual({ kind: "port-in-use", detail: String(port) });
  });
});
