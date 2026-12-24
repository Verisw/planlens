import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getJournalPath } from "../src/engine/journal.js";
import {
  loadKnownSecrets,
  maskOutputTail,
  parseEnvAssignments,
} from "../src/engine/knownSecrets.js";
import { createProject, type TestProject } from "./support/project.js";

const projects: TestProject[] = [];

function project(files: Record<string, string> = {}, nodes: object[] = []): TestProject {
  const created = createProject(nodes);
  projects.push(created);
  for (const [file, content] of Object.entries(files)) created.write(file, content);
  return created;
}

afterEach(() => {
  for (const item of projects.splice(0)) item.remove();
});

// Looks like ordinary words, so only the value lookup can catch it.
const PHRASE = "blue-river-morning-tea";

describe("known secret values", () => {
  it("reads quoted, multi-line, exported and commented values", () => {
    const parsed = parseEnvAssignments(
      [
        "# note",
        "export A_KEY=one # trailing",
        `B_KEY="two # kept"`,
        "C_KEY='three'",
        `D_KEY="line1\nline2"`,
        `E_KEY="x\\ny"`,
        "F_KEY=",
      ].join("\n"),
    );
    expect(parsed).toEqual([
      { name: "A_KEY", value: "one" },
      { name: "B_KEY", value: "two # kept" },
      { name: "C_KEY", value: "three" },
      { name: "D_KEY", value: "line1\nline2" },
      { name: "E_KEY", value: "x\\ny" },
      { name: "E_KEY", value: "x\ny" },
      { name: "F_KEY", value: "" },
    ]);
  });

  it("masks a value in every form it is usually written in", () => {
    const value = `p"a/ss wörd\\1`;
    const { dir } = project({ ".env": `DB_PASSWORD='${value}'\n` });
    const { mask } = loadKnownSecrets(dir);
    const base64 = Buffer.from(value).toString("base64");
    for (const form of [value, JSON.stringify(value), encodeURIComponent(value), base64]) {
      const masked = mask(`before ${form} after`);
      expect(masked).toMatch(/^before "?\[redacted\]"? after$/);
    }
  });

  it("finds secrets in nested packages, connection strings and npm auth", () => {
    const { dir } = project({
      "apps/web/.env.local": `apiToken=${PHRASE}\n`,
      "a/b/c/.env": "SESSION_SECRET=third-level-down\n",
      ".env": "DATABASE_URL=postgres://app:p%40ss-word-9@db.local/app?sslmode=require\n",
      ".npmrc": `//registry.local/:_auth=${Buffer.from("me:npm-pass-phrase").toString("base64")}\n//r/:_authToken=\${NPM_TOKEN}\n`,
    });
    const secrets = loadKnownSecrets(dir);
    for (const value of [
      PHRASE,
      "third-level-down",
      "p%40ss-word-9",
      "p@ss-word-9",
      "npm-pass-phrase",
    ]) {
      expect(secrets.mask(`<${value}>`)).toBe("<[redacted]>");
    }
    expect(secrets.mask("NPM_TOKEN on db.local")).toBe("NPM_TOKEN on db.local");
    expect(secrets.sources.map((s) => s.file).sort()).toEqual([
      ".env",
      ".npmrc",
      "a/b/c/.env",
      "apps/web/.env.local",
    ]);
  });

  it("uses the main checkout's .env from a worktree that has none", () => {
    const main = project({ ".gitignore": ".env\n.planlens/\n", ".env": `API_KEY=${PHRASE}\n` });
    const worktree = path.join(main.dir, "wt");
    main.git("worktree", "add", "-q", worktree);
    expect(existsSync(path.join(worktree, ".env"))).toBe(false);
    expect(loadKnownSecrets(worktree).mask(PHRASE)).toBe("[redacted]");
  });

  it("leaves ordinary settings and words alone, and names the secrets it cannot mask", () => {
    const { dir } = project({
      ".env": [
        "NODE_ENV=production",
        "PORT=30001234",
        "DEBUG=false",
        "POSTGRES_PASSWORD=postgres",
        "PIN_SECRET=1234",
        "SECRET_FILE=/run/secrets/database",
        "TOKEN_EXPIRES_IN=86400000",
        "AUTH_URL=https://login.example.com/oauth",
        "MONKEY=chimpanzee-one",
        `OTHER_KEY=\${API_KEY}`,
      ].join("\n"),
      ".env.example": "API_KEY=example-key-value\n",
      "node_modules/x/.env": "API_KEY=dependency-key\n",
    });
    const secrets = loadKnownSecrets(dir);
    const text =
      "production 30001234 false postgres 1234 /run/secrets/database 86400000 https://login.example.com/oauth chimpanzee-one example-key-value dependency-key";
    expect(secrets.mask(text)).toBe(text);
    expect(secrets.weakNames.sort()).toEqual(["PIN_SECRET", "POSTGRES_PASSWORD"]);
  });

  it("never leaves part of a secret that was cut off at the start", () => {
    const { dir } = project({ ".env": `API_KEY=${PHRASE}\n` });
    expect(maskOutputTail(dir, `x${PHRASE}${"y".repeat(20)}`, 25)).not.toContain("tea");
    expect(maskOutputTail(dir, "morning-tea yyyyy", 100)).toBe("[redacted] yyyyy");
    expect(maskOutputTail(dir, "中".repeat(50), 10)).toBe("中中中");
  });

  it("skips a .env that is a pipe instead of waiting for it", () => {
    const { dir } = project();
    execFileSync("mkfifo", [path.join(dir, ".env")]);
    const startedAt = Date.now();
    expect(loadKnownSecrets(dir).skipped).toEqual([".env"]);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});

describe("known secrets never reach what PlanLens writes", () => {
  const NODE = {
    id: "core",
    title: "Core",
    summary: "Core module",
    status: "in_progress",
    expectedFiles: ["src/core.ts"],
    verifyCmd: "npm test",
    assumptions: [],
  };

  function filesUnder(folder: string): string[] {
    if (!existsSync(folder)) return [];
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? filesUnder(path.join(folder, entry.name))
        : [path.join(folder, entry.name)],
    );
  }

  it("covers the journal, test results, hook output and the context pack", () => {
    const p = project({ ".env": `API_KEY=${PHRASE}\n`, "src/core.ts": "export const v = 2;\n" }, [
      NODE,
    ]);
    const outputs = [
      p.cli(["deadend", "add", `used ${PHRASE} directly`, "--reason", PHRASE]),
      p.cli(["rule", "set", `Never log ${PHRASE}`, "--quote", PHRASE, "--not-for", PHRASE]),
      p.cli([
        "run",
        "--all-changed",
        "--",
        "node",
        "-e",
        `console.log('${PHRASE}'.repeat(400));process.exit(1)`,
      ]),
      p.cli(["verify", "--node", "core", "--cmd", `echo ${PHRASE} && exit 1`]),
      p.cli(["hook", "post-tool"], {
        input: {
          hook_event_name: "PostToolUseFailure",
          tool_name: "Bash",
          tool_input: { command: `API_KEY=${PHRASE} npm test` },
          error: `Exit code 1\nbad key ${PHRASE}`,
          cwd: p.dir,
        },
      }),
      p.cli(["context", "--sync"]),
    ];
    expect(outputs.slice(0, 2).map((output) => output.status)).toEqual([0, 0]);
    for (const { stdout, stderr } of outputs.slice(0, 2)) {
      expect(stdout + stderr).not.toContain(PHRASE);
    }
    const session = p.cli(["hook", "session-start"], { input: { cwd: p.dir } });
    const resume = p.cli(["resume"]);
    expect(session.stdout).toContain("[redacted]");
    expect(session.stdout).not.toContain(PHRASE);
    expect(resume.stdout).not.toContain(PHRASE);

    const written = [...filesUnder(path.join(p.dir, ".planlens")), getJournalPath(p.dir)];
    expect(p.json<{ runs: unknown[] }>(".planlens/evidence.json").runs.length).toBe(3);
    for (const file of written) {
      expect(readFileSync(file, "utf8"), file).not.toContain(PHRASE);
      expect(statSync(file).mode & 0o077, file).toBe(file.endsWith("blueprint.json") ? 0o044 : 0);
    }
  });

  it("masks secrets that were already on disk before they reach an agent", () => {
    const p = project({}, [NODE]);
    p.cli(["deadend", "add", `old ${PHRASE}`, "--reason", "too slow"]);
    p.cli(["rule", "set", `Never print ${PHRASE}`]);
    expect(readFileSync(getJournalPath(p.dir), "utf8")).toContain(PHRASE);
    p.write(".env", `API_KEY=${PHRASE}\n`);
    expect(p.cli(["hook", "session-start"], { input: { cwd: p.dir } }).stdout).not.toContain(
      PHRASE,
    );
    for (const command of ["memory", "rule", "deadend"]) {
      const { stdout, status } = p.cli([command, "list"]);
      expect(status).toBe(0);
      expect(stdout).not.toContain(PHRASE);
    }
  });

  it("keeps a bounded number of test results per milestone", () => {
    const p = project({}, [NODE]);
    const run = (i: number, nodeId: string) => ({
      id: `r${nodeId}${i}`,
      nodeId,
      cmd: "npm test",
      exitCode: 0,
      durationMs: 1,
      finishedAt: new Date(1_700_000_000_000 + i).toISOString(),
      outputTail: "",
    });
    p.write(".planlens/evidence.json", {
      runs: [run(0, "quiet"), ...Array.from({ length: 60 }, (_, i) => run(i, "core"))],
    });
    p.cli(["verify", "--node", "core", "--cmd", "true"]);
    const { runs } = p.json<{ runs: Array<{ nodeId: string; cmd: string }> }>(
      ".planlens/evidence.json",
    );
    expect(runs.filter((r) => r.nodeId === "core")).toHaveLength(20);
    expect(runs.filter((r) => r.nodeId === "quiet")).toHaveLength(1);
    expect(runs.at(-1)?.cmd).toBe("true");
  });
});
