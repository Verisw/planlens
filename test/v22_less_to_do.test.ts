import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import { listFileNotes } from "../src/engine/fileNotes.js";
import { readJournal } from "../src/engine/journal.js";
import { buildResumeBrief } from "../src/engine/resume.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "./support/compiledServer.js";
import { examplesOf } from "./support/examples.js";
import { createProject, type TestProject } from "./support/project.js";

/** Passes unless the code says "bug". Kept where git does not look, so it is nobody's change. */
const CHECK = "node .planlens/check.cjs";
const SCRIPT = `
const code = require("node:fs").readFileSync("src/core.ts", "utf8");
process.exit(code.includes("bug") ? 1 : 0);
`;
const CORE = { id: "core", title: "存储", summary: "", expectedFiles: ["src/**"] };
const POSTER = { id: "poster", title: "海报", summary: "", expectedFiles: ["poster/**"] };

let project: TestProject;
let server: Awaited<ReturnType<typeof startServer>> | undefined;
beforeEach(() => vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null"));
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  project.remove();
});

const open = (nodes: object[]) => {
  project = createProject(nodes);
  project.write(".planlens/check.cjs", SCRIPT);
};
const write = (text: string) => project.write("src/core.ts", `export const v = "${text}";\n`);
const verify = (id = "core") => project.cli(["verify", id]).status;
const look = () => loadWorkspaceSnapshot(project.dir);
const stateOf = async (id = "core") => {
  const { nodes, attention } = await look();
  const { humanState, openBecause } = nodes.find((node) => node.id === id)!;
  return { humanState, openBecause, now: attention.now.map(({ kind }) => kind) };
};
const headline = () => project.cli(["status"]).stdout.split("\n")[0];

describe("a milestone whose checks tell whether it is right", () => {
  it("is done once they pass, without anybody having to look", async () => {
    open([{ ...CORE, verifyCmd: CHECK }]);
    write("first");
    expect(await stateOf()).toEqual({
      humanState: "in_progress",
      openBecause: { unchecked: true },
      now: [],
    });
    expect(verify()).toBe(0);
    expect(await stateOf()).toEqual({ humanState: "checked", openBecause: undefined, now: [] });
    expect(headline()).toBe("一切正常");
    const { progress, openNodes } = await buildResumeBrief(project.dir, { locale: "zh" });
    expect([progress, openNodes]).toEqual([{ accepted: 0, done: 1, total: 1 }, []]);
  });

  it("is the turn of an agent again as soon as they fail", async () => {
    open([{ ...CORE, verifyCmd: CHECK }]);
    write("first");
    verify();
    write("bug");
    expect(verify()).not.toBe(0);
    expect(await stateOf()).toEqual({
      humanState: "in_progress",
      openBecause: { failing: [CHECK] },
      now: [],
    });
    expect(headline()).toBe("有 1 个还没做完的没过，轮到 AI 改");
  });

  it("stays done once it was committed, so that breaking it is news for the owner", async () => {
    open([{ ...CORE, verifyCmd: CHECK }]);
    write("first");
    project.git("add", ".");
    project.git("commit", "-m", "first");
    verify();
    // An edit alone takes nothing back.
    write("second");
    expect(await stateOf()).toEqual({ humanState: "checked", openBecause: undefined, now: [] });
    write("bug");
    expect(verify()).not.toBe(0);
    expect(await stateOf()).toEqual({
      humanState: "checked",
      openBecause: undefined,
      now: ["failing"],
    });
    expect(headline()).toBe("1 个做好的东西现在没过，先看它");
    write("fixed");
    verify();
    expect(await stateOf()).toMatchObject({ humanState: "checked", now: [] });
  });

  it("stays done as well when it was committed after its check had passed", async () => {
    open([{ ...CORE, verifyCmd: CHECK }]);
    write("first");
    expect(verify()).toBe(0);
    project.git("add", ".");
    project.git("commit", "-m", "first");
    // Nobody looks at the project before the work goes on.
    write("second");
    project.git("commit", "-am", "second");
    write("bug");
    expect(verify()).not.toBe(0);
    expect(await stateOf()).toMatchObject({ humanState: "checked", now: ["failing"] });
    expect(headline()).toBe("1 个做好的东西现在没过，先看它");
  });

  it("is still in work as long as nothing of it is committed", async () => {
    open([{ ...CORE, verifyCmd: CHECK }]);
    write("first");
    verify();
    project.write("notes.md", "something else\n");
    project.git("add", "notes.md");
    project.git("commit", "-m", "notes");
    write("bug");
    expect(verify()).not.toBe(0);
    expect(await stateOf()).toMatchObject({ humanState: "in_progress", now: [] });
  });

  it("still waits for the owner when they sent it back themselves", async () => {
    open([{ ...CORE, verifyCmd: CHECK }]);
    write("first");
    verify();
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const nodeSignoffs = [{ nodeId: "core", action: "rework", note: "文件名不对" }];
    await fetch(`${server.url}/api/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decisions: [], nodeSignoffs }),
    });
    expect((await stateOf()).humanState).toBe("needs_rework");
    write("second");
    expect(verify()).toBe(0);
    expect(await stateOf()).toMatchObject({ humanState: "ready_for_review", now: ["review"] });
  });
});

describe("a milestone nothing checks", () => {
  it("goes back to an agent, who has to add a check or say how to look", async () => {
    open([CORE]);
    write("first");
    expect(await stateOf()).toEqual({
      humanState: "in_progress",
      openBecause: { noCheck: true },
      now: [],
    });
    const { openNodes } = await buildResumeBrief(project.dir, { locale: "zh" });
    expect(openNodes[0]!.reason).toMatch(/没有检查.*verifyCmd.*look/);
  });

  it("is named to the agent that works on it, until there is something that checks it", () => {
    const notes = () => listFileNotes(project.dir, ["src/core.ts"], { locale: "zh" });
    open([CORE]);
    expect(notes()).toMatchObject([
      { text: expect.stringMatching(/没有检查的里程碑：存储 \(core\)/) },
    ]);
    examplesOf(project.dir).propose("saves", { about: { nodeId: "core", title: "存储" } });
    expect(notes()).toEqual([]);
    for (const facts of [{ verifyCmd: CHECK }, { look: ["看一眼"] }, { existing: true }]) {
      project.remove();
      open([{ ...CORE, ...facts }]);
      expect(notes()).toEqual([]);
    }
  });

  it("asks the owner when only they can tell, with the steps to take", async () => {
    const steps = ["打开首页", "应该看到三种颜色的海报"];
    open([{ ...POSTER, look: steps }]);
    expect((await stateOf("poster")).now).toEqual([]);
    project.write("poster/a.svg", "<svg/>");
    expect(await stateOf("poster")).toMatchObject({
      humanState: "ready_for_review",
      now: ["review"],
    });
    expect((await look()).nodes[0]!.look).toEqual(steps);
    expect(project.cli(["status"]).stdout).toContain("打开首页");
  });

  it("asks only after its check has passed, when it has one as well", async () => {
    open([{ ...CORE, verifyCmd: CHECK, look: ["打开首页，看颜色"] }]);
    write("first");
    expect((await stateOf()).humanState).toBe("in_progress");
    verify();
    expect(await stateOf()).toMatchObject({ humanState: "ready_for_review", now: ["review"] });
  });
});

describe("an example an agent wrote down", () => {
  it("guards the project without waiting for the owner", async () => {
    open([]);
    const { propose, ran, confirm } = examplesOf(project.dir);
    const example = propose("export");
    await ran([example.current], "passed");
    const { attention } = await look();
    expect([attention.now, attention.later.examples]).toEqual([[], [example.exampleId]]);

    // It fails: that is for an agent to look into, and the headline does not hide it.
    write("other");
    await ran([example.current], "failed");
    const broken = await look();
    expect(broken.attention.now).toEqual([]);
    expect(headline()).toBe("有 1 条没确认过的例子没过，轮到 AI 看是哪边错了");
    expect((await buildResumeBrief(project.dir, { locale: "zh" })).broken).toHaveLength(1);

    // What the owner agreed to is a promise.
    confirm(example.label);
    expect((await look()).attention.now).toMatchObject([{ kind: "broken" }]);
  });

  it("only comes to the owner when it would replace what they confirmed", async () => {
    open([]);
    const { propose, ran, confirm, reword } = examplesOf(project.dir);
    const example = propose("export");
    await ran([example.current], "passed");
    confirm(example.label);
    expect((await look()).attention.now).toEqual([]);
    reword(example.label, "print other");
    expect((await look()).attention.now).toEqual([
      { kind: "example", exampleId: example.exampleId },
    ]);
  });
});

describe("a delivery", () => {
  const post = async (route: string, body: object) => {
    const res = await fetch(`${server!.url}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it("is the one time the owner agrees, to all that is done together", async () => {
    open([
      { ...CORE, verifyCmd: CHECK },
      POSTER,
      { ...POSTER, id: "later", title: "以后", expectedFiles: ["later/**"] },
    ]);
    write("first");
    project.write("poster/a.svg", "<svg/>");
    verify();
    const before = await getDeliveryStatus(project.dir, await look(), "zh");
    expect(before.blockers).toEqual([
      "还有 1 个没做完：以后。",
      "没有检查、也没人看过，提交就算做完了：海报。",
    ]);
    expect([before.doneCount, before.totalNodes]).toEqual([1, 3]);

    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const files = before.uncommittedFiles.map((file) => file.path);
    const commit = { message: "feat: first round", files, locale: "zh" };
    const asked = await post("/api/delivery/commit", commit);
    expect([asked.status, asked.body.code]).toEqual([409, "DELIVERY_IN_DOUBT"]);
    const done = await post("/api/delivery/commit", { ...commit, anyway: true });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.sealedIteration).toMatchObject({ nodeIds: ["core", "poster"] });
    expect(done.body.keptBase).toBeUndefined();

    const { nodes, blueprint, attention } = await look();
    expect(nodes.map(({ humanState }) => humanState)).toEqual([
      "human_accepted",
      "human_accepted",
      "waiting",
    ]);
    expect(attention.now).toEqual([]);
    expect(blueprint.baseRef).toBe(project.git("rev-parse", "HEAD").trim());
    const said = readJournal(project.dir).events.filter(({ kind }) => kind === "signoff");
    expect(said).toMatchObject([
      { nodeId: "core", action: "accepted", source: "human" },
      { nodeId: "poster", action: "accepted", source: "human" },
    ]);

    // From now on it is finished work, and breaking it is news for the owner.
    write("bug");
    verify();
    expect((await look()).attention.now).toMatchObject([{ kind: "failing", nodeId: "core" }]);
  });

  it("leaves out what fails and what only the owner can tell", async () => {
    open([
      { ...CORE, verifyCmd: CHECK },
      { ...POSTER, look: ["看海报"] },
    ]);
    write("bug");
    project.write("poster/a.svg", "<svg/>");
    verify();
    const { blockers } = await getDeliveryStatus(project.dir, await look(), "zh");
    expect(blockers).toEqual(["还有 1 个没做完：存储。", "有 1 个要你看一眼：海报。"]);
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const sealed = await post("/api/iterations/archive", { locale: "zh" });
    expect([sealed.status, sealed.body.code]).toEqual([400, "NOTHING_TO_SEAL"]);
  });
});

describe("a task that was handed to an agent", () => {
  it("is over once the checks of its milestone pass, and open again when they fail", async () => {
    open([{ ...CORE, verifyCmd: CHECK }]);
    const sent = "2026-12-20T00:00:00.000Z";
    const request = {
      id: "req-1",
      title: "存储",
      expectedOutcome: "能存",
      dependsOnNodeIds: [],
      runnerId: "terminal",
      runnerLabel: "Terminal",
      targetNodeId: "core",
      status: "dispatched",
      createdAt: sent,
      updatedAt: sent,
    };
    project.write(".planlens/requests.json", [request]);
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const statusNow = async () => {
      const res = await fetch(`${server!.url}/api/state`);
      return ((await res.json()) as { requests: Array<{ status: string }> }).requests[0]!.status;
    };
    write("first");
    expect(await statusNow()).toBe("dispatched");
    verify();
    expect(await statusNow()).toBe("done");
    write("bug");
    verify();
    expect(await statusNow()).toBe("dispatched");
  });
});
