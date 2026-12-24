import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadProjectContextConfig } from "../src/engine/contextManager.js";
import { formatReviewFeedback } from "../src/engine/feedback.js";
import { cleanForbidden, scanLines } from "../src/engine/ruleScan.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

const NODES = [{ id: "core", title: "Core", summary: "Core", expectedFiles: ["src/**"] }];

const rule = (over: object = {}) => ({
  id: "no-moment",
  title: "Use date-fns",
  rule: "Dates go through date-fns",
  category: "architecture",
  enabled: true,
  createdAt: "2026-12-20T00:00:00.000Z",
  forbid: ["moment"],
  ...over,
});

const hits = (forbidden: string, ...lines: string[]) =>
  scanLines(
    { id: "r", title: "R", forbid: [forbidden] },
    "a.ts",
    lines.map((text, i) => ({ line: i + 1, text })),
  ).map((item) => (item.unchecked ? "unchecked" : item.line));

describe("matching what a rule forbids", () => {
  it("matches whole words and is case-sensitive", () => {
    expect(hits("moment", "import moment", "momentum()", "Moment", "x.moment()")).toEqual([1, 4]);
    expect(hits("a.b", "a.b", "axb")).toEqual([1]);
    expect(hits("@old/sdk", 'from "@old/sdk"')).toEqual([1]);
    expect(hits("硬编码", "这里硬编码了")).toEqual([1]);
  });

  it("takes /…/ as a pattern", () => {
    expect(hits("/console\\.(log|debug)/", "console.log(1)", "console.error(1)")).toEqual([1]);
    expect(hits("/TODO/i", "// todo")).toEqual([1]);
  });

  it("gives up on a pattern that never finishes, and says so", () => {
    const start = Date.now();
    expect(hits("/^(a+)+$/", `${"a".repeat(60)}!`)).toEqual(["unchecked"]);
    expect(Date.now() - start).toBeLessThan(5_000);
  });

  it("rejects an invalid pattern and drops blanks and repeats", () => {
    expect(() => cleanForbidden(["/(/"])).toThrow();
    expect(() => cleanForbidden("moment")).toThrow();
    expect(cleanForbidden([" a ", "a", ""])).toEqual(["a"]);
  });
});

describe("checking new code against the project rules", () => {
  let project: TestProject;
  const setRules = (...invariants: object[]) =>
    project.write(".planlens/context.json", { invariants });
  const scan = async () =>
    ((await loadWorkspaceSnapshot(project.dir)).ruleViolations ?? []).map(
      (item) => `${item.ruleId} ${item.path}:${item.line}`,
    );

  beforeEach(() => {
    project = createProject(NODES);
  });
  afterEach(() => project.remove());

  it("reports added lines only", async () => {
    project.write("src/old.ts", "import moment from 'moment';\n");
    project.git("add", ".");
    project.git("commit", "-m", "old code");
    const plan = project.json(".planlens/blueprint.json");
    project.write(".planlens/blueprint.json", {
      ...plan,
      baseRef: project.git("rev-parse", "HEAD").trim(),
    });
    setRules(rule());
    expect(await scan()).toEqual([]);

    project.write("src/old.ts", "import moment from 'moment';\nmoment();\n");
    expect(await scan()).toEqual(["no-moment src/old.ts:2"]);
  });

  it("has no opt-out comment and covers files no milestone claims", async () => {
    setRules(rule());
    project.write("src/new.ts", "moment(); // planlens-ignore\n");
    project.write("tools/x.ts", "moment();\n");
    expect((await scan()).sort()).toEqual(["no-moment src/new.ts:1", "no-moment tools/x.ts:1"]);
    const snapshot = await loadWorkspaceSnapshot(project.dir);
    expect(snapshot.nodes[0]?.ruleViolations?.map((item) => item.path)).toEqual(["src/new.ts"]);
  });

  it("follows the rule's paths, and checks documents only when they are named", async () => {
    project.write("src/new.ts", "moment();\n");
    project.write("notes.md", "Do not use moment\n");
    setRules(rule());
    expect(await scan()).toEqual(["no-moment src/new.ts:1"]);
    setRules(rule({ paths: ["*.md"] }));
    expect(await scan()).toEqual(["no-moment notes.md:1"]);
  });

  it("skips rules that are off, replaced or have nothing to forbid", async () => {
    project.write("src/new.ts", "moment();\n");
    setRules(
      rule({ enabled: false }),
      rule({ id: "replaced", supersededBy: "newer" }),
      rule({ id: "plain", forbid: undefined }),
    );
    expect(loadProjectContextConfig(project.dir).loadError).toBeUndefined();
    expect(await scan()).toEqual([]);
  });

  it("is a hint: statuses and the exit code stay the same", async () => {
    project.write("src/new.ts", "moment();\n");
    const before = await loadWorkspaceSnapshot(project.dir);
    const exitBefore = project.cli(["status", "--lang", "en"]).status;
    setRules(rule());
    const after = await loadWorkspaceSnapshot(project.dir);
    const status = project.cli(["status", "--lang", "en"]);
    expect(after.nodes.map((node) => node.status)).toEqual(before.nodes.map((node) => node.status));
    expect(status.status).toBe(exitBefore);
    expect(status.stdout).toContain("Rule Violations (1):");
  });

  it("shows up in the feedback", async () => {
    setRules(rule());
    project.write("src/new.ts", "moment();\n");
    const snapshot = await loadWorkspaceSnapshot(project.dir);
    expect(formatReviewFeedback(snapshot, "en")).toContain("src/new.ts:1 has moment");
  });

  it("refuses to save a secret or a broken pattern as a forbidden word", async () => {
    project.write(".env", "API_TOKEN=zq81-hidden-value-77\n");
    const server = await startServer({ cwd: project.dir, port: 0 });
    const save = async (forbid: string[]) => {
      const res = await fetch(`${server.url}/api/context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invariants: [rule({ forbid })] }),
      });
      return { status: res.status, text: await res.text() };
    };
    try {
      const secret = await save(["zq81-hidden-value-77"]);
      expect(secret.status).toBe(400);
      expect(secret.text).toContain("one of this project's secrets");
      expect(secret.text).not.toContain("zq81-hidden-value-77");
      expect((await save(["/(/"])).status).toBe(400);
      expect((await save(["moment"])).status).toBe(200);
      expect(loadProjectContextConfig(project.dir).invariants[0]?.forbid).toEqual(["moment"]);
    } finally {
      await server.close();
    }
  });
});
