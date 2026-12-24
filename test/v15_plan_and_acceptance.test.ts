import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

const node = (id: string, files: string[], extra: object = {}) => ({
  id,
  title: `${id} title`,
  summary: "",
  expectedFiles: files,
  ...extra,
});

let project: TestProject;
let server: Awaited<ReturnType<typeof startServer>>;
let registryBefore: string | undefined;

beforeEach(async () => {
  project = createProject([node("core", ["src/**"]), node("util", ["lib/**"])]);
  registryBefore = process.env.PLANLENS_REGISTRY_PATH;
  process.env.PLANLENS_REGISTRY_PATH = path.join(project.dir, ".registry.json");
  server = await startServer({ cwd: project.dir, port: 0 });
});

afterEach(async () => {
  await server.close();
  if (registryBefore === undefined) delete process.env.PLANLENS_REGISTRY_PATH;
  else process.env.PLANLENS_REGISTRY_PATH = registryBefore;
  project.remove();
});

const call = async (route: string, body?: object) => {
  const res = await fetch(`${server.url.replace(/\/$/, "")}${route}`, {
    ...(body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  expect(res.ok, `${route} ${res.status}`).toBe(true);
  return res.json();
};
const accept = (extra: object = {}) =>
  call("/api/review", {
    decisions: [],
    nodeSignoffs: [{ nodeId: "core", action: "accepted", ...extra }],
  });

interface Plan {
  nodes: Array<Record<string, unknown> & { id: string; expectedFiles: string[] }>;
  edges: unknown[];
  iterations?: Array<{ id: string }>;
  baseRef: string;
  [key: string]: unknown;
}

describe("writing the plan file", () => {
  it("keeps what this version does not know through every write of the server", async () => {
    const file = path.join(project.dir, ".planlens/blueprint.json");
    const before: Plan = JSON.parse(readFileSync(file, "utf8"));
    before.laterField = { kept: [1, 2] };
    Object.assign(before.nodes[0], {
      laterNodeField: "x",
      origin: { kind: "goal", reason: "first", laterNested: true },
    });
    writeFileSync(file, JSON.stringify(before));
    const plan = () => project.json<Plan>(".planlens/blueprint.json");
    const expected = structuredClone(before);

    await call("/api/scope/accept", { file: "pkg/deep/util.ts", nodeId: "util" });
    expected.nodes[1].expectedFiles.push("pkg/deep/util.ts");
    expect(plan()).toEqual(expected);

    await call("/api/requests", { title: "New", expectedOutcome: "Works", runnerId: "inbox-only" });
    const added = plan();
    expect(added.nodes).toHaveLength(3);
    expect(added).toEqual({
      ...expected,
      nodes: [...expected.nodes, added.nodes[2]],
      edges: added.edges,
    });
    expected.nodes = added.nodes;
    expected.edges = added.edges;

    project.write("src/core.ts", "export const v = 2;\n");
    await accept();
    await call("/api/iterations/archive", {});
    const sealed = plan();
    expected.nodes[0].iterationId = sealed.iterations?.[0]?.id;
    expect(expected.nodes[0].iterationId).toBeDefined();
    expect(sealed).toEqual({ ...expected, iterations: sealed.iterations });
    expected.iterations = sealed.iterations;

    project.git("commit", "-am", "work");
    await call("/api/scope/rebase", {});
    expected.baseRef = project.git("rev-parse", "HEAD").trim();
    expect(plan()).toEqual(expected);
  });
});

describe("an acceptance", () => {
  const state = async () => {
    const snapshot = await call("/api/state");
    const core = snapshot.nodes.find((item: { id: string }) => item.id === "core");
    return [core.humanState, core.changedSinceAccepted === true];
  };
  const kept = ["human_accepted", false];
  const changed = ["human_accepted", true];
  const later = () => new Promise((resolve) => setTimeout(resolve, 20));

  it("says when content changed since, not when git rewrites the same files", async () => {
    project.git("checkout", "-b", "work");
    project.write("src/core.ts", "export const v = 2;\n");
    project.write("src/new.ts", "export const n = 1;\n");
    await accept({ files: { "src/core.ts": "made up by the request" } });
    const signoff = () =>
      project.json<{ nodeSignoffs: Array<{ files?: Record<string, string> }> }>(
        ".planlens/review.json",
      ).nodeSignoffs[0];
    expect(Object.keys(signoff().files ?? {}).sort()).toEqual(["src/core.ts", "src/new.ts"]);
    expect(signoff().files?.["src/core.ts"]).toMatch(/^[0-9a-f]+$/);

    await later();
    project.git("add", "src");
    project.git("commit", "-m", "work");
    project.git("checkout", "main");
    project.git("checkout", "work");
    expect(await state()).toEqual(kept);
    project.git("commit", "--amend", "-m", "better message");
    expect(await state()).toEqual(kept);

    project.write("src/core.ts", "export const v = 3;\n");
    expect(await state()).toEqual(changed);
    project.write("src/core.ts", "export const v = 2;\n");
    expect(await state()).toEqual(kept);
    // Back to how the project started: no longer listed as changed, but not what was accepted.
    project.write("src/core.ts", "export const v = 1;\n");
    expect(await state()).toEqual(changed);
  });

  it("holds when the base moves past the work, and can be given again", async () => {
    const commitAndRebase = async (value: number) => {
      project.write("src/core.ts", `export const v = ${value};\n`);
      project.git("commit", "-qam", `v${value}`);
      await call("/api/scope/rebase", {});
    };
    project.write("src/core.ts", "export const v = 2;\n");
    await accept();
    await commitAndRebase(2);
    expect(await state()).toEqual(kept);
    await commitAndRebase(3);
    expect(await state()).toEqual(changed);
    await accept();
    expect(await state()).toEqual(kept);
    await commitAndRebase(4);
    expect(await state()).toEqual(changed);
  });

  it("without stored content is judged by file times", async () => {
    project.write("src/core.ts", "export const v = 2;\n");
    await accept();
    const review = project.json<{ nodeSignoffs: Array<{ files?: unknown }> }>(
      ".planlens/review.json",
    );
    delete review.nodeSignoffs[0].files;
    project.write(".planlens/review.json", review);
    expect(await state()).toEqual(kept);
    await later();
    project.write("src/core.ts", "export const v = 2;\n");
    expect(await state()).toEqual(changed);
  });
});
