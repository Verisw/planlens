import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeUnsettled } from "../src/engine/delivery.js";
import { appendEvidenceRecord } from "../src/engine/hooks.js";
import { buildResumeBrief } from "../src/engine/resume.js";
import {
  listNotStarted,
  noteFiles,
  type ReviewChanges,
  saveReview,
} from "../src/engine/reviewSave.js";
import {
  hashStatement,
  type NodeSignoff,
  type ReviewDecision,
  type ReviewFile,
  validateReview,
} from "../src/engine/schema.js";
import { addSharing, leaveOutNotStarted } from "../src/engine/verifier.js";
import { loadBlueprintFromDisk, loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { gitCallsDuring } from "./support/gitCalls.js";
import { createProject, type TestProject } from "./support/project.js";

const CHECK = "npm test";
const PLAN = ".planlens/blueprint.json";
const REVIEW = ".planlens/review.json";

let project: TestProject;
/** The project folder as seen from the top of the repository. */
let folder = "";
afterEach(() => {
  project.remove();
  folder = "";
});
const root = () => path.join(project.dir, folder);

const milestone = (id: string, files: string[], extra: object = {}) => ({
  id,
  title: `${id} title`,
  summary: "",
  expectedFiles: files.map((file) => `src/${file}.ts`),
  verifyCmd: CHECK,
  ...extra,
});
const write = (file: string, text = file) =>
  project.write(path.join(folder, `src/${file}.ts`), `export const v = "${text}";\n`);
const look = () => loadWorkspaceSnapshot(root());
/** What a hook stores after an agent ran the check, and for which milestones. */
const passes = async (facts: object = {}) => {
  const run = { cwd: root(), cmd: CHECK, exitCode: 0, durationMs: 1, outputTail: "" };
  return (await appendEvidenceRecord({ ...run, ...facts })).map(({ nodeId }) => nodeId);
};
/** Saves what the owner says on the page. */
const review = async (changes: Partial<ReviewChanges>) => {
  const all = { decisions: [], ...changes };
  const plan = loadBlueprintFromDisk(root());
  await noteFiles(root(), plan, all);
  saveReview(root(), plan, all);
};
const sign = (nodeId: string, action: NodeSignoff["action"]) =>
  review({ nodeSignoffs: [{ nodeId, action, updatedAt: "", seenAt: new Date().toISOString() }] });

describe("a file that several milestones list", () => {
  const stand = async () =>
    (await look()).nodes.map(({ humanState, checks }) => `${humanState}/${checks.level}`);

  it("begins none of them, unless it is all that one lists", async () => {
    project = createProject([
      milestone("cart", ["cart", "app"]),
      milestone("pay", ["pay", "app", "receipt"]),
      milestone("ship", ["ship", "app"]),
      milestone("shell", ["app"]),
    ]);
    const { dir } = project;
    const untouched = "waiting/not-started";
    write("cart");
    write("app");
    const untested = "in_progress/not-run";
    expect(await stand()).toEqual([untested, untouched, untouched, untested]);

    // Whoever stores the result of the check they share.
    const plan = loadBlueprintFromDisk(dir);
    const begun = ["cart", "shell"];
    expect(await leaveOutNotStarted(dir, ["cart", "pay", "ship", "shell"])).toEqual(begun);
    expect(await addSharing(dir, plan, CHECK, ["cart"])).toEqual(begun);
    expect(await passes({ allChanged: true })).toEqual(begun);
    expect(await passes()).toEqual(begun);
    const tested = "checked/self";
    expect(await stand()).toEqual([tested, untouched, untouched, tested]);

    // Whoever is told how it stands.
    const { openNodes } = await buildResumeBrief(dir, { locale: "zh" });
    expect(openNodes.map(({ state }) => state)).toEqual(["waiting", "waiting"]);
    const nodeSignoffs = [{ nodeId: "pay", action: "accepted" as const, updatedAt: "" }];
    expect(listNotStarted({ decisions: [], nodeSignoffs }, await look())).toEqual(["pay title"]);
    await sign("cart", "accepted");
    await sign("shell", "accepted");
    expect(describeUnsettled((await look()).nodes, "zh")).toBeUndefined();

    // A file of its own, or a result somebody asked for by name.
    write("pay");
    expect(await passes({ nodeId: "ship" })).toEqual(["ship", "cart", "pay", "shell"]);
    expect((await stand()).slice(1, 3)).toEqual([tested, tested]);
  });

  it("does not take it away from work that the owner has judged", async () => {
    project = createProject([milestone("cart", ["cart", "app"]), milestone("pay", ["pay", "app"])]);
    for (const file of ["cart", "app", "pay"]) write(file);
    await sign("cart", "accepted");
    await sign("pay", "rework");
    project.git("add", "-A");
    project.git("commit", "-qm", "work", "--no-verify");
    const plan = project.json(PLAN);
    project.write(PLAN, { ...plan, baseRef: project.git("rev-parse", "HEAD").trim() });
    // Nothing is listed as changed any more, but the owner has seen it, and it has to be done again.
    expect(await stand()).toEqual(["human_accepted/not-run", "needs_rework/not-run"]);
    write("app", "new");
    const changed = (await look()).nodes.map(({ matchedFiles }) => matchedFiles.length);
    expect(changed).toEqual([1, 1]);
    expect(await passes()).toEqual(["cart", "pay"]);
  });
});

describe("work that the owner sent back", () => {
  const git = (...args: string[]) => project.git(...args);
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-qm", message, "--no-verify");
  };
  const stateOf = async (id: string) => (await look()).nodes.find((node) => node.id === id)!;
  /** How it stands once its check has passed again. */
  const stand = async (id = "pay") => {
    // Results and verdicts only know milliseconds.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await passes();
    return (await stateOf(id)).humanState;
  };
  const saved = () => project.json<ReviewFile & { nodeSignoffs: NodeSignoff[] }>(REVIEW);

  /**
   * The cart is accepted, and shipping is open work. `ad.ts` is part of the base. The plan does not
   * say where the work began, so that changes only show until they are committed.
   */
  const start = async (extra: object = {}) => {
    project = createProject([
      milestone("cart", ["cart", "app"]),
      milestone("pay", ["pay", "app", "ad"], extra),
      milestone("ship", ["ship", "app"]),
    ]);
    write("ad");
    commit("ad");
    const { baseRef: _, ...plan } = project.json(PLAN);
    project.write(path.join(folder, PLAN), plan);
    for (const file of ["cart", "pay", "app", "ship"]) write(file);
    await passes();
    await sign("cart", "accepted");
  };

  it("is not done again by moving the same code around", async () => {
    await start();
    await sign("pay", "rework");
    const moves: Array<[string, () => void]> = [
      ["checked again", () => undefined],
      [
        "put away and taken back",
        () => {
          git("stash", "-qu");
          git("stash", "pop", "-q");
        },
      ],
      ["committed", () => commit("work")],
      [
        "left for another branch and back",
        () => {
          git("checkout", "-qb", "other", "HEAD~1");
          git("checkout", "-q", "main");
        },
      ],
      ["amended", () => git("commit", "-q", "--amend", "-m", "better words", "--no-verify")],
      [
        "changed and changed back",
        () => {
          write("pay", "new");
          write("pay");
        },
      ],
      ["joined by a change of other open work", () => write("ship", "new")],
    ];
    for (const [name, move] of moves) {
      move();
      expect(await stand(), name).toBe("needs_rework");
    }
  });

  it("is done again by any change since, wherever that has gone", async () => {
    await start();
    const changes: Array<[string, () => void]> = [
      ["a file is gone", () => git("rm", "-q", "src/ad.ts")],
      ["its file changed", () => write("pay", "new")],
      ["a file changed that open work lists as well", () => write("app", "new")],
      ["there is a file that nobody lists", () => write("util")],
    ];
    for (const [name, change] of changes) {
      await sign("pay", "rework");
      change();
      // Then git no longer lists it as changed.
      commit(name);
      expect(await stand(), name).toBe("ready_for_review");
    }
  });

  it("goes by what was stored with it once the commit is gone, or too much differs", async () => {
    await start();
    await sign("pay", "rework");
    const file = saved();
    const { code } = file.nodeSignoffs.find(({ nodeId }) => nodeId === "pay")!;
    expect(code).toEqual({
      commit: git("rev-parse", "HEAD").trim(),
      files: Object.fromEntries(
        ["app", "cart", "pay", "ship"].map((name) => [`src/${name}.ts`, expect.any(String)]),
      ),
    });
    // It is handed to git, and the file may be somebody else's.
    code!.commit = "--help";
    expect(validateReview(file).nodeSignoffs!.some((item) => item.code)).toBe(false);
    code!.commit = "1".repeat(40);
    project.write(REVIEW, file);
    commit("work");
    expect(await stand()).toBe("needs_rework");
    write("pay", "new");
    expect(await stand()).toBe("ready_for_review");

    for (let i = 0; i < 301; i++) project.write(`data/${i}.json`, "{}");
    await sign("pay", "rework");
    expect(saved().nodeSignoffs.some((item) => "code" in item)).toBe(false);
    expect(await stand()).toBe("needs_rework");
    write("pay", "newer");
    expect(await stand()).toBe("ready_for_review");
  });

  const QUESTION = { id: "A-1", statement: "Currency?", risk: "high", options: ["EUR", "USD"] };
  const choose = (action: ReviewDecision["action"], selectedOption: string) => {
    const statementHash = hashStatement(QUESTION.statement);
    const asked = { assumptionId: "A-1", nodeId: "pay", statementHash };
    return review({ decisions: [{ ...asked, action, selectedOption }] });
  };

  it("goes the same way for a changed decision, in a folder of a larger repository", async () => {
    folder = "shop";
    // Without a check, only its own files can tell.
    await start({ assumptions: [QUESTION], verifyCmd: undefined });
    await choose("approve", "EUR");
    await sign("pay", "accepted");
    commit("work");
    for (const [action, option] of [
      ["override", "USD"],
      ["approve", "EUR"],
    ] as const) {
      await choose(action, option);
      const [answer] = project.json<ReviewFile>(path.join(folder, REVIEW)).decisions;
      expect(answer!.code!.files, option).toEqual({});
      write("util", option);
      // Another save must not lose what was stored with the answer.
      await sign("cart", "accepted");
      expect((await stateOf("pay")).humanState, option).toBe("needs_rework");
      write("pay", option);
      commit(option);
      const { humanState, isUnproven } = await stateOf("pay");
      expect([humanState, isUnproven], option).toEqual(["ready_for_review", true]);
      await sign("pay", "accepted");
    }
  });

  it("costs a look at all the code only while somebody may have to do it again", async () => {
    // Where the work of a check that passed has gone is asked for as well, so there is none.
    project = createProject([
      milestone("pay", ["pay"], { verifyCmd: undefined, assumptions: [QUESTION] }),
    ]);
    const looks = async () => {
      const calls = await gitCallsDuring(project, look);
      return calls.filter((call) => call.endsWith(" write-tree")).length;
    };
    // Nobody can have followed the answer yet.
    await choose("override", "USD");
    expect(await looks()).toBe(0);
    write("pay");
    expect(await looks()).toBe(1);
    await sign("pay", "accepted");
    expect(await looks()).toBe(0);
    await sign("pay", "rework");
    expect(await looks()).toBe(1);
  });
});
