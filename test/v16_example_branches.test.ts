import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readExampleInput } from "../src/engine/exampleCheck.js";
import { runExamples } from "../src/engine/exampleRunner.js";
import { confirmExamples, loadExamples, proposeExamples } from "../src/engine/exampleStore.js";
import { loadExampleViews } from "../src/engine/exampleViews.js";
import { queueChangedFiles, runQueuedChecks } from "../src/engine/queuedChecks.js";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;
let dir: string;
/** Another worktree of the same project. */
let other: string;

beforeEach(() => {
  project = createProject();
  dir = project.dir;
  other = `${dir}-other`;
});

afterEach(() => {
  rmSync(other, { recursive: true, force: true });
  project.remove();
});

const EXPORT = "src/export.ts";
const writeExport = (total: string, cwd = dir) =>
  writeFileSync(path.join(cwd, EXPORT), `total ${total}\n`);
const git = (cwd: string, ...args: string[]) => project.git("-C", cwd, ...args);
const commit = (cwd = dir) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "work");
};

/** An agent writes the feature and an example for it, and the owner agrees. Nothing is committed. */
const build = async (cwd = dir) => {
  writeExport("25.00", cwd);
  const input = readExampleInput(cwd, {
    title: "Exports the total",
    run: `cat ${EXPORT}`,
    expect: { equals: "total 25.00" },
    paths: [EXPORT],
  });
  const [{ example }] = proposeExamples(cwd, [{ ...input, source: "agent" }]) as [
    ReturnType<typeof proposeExamples>[0],
  ];
  await runExamples(cwd, [{ example, version: example.current }], { isAsked: true });
  confirmExamples(cwd, [{ id: "EX-001", base: loadExamples(cwd).examples[0]!.base }]);
};
/** What happens by itself after an agent stopped. */
const agentStops = async (cwd = dir) => {
  queueChangedFiles(cwd, []);
  await runQueuedChecks({ root: cwd, locale: "en" });
};
const look = async (cwd = dir) => {
  const [view] = (await loadExampleViews(cwd, { locale: "en" })).views;
  const { counts, isBroken, madeIn, state } = view!;
  return { counts, isBroken, madeIn, state };
};
const GUARDS = { counts: true, isBroken: false };
const BROKEN = { counts: true, isBroken: true };

it("guards the branch that has the code, and leaves another one in the same folder alone", async () => {
  project.git("checkout", "-qb", "feat-export");
  await build();
  commit();
  await agentStops();
  expect(await look()).toMatchObject(GUARDS);

  for (const args of [["main"], ["-b", "feat-other"]]) {
    project.git("checkout", "-q", ...args);
    await agentStops();
    expect(await look(), args.join(" ")).toMatchObject({
      counts: false,
      isBroken: false,
      madeIn: "feat-export",
    });
  }
  // That it does not pass there is nothing against it.
  project.git("checkout", "-q", "feat-export");
  expect(await look()).toMatchObject({ ...GUARDS, state: "passed" });
  writeExport("0.00");
  await agentStops();
  expect(await look()).toMatchObject(BROKEN);
});

it("goes along when work that began on main is committed to a branch of its own", async () => {
  await build();
  project.git("checkout", "-qb", "feat-export");
  commit();
  await agentStops();
  expect(await look()).toMatchObject(GUARDS);
  project.git("checkout", "-q", "main");
  await agentStops();
  expect(await look()).toMatchObject({ counts: false, isBroken: false, madeIn: "feat-export" });
});

it("guards a worktree that starts from the commit, though it only passed before that", async () => {
  await build();
  commit();
  git(dir, "worktree", "add", "-q", "-b", "feat-other", other);
  expect(await look(other)).toMatchObject(GUARDS);
  // From here on the commit decides, whatever becomes of the file.
  writeExport("0.00", other);
  commit(other);
  await agentStops(other);
  expect(await look(other)).toMatchObject(BROKEN);
});

it("turns red where a merge breaks it before it ever ran there", async () => {
  git(dir, "worktree", "add", "-q", "-b", "feat-export", other);
  await build(other);
  expect(await look()).toMatchObject({ counts: false, isBroken: false });
  commit(other);
  await agentStops(other);
  project.git("merge", "-q", "feat-export");
  writeExport("0.00");
  commit();
  await agentStops();
  expect(await look()).toMatchObject(BROKEN);
});

it("tells detached commits apart by what they hold, and needs no branch without git", async () => {
  await build();
  commit();
  await agentStops();
  project.git("checkout", "-q", "--detach");
  expect(await look()).toMatchObject(GUARDS);
  project.git("checkout", "-q", "HEAD~1");
  expect(await look()).toMatchObject({ counts: false, isBroken: false });

  rmSync(path.join(dir, ".git"), { recursive: true });
  const bare = path.join(dir, "without");
  project.write("without/src/export.ts", "");
  await build(bare);
  expect(await look(bare)).toMatchObject(GUARDS);
});
