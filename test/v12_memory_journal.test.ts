import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { withFileLock } from "../src/engine/fileStore.js";
import {
  appendJournalEvents,
  getJournalPath,
  getLocalJournalPath,
  readJournal,
} from "../src/engine/journal.js";
import { redactSecrets } from "../src/engine/secretPatterns.js";

const FILE_STORE = path.join(inject("compiledDir"), "engine", "fileStore.js");
const dirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function initRepo(): string {
  const dir = makeTempDir("planlens-journal-");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  writeFileSync(path.join(dir, "a.txt"), "a");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

const failed = (text: string, nodeId?: string) => ({
  kind: "attempt" as const,
  source: "agent" as const,
  result: "failed" as const,
  text,
  files: [],
  ...(nodeId ? { nodeId } : {}),
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("memory journal storage", () => {
  it("is shared across worktrees and survives removing the one that wrote it", () => {
    const main = initRepo();
    const holder = makeTempDir("planlens-wt-");
    const a = path.join(holder, "a");
    const b = path.join(holder, "b");
    git(main, "worktree", "add", "-q", a, "-b", "feat-a");
    appendJournalEvents(a, [failed("tried polling")]);
    git(main, "worktree", "add", "-q", b, "-b", "feat-b");

    const fromB = readJournal(b).entries;
    expect(fromB).toHaveLength(1);
    expect(fromB[0]!.event).toMatchObject({ branch: "feat-a", worktree: "a" });

    git(main, "worktree", "remove", a);
    expect(readJournal(b).entries).toHaveLength(1);
    expect(git(b, "status", "--porcelain")).toBe("");
  });

  it("keeps projects in sub-folders of one repository apart", () => {
    const main = initRepo();
    const web = path.join(main, "web");
    const api = path.join(main, "api");
    execFileSync("mkdir", [web, api]);
    appendJournalEvents(web, [failed("web only")]);
    expect(readJournal(web).entries).toHaveLength(1);
    expect(readJournal(api).entries).toHaveLength(0);
    expect(readJournal(main).entries).toHaveLength(0);
  });

  it("falls back to an ignored local file outside git", () => {
    const dir = makeTempDir("planlens-nogit-");
    appendJournalEvents(dir, [failed("x")]);
    expect(getJournalPath(dir)).toBe(getLocalJournalPath(dir));
    expect(existsSync(path.join(dir, ".planlens", "memory", ".gitignore"))).toBe(true);
    expect(readJournal(dir).entries).toHaveLength(1);
  });

  it("falls back locally when the git directory is not writable, and merges on read", () => {
    const main = initRepo();
    writeFileSync(path.join(main, ".git", "planlens"), "blocks the folder");
    appendJournalEvents(main, [failed("sandboxed")]);
    expect(existsSync(getLocalJournalPath(main))).toBe(true);
    expect(git(main, "status", "--porcelain")).toBe("");
    rmSync(path.join(main, ".git", "planlens"));
    appendJournalEvents(main, [failed("shared")]);
    expect(readJournal(main).entries.map((e) => (e.event as { text: string }).text)).toEqual([
      "sandboxed",
      "shared",
    ]);
  });

  it("skips damaged lines, counts them, and never glues onto a half-written one", () => {
    const main = initRepo();
    appendJournalEvents(main, [failed("one")]);
    appendFileSync(getJournalPath(main), '{"id":"half","at":"20');
    appendJournalEvents(main, [failed("two")]);
    const read = readJournal(main);
    expect(read.badLineCount).toBe(1);
    expect(read.entries).toHaveLength(2);
  });

  it("deduplicates by id, and withdrawing a withdrawal restores the record", () => {
    const main = initRepo();
    appendJournalEvents(main, [
      { ...failed("a"), id: "same", at: "2026-01-01T00:00:00.000Z" },
      { ...failed("a"), id: "same", at: "2026-01-01T00:00:00.000Z" },
      {
        kind: "retract",
        source: "human",
        targetId: "same",
        id: "r1",
        at: "2026-01-02T00:00:00.000Z",
      },
    ]);
    expect(readJournal(main).entries).toHaveLength(1);
    expect(readJournal(main).entries[0]!.retracted?.retractId).toBe("r1");
    appendJournalEvents(main, [{ kind: "retract", source: "human", targetId: "r1" }]);
    expect(readJournal(main).entries[0]!.retracted).toBeUndefined();
  });

  it("marks a failure as resolved only by a later success on the same milestone", () => {
    const main = initRepo();
    appendJournalEvents(main, [
      { ...failed("first", "n1"), id: "f1", at: "2026-01-01T00:00:00.000Z" },
      { ...failed("other", "n2"), id: "f2", at: "2026-01-01T00:00:01.000Z" },
      { ...failed("ok", "n1"), result: "worked", id: "w1", at: "2026-01-02T00:00:00.000Z" },
      { ...failed("again", "n1"), id: "f3", at: "2026-01-03T00:00:00.000Z" },
    ]);
    const resolved = readJournal(main)
      .entries.filter((e) => e.resolvedBy)
      .map((e) => e.event.id);
    expect(resolved).toEqual(["f1"]);
  });

  it("reopens earlier failures, not earlier send-backs, when accepted work is sent back", () => {
    const main = initRepo();
    const signoff = (id: string, action: "accepted" | "rework", day: number) => ({
      kind: "signoff" as const,
      source: "human" as const,
      id,
      action,
      nodeId: "n1",
      title: "Milestone",
      at: `2026-01-0${day}T00:00:00.000Z`,
    });
    appendJournalEvents(main, [
      signoff("r1", "rework", 1),
      { ...failed("first", "n1"), id: "f1", at: "2026-01-02T00:00:00.000Z" },
      signoff("a1", "accepted", 3),
      signoff("r2", "rework", 4),
    ]);
    const open = readJournal(main)
      .entries.filter((e) => !e.resolvedBy)
      .map((e) => e.event.id);
    expect(open).toEqual(["f1", "a1", "r2"]);
  });

  it("removes credentials from every free-text field before writing", () => {
    const main = initRepo();
    const key = `sk-${"a1B2".repeat(8)}`;
    appendJournalEvents(main, [
      { ...failed(`used ${key}`), reason: "password: hunter2secret", files: [`src/${key}.ts`] },
      {
        kind: "decision",
        source: "human",
        change: "changed",
        assumptionId: "a",
        nodeId: "n",
        statement: `s ${key}`,
        statementHash: "h",
        action: "approve",
        selectedOption: key,
        note: key,
        previous: { action: "reject", note: key },
      },
      { kind: "retract", source: "human", targetId: "x", reason: key },
    ]);
    const raw = readFileSync(getJournalPath(main), "utf8");
    expect(raw).not.toContain(key);
    expect(raw).not.toContain("hunter2secret");
  });
});

describe("credential redaction", () => {
  // Assembled at runtime so secret scanners do not flag this file.
  const mixed = "a1B2".repeat(9);
  const hidden: Array<[string, string]> = [
    ["password: hunter2secret", "password: [redacted]"],
    ["密码是 Passw0rd!", "密码是 [redacted]"],
    ["口令：abc12345，之后登录失败", "口令：[redacted]，之后登录失败"],
    ["密码为abc12345时登录失败", "密码为[redacted]时登录失败"],
    ["(password: hunter2secret).", "(password: [redacted])."],
    ["DB_PASSWORD=letmein npm start", "DB_PASSWORD=[redacted] npm start"],
    ['password = "letmein"', 'password = "[redacted]"'],
    ["login --password hunter2secret --force", "login --password [redacted] --force"],
    ['{"api_key": "9f8e7d6c5b4a", "n": 1}', '{"api_key": "[redacted]", "n": 1}'],
    ['{\\"token\\":\\"9f8e7d6c5b4a\\"}', '{\\"token\\":\\"[redacted]\\"}'],
    ['password: "p4ss,w;rd9"', 'password: "[redacted]"'],
    ["GET /x?token=abc123xyz&user=bob", "GET /x?token=[redacted]&user=bob"],
    ["Authorization: Bearer abc123def456", "Authorization: Bearer [redacted]"],
    ["Authorization: Basic dXNlcjpwYXNz", "Authorization: Basic [redacted]"],
    ["postgres://u:p4ssw0rd@db/x", "postgres://u:[redacted]@db/x"],
    ["redis://:p4ssw0rd@db", "redis://:[redacted]@db"],
    [`secret_key: ${"aB3/dE+f".repeat(5)}`, "secret_key: [redacted]"],
    [`sk-proj-${mixed} leaked`, "[redacted] leaked"],
    [`sk_live_${mixed}`, "[redacted]"],
    [`ghp_${mixed}`, "[redacted]"],
    [`github_pat_${mixed}`, "[redacted]"],
    [`glpat-${mixed}`, "[redacted]"],
    [`xoxb-${"12-".repeat(6)}ab`, "[redacted]"],
    [`npm_${mixed}`, "[redacted]"],
    [`AKIA${"A1B2".repeat(4)}`, "[redacted]"],
    [`AIza${mixed}`, "[redacted]"],
    [`eyJ${mixed}.${mixed}.${mixed}`, "[redacted]"],
    [`-----BEGIN RSA PRIVATE KEY-----\n${mixed}`, "[redacted]"],
  ];
  it.each(hidden)("hides the credential in %s", (text, expected) => {
    expect(redactSecrets(text)).toBe(expected);
    expect(redactSecrets(expected)).toBe(expected);
  });

  it.each([
    "密码为空时登录按钮没有禁用",
    "密钥是从环境变量读取的方案试过不行",
    "把 token 预算调到 2400，密码框改成圆角",
    "token 是 128000，密码: 8-64 characters",
    "src/db/pk_constraints_migration_v2.ts",
    "npm_config_registry",
    "github_pat_migration_v2_rollout_plan",
    "commit 3a6e9154e7de18e19f6aee4e5f4c02854468adeb",
    "basic authentication was removed, bearer authentication is required",
    "Authorization: Basic Authentication",
    "the secret is base64-encoded, token: AES-256-GCM or HS256",
    "API key: rotate every 90 days",
    "token: string | undefined; password: String!",
    "if (token === undefined || token === 'refresh') return",
    "password=process.env.DB_PASSWORD token = getToken2()",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax is the point
    "password=${DB_PASSWORD1} token=$API_TOKEN1 secret=%SECRET1%",
    '"password": "<your-password-1>", token=null, password=******',
    "private key: ~/.ssh/id_ed25519, secret: config/db2/prod.yaml",
    "secret: https://vault.example.com/v1/data2",
    "token: 2026-12-22, access key: accessKeyV2",
  ])("leaves ordinary text alone: %s", (text) => {
    expect(redactSecrets(text)).toBe(text);
  });

  it("stays fast on huge hostile input", () => {
    const main = initRepo();
    const startedAt = Date.now();
    for (const chunk of ["eyJ-", "password ", "-----BEGIN A", "a://:", "token=", "sk-", "密码"]) {
      appendJournalEvents(main, [failed(chunk.repeat(200_000))]);
    }
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});

describe("cross-process file lock", () => {
  it("does not lose updates when several processes write at once", async () => {
    const dir = makeTempDir("planlens-lock-");
    const file = path.join(dir, "n.json");
    writeFileSync(file, "0");
    const script = `
      import { readFileSync, writeFileSync } from "node:fs";
      import { withFileLock } from ${JSON.stringify(FILE_STORE)};
      const f = process.argv[1];
      for (let i = 0; i < 40; i++) withFileLock(f, () => writeFileSync(f, String(Number(readFileSync(f, "utf8")) + 1)));
    `;
    const codes = await Promise.all(
      Array.from(
        { length: 4 },
        () =>
          new Promise((resolve) => {
            spawn(process.execPath, ["--input-type=module", "-e", script, file], {
              stdio: "inherit",
            }).on("exit", resolve);
          }),
      ),
    );
    expect(codes).toEqual([0, 0, 0, 0]);
    expect(readFileSync(file, "utf8")).toBe("160");
  });

  it("takes over a lock left by a dead process", () => {
    const dir = makeTempDir("planlens-lock-");
    const file = path.join(dir, "n.json");
    writeFileSync(`${file}.lock`, "999999");
    const startedAt = Date.now();
    expect(withFileLock(file, () => 7)).toBe(7);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it("recovers when the process clearing a dead lock died as well", () => {
    const file = path.join(makeTempDir("planlens-lock-"), "n.json");
    writeFileSync(`${file}.lock`, "999999");
    writeFileSync(`${file}.lock.takeover`, "999999");
    const startedAt = Date.now();
    expect(withFileLock(file, () => 7)).toBe(7);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(existsSync(`${file}.lock.takeover`)).toBe(false);
  });

  it("never deletes the fresh lock a rival took while it was judging the dead one", () => {
    const file = path.join(makeTempDir("planlens-lock-"), "n.json");
    const lock = `${file}.lock`;
    const seen: string[] = [];
    let rivalChecks = 0;
    writeFileSync(lock, "999999");
    vi.spyOn(process, "kill").mockImplementation((pid) => {
      if (pid === 999999) {
        writeFileSync(lock, "1-rival");
        throw Object.assign(new Error("No such process"), { code: "ESRCH" });
      }
      rivalChecks += 1;
      if (rivalChecks === 2) {
        seen.push(readFileSync(lock, "utf8"));
        rmSync(lock);
      }
      return true;
    });
    withFileLock(file, () => seen.push("work"));
    expect(seen).toEqual(["1-rival", "work"]);
  });

  it("leaves a lock alone that another process took over during a long pause", () => {
    const file = path.join(makeTempDir("planlens-lock-"), "n.json");
    withFileLock(file, () => writeFileSync(`${file}.lock`, "1-rival"));
    expect(readFileSync(`${file}.lock`, "utf8")).toBe("1-rival");
  });
});
