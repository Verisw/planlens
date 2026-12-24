import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBaseline } from "../src/engine/baseline.js";
import { setRule } from "../src/engine/ruleStore.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;

beforeEach(() => {
  project = createProject();
});

afterEach(() => project.remove());

function commit(files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) project.write(file, content);
  project.git("add", "-A");
  // A global pre-commit hook on this computer must not judge the fixture files.
  project.git("commit", "-qm", "change", "--no-verify");
}

const scripts = (all: Record<string, string>, name = "root") =>
  JSON.stringify({ name, scripts: all });

/** What the page is told. */
const ask = async (demo = false) => {
  const server = await startServer({ cwd: project.dir, port: 0, demo, readonly: true });
  try {
    return await (await fetch(`${server.url}/api/baseline`)).json();
  } finally {
    await server.close();
  }
};

describe("first look at an existing repository", () => {
  it("lists sub-packages, commands, rule files and often-changed files", async () => {
    commit({
      "package.json": scripts({
        test: "vitest run",
        build: "tsc -p .",
        lint: "npm run fix:all",
        "fix:all": "eslint . --fix",
        check: "biome format . && tsc --noEmit",
        typecheck: "prettier --check . && eslint --format stylish .",
        "type-check": 'echo "Error: no test specified" && exit 1',
        dev: "vite",
      }),
      "pnpm-lock.yaml": "a",
      Makefile: "build: gen\n\tgo build ./...\n\ngen:\n\tgofmt -s -w .\n\ncheck:\n\tgo vet ./...\n",
      "packages/web/package.json": scripts({ test: "jest" }, "@demo/web"),
      "services/api/go.mod": "module example.com/api\n\ngo 1.22\n",
      "tools/gen/pyproject.toml": '[project]\nname = "gen-tool"\n',
      "java/app/pom.xml": "<project/>",
      "CLAUDE.md": "rules",
      "packages/web/AGENTS.md": "rules",
      ".cursor/rules/style.mdc": "rules",
      ".github/copilot-instructions.md": "rules",
      "src/hot.ts": "1",
      "src/gone.ts": "1",
    });
    commit({ "src/hot.ts": "2", "pnpm-lock.yaml": "b", "src/gone.ts": "2" });
    const reformatted = Array.from({ length: 21 }, (_, i) => [`src/gen/f${i}.ts`, "x"]);
    commit(Object.fromEntries(reformatted));
    rmSync(path.join(project.dir, "src/gone.ts"));

    const found = await readBaseline(project.dir);

    expect(found.packages).toEqual([
      { path: "java/app", name: "app", manifest: "pom.xml" },
      { path: "packages/web", name: "@demo/web", manifest: "package.json" },
      { path: "services/api", name: "example.com/api", manifest: "go.mod" },
      { path: "tools/gen", name: "gen-tool", manifest: "pyproject.toml" },
    ]);
    expect(found.commands.map((c) => [c.command, c.changesFiles])).toEqual([
      ["pnpm test", false],
      ["pnpm run build", false],
      ["pnpm run lint", true],
      ["pnpm run check", true],
      ["pnpm run typecheck", false],
      ["make build", true],
      ["make check", false],
    ]);
    expect(found.commands[2]).toMatchObject({ runs: "npm run fix:all", from: "package.json" });
    expect(found.commands[5]).toMatchObject({ runs: "go build ./...", from: "Makefile" });
    expect(found.ruleFiles).toEqual([
      "CLAUDE.md",
      ".github/copilot-instructions.md",
      ".cursor/rules/style.mdc",
      "packages/web/AGENTS.md",
    ]);
    expect(found.hotFiles[0]).toEqual({ path: "src/hot.ts", commits: 2 });
    const hot = found.hotFiles.map((f) => f.path);
    expect(hot.filter((f) => /gen\/|lock|gone/.test(f))).toEqual([]);
    expect(hot.length).toBeLessThanOrEqual(10);
  });

  it("does not make modules up for a flat pile of scripts", async () => {
    commit({ "a.py": "1", "b.py": "1", "conftest.py": "" });
    const found = await readBaseline(project.dir);
    expect(found.packages).toEqual([]);
    expect(found.commands).toEqual([
      { command: "pytest", runs: "pytest", from: "conftest.py", changesFiles: false },
    ]);
    expect(found.ruleFiles).toEqual([]);
  });

  it("sees only the project folder inside a larger repository", async () => {
    commit({
      "package.json": scripts({ test: "vitest" }),
      "app/Cargo.toml": '[package]\nname = "app"\n',
      "app/core/go.mod": "module core\n",
      "app/main.rs": "1",
    });
    commit({ "app/main.rs": "2", "src/core.ts": "export const v = 2;\n" });

    const found = await readBaseline(path.join(project.dir, "app"));

    expect(found.fileCount).toBe(3);
    expect(found.packages.map((p) => p.path)).toEqual(["core"]);
    expect(found.commands.map((c) => c.command)).toEqual(["cargo test"]);
    expect(found.hotFiles[0]).toEqual({ path: "main.rs", commits: 2 });
    expect(found.hotFiles.map((f) => f.path)).not.toContain("src/core.ts");
  });

  it("finds nothing, without failing, where there is no git", async () => {
    const plain = mkdtempSync(path.join(os.tmpdir(), "planlens-plain-"));
    try {
      expect(await readBaseline(plain)).toEqual({
        packages: [],
        hotFiles: [],
        commands: [],
        ruleFiles: [],
        fileCount: 0,
      });
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("answers the page, and stays empty in the demo", async () => {
    commit({ "CLAUDE.md": "rules" });
    expect((await ask()).ruleFiles).toEqual(["CLAUDE.md"]);
    expect(await ask(true)).toMatchObject({ ruleFiles: [], uncovered: 0, newFolders: [] });
  });

  it("tells the page what is on no card, and which folders came up since the base", async () => {
    const each = (files: string[]) => Object.fromEntries(files.map((file) => [file, "1"]));
    commit(each(["older/a.txt"]));
    const plan = project.json(".planlens/blueprint.json");
    const baseRef = project.git("rev-parse", "HEAD").trim();
    const expectedFiles = ["src/**", "planned/first.ts", "**/*.sql"];
    const nodes = [{ id: "core", title: "Core", summary: "", expectedFiles }];
    project.write(".planlens/blueprint.json", { ...plan, baseRef, nodes });
    const paths = ["pkg/deep/util.ts"];
    setRule(project.dir, { text: "Keep it small", paths, source: "human" }, { locale: "en" });

    commit(each(["tools/a.py", "tools/gen/a.py", "tools/gen/deep/a.py", "a1/a", "a2/a", "a3/a"]));
    commit(each(["pkg/new/a.ts", "pkg/new/b.ts", "src/extra/a.py", "older/b.txt", "older/c.txt"]));
    commit(each(["planned/b.ts", "planned/c.ts", "mixed/a.sql", "mixed/b.py", "mixed/c.py"]));
    for (const name of ["a", "b"]) project.write(`drafts/${name}.md`, "not committed");

    const { fileCount, uncovered, newFolders } = await ask();
    // On a card are the two files of src/, the one the rule is about, and the SQL.
    expect([fileCount, uncovered]).toEqual([22, 18]);
    // Neither what a card names or holds a file of, nor folders with older files.
    expect(newFolders).toEqual(["tools", "drafts", "pkg/new", "a1", "a2"]);
  });
});

const PLAN = ".planlens/blueprint.json";
const LOGIN = "docs/plans/2025-03-login.md";
const FINISHED = "# Export\n\n## Task 1: CSV\n- [x] Write `src/csv.ts`\n";
const OPEN = `# Login

## Task 1: Send a code
- [x] Write \`src/sms.ts\`

## Task 2: Page
- [x] Draw \`src/login.ts\`
- [ ] Count visits
- [ ] Which colour? (red | blue)
`;

/** Plans of the project, the last one written last. */
function commitPlans(plans: Record<string, string>) {
  commit(plans);
  Object.keys(plans).forEach((file, i) => {
    utimesSync(path.join(project.dir, file), 1_700_000_000, 1_700_000_000 + i * 60);
  });
}

describe("a plan in Markdown that the project has", () => {
  const sha = () => project.git("rev-parse", "HEAD").trim();

  beforeEach(() => {
    rmSync(path.join(project.dir, ".planlens"), { recursive: true });
    commitPlans({ "PLAN.md": OPEN, [LOGIN]: OPEN, "docs/plans/2025-06-export.md": FINISHED });
  });

  it("is named, but none of the project until somebody says so", async () => {
    const base = sha();
    const init = project.cli(["init"]);
    expect(init.status).toBe(0);
    expect(project.json(PLAN)).toMatchObject({ nodes: [], baseRef: base });
    // The newest one with something left to do.
    expect(init.stdout).toContain(LOGIN);
    expect(init.stdout).toContain("planlens init --from-plan");
    expect(await ask()).toMatchObject({ plan: { path: LOGIN, tasks: 1 } });

    rmSync(path.join(project.dir, PLAN));
    expect((await loadWorkspaceSnapshot(project.dir)).nodes).toEqual([]);
    // Where PlanLens keeps its own files it is one.
    project.write(".planlens/plan.md", FINISHED);
    expect((await loadWorkspaceSnapshot(project.dir)).nodes).toHaveLength(1);
    project.cli(["init"]);
    expect(project.json(PLAN)).toMatchObject({ nodes: [{ title: "Task 1: CSV" }] });
  });

  it("is taken over without what is finished, and never replaces milestones", async () => {
    project.cli(["init"]);
    commit({ "src/core.ts": "Work goes on without a plan." });
    const taken = project.cli(["init", "--from-plan", "--lang", "en"]);
    expect(taken.stdout).toContain(LOGIN);
    expect(taken.stdout).toMatch(/left out 1\b/i);
    expect(project.json(PLAN)).toMatchObject({
      baseRef: sha(),
      title: "Login",
      nodes: [
        {
          title: "Task 2: Page",
          expectedFiles: ["src/login.ts"],
          assumptions: [{ statement: "Which colour?", options: ["red", "blue"] }],
          origin: { sourceRef: LOGIN },
        },
      ],
    });
    // Nobody is asked to take back what was done before there was this plan.
    expect((await loadWorkspaceSnapshot(project.dir)).scopeDriftFiles).toEqual([]);
    expect((await ask()).plan).toBeUndefined();

    const stored = project.json(PLAN);
    const again = project.cli(["init", "--from-plan", "--plan", "PLAN.md"]);
    expect(again.status).toBe(0);
    expect(project.json(PLAN)).toEqual(stored);
  });

  it("can be chosen, and one without open tasks leaves the plan empty", () => {
    const done = project.cli(["init", "--from-plan", "--plan", "docs/plans/2025-06-export.md"]);
    expect(done.stdout).toContain("docs/plans/2025-06-export.md");
    expect(project.json(PLAN)).toMatchObject({ nodes: [] });

    project.cli(["init", "--from-plan", "--plan", "PLAN.md"]);
    expect(project.json(PLAN)).toMatchObject({ nodes: [{ origin: { sourceRef: "PLAN.md" } }] });

    rmSync(path.join(project.dir, ".planlens"), { recursive: true });
    for (const file of ["PLAN.md", "docs"])
      rmSync(path.join(project.dir, file), { recursive: true });
    const wrong = project.cli(["init", "--from-plan", "--plan", "PLAN.md"]);
    expect([wrong.status, wrong.stderr]).toEqual([1, expect.stringContaining("没有这个文件")]);
    const none = project.cli(["init", "--from-plan", "--lang", "en"]);
    expect(none.stdout).toContain("No plan in Markdown");
    expect(project.json(PLAN)).toMatchObject({ nodes: [] });
  });
});

describe("planlens init in an existing repository", () => {
  beforeEach(() => {
    rmSync(path.join(project.dir, ".planlens"), { recursive: true });
    commit({ "package.json": scripts({ lint: "eslint --fix ." }), "CLAUDE.md": "rules" });
  });

  it("writes a plan without an invented milestone and reports what is there", () => {
    const zh = project.cli(["init"]);
    expect(zh.status).toBe(0);
    const plan = project.json(PLAN);
    expect(plan).toMatchObject({ nodes: [], baseRef: project.git("rev-parse", "HEAD").trim() });
    expect(plan).not.toHaveProperty("goal");
    expect(zh.stdout).toMatch(/npm run lint.*会改文件/);
    expect(zh.stdout).toContain("CLAUDE.md");
    expect(zh.stdout.trim().split("\n").length).toBeLessThanOrEqual(15);
    expect(project.git("status", "--porcelain")).toBe("");

    const en = project.cli(["init", "--lang", "en"]);
    expect(en.stdout).toContain("already exists");
    expect(en.stdout).toMatch(/npm run lint.*rewrites files/);
  });

  it("gives an old plan the start it was compared with so far, and leaves it there", () => {
    const old = { version: "1", title: "Old", source: "blueprint-json", nodes: [], edges: [] };
    const began = project.git("rev-parse", "HEAD").trim();
    project.git("checkout", "-qb", "feature");
    commit({ "src/new.ts": "1" });
    project.write(PLAN, old);
    expect(project.cli(["init"]).stdout).toContain(`起点定在了 ${began.slice(0, 7)}`);
    expect(project.json(PLAN)).toMatchObject({ ...old, baseRef: began });
    commit({ "src/new.ts": "2" });
    expect(project.cli(["init"]).stdout).toContain("没有改动");
    expect(project.json(PLAN)).toMatchObject({ baseRef: began });

    // On the main branch nothing but the open work was compared.
    project.git("checkout", "-q", "main");
    commit({ "src/later.ts": "1" });
    project.write(PLAN, old);
    project.cli(["init"]);
    expect(project.json(PLAN)).toMatchObject({ baseRef: project.git("rev-parse", "HEAD").trim() });
  });

  it("says what is missing without git, and sets the starting point once there is a commit", () => {
    for (const file of [".git", ".gitignore"]) {
      rmSync(path.join(project.dir, file), { recursive: true });
    }
    const plain = project.cli(["init"]);
    expect(plain.status).toBe(0);
    expect(plain.stdout.split("\n").filter((line) => line.includes("git init"))).toHaveLength(1);

    // As it says there: set git up, commit, and once more.
    project.git("init", "-q", "-b", "main");
    project.git("config", "user.email", "test@planlens.local");
    project.git("config", "user.name", "PlanLens Test");
    commit({ "a.txt": "1" });
    project.cli(["init"]);
    const base = project.git("rev-parse", "HEAD").trim();
    expect(project.json(PLAN)).toMatchObject({ nodes: [], baseRef: base });
    // That commit took everything git saw, which must not be what PlanLens keeps.
    expect(project.git("ls-files")).not.toContain(".planlens");
    // From then on it stays where it is.
    commit({ "a.txt": "2" });
    project.cli(["init"]);
    expect(project.json(PLAN)).toMatchObject({ baseRef: base });
  });
});
