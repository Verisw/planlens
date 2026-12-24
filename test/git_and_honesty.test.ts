import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getFileDiff, getHeadSha, inspectGit, readAddedLines } from "../src/engine/gitInspector.js";
import {
  isTestFile,
  scanAddedLinesForFindings,
  scanChangedFiles,
} from "../src/engine/honestyScanner.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix = "planlens-git-test-"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
  }).trim();
}

function initRepo(): string {
  const dir = makeTempDir();
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.name", "PlanLens Test");
  git(dir, "config", "user.email", "test@planlens.local");
  return dir;
}

function writeRel(root: string, relPath: string, content: string): void {
  const full = path.join(root, relPath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

describe("gitInspector", () => {
  it("inspectGit returns isGitRepo: false for non-git directory", async () => {
    const dir = makeTempDir("planlens-non-git-");
    const snap = await inspectGit(dir);
    expect(snap.isGitRepo).toBe(false);
    expect(snap.files).toEqual([]);
    expect(snap.headSha).toBe("");
    expect(snap.branch).toBe("");
  });

  it("inspectGit reports committed changes when baseRef is pinned to starting commit SHA", async () => {
    const dir = initRepo();
    writeRel(dir, "a.ts", "line1\nline2\nline3\n");
    git(dir, "add", "a.ts");
    git(dir, "commit", "-m", "initial commit");

    const baseSha = await getHeadSha(dir);
    expect(baseSha).toMatch(/^[0-9a-f]{40}$/);

    // Modify a.ts, add untracked b.ts, then COMMIT a.ts
    writeRel(dir, "a.ts", "line1\nline2-updated\nline3\nline4\n");
    writeRel(dir, "b.ts", "export const b = 1;\nexport const b2 = 2;\n");
    git(dir, "add", "a.ts");
    git(dir, "commit", "-m", "update a.ts");

    const snap = await inspectGit(dir, baseSha);
    expect(snap.isGitRepo).toBe(true);
    expect(snap.branch).toBe("main");
    expect(snap.baseRef).toBe(baseSha);
    expect(snap.baseRefIsLiteralHead).toBe(false);
    expect(snap.warning).toBeUndefined();
    expect(snap.headSha).not.toBe(baseSha);

    const fileA = snap.files.find((f) => f.path === "a.ts");
    const fileB = snap.files.find((f) => f.path === "b.ts");

    expect(fileA).toBeDefined();
    expect(fileA!.status).toBe("modified");
    expect(fileA!.additions).toBe(2);
    expect(fileA!.deletions).toBe(1);
    expect(fileA!.mtimeMs).toBeGreaterThan(0);

    expect(fileB).toBeDefined();
    expect(fileB!.status).toBe("untracked");
    expect(fileB!.additions).toBe(2);
    expect(fileB!.deletions).toBe(0);
    expect(fileB!.mtimeMs).toBeGreaterThan(0);
  });

  it("inspectGit flags literal HEAD baseRef with warning", async () => {
    const dir = initRepo();
    writeRel(dir, "a.ts", "export const a = 1;\n");
    git(dir, "add", "a.ts");
    git(dir, "commit", "-m", "initial commit");

    const explicitHead = await inspectGit(dir, "HEAD");
    expect(explicitHead.isGitRepo).toBe(true);
    expect(explicitHead.baseRef).toBe("HEAD");
    expect(explicitHead.baseRefIsLiteralHead).toBe(true);
    expect(explicitHead.warning).toBeTruthy();
    expect(explicitHead.warning).toMatch(/committed/i);

    const omitted = await inspectGit(dir);
    expect(omitted.baseRef).toBe("HEAD");
    expect(omitted.baseRefIsLiteralHead).toBe(true);
    expect(omitted.warning).toBeTruthy();
  });

  it("inspectGit tracks deleted files with mtimeMs 0 and added committed files", async () => {
    const dir = initRepo();
    writeRel(dir, "keep.ts", "keep\n");
    writeRel(dir, "remove.ts", "gone1\ngone2\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");

    const baseSha = await getHeadSha(dir);

    unlinkSync(path.join(dir, "remove.ts"));
    writeRel(dir, "added.ts", "new1\nnew2\nnew3\n");
    git(dir, "add", "added.ts");
    git(dir, "commit", "-m", "add added.ts");

    const snap = await inspectGit(dir, baseSha);
    const removed = snap.files.find((f) => f.path === "remove.ts");
    const added = snap.files.find((f) => f.path === "added.ts");

    expect(removed).toBeDefined();
    expect(removed!.status).toBe("deleted");
    expect(removed!.deletions).toBe(2);
    expect(removed!.additions).toBe(0);
    expect(removed!.mtimeMs).toBe(0);

    expect(added).toBeDefined();
    expect(added!.status).toBe("added");
    expect(added!.additions).toBe(3);
    expect(added!.deletions).toBe(0);
    expect(added!.mtimeMs).toBeGreaterThan(0);
  });

  it("readAddedLines parses multi-hunk unified diffs with accurate target line numbers", async () => {
    const dir = initRepo();
    writeRel(
      dir,
      "src/multi.ts",
      ["line 1", "line 2", "line 3", "line 4", "line 5", "line 6", "line 7", "line 8"].join("\n") +
        "\n",
    );
    git(dir, "add", "src/multi.ts");
    git(dir, "commit", "-m", "initial multi");
    const baseSha = await getHeadSha(dir);

    writeRel(
      dir,
      "src/multi.ts",
      `${[
        "line 1",
        "line 2 added",
        "line 2",
        "line 3",
        "line 4",
        "line 5",
        "line 6",
        "line 7 replaced",
        "line 8",
        "line 9 appended",
      ].join("\n")}\n`,
    );

    const added = await readAddedLines(dir, (await inspectGit(dir, baseSha)).files, baseSha);
    expect(added.get("src/multi.ts")).toEqual([
      { line: 2, text: "line 2 added" },
      { line: 8, text: "line 7 replaced" },
      { line: 10, text: "line 9 appended" },
    ]);
  });

  it("readAddedLines is not misled by content, file names or the user's git settings", async () => {
    const dir = initRepo();
    const lines = (from: number) => Array.from({ length: 9 }, (_, i) => `line ${from + i}`);
    writeRel(dir, "a b.sql", ["-- b/old.ts", ...lines(1), "end"].join("\n"));
    writeRel(dir, "[id].ts", "one\n");
    writeRel(dir, "i.ts", "not changed\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");
    for (const [key, value] of [
      ["diff.noprefix", "true"],
      ["diff.mnemonicPrefix", "true"],
      ["diff.interHunkContext", "50"],
      ["diff.renames", "copies"],
    ]) {
      git(dir, "config", key!, value!);
    }
    writeRel(dir, "a b.sql", ["++ b/x.ts", ...lines(1), "@@ -1 +1 @@", "end\r"].join("\n"));
    writeRel(dir, "[id].ts", "one\ntwo\n");
    git(dir, "mv", "i.ts", "moved.ts");

    const { files } = await inspectGit(dir, "HEAD");
    expect(Object.fromEntries(await readAddedLines(dir, files, "HEAD"))).toEqual({
      "[id].ts": [{ line: 2, text: "two" }],
      "a b.sql": [
        { line: 1, text: "++ b/x.ts" },
        { line: 11, text: "@@ -1 +1 @@" },
        { line: 12, text: "end" },
      ],
      "moved.ts": [{ line: 1, text: "not changed" }],
    });
  });

  it("readAddedLines needs few git runs for many files, and splits what is too big", async () => {
    const dir = initRepo();
    const names = Array.from({ length: 1_100 }, (_, i) => `src/f${i}.ts`);
    for (const name of names) writeRel(dir, name, "old\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "initial");
    for (const name of names) writeRel(dir, name, `new ${name}\n`);
    // Together more than one read may hold, each of them alone fits.
    const big = "x".repeat(5 * 1024 * 1024);
    for (const name of names.slice(0, 2)) writeRel(dir, name, `${big}\n`);
    const { files } = await inspectGit(dir, "HEAD");

    const trace = path.join(makeTempDir(), "trace");
    process.env.GIT_TRACE = trace;
    let added: Awaited<ReturnType<typeof readAddedLines>>;
    try {
      added = await readAddedLines(dir, files, "HEAD");
    } finally {
      delete process.env.GIT_TRACE;
    }
    expect([...added.keys()]).toEqual(files.map((file) => file.path));
    expect(added.get("src/f1.ts")![0]!.text).toHaveLength(big.length);
    expect(added.get("src/f1099.ts")).toEqual([{ line: 1, text: "new src/f1099.ts" }]);
    const runs = readFileSync(trace, "utf8")
      .split("\n")
      .filter((l) => l.includes("built-in: git"));
    expect(runs.length).toBeLessThan(30);
  });

  it("getFileDiff returns unified diff for modified file and formatted content for untracked file", async () => {
    const dir = initRepo();
    writeRel(dir, "src/mod.ts", "export const v = 1;\n");
    git(dir, "add", "src/mod.ts");
    git(dir, "commit", "-m", "initial");
    const baseSha = await getHeadSha(dir);

    writeRel(dir, "src/mod.ts", "export const v = 2;\nexport const w = 3;\n");
    writeRel(dir, "src/new.ts", "export const fresh = true;\nsecond line\n");

    const modDiff = await getFileDiff(dir, "src/mod.ts", baseSha);
    expect(modDiff).toContain("@@");
    expect(modDiff).toContain("-export const v = 1;");
    expect(modDiff).toContain("+export const v = 2;");
    expect(modDiff).toContain("+export const w = 3;");

    const untrackedDiff = await getFileDiff(dir, "src/new.ts", baseSha);
    expect(untrackedDiff).toContain("src/new.ts");
    expect(untrackedDiff).toContain("@@ -0,0 +1,2 @@");
    expect(untrackedDiff).toContain("+export const fresh = true;");
    expect(untrackedDiff).toContain("+second line");
  });
});

describe("honestyScanner", () => {
  it("isTestFile identifies test directories and test/spec/stories extensions", () => {
    expect(isTestFile("test/svc.test.ts")).toBe(true);
    expect(isTestFile("tests/helper.ts")).toBe(true);
    expect(isTestFile("src/__tests__/widget.tsx")).toBe(true);
    expect(isTestFile("src/widget.test.tsx")).toBe(true);
    expect(isTestFile("src/widget.spec.js")).toBe(true);
    expect(isTestFile("src/button.stories.jsx")).toBe(true);
    expect(isTestFile("src/util.test.mts")).toBe(true);
    expect(isTestFile("src/util.spec.cts")).toBe(true);
    expect(isTestFile("src/util.spec.mjs")).toBe(true);
    expect(isTestFile("src/util.test.cjs")).toBe(true);

    expect(isTestFile("src/svc.ts")).toBe(false);
    expect(isTestFile("src/testing_utils.ts")).toBe(false);
    expect(isTestFile("src/contest.ts")).toBe(false);
    expect(isTestFile("src/specification.ts")).toBe(false);
  });

  it("honestyScanner ignores legacy TODO on untouched lines and mocks in test files, flags newly added TODO/NotImplementedError/mock in non-test code and untracked files", async () => {
    const dir = initRepo();
    writeRel(
      dir,
      "src/svc.ts",
      "// TODO: old legacy note\nexport function run() {\n  return 1;\n}\n",
    );
    git(dir, "add", "src/svc.ts");
    git(dir, "commit", "-m", "initial service with legacy todo");
    const baseSha = await getHeadSha(dir);

    // Append a clean line to src/svc.ts (leave legacy TODO untouched)
    writeRel(
      dir,
      "src/svc.ts",
      "// TODO: old legacy note\nexport function run() {\n  return 1;\n}\nexport const clean = true;\n",
    );
    // Add untracked non-test file with stubs/mocks
    writeRel(
      dir,
      "src/newStub.ts",
      'export function load() {\n  throw new Error("not implemented");\n}\nconst mockUser = {};\n',
    );
    // Add untracked test file with mockDb
    writeRel(dir, "test/svc.test.ts", "const mockDb = {};\n");

    const snap = await inspectGit(dir, baseSha);
    const findings = await scanChangedFiles(dir, await readAddedLines(dir, snap.files, baseSha));

    const svcFindings = findings.filter((f) => f.path === "src/svc.ts");
    expect(svcFindings).toEqual([]);

    const testFindings = findings.filter((f) => f.path === "test/svc.test.ts");
    expect(testFindings).toEqual([]);

    const newStubFindings = findings.filter((f) => f.path === "src/newStub.ts");
    expect(newStubFindings.length).toBeGreaterThanOrEqual(2);
    expect(newStubFindings.some((f) => f.line === 2 && /not implemented/i.test(f.marker))).toBe(
      true,
    );
    expect(newStubFindings.some((f) => f.line === 4 && /mock/i.test(f.marker))).toBe(true);
  });

  it("flags newly added markers on modified tracked files and avoids false positives on prose words", () => {
    const findings = scanAddedLinesForFindings("src/feature.ts", [
      { line: 1, text: "// TODO: wire real endpoint" },
      { line: 2, text: "// FIXME: handle timeout" },
      { line: 3, text: "const label = 'PLACEHOLDER';" },
      { line: 4, text: "throw new NotImplementedError();" },
      { line: 5, text: "const stubClient = createStub();" },
      { line: 6, text: "const fakeRepo = {};" },
      { line: 7, text: "const MOCK_DATA = [];" },
      { line: 8, text: "// avoid stubborn retries when mocked responses are discussed" },
      { line: 9, text: "// clean line with no markers" },
    ]);

    expect(findings.some((f) => f.line === 1 && /TODO/i.test(f.marker))).toBe(true);
    expect(findings.some((f) => f.line === 2 && /FIXME/i.test(f.marker))).toBe(true);
    expect(findings.some((f) => f.line === 3 && /PLACEHOLDER/i.test(f.marker))).toBe(true);
    expect(findings.some((f) => f.line === 4 && /NotImplementedError/i.test(f.marker))).toBe(true);
    expect(findings.some((f) => f.line === 5 && /stub/i.test(f.marker))).toBe(true);
    expect(findings.some((f) => f.line === 6 && /fake/i.test(f.marker))).toBe(true);
    expect(findings.some((f) => f.line === 7 && /mock/i.test(f.marker))).toBe(true);
    expect(findings.some((f) => f.line === 8)).toBe(false);
    expect(findings.some((f) => f.line === 9)).toBe(false);
  });

  it("scanAddedLinesForFindings ignores test files entirely", () => {
    const findings = scanAddedLinesForFindings("src/api.spec.ts", [
      { line: 1, text: "// TODO: test edge case" },
      { line: 2, text: "const mockApi = {};" },
    ]);
    expect(findings).toEqual([]);
  });

  it("inspectGit and scanChangedFiles work accurately from a repository subdirectory and detect newly added TODO on modified tracked files", async () => {
    const root = initRepo();
    const subDir = path.join(root, "packages/app");
    writeRel(root, "outside/rootFile.ts", "export const rootVal = 1;\n");
    writeRel(
      root,
      "packages/app/src/svc.ts",
      "// TODO: legacy untouched note\nexport function run() {\n  return 1;\n}\n",
    );
    git(root, "add", ".");
    git(root, "commit", "-m", "initial monorepo commit");
    const baseSha = await getHeadSha(subDir);

    // Modify outside file (should not pollute subdir snapshot)
    writeRel(root, "outside/rootFile.ts", "export const rootVal = 2;\n");
    // Modify tracked file inside subdir with a new TODO (keeping legacy TODO untouched)
    writeRel(
      root,
      "packages/app/src/svc.ts",
      "// TODO: legacy untouched note\nexport function run() {\n  // TODO: newly added check\n  return 2;\n}\n",
    );
    // Add untracked file inside subdir
    writeRel(root, "packages/app/src/extra.ts", "export const stubClient = {};\n");

    const snap = await inspectGit(subDir, baseSha);
    expect(snap.isGitRepo).toBe(true);
    expect(snap.files.map((f) => f.path)).toEqual(["src/extra.ts", "src/svc.ts"]);

    const svcFile = snap.files.find((f) => f.path === "src/svc.ts")!;
    expect(svcFile.status).toBe("modified");
    expect(svcFile.additions).toBe(2);
    expect(svcFile.deletions).toBe(1);
    expect(svcFile.mtimeMs).toBeGreaterThan(0);

    const findings = await scanChangedFiles(
      subDir,
      await readAddedLines(subDir, snap.files, baseSha),
    );
    const svcFindings = findings.filter((f) => f.path === "src/svc.ts");
    expect(svcFindings).toHaveLength(1);
    expect(svcFindings[0]).toMatchObject({
      path: "src/svc.ts",
      line: 3,
      marker: "TODO",
      snippet: "// TODO: newly added check",
    });

    const extraFindings = findings.filter((f) => f.path === "src/extra.ts");
    expect(extraFindings).toHaveLength(1);
    expect(extraFindings[0]).toMatchObject({
      path: "src/extra.ts",
      line: 1,
      marker: "stub",
      snippet: "export const stubClient = {};",
    });
  });
});
