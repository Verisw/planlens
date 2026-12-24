import { chmodSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DeliveryStatus } from "../src/engine/delivery.js";
import { type PlanlensServer, startServer } from "../src/server/httpServer.js";
import { examplesOf } from "./support/examples.js";
import { createProject, type TestProject } from "./support/project.js";

const PLAN = ".planlens/blueprint.json";
/** Passes unless the code says "broken". Kept where git does not look, so it is nobody's change. */
const CHECK = "node .planlens/check.cjs";
const SCRIPT = `
const code = require("node:fs").readFileSync("src/core.ts", "utf8");
process.exit(code.includes("broken") ? 1 : 0);
`;
const milestone = (id: string, title: string, folder: string, extra: object = {}) => ({
  id,
  title,
  summary: "",
  expectedFiles: [`${folder}/**`],
  ...extra,
});

let project: TestProject;
let server: PlanlensServer;
const registry = process.env.PLANLENS_REGISTRY_PATH;

const call = async (route: string, body?: object) => {
  const res = await fetch(`${server.url}${route}`, {
    method: body ? "POST" : "GET",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const answer = (await res.json()) as {
    code?: string;
    error: string;
    detail?: string;
    doubts?: string[];
    files?: Array<{ path: string }>;
    keptBase?: string;
    commitSha?: string;
  };
  return { ...answer, status: res.status };
};
const sign = (verdicts: Record<string, "accepted" | "rework">) =>
  call("/api/review", {
    decisions: [],
    nodeSignoffs: Object.entries(verdicts).map(([nodeId, action]) => ({ nodeId, action })),
  });
const commit = (extra: object = {}) =>
  call("/api/delivery/commit", { message: "feat: work", locale: "zh", ...extra });
const verify = () => project.cli(["verify", "core"]).status;
const head = () => project.git("rev-parse", "HEAD").trim();
const plan = () =>
  project.json<{ baseRef: string; nodes: Array<{ id: string; iterationId?: string }> }>(PLAN);
const delivered = () => plan().nodes.flatMap(({ id, iterationId }) => (iterationId ? [id] : []));

beforeEach(async () => {
  project = createProject([
    milestone("core", "导出", "src", { verifyCmd: CHECK }),
    milestone("print", "海报", "poster", { look: ["打开海报"] }),
    milestone("cart", "购物车", "cart", { look: ["打开购物车"] }),
  ]);
  project.write(".planlens/check.cjs", SCRIPT);
  process.env.PLANLENS_REGISTRY_PATH = path.join(project.dir, ".registry.json");
  server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
});

afterEach(async () => {
  await server.close();
  if (registry === undefined) delete process.env.PLANLENS_REGISTRY_PATH;
  else process.env.PLANLENS_REGISTRY_PATH = registry;
  project.remove();
});

describe("committing a delivery", () => {
  it("asks once more while something fails or was not checked, and does not deliver what fails", async () => {
    project.write("src/core.ts", "export const v = 2;\n");
    project.write("poster/a.ts", "export const p = 1;\n");
    expect(verify()).toBe(0);
    await sign({ core: "accepted", print: "accepted" });
    const { propose, confirm, ran } = examplesOf(project.dir);
    const example = propose("小数点两位", { paths: ["cart/**"] });
    confirm(example.label);

    const start = head();
    project.write("src/core.ts", "export const v = 'broken';\n");
    const unchecked = await commit();
    expect([unchecked.status, unchecked.code]).toEqual([409, "DELIVERY_IN_DOUBT"]);
    expect(unchecked.doubts).toEqual([
      "做好的东西改过以后还没重查：导出。",
      `有 1 条例子还没用现在的代码跑过：${example.label}。`,
    ]);
    expect(verify()).toBe(1);
    await ran([example.current], "failed");
    const { doubts, error } = await commit();
    expect(doubts).toEqual([
      `做好的东西现在没过检查：导出（${CHECK}）。`,
      `确认过的例子没过：${example.label} 小数点两位。改好后运行 \`planlens verify ${example.label}\`。`,
    ]);
    expect(error).toBe(doubts!.join(" "));
    expect(head()).toBe(start);

    const done = await commit({ anyway: true });
    expect([done.status, done.commitSha]).toEqual([200, head()]);
    expect(delivered()).toEqual(["print"]);

    // Nor what failed before the code changed: an example that passes does not tell, and where a
    // milestone has no check of its own, nothing will.
    const { current } = propose("导出一行", { about: { nodeId: "core", title: "导出" } });
    confirm("EX-002");
    project.write("cart/a.ts", "export const c = 1;\n");
    project.cli(["verify", "--node", "cart", "--cmd", "exit 1"]);
    await sign({ cart: "accepted" });
    project.write("src/core.ts", "export const v = 'still broken';\n");
    await ran([current], "passed");
    expect((await commit()).doubts).toContain("做好的东西改过以后还没重查：导出、购物车。");
    expect((await commit({ anyway: true })).status).toBe(200);
    expect(delivered()).toEqual(["print"]);
    // Three commits and as many checks take their time where the computer has other things to do.
  }, 60_000);

  it("goes through at once when others only wait for a look, and leaves those open", async () => {
    project.write("src/core.ts", "export const v = 2;\n");
    project.write("poster/a.ts", "export const p = 1;\n");
    expect(verify()).toBe(0);
    await sign({ core: "accepted" });
    expect((await commit()).status).toBe(200);
    expect(delivered()).toEqual(["core"]);
  });

  const status = async (lang = "zh") => {
    const res = await fetch(`${server.url}/api/delivery/status?lang=${lang}`);
    return (await res.json()) as DeliveryStatus;
  };
  const shown = async () => (await status()).uncommittedFiles.map((file) => file.path).sort();

  it("takes the files the owner saw, and asks again when there are others by now", async () => {
    // Whatever git makes of it: new, with odd names, moved, gone, and staged by an agent or not.
    project.write("src/old name.ts", "export const old = 1;\n");
    project.write("src/gone.ts", "export const gone = 1;\n");
    project.git("add", ".");
    project.git("commit", "-qm", "more files");
    project.git("mv", "src/old name.ts", "src/新 名字.ts");
    project.git("rm", "-q", "src/gone.ts");
    project.write("src/core.ts", "export const v = 2;\n");
    project.write('cart/a "b".ts', "export const c = 1;\n");
    // Its own records are not shown, so they do not go along either.
    project.write(".planlens/note.md", "mine");
    project.git("add", "-f", ".planlens/note.md");
    const files = await shown();
    expect(files).toEqual(['cart/a "b".ts', "src/core.ts", "src/gone.ts", "src/新 名字.ts"]);

    const start = head();
    project.write("src/late.ts", "export const late = 1;\n");
    const refused = await commit({ files, anyway: true });
    expect([refused.status, refused.code, head()]).toEqual([409, "DELIVERY_FILES_CHANGED", start]);
    const now = refused.files!.map((file) => file.path);
    expect(now.filter((file) => !files.includes(file))).toEqual(["src/late.ts"]);

    expect((await commit({ files: now, anyway: true })).status).toBe(200);
    const names = ["-c", "core.quotepath=false", "show", "--no-renames", "--name-only", "-z"];
    const taken = project
      .git(...names, "--format=")
      .split("\0")
      .filter(Boolean);
    expect(taken.sort()).toEqual([...now, "src/old name.ts"].sort());
    expect(await shown()).toEqual([]);
    expect(await commit({ files: [], anyway: true })).toMatchObject({ code: "NOTHING_TO_COMMIT" });
  });

  it("says what the hook of the project said, and not which command was run", async () => {
    const hook = path.join(project.dir, ".planlens/hooks/pre-commit");
    project.write(".planlens/hooks/pre-commit", "#!/bin/sh\necho 'lint: 2 problems'\nexit 1\n");
    chmodSync(hook, 0o755);
    project.git("config", "core.hooksPath", path.dirname(hook));
    project.write("src/core.ts", "export const v = 2;\n");
    const refused = await commit({ anyway: true });
    expect(refused).toMatchObject({ code: "COMMIT_FAILED", detail: "lint: 2 problems" });
    expect(refused.error).not.toContain("quotepath");
  });

  it("names in its message only what is new since the last one, in words anybody knows", async () => {
    project.write("src/core.ts", "export const v = 2;\n");
    expect(verify()).toBe(0);
    await sign({ core: "accepted" });
    expect((await status()).suggestedCommitMessage).toContain("导出");
    expect((await commit()).status).toBe(200);
    project.write("poster/a.ts", "export const p = 1;\n");
    await sign({ print: "accepted" });
    const { suggestedCommitMessage, deliverySummaryMarkdown } = await status();
    expect(suggestedCommitMessage).toContain("海报");
    expect(suggestedCommitMessage).not.toContain("导出");
    expect(deliverySummaryMarkdown).not.toMatch(/节点|基准|自动化|工作区/);
    expect((await status("en")).deliverySummaryMarkdown).not.toMatch(/node|verifiable|sign-off/i);
  });
});

describe("the commit that changes are compared with", () => {
  const rebase = () => call("/api/scope/rebase?lang=zh", {});

  it("stays while open work would look as if nobody had begun it", async () => {
    const { baseRef } = plan();
    project.write("src/core.ts", "export const v = 2;\n");
    project.write("poster/a.ts", "export const p = 1;\n");
    project.write("cart/a.ts", "export const c = 1;\n");
    expect(verify()).toBe(0);
    await sign({ core: "accepted", print: "rework" });

    const { status, keptBase } = await commit();
    expect([status, plan().baseRef, delivered()]).toEqual([200, baseRef, ["core"]]);
    expect(keptBase).toContain("海报（打回了，等 AI 重做）、购物车（等你看）");
    const refused = await rebase();
    expect([refused.status, refused.code, plan().baseRef]).toEqual([
      409,
      "BASE_STILL_NEEDED",
      baseRef,
    ]);
    expect(refused.error).toBe(keptBase);

    await sign({ print: "accepted", cart: "accepted" });
    expect((await rebase()).status).toBe(200);
    expect(plan().baseRef).toBe(head());
  });
});
