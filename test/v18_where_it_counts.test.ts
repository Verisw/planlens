import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findInHistory } from "../src/engine/commitHistory.js";
import { readExampleInput } from "../src/engine/exampleCheck.js";
import { runExamples } from "../src/engine/exampleRunner.js";
import { confirmExamples, loadExamples, proposeExamples } from "../src/engine/exampleStore.js";
import { loadExampleViews } from "../src/engine/exampleViews.js";
import { appendEvidenceRecord } from "../src/engine/hooks.js";
import { queueChangedFiles, runQueuedChecks } from "../src/engine/queuedChecks.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;
let dir: string;
/** Another worktree of the same project. */
let other: string;

const FILE = "src/export.txt";
/** What was there before the work. Every line can change without touching the work. */
const LINES = ["one", "two", "three", "four", "five", "six", "seven"];
const git = (cwd: string, ...args: string[]) => project.git("-C", cwd, ...args);
const put = (cwd: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  writeFileSync(path.join(cwd, file), text);
};
/** `total` is the work; without it the file is as it was before. */
const write = (total: string | undefined, { cwd = dir, first = "one" } = {}) =>
  put(cwd, FILE, [first, ...LINES.slice(1), ...(total ? [`total ${total}`] : []), ""].join("\n"));
/** What agents do: everything git knows, and new files only when they think of them. */
const commit = (cwd = dir, message = "work") => git(cwd, "commit", "-qam", message, "--no-verify");

/** An agent stores an example for its work, and the owner agrees. */
const store = async (cwd: string, run: string, contains: string[], paths: string[] = []) => {
  const input = readExampleInput(cwd, { title: "Total", run, expect: { contains }, paths });
  const [{ example }] = proposeExamples(cwd, [{ ...input, source: "agent" }]) as [
    ReturnType<typeof proposeExamples>[0],
  ];
  await runExamples(cwd, [{ example, version: example.current }], { isAsked: true });
  confirmExamples(cwd, [{ id: "EX-001", base: loadExamples(cwd).examples[0]!.base }]);
};
const build = async (cwd = dir) => {
  write("25.00", { cwd });
  await store(cwd, `cat ${FILE}`, ["total 25.00"]);
};
/** What the page says after an agent stopped and everything ran that runs by itself. */
const lookAfterStop = async (cwd = dir) => {
  queueChangedFiles(cwd, []);
  await runQueuedChecks({ root: cwd, locale: "en" });
  const [view] = (await loadExampleViews(cwd, { locale: "en" })).views;
  return view!.isBroken ? "red" : view!.counts ? view!.state : `elsewhere: ${view!.madeIn}`;
};

beforeEach(() => {
  project = createProject();
  dir = project.dir;
  other = `${dir}-other`;
  write(undefined);
  put(dir, "lib/rate.txt", "rate 10\n");
  git(dir, "add", "-A");
  commit(dir, "before");
});
afterEach(() => {
  rmSync(other, { recursive: true, force: true });
  project.remove();
});

describe("finished work in one folder", () => {
  it("is no loss where it went to another branch, whatever else changes the same file", async () => {
    put(dir, "draft.txt", "nobody adds this\n");
    await build();
    git(dir, "checkout", "-qb", "feat");
    // As when a hook formats what was added: the commit is not what passed, not even its own line.
    git(dir, "add", FILE);
    write("25.00 ", { first: "one " });
    commit();
    git(dir, "checkout", "-q", "main");
    expect(await lookAfterStop()).toBe("elsewhere: feat");

    git(dir, "worktree", "add", "-q", "-b", "theirs", other);
    write(undefined, { cwd: other, first: "theirs" });
    commit(other);
    git(dir, "merge", "-q", "--ff-only", "theirs");
    expect(await lookAfterStop()).toBe("elsewhere: feat");
    write(undefined, { first: "mine" });
    expect(await lookAfterStop()).toBe("elsewhere: feat");

    git(dir, "checkout", "-q", FILE);
    git(dir, "merge", "-q", "--squash", "-X", "ours", "feat");
    commit(dir, "squashed");
    expect(await lookAfterStop()).toBe("passed");
    write("0.00");
    expect(await lookAfterStop()).toBe("red");
  });

  it("is followed although it changes more files than anybody keeps a list of", async () => {
    for (let i = 0; i <= 300; i += 1) put(dir, `many/${i}.txt`, "\n");
    await build();
    git(dir, "checkout", "-qb", "feat");
    git(dir, "add", "-A");
    commit();
    git(dir, "checkout", "-q", "main");
    expect(await lookAfterStop()).toBe("elsewhere: feat");
    git(dir, "merge", "-q", "feat");
    write("0.00");
    expect(await lookAfterStop()).toBe("red");
  });

  it("is no loss where its commit was moved to a branch of its own", async () => {
    await build();
    commit();
    expect(await lookAfterStop()).toBe("passed");
    git(dir, "branch", "feat");
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    write(undefined, { first: "next task" });
    expect(await lookAfterStop()).toBe("elsewhere: feat");
  });

  it("turns red when its commit is thrown away, but not when its branch is", async () => {
    // Another branch has the commit it was made on, but not the work.
    put(dir, "lib/rate.txt", "rate 11\n");
    commit(dir, "unrelated");
    git(dir, "branch", "copy");
    await build();
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    expect(await lookAfterStop()).toBe("red");
    write("25.00");
    commit();
    expect(await lookAfterStop()).toBe("passed");
    // What is stashed on top of it does not bring it back.
    write("25.00", { first: "goes on" });
    git(dir, "stash");
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    expect(await lookAfterStop()).toBe("red");
    git(dir, "stash", "drop", "-q");

    git(dir, "checkout", "-qb", "feat");
    write("25.00");
    commit();
    expect(await lookAfterStop()).toBe("passed");
    git(dir, "checkout", "-q", "main");
    expect(await lookAfterStop()).toBe("elsewhere: feat");
    // One of the same name that never had it.
    git(dir, "branch", "-qD", "feat");
    git(dir, "checkout", "-qb", "feat");
    expect(await lookAfterStop()).toMatch(/^elsewhere/);
  });

  it("goes along to a branch that began earlier, as long as nobody commits it", async () => {
    git(dir, "branch", "old");
    put(dir, "lib/rate.txt", "rate 11\n");
    commit(dir, "unrelated");
    await build();
    git(dir, "checkout", "-qb", "feat", "old");
    write("0.00");
    expect(await lookAfterStop()).toBe("red");
  });

  it("is found by the files it lists, wherever other work went that lay beside it", async () => {
    put(dir, "lib/rate.txt", "rate 11\n");
    put(dir, "lib/tax.txt", "tax\n");
    write("25.00");
    await store(dir, `cat ${FILE}`, ["total 25.00"], [FILE]);
    git(dir, "checkout", "-qb", "rates");
    git(dir, "commit", "-qm", "rates", "--no-verify", "lib/rate.txt");
    git(dir, "checkout", "-q", "main");
    git(dir, "commit", "-qm", "work", "--no-verify", FILE);
    git(dir, "stash", "-u");
    write("0.00");
    expect(await lookAfterStop()).toBe("red");
  });

  it("is not in a commit from before it passed, whatever the clock said then", async () => {
    // Git notes the second of a commit, and what passed may have done so within the same one.
    vi.stubEnv("GIT_COMMITTER_DATE", new Date(Date.now() + 60_000).toISOString());
    write(undefined, { first: "first" });
    commit(dir, "the same line");
    write(undefined, { first: "second" });
    commit(dir, "the same line again");
    vi.unstubAllEnvs();
    write("25.00", { first: "third" });
    await store(dir, `cat ${FILE}`, ["total 25.00"]);
    git(dir, "checkout", "-qb", "feat");
    vi.stubEnv("GIT_COMMITTER_DATE", new Date(Date.now() + 60_000).toISOString());
    commit();
    vi.unstubAllEnvs();
    git(dir, "checkout", "-q", "main");
    expect(await lookAfterStop()).toBe("elsewhere: feat");
  });

  it("stays while commits leave it alone that change the same file", async () => {
    write(undefined, { first: "mine" });
    commit(dir, "the first line");
    write("25.00", { first: "mine" });
    await store(dir, `cat ${FILE}`, ["total 25.00"]);
    git(dir, "commit", "-q", "--amend", "-m", "better words", "--no-verify");
    expect(await lookAfterStop()).toBe("passed");
    git(dir, "worktree", "add", "-q", "-b", "theirs", other);
    expect(await lookAfterStop(other)).toMatch(/^elsewhere/);
    // Somebody commits another line of it only.
    write(undefined, { first: "staged" });
    git(dir, "add", FILE);
    write("25.00", { first: "staged" });
    git(dir, "commit", "-qm", "the first line again", "--no-verify");

    git(dir, "checkout", "-qb", "feat");
    commit();
    git(dir, "checkout", "-q", "main");
    expect(await lookAfterStop()).toBe("elsewhere: feat");
  });

  it("turns red when it is thrown away without a commit", async () => {
    await build();
    git(dir, "worktree", "add", "-q", "-b", "theirs", other);
    // It does not pass on the code without it, which is no failure as long as it is only put away.
    git(dir, "stash");
    expect(await lookAfterStop()).toBe("elsewhere: git stash");
    git(dir, "stash", "pop", "-q");
    for (const throwAway of [
      ["checkout", "-q", "."],
      ["reset", "-q", "--hard"],
    ]) {
      write("25.00");
      expect(await lookAfterStop()).toBe("passed");
      git(dir, ...throwAway);
      // All worktrees share the stashes, and this one has nothing to do with it.
      write(undefined, { cwd: other, first: "theirs" });
      git(other, "stash");
      expect(await lookAfterStop(), throwAway.join(" ")).toBe("red");
    }
    // What goes on in the same file is not the work, and nobody else ever had that.
    write(undefined, { first: "goes on" });
    commit();
    expect(await lookAfterStop()).toBe("red");
    git(other, "merge", "-q", "main");
    expect(await lookAfterStop(other)).toMatch(/^elsewhere/);
  });

  it("is no loss while it is stashed, and is back once it is popped", async () => {
    await build();
    git(dir, "stash");
    expect(await lookAfterStop()).toBe("elsewhere: git stash");
    // What is committed meanwhile changes the same file, but does not have the work.
    write(undefined, { first: "quick fix" });
    commit();
    expect(await lookAfterStop()).toBe("elsewhere: git stash");
    git(dir, "checkout", "-qb", "hotfix");
    write(undefined, { first: "hotfix" });
    commit();
    git(dir, "checkout", "-q", "main");
    git(dir, "stash", "pop", "-q");
    write("0.00", { first: "quick fix" });
    expect(await lookAfterStop()).toBe("red");
    git(dir, "worktree", "add", "-q", "-b", "task", other);
    expect(await lookAfterStop(other)).toMatch(/^elsewhere/);
  });

  it("is back once it is applied, although the stash stays", async () => {
    await build();
    write("25.00", { first: "mine" });
    expect(await lookAfterStop()).toBe("passed");
    git(dir, "stash");
    // Another change next to the work, and one in place of a line that is stashed with it.
    put(dir, FILE, ["theirs", ...LINES.slice(1, -1), "8", ""].join("\n"));
    expect(await lookAfterStop()).toBe("elsewhere: git stash");
    commit(dir, "theirs");
    expect(await lookAfterStop()).toBe("elsewhere: git stash");
    git(dir, "reset", "-q", "--hard", "HEAD~1");
    git(dir, "stash", "apply", "-q");
    write("0.00", { first: "mine" });
    expect(await lookAfterStop()).toBe("red");
    git(dir, "checkout", "-q", FILE);
    expect(await lookAfterStop()).toBe("elsewhere: git stash");
  });

  it("turns red after its commit, though a draft that was left out is stashed", async () => {
    put(dir, "draft.txt", "nobody adds this\n");
    await build();
    commit();
    git(dir, "stash", "-u");
    write("0.00");
    expect(await lookAfterStop()).toBe("red");
  });

  it("is no loss where it was moved to another worktree, before and after anybody looks there", async () => {
    await build();
    write("25.00", { first: "mine" });
    expect(await lookAfterStop()).toBe("passed");
    git(dir, "stash");
    git(dir, "worktree", "add", "-q", "-b", "task", other);
    // The file is not the same there.
    put(other, FILE, [...LINES.map((line) => line.replace("four", "4")), ""].join("\n"));
    commit(other);
    git(other, "stash", "pop", "-q");
    expect(await lookAfterStop()).toBe(`elsewhere: ${path.basename(other)}`);
    write(undefined, { first: "next task" });
    expect(await lookAfterStop()).toBe(`elsewhere: ${path.basename(other)}`);
    git(dir, "checkout", "-q", FILE);
    write("25.00", { cwd: other, first: "goes on" });
    expect(await lookAfterStop(other)).toBe("passed");
    expect(await lookAfterStop()).toBe("elsewhere: task");
    rmSync(other, { recursive: true });
    expect(await lookAfterStop()).toBe("red");
  });

  it("turns red when rewriting the branch breaks it, also once that is merged", async () => {
    git(dir, "checkout", "-qb", "feat");
    await build();
    commit();
    write("0.00");
    git(dir, "commit", "-qa", "--amend", "-m", "amended", "--no-verify");
    expect(await lookAfterStop()).toBe("red");
    write("25.00");
    git(dir, "commit", "-qa", "--amend", "-m", "mended", "--no-verify");
    git(dir, "branch", "-m", "feat", "renamed");
    expect(await lookAfterStop()).toBe("passed");
    // By hand it leaves no trace of which commit replaced which.
    git(dir, "reset", "-q", "--soft", "HEAD~1");
    write("0.00");
    commit();
    expect(await lookAfterStop()).toBe("red");
    write("25.00");
    git(dir, "commit", "-qa", "--amend", "-m", "mended", "--no-verify");
    expect(await lookAfterStop()).toBe("passed");

    git(dir, "checkout", "-q", "main");
    write("no total");
    commit();
    git(dir, "checkout", "-q", "renamed");
    expect(() => git(dir, "rebase", "-q", "main")).toThrow();
    write("0.00");
    git(dir, "add", "-A");
    project.git("-c", "core.editor=true", "rebase", "--continue");
    git(dir, "checkout", "-q", "main");
    git(dir, "merge", "-q", "renamed");
    // Nobody looked in between.
    expect(await lookAfterStop()).toBe("red");
  });

  it("belongs to the first commit there is, and to no commit from before it", async () => {
    rmSync(path.join(dir, ".git"), { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "test@planlens.local");
    git(dir, "config", "user.name", "PlanLens Test");
    await build();
    expect(await lookAfterStop()).toBe("passed");
    git(dir, "add", "-A");
    commit();
    write("0.00");
    expect(await lookAfterStop()).toBe("red");
    git(dir, "checkout", "-q", FILE);
    git(dir, "checkout", "-q", "--orphan", "lone");
    git(dir, "rm", "-rfq", ".");
    git(dir, "commit", "-q", "--allow-empty", "-m", "lone", "--no-verify");
    expect(await lookAfterStop()).toBe("elsewhere: main");
  });
});

describe("another worktree", () => {
  it("stays quiet about a fix it does not have, in whatever file that was", async () => {
    // The example names the file where the bug shows. The fix is somewhere else in the repository.
    const app = path.join(dir, "app");
    put(dir, "app/.planlens/blueprint.json", '{"version":"1","title":"App","nodes":[],"edges":[]}');
    put(dir, "app/show.sh", "cat ../lib/rate.txt\n");
    git(dir, "add", "app/show.sh");
    commit();
    git(dir, "worktree", "add", "-q", "-b", "old", other);
    const there = path.join(other, "app");
    git(dir, "checkout", "-qb", "fix");
    put(dir, "lib/rate.txt", "rate 12\n");
    await store(app, "sh show.sh", ["rate 12"], ["show.sh"]);
    commit();
    expect(await lookAfterStop(app)).toBe("passed");
    expect(await lookAfterStop(there)).toBe("elsewhere: fix");
    put(other, "lib/rate.txt", "rate 11\n");
    expect(await lookAfterStop(there)).toBe("elsewhere: fix");
    // Somebody copies the fix without a commit, and breaks something else.
    put(other, "lib/rate.txt", "rate 12\n");
    put(other, "app/show.sh", "echo nothing\n");
    expect(await lookAfterStop(there)).toBe("red");

    git(other, "checkout", "-q", ".");
    expect(await lookAfterStop(there)).toBe("elsewhere: fix");
    git(other, "merge", "-q", "fix");
    put(other, "lib/rate.txt", "rate 11\n");
    expect(await lookAfterStop(there)).toBe("red");
  });

  it("guards what it got, also from a commit that left a draft out", async () => {
    put(dir, "draft.txt", "nobody adds this\n");
    await build();
    // A hook formats what is committed, somebody writes on, and nobody looks in between.
    write("25.00", { first: "one " });
    commit();
    put(dir, "draft.txt", "nor this\n");
    put(dir, "lib/rate.txt", "rate 11\n");
    const [example] = loadExamples(dir).examples;
    await runExamples(dir, [{ example: example!, version: example!.current }], { isAsked: true });
    git(dir, "worktree", "add", "-q", "-b", "task", other);
    // Whoever may only look gets the same answer and writes nothing.
    write("25.00", { cwd: other, first: "theirs" });
    commit(other);
    const folder = path.join(dir, ".git/planlens");
    const readShared = () =>
      readdirSync(folder).map((name) => [name, readFileSync(path.join(folder, name), "utf8")]);
    const before = readShared();
    const [view] = (await loadExampleViews(other, { locale: "en", isReadonly: true })).views;
    expect([view!.counts, readShared()]).toEqual([true, before]);

    write("0.00", { cwd: other });
    expect(await lookAfterStop(other)).toBe("red");
  });

  it("guards a commit that leaves a draft out, seen while nothing has changed since", async () => {
    put(dir, "draft.txt", "nobody adds this\n");
    await build();
    commit();
    expect(await lookAfterStop()).toBe("passed");
    git(dir, "worktree", "add", "-q", "-b", "task", other);
    write("0.00", { cwd: other });
    expect(await lookAfterStop(other)).toBe("red");
  });

  it("guards a commit that broke the work before anybody ran it there", async () => {
    await build();
    write("0.00");
    commit();
    expect(await lookAfterStop()).toBe("red");
    git(dir, "worktree", "add", "-q", "-b", "task", other);
    expect(await lookAfterStop(other)).toBe("red");
  });

  it("guards a commit that first passed with a draft lying around", async () => {
    put(dir, "draft.txt", "nobody adds this\n");
    // The draft has to be there before the commit, and git only knows seconds.
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    write("25.00");
    commit();
    await store(dir, `cat ${FILE}`, ["total 25.00"]);
    git(dir, "worktree", "add", "-q", "-b", "task", other);
    write("0.00", { cwd: other });
    expect(await lookAfterStop(other)).toBe("red");
  });

  it("guards what was squashed or picked, though the file differs", async () => {
    git(dir, "worktree", "add", "-q", "-b", "release", other);
    put(dir, "later.txt", "not for the release\n");
    git(dir, "add", "-A");
    commit();
    await build();
    commit();
    expect(await lookAfterStop()).toBe("passed");
    git(other, "cherry-pick", "main");
    put(other, "lib/rate.txt", "rate 11\n");
    commit(other);
    write("0.00", { cwd: other });
    expect(await lookAfterStop(other)).toBe("red");

    git(other, "checkout", "-q", FILE);
    git(other, "checkout", "-qb", "squash", "main~2");
    write(undefined, { cwd: other, first: "theirs" });
    commit(other);
    git(other, "merge", "-q", "--squash", "main");
    commit(other, "squashed");
    write("0.00", { cwd: other, first: "theirs" });
    commit(other, "broken");
    expect(await lookAfterStop(other)).toBe("red");
  });

  it("hears later about what passed where the notes could not be written", async () => {
    const shared = path.join(dir, ".git/planlens");
    await build();
    rmSync(path.join(shared, "passes.json"));
    write("25.00", { first: "in a sandbox" });
    commit();
    chmodSync(shared, 0o555);
    try {
      expect(await lookAfterStop()).toBe("passed");
    } finally {
      chmodSync(shared, 0o755);
    }
    git(dir, "worktree", "add", "-q", "-b", "task", other);
    await loadExampleViews(dir, { locale: "en" });
    write("0.00", { cwd: other });
    expect(await lookAfterStop(other)).toBe("red");
  });
});

/** A milestone the owner accepted, with a check of its own. */
const accept = (verifyCmd: string, expectedFiles: string[]) => {
  const node = { id: "export", title: "Export", summary: "", expectedFiles, verifyCmd };
  const accepted = { nodeId: "export", action: "accepted", updatedAt: new Date().toISOString() };
  const { baseRef } = project.json<{ baseRef: string }>(".planlens/blueprint.json");
  const plan = { version: "1", title: "Demo", baseRef, edges: [] };
  project.write(".planlens/blueprint.json", { ...plan, nodes: [node] });
  const review = { blueprintVersion: "1", overallStatus: "approved", decisions: [] };
  project.write(".planlens/review.json", {
    ...review,
    reviewedAt: accepted.updatedAt,
    nodeSignoffs: [accepted],
  });
};
const level = async () => {
  const [{ checks }] = (await loadWorkspaceSnapshot(dir)).nodes;
  return [checks.level, checks.madeIn];
};

it("asks the same about the check of a milestone", async () => {
  accept("npm t", [FILE]);
  const ran = (exitCode: number) =>
    appendEvidenceRecord({ cwd: dir, cmd: "npm t", exitCode, durationMs: 0, outputTail: "" });

  // Its work is not even in the file it names.
  put(dir, "lib/rate.txt", "rate 12\n");
  await ran(0);
  git(dir, "checkout", "-qb", "feat");
  commit();
  git(dir, "checkout", "-q", "main");
  expect(await level()).toEqual(["elsewhere", "feat"]);
  put(dir, "lib/rate.txt", "rate 11\n");
  expect(await level()).toEqual(["elsewhere", "feat"]);
  git(dir, "checkout", "-q", "lib");
  git(dir, "merge", "-q", "--squash", "feat");
  commit(dir, "squashed");
  put(dir, "lib/rate.txt", "rate 11\n");
  await ran(1);
  expect(await level()).toEqual(["failed", undefined]);
});

it("tries the check of a milestone once more where its work seems to be elsewhere", async () => {
  const check = `grep -q "total 25" ${FILE}`;
  accept(check, ["src/**"]);
  /** What ran after an agent stopped that had only used git. */
  const stop = async () => {
    const ran: string[] = [];
    queueChangedFiles(dir, []);
    const onStart = (_ids: string[], name: string) => void ran.push(name);
    await runQueuedChecks({ root: dir, locale: "en", onStart });
    return ran;
  };
  put(dir, "src/other.txt", "other work\n");
  git(dir, "add", "src/other.txt");
  write("25.00");
  expect(project.cli(["verify", "export"]).status).toBe(0);
  git(dir, "commit", "-qm", "work", "--no-verify", FILE);
  git(dir, "stash");
  expect(await level()).toEqual(["elsewhere", "git stash"]);
  expect(await stop()).toEqual([check]);
  expect(await level()).toEqual(["self", undefined]);

  git(dir, "branch", "feat");
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  // That it fails without the work is no news, and stays so until its files change.
  expect(project.cli(["verify"]).status).toBe(0);
  expect([await stop(), await stop()]).toEqual([[check], []]);
  expect(await level()).toEqual(["elsewhere", "feat"]);
  const { runs } = project.json<{ runs: unknown[] }>(".planlens/evidence.json");
  expect(runs).toHaveLength(2);
  git(dir, "merge", "-q", "feat");
  write("0.00");
  expect(await stop()).toEqual([check]);
  expect(await level()).toEqual(["failed", undefined]);
});

it("runs no merge command of the project and leaves nothing in the repository", async () => {
  const ran = path.join(dir, ".planlens/driver-ran");
  git(dir, "config", "merge.lock.driver", `touch ${ran}`);
  put(dir, ".gitattributes", "* merge=lock\n");
  git(dir, "add", "-A");
  commit();
  git(dir, "checkout", "-qb", "feat");
  write("25.00");
  // This one merges without a conflict, so that there is something new to store.
  put(dir, "more.txt", "more\n");
  git(dir, "add", "-A");
  commit();
  const feat = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "main");
  write("another total");
  commit();
  const objects = git(dir, "count-objects");
  const head = git(dir, "rev-parse", "HEAD").trim();
  expect((await findInHistory(dir, head, [feat])).size).toBe(0);
  expect([existsSync(ran), git(dir, "count-objects")]).toEqual([false, objects]);
});
