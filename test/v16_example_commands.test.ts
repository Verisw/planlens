import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ExampleCheck } from "../src/engine/exampleCheck.js";
import { loadExamples } from "../src/engine/exampleStore.js";
import { type ExampleView, loadExampleViews } from "../src/engine/exampleViews.js";
import { noteCommand } from "../src/engine/knownCommands.js";
import { CHECKS_FOLDER } from "../src/engine/queuedChecks.js";
import { examplesOf } from "./support/examples.js";
import { createProject, type TestProject } from "./support/project.js";

/** Stands for a program that prints what the code makes of it. */
const PRINT = "cat src/core.ts";
const code = (value: number) => `export const v = ${value};`;
const prints = (value: number) => ({ equals: code(value) });
const NODE = { id: "core", title: "Core", summary: "", expectedFiles: ["src/**"] };

let project: TestProject;

beforeEach(() => {
  project = createProject();
});

afterEach(() => project.remove());

const cli = (args: string[], input?: string | object) =>
  project.cli([...args, "--lang", "en"], { input });
const add = (input: object, ...args: string[]) => cli(["example", "add", ...args], input);
const verify = (...args: string[]) => cli(["verify", ...args]);
const setCode = (value: number) => project.write("src/core.ts", `${code(value)}\n`);
const setPlan = (...nodes: object[]) =>
  project.write(".planlens/blueprint.json", {
    ...project.json<object>(".planlens/blueprint.json"),
    nodes,
  });

const examples = () => loadExamples(project.dir).examples;
const example = (name: string) => examplesOf(project.dir).find(name);
const confirm = (name: string, cwd = project.dir) => examplesOf(project.dir).confirm(name, cwd);
const view = async (label: string): Promise<ExampleView> =>
  (await loadExampleViews(project.dir, { locale: "en" })).views.find(
    (item) => item.label === label,
  )!;

/** The first words of every line that tells a result: `PASS EX-001`. */
const verdicts = (output: string) =>
  [...output.matchAll(/^\[(\w+)\] (EX-\d+)?/gm)].map(([, verdict, id]) =>
    [verdict, id].filter(Boolean).join(" "),
  );

describe("planlens example add", () => {
  it("follows a bug from the example that shows it to the fix, and to the day it is back", async () => {
    const added = add({ title: "Prints two", run: PRINT, expect: prints(2) });
    expect(added.status, added.stderr).toBe(0);
    expect(verdicts(added.stdout)).toEqual(["FAIL EX-001"]);
    expect(added.stdout).toContain(`Line 1 should be "${code(2)}" but is "${code(1)}"`);
    expect(added.stdout).toMatch(/Once it is fixed, run `.* verify EX-001 /);

    setCode(2);
    const fixed = verify("EX-001");
    expect([fixed.status, verdicts(fixed.stdout)]).toEqual([0, ["PASS EX-001"]]);

    const hook = (action: string, payload: object) =>
      project.cli(["hook", action, "--target", "claude"], {
        input: { cwd: project.dir, session_id: "s", ...payload },
      });
    setCode(3);
    const file_path = path.join(project.dir, "src/core.ts");
    const edit = { tool_name: "Edit", tool_input: { file_path }, tool_response: {} };
    hook("post-tool", { hook_event_name: "PostToolUse", tool_use_id: "1", ...edit });
    hook("stop", { hook_event_name: "Stop" });
    await expect
      .poll(() => view("EX-001"), { timeout: 15_000, interval: 100 })
      .toMatchObject({
        isBroken: true,
        advice: "unconfirmed",
        result: { output: `${code(3)}\n` },
        caught: { output: `${code(1)}\n` },
      });
    // The process that found it out is still tidying up.
    const checks = path.join(project.dir, CHECKS_FOLDER);
    await expect.poll(() => readdirSync(checks), { timeout: 15_000 }).toEqual([".gitignore"]);
  });

  it("stores a list, and says what to do about each of them", () => {
    setPlan(NODE);
    project.write(".gitignore", ".planlens/\n.registry.json\ndist/\nusers.db\n");
    project.write("dist/cli.js", "");
    const register =
      "grep -qs ada users.db && echo taken || { echo ada > users.db; echo welcome; }";
    const { status, stdout, stderr } = add(
      [
        { title: "Prints one", run: PRINT, expect: prints(1), paths: ["pkg/**"] },
        { title: "Registers", run: register, expect: { equals: "welcome" } },
        { title: "Needs a login", run: "./missing.sh", expect: { equals: "login" } },
      ],
      ...["--node", "core", "--path", "src/core.ts"],
    );
    expect(status, stderr).toBe(0);
    expect(verdicts(stdout)).toEqual(["PASS EX-001", "PASS EX-002", "FAIL EX-003"]);
    const about = { nodeId: "core", title: "Core" };
    expect(examples().map(({ current }) => [current.source, current.about, current.paths])).toEqual(
      // What an item says itself comes before what is said for all of them.
      [["pkg/**"], ["src/core.ts"], ["src/core.ts"]].map((paths) => ["agent", about, paths]),
    );
    const [printed = "", registered = "", missing = ""] = stdout.split(/^\[/m).slice(1);
    expect(printed).toContain("dist/");
    expect(registered).toContain('"welcome" but is "taken"');
    expect(registered).toContain("users.db");
    expect(registered).toContain("$PLANLENS_TMP");
    expect(missing).toContain("missing.sh");
    expect(missing).toContain("example set EX-003 --base ");

    // The same again is no second example, whatever it is called.
    const again = add({ title: "One", run: PRINT, expect: prints(1) });
    expect([verdicts(again.stdout), examples().length]).toEqual([["PASS EX-001"], 3]);
  });

  it("writes nothing when one item of a list is wrong, and names it", () => {
    const good = { title: "Good", run: "true", expect: { equals: "" } };
    const refuse = (input: string | object, ...args: string[]) => {
      const { status, stdout, stderr } = cli(["example", "add", ...args], input);
      expect([status, stdout, examples()]).toEqual([1, "", []]);
      return stderr;
    };
    const unknownField = refuse([good, { title: "Bad", run: "true", expect: { equal: "" } }]);
    expect(unknownField).toMatch(/2.*Bad.*expect\.equal /);
    expect(unknownField).toMatch(/`.* example --lang en --project .*`/);
    expect(refuse([good, { ...good, run: "false", rules: ["REQ-9"] }])).toContain("REQ-9");
    expect(refuse('{ "title": "Cut off", ')).toContain("JSON");
    expect(refuse(good, "--node", "nowhere")).toContain("nowhere");
  });

  it("prints how to write one when it gets nothing", () => {
    for (const [lang, words] of [
      ["zh", ["例子", "自测", "密钥"]],
      ["en", ["example", "self-test", "keys"]],
    ] as const) {
      const [empty, bare] = [["example", "add"], ["example"]].map((args) =>
        project.cli([...args, "--lang", lang]),
      );
      expect(empty).toMatchObject({ status: 0, stdout: bare!.stdout });
      const text = empty!.stdout.trim();
      expect(text.split("\n").length).toBeLessThanOrEqual(25);
      for (const word of [...words, '"run"', '"serve"', "$NAME"]) expect(text).toContain(word);
      // What it shows has to be something the command takes.
      const [command, http] = [...text.matchAll(/^\{[\s\S]*?\}$/gm)].map(([json]) => json);
      for (const json of [command!, http!]) {
        expect(Object.keys(JSON.parse(json).expect)[0]).toBe("equals");
      }
    }
  });
});

describe("changing an example", () => {
  it("leaves what the owner confirmed in force until the owner decides", async () => {
    add({ title: "Prints one", run: PRINT, timeoutSec: 5, expect: prints(1), paths: ["src/**"] });
    confirm("EX-001");
    const { base, current } = example("EX-001");
    setCode(2);
    const set = (target: string[], input: object = { expect: prints(2) }) =>
      cli(["example", "set", "EX-001", ...target], input);

    for (const target of [[], ["--base", "00000000"]]) {
      const { status, stderr } = set(target);
      expect([status, example("EX-001").proposal]).toEqual([1, undefined]);
      // It says what is there now, and the command with the right version.
      expect(stderr).toContain(code(1));
      expect(stderr).toContain(`example set EX-001 --base ${base} `);
    }

    const changed = set(["--base", base, "--quote", "Two from now on"]);
    expect(changed.status, changed.stderr).toBe(0);
    expect(verdicts(changed.stdout)).toEqual(["PASS EX-001"]);
    expect(changed.stdout).toMatch(/until the owner decides/i);
    const check: ExampleCheck = { run: PRINT, timeoutSec: 5, expect: prints(2) };
    expect(example("EX-001")).toMatchObject({
      isConfirmed: true,
      current: { id: current.id },
      proposal: { title: "Prints one", check, quote: "Two from now on", paths: ["src/**"] },
    });

    // The code does what the owner asked for since. Called a failure, an agent would undo that.
    const both = verify("EX-001");
    expect([both.status, verdicts(both.stdout)]).toEqual([0, ["SKIP EX-001", "PASS EX-001"]]);
    expect(both.stdout).toMatch(/the owner .* has to choose/i);
    expect(await view("EX-001")).toMatchObject({ isBroken: true, advice: "wording-waits" });

    const service = { serve: "false", request: { path: "/" }, expect: { status: 200 } };
    const replaced = set(["--base", example("EX-001").base], { ...service, timeoutSec: null });
    expect(replaced.status, replaced.stderr).toBe(0);
    expect(example("EX-001").proposal?.check).toEqual({
      ...service,
      request: { method: "GET", path: "/" },
    });
  });

  it("lets an agent take back its own proposal, but nothing the owner confirmed", () => {
    add([
      { title: "Kept", run: "echo kept", expect: { equals: "kept" } },
      { title: "Taken back", run: "echo gone", expect: { equals: "gone" } },
    ]);
    confirm("EX-001");
    const list = (...args: string[]) => cli(["example", "list", ...args]);
    const lines = list().stdout.trim().split("\n");
    expect(lines).toEqual([
      expect.stringMatching(/EX-001 .*Kept$/),
      expect.stringMatching(/EX-002 .*owner.*Taken back$/),
    ]);

    const drop = (...args: string[]) => cli(["example", "drop", ...args]);
    const refused = drop("EX-001", "--reason", "It is in the way");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/only the owner can remove it/i);
    expect(refused.stderr).toContain(`example set EX-001 --base ${example("EX-001").base} `);
    expect(drop("EX-002", "--base", "00000000").status).toBe(1);
    expect(drop("EX-002").status).toBe(0);
    expect(examples().map(({ label }) => label)).toEqual(["EX-001"]);

    const { stdout } = list("ex-001");
    for (const part of ['"run":"echo kept"', '"equals":"kept"', "example set EX-001 --base "]) {
      expect(stdout).toContain(part);
    }
    expect(JSON.parse(list("--json").stdout)).toMatchObject([{ label: "EX-001", state: "passed" }]);
    const unknown = list("EX-009");
    expect([unknown.status, unknown.stderr]).toEqual([1, expect.stringContaining("EX-001")]);
  });
});

describe("planlens verify", () => {
  const RAN = ".planlens/ran";
  const ran = () => {
    const file = path.join(project.dir, RAN);
    return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
  };
  const check = `echo core >> ${RAN} && grep -q 'v = 2' src/core.ts || exit 3`;

  it("runs the check of a milestone, unless nothing changed, and the examples made for it", () => {
    setPlan({ ...NODE, verifyCmd: check }, { ...NODE, id: "print", title: "Print" });
    setCode(2);
    add({ title: "Prints two", run: PRINT, expect: prints(2) }, "--node", "core");
    expect(example("EX-001").current.paths).toEqual(NODE.expectedFiles);
    add({ title: "About nothing", run: "echo 1", expect: { equals: "2" } });
    add({ title: "Prints", run: PRINT, expect: { contains: ["export"] } }, "--node", "print");

    const first = verify("core");
    expect([first.status, verdicts(first.stdout)]).toEqual([0, ["PASS", "PASS EX-001"]]);
    expect(verify("core").stdout).toContain("reused");
    expect(ran()).toEqual(["core"]);

    setCode(3);
    const broken = verify("print", "core");
    expect(broken.status).toBe(1);
    expect(verdicts(broken.stdout)).toEqual(["FAIL", "PASS EX-003", "FAIL EX-001"]);
    // Now it is about another milestone, which has nothing that could be run.
    setPlan({ ...NODE, id: "print", title: "Print again" });
    expect(verify("print")).toMatchObject({ status: 1, stderr: expect.stringContaining("--cmd") });
  });

  it("runs what does not fit the code, and says so when everything does", () => {
    setPlan({ ...NODE, verifyCmd: check });
    noteCommand(project.dir, check);
    setCode(2);
    add([
      { title: "Prints two", run: PRINT, expect: prints(2) },
      { title: "Not agreed to", run: `echo no >> ${RAN}`, expect: { equals: "never" } },
    ]);
    expect(ran()).toEqual(["no"]);
    const first = verify();
    expect([first.status, verdicts(first.stdout), ran()]).toEqual([0, ["PASS"], ["no", "core"]]);
    const nothing = verify();
    expect([nothing.status, verdicts(nothing.stdout), ran().length]).toEqual([0, [], 2]);
    expect(nothing.stdout.trim()).not.toBe("");

    setCode(3);
    const broken = verify();
    expect([broken.status, verdicts(broken.stdout)]).toEqual([1, ["FAIL", "FAIL EX-001"]]);
    // An agent that asks once more before it finishes must not hear that nothing is left to do.
    const count = ran().length;
    const still = verify();
    expect([still.status, verdicts(still.stdout).sort()]).toEqual([1, ["FAIL", "FAIL EX-001"]]);
    // Whoever only sees this has to learn that the example is not theirs to bend.
    for (const { stdout } of [broken, still]) {
      expect(stdout).toContain(
        "The owner has not confirmed it, so the example may be what is wrong.",
      );
    }
    expect(still.stdout).toContain(`Line 1 should be "${code(2)}" but is "${code(3)}"`);
    expect(ran()).toHaveLength(count);

    // Only milestones need a plan file.
    rmSync(path.join(project.dir, ".planlens/blueprint.json"));
    setCode(4);
    const planless = verify();
    expect([planless.status, verdicts(planless.stdout)]).toEqual([1, ["FAIL EX-001"]]);
    expect(verify("core")).toMatchObject({
      status: 1,
      stderr: expect.stringContaining("planlens init"),
    });
  });

  it("does not claim to know the code where there is no git", () => {
    rmSync(path.join(project.dir, ".git"), { recursive: true });
    const { stdout } = add({ title: "Prints one", run: PRINT, expect: prints(1) });
    expect(verdicts(stdout)).toEqual(["PASS EX-001"]);
    confirm("EX-001");
    setCode(2);
    const nothing = verify();
    expect([nothing.status, nothing.stdout]).toEqual([0, expect.stringContaining("Without git")]);
    // Named, it runs. From then on it is known to fail, whatever happened to the code since.
    expect(verdicts(verify("EX-001").stdout)).toEqual(["FAIL EX-001"]);
    setCode(1);
    const last = verify();
    expect([last.status, last.stdout]).toEqual([1, expect.stringContaining("when they last ran")]);
  });

  it("names what only runs when somebody asks for it, and why a program ended", () => {
    project.write(".gitignore", ".planlens/\n.registry.json\nvisits.db\n");
    project.write("report.cjs", "console.log(100);\n");
    add([
      { title: "Reports", run: "node report.cjs", expect: { equals: "100" } },
      { title: "Counts", run: "echo x >> visits.db; cat src/core.ts", expect: prints(1) },
    ]);
    for (const name of ["EX-001", "EX-002"]) confirm(name);
    setCode(2);
    const first = verify();
    expect([first.status, verdicts(first.stdout)]).toEqual([0, ["PASS EX-001"]]);
    expect(first.stdout).toMatch(/verify EX-002 /);

    project.write("report.cjs", "console.log(100;\n");
    const crashed = verify();
    expect([crashed.status, verdicts(crashed.stdout)]).toEqual([1, ["FAIL EX-001"]]);
    expect(crashed.stdout).toContain("The program ended with an error: SyntaxError: ");
    // The place in the file is only in the output.
    expect(crashed.stdout).toMatch(/\| .*report\.cjs:1/);
  });

  it("does not blame the code for what the computer or the example got in its way", async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      const flaky = `echo x >> ${RAN}; test $(grep -c x ${RAN}) -ne 3 && echo right`;
      const service = { serve: "true", expect: { status: 200 } };
      const { stdout } = add([
        { ...service, title: "Taken", port, request: { path: "/" } },
        { ...service, title: "Unset", request: { path: "/$NOBODY_SETS_THIS" } },
        { title: "Flaky", run: flaky, expect: { equals: "right" } },
      ]);
      expect(verdicts(stdout)).toEqual(["SKIP EX-001", "SKIP EX-002", "PASS EX-003"]);
      // Nothing failed. Only the second one can be put right here.
      expect(stdout).not.toMatch(/does not pass/i);
      expect(stdout.match(/example set EX-\d+/g)).toEqual(["example set EX-002"]);
      const again = verify("EX-001", "EX-003");
      expect(again.status).toBe(0);
      expect(verdicts(again.stdout)).toEqual(["SKIP EX-001", "UNSTABLE EX-003"]);
      expect(again.stdout).toContain(String(port));
      // Whoever asks may have set it in the meantime, so an attempt does not count as a result.
      confirm("EX-002");
      const unset = verify();
      expect([unset.status, verdicts(unset.stdout)]).toEqual([0, ["SKIP EX-002"]]);
    } finally {
      server.close();
    }
  });

  it("does not fail for what another branch brought, unless that is what was asked for", () => {
    const feature = `${project.dir}-feature`;
    try {
      project.git("worktree", "add", "-q", "-b", "feature", feature);
      const input = { title: "Prints two", run: PRINT, expect: prints(2) };
      const added = project.cli(["example", "add"], { cwd: feature, input });
      expect(added.status, added.stderr).toBe(0);
      confirm("EX-001", feature);

      const due = verify();
      expect([due.status, verdicts(due.stdout)]).toEqual([0, ["SKIP EX-001"]]);
      expect(due.stdout).toContain("feature");
      const named = verify("EX-001");
      expect([named.status, verdicts(named.stdout)]).toEqual([1, ["FAIL EX-001"]]);
      expect(cli(["example", "list"]).stdout).not.toContain("EX-001");
      expect(cli(["example", "list", "--all"]).stdout).toContain("EX-001");
    } finally {
      rmSync(feature, { recursive: true, force: true });
    }
  });
});
