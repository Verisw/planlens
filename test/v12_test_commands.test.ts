import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bareCommand, hidesExitCode, isVerificationCommand } from "../src/engine/testCommand.js";
import { createProject, type TestProject } from "./support/project.js";

const projects: TestProject[] = [];
afterEach(() => {
  for (const item of projects.splice(0)) item.remove();
});

describe("recognising a command that runs checks", () => {
  it.each([
    "npm test",
    "npm t",
    "npm run test:unit -- --run",
    "npm run testUnit",
    "npm --prefix planlens test",
    "npm -w web run typecheck",
    "pnpm run test",
    "pnpm --filter web test",
    "yarn workspace web test",
    "yarn vitest run",
    "pnpm exec playwright test",
    "bun test",
    "npx --yes vitest run",
    "node_modules/.bin/jest",
    '"/opt/tools/bin/pytest" -q',
    "python3 -m pytest -q",
    "python3 -m unittest",
    "python manage.py test",
    "uv run --with pytest-cov pytest",
    "poetry run pytest",
    "bundle exec rspec",
    "go test ./...",
    "cargo +nightly nextest run",
    "./gradlew :app:test",
    "make -C planlens test",
    "make lint",
    "node --import tsx --test test/",
    "./scripts/run-tests.sh",
    "bash scripts/smoke_test.sh",
    // Variables and wrappers in front.
    "CI=1 npm test",
    `NODE_OPTIONS="--max-old-space-size=4096 --no-warnings" npx jest`,
    "env FORCE_COLOR=0 npm test",
    "timeout 60 npm test",
    "time npm run build",
    "rtk vitest",
    "rtk npm run test",
    "rtk test cargo test",
    "rtk proxy npx tsc --noEmit",
    // Chained, grouped and spread over lines.
    "cd planlens && npm test",
    "(cd planlens; npm test)",
    "cd planlens\nnpm test",
    "npm \\\n  test",
    `bash -lc "npm test"`,
    `bash -lc "cd web && npm test"`,
    "cat > a.test.js <<'EOF'\ntext\nEOF\nnpm test",
  ])("yes: %s", (cmd) => {
    expect(isVerificationCommand(cmd)).toBe(true);
  });

  it.each([
    "git status",
    "ls test",
    "cat npm test",
    "npm install vitest",
    "npm run dev",
    "npm run checkout",
    "npx vitest --version",
    "npx tsc --init",
    "npx playwright install",
    "vitest list",
    "make latest",
    "sh latest.sh",
    "go build ./...",
    "node server.js --test",
    `echo "run npm test; npm test"`,
    `git commit -m "fix: npm test\nnpm test"`,
    "cat > notes.md <<'EOF'\nnpm test\nEOF",
    "planlens memory add npm test --result failed",
    `node "/opt/planlens/dist/cli.js" verify --node a --cmd "node --test"`,
    "planlens run --all-changed -- npm test",
  ])("no: %s", (cmd) => {
    expect(isVerificationCommand(cmd)).toBe(false);
  });

  it("also knows whatever check a milestone names", () => {
    const own = () => ["./check-all --fast", "cd web && ./ci"];
    for (const cmd of [
      "./check-all --fast",
      "cd planlens && CI=1 ./check-all --fast",
      "rtk proxy ./check-all --fast -v",
      "cd web && ./ci",
    ]) {
      expect(isVerificationCommand(cmd), cmd).toBe(false);
      expect(isVerificationCommand(cmd, own), cmd).toBe(true);
    }
    expect(isVerificationCommand("echo ./check-all --fast", own)).toBe(false);
    expect(isVerificationCommand(`echo "a; ./check-all --fast"`, own)).toBe(false);
    expect(isVerificationCommand("./check-all --faster", own)).toBe(false);
  });

  it("stays fast on long input", () => {
    const startedAt = Date.now();
    for (const cmd of [
      `npx ${"--flag ".repeat(3_000)}nothing`,
      `uv run ${"--with a ".repeat(3_000)}nothing`,
      `make ${"-j 8 ".repeat(3_000)}nothing`,
      `npm ${"--prefix a ".repeat(3_000)}nothing`,
      `${"A=b ".repeat(3_000)}nothing`,
      `node ${"--a b ".repeat(3_000)}nothing`,
      "a/".repeat(20_000),
      `echo ${"'x' ".repeat(20_000)}`,
    ]) {
      expect(isVerificationCommand(cmd, () => ["nothing here"])).toBe(false);
    }
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("compares commands without what is wrapped around them", () => {
    expect(bareCommand(" CI=1 rtk proxy npm run test 2>&1 ")).toBe("npm run test");
    expect(bareCommand("timeout 60 npm test")).toBe("npm test");
    expect(bareCommand("rtk vitest")).toBe("vitest");
    expect(bareCommand("npm test")).toBe("npm test");
  });

  it("knows when the exit code may belong to another command", () => {
    expect(hidesExitCode("npm test 2>&1")).toBe(false);
    expect(hidesExitCode("cd web && npm test")).toBe(false);
    for (const cmd of ["npm test | tail", "npm test; ls", "npm test || true", "npm test &"]) {
      expect(hidesExitCode(cmd), cmd).toBe(true);
    }
  });
});

describe("test results an agent produces through wrappers", () => {
  const node = (id: string, verifyCmd: string) => ({
    id,
    title: id,
    summary: id,
    status: "in_progress",
    expectedFiles: [`src/${id}.ts`],
    verifyCmd,
    assumptions: [],
  });

  it("are recorded against the right milestone, pass or fail", () => {
    const p = createProject([
      node("core", "npm run test"),
      node("docs", "./check-docs"),
      node("web", "cd web && ./ci"),
    ]);
    projects.push(p);
    p.write("src/core.ts", "export {};\n");
    p.write("web/ci", "");
    const ran = (command: string, result: object, cwd = p.dir) =>
      p.cli(["hook", "post-tool"], {
        input: { tool_name: "Bash", tool_input: { command }, cwd, ...result },
      });
    const failed = {
      hook_event_name: "PostToolUseFailure",
      error: "Exit code 1\nPASS (3) FAIL (1)",
    };
    const passed = {
      hook_event_name: "PostToolUse",
      tool_response: { stdout: "PASS (3) FAIL (0)", stderr: "", interrupted: false },
    };
    ran("rtk npm run test", failed);
    ran("CI=1 npx vitest run | tail -5", failed);
    ran("rtk vitest | tail -5", passed);
    ran("rtk proxy ./check-docs", passed);
    ran("./ci", passed, path.join(p.dir, "web"));
    ran("./something-else", passed);

    const { runs } = p.json<{
      runs: Array<{ nodeId: string | null; cmd: string; exitCode: number }>;
    }>(".planlens/evidence.json");
    expect(runs.map((r) => [r.nodeId, r.cmd, r.exitCode])).toEqual([
      ["core", "rtk npm run test", 1],
      ["core", "CI=1 npx vitest run | tail -5", 1],
      ["docs", "rtk proxy ./check-docs", 0],
      ["web", "cd web && ./ci", 0],
    ]);
  });
});
