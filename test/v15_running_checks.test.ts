import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
} from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { interruptChecks, withCheckTurn } from "../src/engine/checkTurn.js";
import { computeTreeHash, hashCovered, lookAtCode, readCode } from "../src/engine/codeHash.js";
import { noteCommand } from "../src/engine/knownCommands.js";
import { CHECKS_FOLDER, queueChecks, runQueuedChecks } from "../src/engine/queuedChecks.js";
import { SESSIONS_FOLDER } from "../src/engine/sessionState.js";
import { runShell } from "../src/engine/shellCommand.js";
import { loadEvidenceFromDisk, loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "../src/server/httpServer.js";
import { createProject, type TestProject } from "./support/project.js";

/**
 * Notes when it starts and ends, and fails while the code says "broken". Like a build that finishes
 * what it has begun, it does not end on request. The scripts lie where git does not look, so they
 * are no change to the code.
 */
const SCRIPT = `
const fs = require("node:fs");
const [name, delay = "0"] = process.argv.slice(2);
const read = (file) => { try { return fs.readFileSync(".planlens/" + file, "utf8"); } catch { return ""; } };
const log = (mark) => fs.appendFileSync(".planlens/ran.log", name + " " + mark + "\\n");
process.on("SIGTERM", () => {});
fs.writeFileSync(".planlens/pid", String(process.pid));
log("starts");
setTimeout(() => {
  if (read("writes")) fs.writeFileSync("src/built.ts", "// " + Date.now());
  const failures = Number(read("failures") || 0);
  if (failures > 0) fs.writeFileSync(".planlens/failures", String(failures - 1));
  const isBroken = fs.readFileSync("src/core.ts", "utf8").includes("broken");
  log("ends");
  process.exit(failures > 0 || isBroken ? 1 : 0);
}, Number(delay));
`;
const check = (name: string, delayMs = 0) => `node .planlens/check.cjs ${name} ${delayMs}`;

let project: TestProject;

beforeEach(() => {
  project = createProject();
  project.write(".planlens/check.cjs", SCRIPT);
  project.write("src/core.ts", "export const v = 2;\n");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await until(() => checkFiles().every((name) => name.startsWith("queue")));
  project.remove();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Waited 15 seconds in vain");
    await pause(25);
  }
}

/** Gives the milestones "core" (src/) and "export" (pkg/) these checks. */
function setChecks(core: string, exported = check("export")): void {
  const base = { title: "Milestone", summary: "" };
  project.write(".planlens/blueprint.json", {
    ...project.json(".planlens/blueprint.json"),
    nodes: [
      { ...base, id: "core", expectedFiles: ["src/**"], verifyCmd: core },
      { ...base, id: "export", expectedFiles: ["pkg/**"], verifyCmd: exported },
    ],
  });
  noteCommand(project.dir, core, 1);
}

const checkFiles = () => {
  const folder = path.join(project.dir, CHECKS_FOLDER);
  return existsSync(folder) ? readdirSync(folder).filter((name) => name !== ".gitignore") : [];
};
const log = () => {
  const file = path.join(project.dir, ".planlens/ran.log");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
};
const starts = () => log().filter((line) => line.endsWith("starts")).length;
const results = () => loadEvidenceFromDisk(project.dir).runs;
const verify = (nodeId: string) => project.cli(["verify", nodeId, "--lang", "en"]);

/** The command line in a process of its own, while the test goes on. */
function start(...args: string[]) {
  const child = spawn(process.execPath, [path.join(inject("compiledDir"), "cli.js"), ...args], {
    cwd: project.dir,
    env: {
      ...process.env,
      PLANLENS_DISPATCH: "",
      PLANLENS_REGISTRY_PATH: path.join(project.dir, ".registry.json"),
    },
    stdio: "ignore",
  });
  return { child, ended: new Promise<void>((resolve) => child.once("exit", () => resolve())) };
}
const startBackground = () => {
  queueChecks(project.dir, ["core"]);
  return start("hook", "checks", "--project", project.dir);
};
/** What the terminal of an agent reports when it edited the file, and when it stopped. */
const report = (action: "post-tool" | "stop") => {
  const file_path = path.join(project.dir, "src/core.ts");
  const edit = { tool_name: "Edit", tool_input: { file_path }, tool_response: {} };
  const event = action === "stop" ? { hook_event_name: "Stop" } : edit;
  const { status, stderr } = project.cli(["hook", action, "--target", "claude"], {
    input: { cwd: project.dir, session_id: "s", hook_event_name: "PostToolUse", ...event },
  });
  expect(status, stderr).toBe(0);
};
const isAlive = () => {
  try {
    process.kill(Number(project.json(".planlens/pid")), 0);
    return true;
  } catch {
    return false;
  }
};

describe("one run at a time", () => {
  it("lets the background finish its build before someone else's check starts", async () => {
    // It only ends after it was asked to, however long the other one takes to arrive.
    project.write(
      ".planlens/build.cjs",
      `const log = (mark) => require("node:fs").appendFileSync(".planlens/ran.log", "build " + mark + "\\n");
       process.on("SIGTERM", () => setTimeout(() => { log("ends"); process.exit(0); }, 500));
       setTimeout(() => process.exit(1), 50_000);
       log("starts");`,
    );
    setChecks("node .planlens/build.cjs");
    const { ended } = startBackground();
    await until(() => starts() === 1);
    const { status, stderr } = verify("export");
    expect(status, stderr).toBe(0);
    expect(log()).toEqual(["build starts", "build ends", "export starts", "export ends"]);
    expect(results()).toMatchObject([{ nodeId: "export", exitCode: 0 }]);
    await ended;
  });

  it("asks only the background to make way, and everyone else waits", async () => {
    const { dir } = project;
    const events: string[] = [];
    const signals: AbortSignal[] = [];
    const run = (name: string, kind: "background" | "foreground", ms: number) => {
      const work = async (stop: AbortSignal) => {
        signals.push(stop);
        events.push(`${name} starts`);
        // Without the signal it is a step that cannot be cut short.
        const step = `node -e "setTimeout(() => {}, ${ms})"`;
        await runShell(step, { cwd: dir, timeoutMs: 10_000 });
        events.push(`${name} ends${stop.aborted ? ", asked to stop" : ""}`);
        return name;
      };
      return withCheckTurn(dir, kind, work, { locale: "en" });
    };

    // What was asked before it began is not meant for it.
    interruptChecks(dir);
    const background = run("background", "background", 2_000);
    await pause(700);
    expect(signals[0]!.aborted).toBe(false);
    expect(await run("too much", "background", 0)).toBeUndefined();

    const written = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const waiting = [run("first", "foreground", 700)];
    await background;
    await until(() => events.includes("first starts"));
    expect(written.mock.calls.filter(([text]) => `${text}`.includes("waiting"))).toHaveLength(1);
    waiting.push(run("second", "foreground", 0));
    interruptChecks(dir);
    expect(await run("too much", "background", 0)).toBeUndefined();
    expect(await Promise.all(waiting)).toEqual(["first", "second"]);
    expect(events).toEqual([
      "background starts",
      "background ends, asked to stop",
      "first starts",
      "first ends",
      "second starts",
      "second ends",
    ]);
  });

  it("goes on without a run that was killed", async () => {
    setChecks(check("build", 1_000));
    const { child, ended } = startBackground();
    await until(() => starts() === 1);
    child.kill("SIGKILL");
    await ended;
    const lately = new Date(Date.now() - 61_000);
    for (const name of checkFiles()) {
      utimesSync(path.join(project.dir, CHECKS_FOLDER, name), lately, lately);
    }
    const startedAt = Date.now();
    expect(await withCheckTurn(project.dir, "foreground", async () => "ran")).toBe("ran");
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    await until(() => !isAlive());
  });

  it("does not wait for itself when a check is a planlens command", async () => {
    const cli = path.join(inject("compiledDir"), "cli.js");
    setChecks(check("core"), `node ${cli} verify core`);
    const { ended } = start("verify", "export");
    await until(() => results().length === 2);
    await ended;
    expect(results().map((run) => [run.nodeId, run.exitCode])).toEqual([
      ["core", 0],
      ["export", 0],
    ]);
  });
});

describe.skipIf(process.platform === "win32")("what a check leaves behind", () => {
  it("ends a server the check started, so that the next run meets the new code", async () => {
    const probe = net.createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => probe.once("listening", resolve));
    const { port } = probe.address() as net.AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    project.write(
      ".planlens/server.cjs",
      `const code = require("node:fs").readFileSync("src/core.ts", "utf8");
       require("node:http").createServer((_, res) => res.end(code)).listen(${port}, "127.0.0.1");
       setTimeout(process.exit, 10_000);`,
    );
    project.write(
      ".planlens/ask.cjs",
      `const ask = () => fetch("http://127.0.0.1:${port}/").then((res) => res.text())
         .then(console.log, () => setTimeout(ask, 50));
       ask();`,
    );
    setChecks("node .planlens/server.cjs & node .planlens/ask.cjs");

    const startedAt = Date.now();
    expect(verify("core").status).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();

    project.write("src/core.ts", "export const v = 3;\n");
    expect(verify("core").status).toBe(0);
    expect(results().map((run) => run.outputTail.trim())).toEqual([
      "export const v = 2;",
      "export const v = 3;",
    ]);
  });

  it("ends the check when the person at the terminal stops it", async () => {
    setChecks(check("core", 60_000));
    const { child, ended } = start("verify", "core");
    await until(() => starts() === 1);
    child.kill("SIGINT");
    await ended;
    expect(isAlive()).toBe(false);
    expect(results()).toEqual([]);
  });
});

describe("what the code is right now", () => {
  const read = async (folder = "") => (await readCode(path.join(project.dir, folder)))!;

  it("is the same however far it is on its way into a commit", async () => {
    project.write("src/导出.ts", "export const name = 1;\n");
    const before = await read();
    expect([...before.files.keys()]).toContain("src/导出.ts");
    project.git("add", "-A");
    expect((await read()).id).toBe(before.id);
    project.git("commit", "-qm", "work");
    expect(await read()).toEqual(before);
    project.write("src/core.ts", "export const v = 3;\n");
    expect((await read()).id).not.toBe(before.id);
  });

  it("tells local data apart from code, and one part of the code from another", async () => {
    project.write(".gitignore", ".planlens/\n.registry.json\n.env\n");
    project.write(".env", "MODE=a\n");
    const before = await read();
    project.write(".env", "MODE=b\n");
    const local = await read();
    expect(local.id).toBe(before.id);
    expect(local.ignored).not.toEqual(before.ignored);

    project.write("src/core.ts", "export const v = 3;\n");
    const after = await read();
    expect(after.ignored).toEqual(local.ignored);
    expect(hashCovered(after, ["pkg", "*.md"])).toBe(hashCovered(before, ["pkg", "*.md"]));
    expect(hashCovered(after, ["src/**"])).not.toBe(hashCovered(before, ["src/**"]));
    expect(hashCovered(after, [])).not.toBe(hashCovered(before, []));
  });

  it("notices what the time of a file does not tell", async () => {
    const at = (name: string) => path.join(project.dir, name);
    const author = ["-c", "user.name=t", "-c", "user.email=t@t"];
    const nested = (...args: string[]) => project.git("-C", "pkg/other", ...author, ...args);
    project.git("init", "-q", "pkg/other");
    nested("commit", "-qm", "one", "--allow-empty");
    project.write('pkg/say "hi".txt', "hi");
    symlinkSync("deep", at("pkg/link"));
    /** What git makes of the folder when it starts from its own index. */
    const asGitSeesIt = () => {
      copyFileSync(at(".git/index"), at(".planlens/index"));
      // Or git would take what was written in this second for what it knows already.
      utimesSync(at(".planlens/index"), 1, 1);
      const env = { ...process.env, GIT_INDEX_FILE: at(".planlens/index") };
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: project.dir, encoding: "utf8", env }).trim();
      git("add", "-A");
      return git("write-tree");
    };
    const changes: Array<[what: string, change: () => void]> = [
      ["a file that can be run now", () => chmodSync(at("src/core.ts"), 0o755)],
      [
        "a new commit in a nested repository",
        () => nested("commit", "-qm", "two", "--allow-empty"),
      ],
      [
        "a link that leads elsewhere",
        () => {
          unlinkSync(at("pkg/link"));
          symlinkSync("other", at("pkg/link"));
        },
      ],
      ["a file with quotes in its name", () => project.write('pkg/say "hi".txt', "ho")],
      ["a file that is ignored now", () => project.write(".gitignore", ".planlens/\npkg/say*\n")],
      ["a file git was told to forget", () => project.git("rm", "-q", "--cached", "src/core.ts")],
      ["and that changes after that", () => project.write("src/core.ts", "export const v = 4;\n")],
    ];
    expect((await read()).id).toBe(asGitSeesIt());
    for (const [what, change] of changes) {
      change();
      expect((await read()).id, what).toBe(asGitSeesIt());
    }
  });

  it("does not read again what did not change, whether it is committed or not", async () => {
    for (const name of ["src/core.ts", "pkg/deep/util.ts"]) {
      utimesSync(path.join(project.dir, name), 1_000, 1_000);
    }
    // Git hands every file it reads to this command.
    project.write(".gitattributes", "*.ts filter=count\n");
    project.git("config", "filter.count.clean", "echo %f >> .planlens/read; cat");
    const readsDuring = async (work: () => void) => {
      work();
      project.write(".planlens/read", "");
      await read();
      const names = readFileSync(path.join(project.dir, ".planlens/read"), "utf8").split("\n");
      return [...new Set(names)].filter(Boolean);
    };
    await read();
    expect(await readsDuring(() => {})).toEqual([]);
    expect(await readsDuring(() => project.write("notes.md", "new"))).toEqual([]);
    const change = () => project.write("pkg/deep/util.ts", "// new");
    expect(await readsDuring(change)).toEqual(["pkg/deep/util.ts"]);
  });

  it("covers a project in a sub-folder, and does not give up on a nested repository", async () => {
    const inside = await read("pkg");
    expect([...inside.files.keys()]).toEqual(["deep/util.ts"]);
    expect(inside.id).toBe((await read()).id);
    project.write("src/core.ts", "export const v = 3;\n");
    const outsideChanged = await read("pkg");
    expect(outsideChanged.id).not.toBe(inside.id);
    expect(hashCovered(outsideChanged, [])).toBe(hashCovered(inside, []));

    const commit = (text: string) => {
      project.write("pkg/other/file.txt", text);
      project.git("-C", "pkg/other", "add", ".");
      const author = ["-c", "user.name=t", "-c", "user.email=t@t"];
      project.git("-C", "pkg/other", ...author, "commit", "-qm", text);
    };
    project.git("init", "-q", "pkg/other");
    commit("one");
    const nested = await read("pkg");
    expect([...nested.files.keys()]).toContain("other");
    expect(await computeTreeHash(project.dir)).toBeUndefined();
    commit("two");
    expect((await read()).id).not.toBe(nested.id);
  });

  it("covers the rest when git cannot read a part, and names that part", async () => {
    project.git("init", "-q", "pkg/playground");
    project.write("pkg/playground/a.ts", "1");
    project.write("data/PG_VERSION", "16");
    mkdirSync(path.join(project.dir, "secret"));
    const locked = ["data/PG_VERSION", "secret"].map((name) => path.join(project.dir, name));
    for (const name of locked) chmodSync(name, 0);
    try {
      const before = await read();
      expect([...before.unreadable].sort()).toEqual([
        "data/PG_VERSION",
        "pkg/playground",
        "secret",
      ]);
      expect((await read("pkg")).unreadable).toContain("playground");
      project.write("src/core.ts", "export const v = 3;\n");
      expect((await read()).id).not.toBe(before.id);
      // A result must not be taken over for code nobody could compare.
      expect(await computeTreeHash(project.dir)).toBeUndefined();
    } finally {
      for (const name of locked) chmodSync(name, 0o755);
    }
  });

  it("says why when git cannot read it at all", async () => {
    project.write(".git/index", "no index");
    expect(await lookAtCode(project.dir)).toEqual({ problem: expect.stringMatching(/index/) });
    rmSync(path.join(project.dir, ".git"), { recursive: true });
    expect(await lookAtCode(project.dir)).toEqual({});
  });
});

describe("a check nobody watches", () => {
  const runInBackground = async () => {
    queueChecks(project.dir, ["core"]);
    await runQueuedChecks({ root: project.dir, locale: "en" });
  };

  it("counts as failed only when it fails twice in a row", async () => {
    setChecks(check("core"));
    project.write(".planlens/failures", "1");
    await runInBackground();
    expect(results()).toMatchObject([{ nodeId: "core", exitCode: 0, unstable: true }]);

    project.write("src/core.ts", "export const v = 3;\n");
    project.write(".planlens/failures", "2");
    await runInBackground();
    expect(starts()).toBe(4);
    expect(results().map((run) => [run.exitCode, run.unstable])).toEqual([
      [0, true],
      [1, undefined],
    ]);
  });

  it("does not vouch for what was edited while it ran", async () => {
    const edit = "echo '// late' >> src/late.ts && touch .planlens/edited";
    project.write("src/late.ts", "export const l = 1;\n");
    project.git("add", "src/late.ts");
    project.git("commit", "-qm", "late", "--no-verify");
    setChecks(`${check("core")} && (test -f .planlens/edited || (${edit}))`);
    // Git lists it only once it is edited, so there is nothing else to compare it with.
    const plan = ".planlens/blueprint.json";
    const baseRef = project.git("rev-parse", "HEAD").trim();
    project.write(plan, { ...project.json(plan), baseRef });
    const state = async () => (await loadWorkspaceSnapshot(project.dir)).nodes[0]!.checks.level;
    expect(verify("core").status).toBe(0);
    expect(await state()).toBe("changed");
    await runInBackground();
    expect([starts(), await state()]).toEqual([2, "self"]);
  });

  it("runs again when a broken file is restored, though git lists no change any more", async () => {
    setChecks(check("core"));
    const delivered = "export const v = 1;\n";
    project.write("src/core.ts", delivered);
    expect(project.git("status", "--porcelain")).toBe("");
    expect(verify("core").status).toBe(0);
    for (const code of ["broken\n", delivered]) {
      project.write("src/core.ts", code);
      report("post-tool");
      report("stop");
      await until(() => checkFiles().length === 0);
    }
    expect(results().map((run) => run.exitCode)).toEqual([0, 1, 0]);
  });

  it("does not start in the middle of an agent's turn", async () => {
    setChecks(check("core"));
    project.write(".planlens/writes", "1");
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    expect(verify("core").status).toBe(0);
    const halfAnHourPasses = () => {
      const sessions = path.join(project.dir, SESSIONS_FOLDER);
      const session = readdirSync(sessions).find((name) => name.startsWith("claude-"))!;
      const before = new Date(Date.now() - 31 * 60_000);
      utimesSync(path.join(sessions, session, "worked"), before, before);
    };
    const server = await startServer({
      cwd: project.dir,
      port: 0,
      autoVerifyQuietMs: 100,
      isBusy: () => false,
    });
    try {
      report("post-tool");
      halfAnHourPasses();
      report("post-tool");
      project.write("src/core.ts", "export const v = 3;\n");
      await fetch(`${server.url}/api/state`);
      await pause(1_000);
      expect(starts()).toBe(1);

      // An agent that was closed in the middle of its turn never says that it stopped.
      halfAnHourPasses();
      await until(() => starts() === 3);
      // This check changes the code itself, so every run would call for the next one.
      await pause(1_000);
      expect(starts()).toBe(3);
    } finally {
      await server.close();
    }
  });

  it("waits until the computer has less to do", async () => {
    setChecks(check("core"));
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    expect(verify("core").status).toBe(0);
    let isBusy = true;
    const options = { cwd: project.dir, port: 0, autoVerifyQuietMs: 100, isBusy: () => isBusy };
    const server = await startServer(options);
    try {
      project.write("src/core.ts", "export const v = 3;\n");
      await fetch(`${server.url}/api/state`);
      await pause(1_000);
      expect(starts()).toBe(1);
      isBusy = false;
      await until(() => starts() === 2);
    } finally {
      await server.close();
    }
  });
});
