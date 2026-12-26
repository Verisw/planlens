import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findWork, type OtherWork, placeWork } from "../src/engine/otherWork.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

const LOGIN = { id: "login", title: "登录", summary: "", expectedFiles: ["src/login/**"] };
const ORDERS = { id: "orders", title: "订单", summary: "", expectedFiles: ["src/orders/**"] };
const HOUR = 60 * 60 * 1000;

let project: TestProject;
let server: Awaited<ReturnType<typeof startServer>> | undefined;
beforeEach(() => {
  project = createProject([LOGIN, ORDERS]);
  project.write(".gitignore", ".planlens/\n.registry.json\n.worktrees/\n");
  save("src/login/index.ts", "worktrees are ignored");
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  project.remove();
});

/** Commits one file, in the project or in one of its worktrees. */
function save(file: string, message: string, folder = project.dir, at?: Date): void {
  const target = path.join(folder, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `export const said = ${JSON.stringify(message)};\n`);
  if (at) vi.stubEnv("GIT_COMMITTER_DATE", at.toISOString());
  project.git("-C", folder, "add", ".");
  project.git("-C", folder, "commit", "-m", message);
  if (at) vi.unstubAllEnvs();
}
/** A worktree inside of the project, where agents like to put them. */
function branchOff(branch: string, from = "HEAD"): string {
  const folder = path.join(project.dir, ".worktrees", branch.replace("/", "-"));
  project.git("worktree", "add", "-q", "-b", branch, folder, from);
  return folder;
}
const read = async (root = project.dir): Promise<OtherWork[]> =>
  placeWork((await findWork(root)).work, [LOGIN, ORDERS]);
const brief = async () =>
  (await read()).map(({ name, title, nodeIds }) => [name, title, nodeIds.join()]);

describe("work on another branch", () => {
  it("is listed with what it is about and the parts it changes", async () => {
    expect(await read()).toEqual([]);
    save("src/orders/export.ts", "feat(orders): 订单能导出表格", branchOff("feat/export"));
    const [item, ...others] = await read();
    expect(others).toEqual([]);
    expect(item).toMatchObject({ name: "feat/export", title: "订单能导出表格" });
    expect(item!.nodeIds).toEqual(["orders"]);
    expect(Date.now() - Date.parse(item!.at)).toBeLessThan(HOUR);
    expect(item!.openFiles).toBeUndefined();

    project.git("merge", "-q", "feat/export");
    expect(await read()).toEqual([]);
  });

  it("counts for the branch it was done on, not for those that were cut from it", async () => {
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
    const first = branchOff("feat/sms");
    save("src/login/sms.ts", "短信登录", first, minutesAgo(9));
    const next = branchOff("feat/report", "feat/sms");
    branchOff("feat/begun", "feat/sms");
    expect(await brief()).toEqual([["feat/sms", "短信登录", "login"]]);

    save("src/orders/report.ts", "日报", next, minutesAgo(7));
    save("src/login/code.ts", "验证码", first, minutesAgo(5));
    expect(await brief()).toEqual([
      ["feat/sms", "验证码", "login"],
      ["feat/report", "日报", "orders"],
    ]);

    // Rebased, its commits are others than those that were made on it.
    project.git("-C", next, "rebase", "-q", "feat/sms");
    expect(await brief()).toContainEqual(["feat/report", "日报", "orders"]);
  });

  it("is not what others did and this computer only pulled", async () => {
    const theirs = `${project.dir}-theirs`;
    project.git("clone", "-q", project.dir, theirs);
    try {
      for (const [key, value] of [
        ["user.name", "Colleague"],
        ["user.email", "c@example.com"],
      ]) {
        project.git("-C", theirs, "config", key!, value!);
      }
      save("src/orders/list.ts", "同事做的列表", theirs);
      project.git("checkout", "-q", "-b", "feat/mine");
      project.git("fetch", "-q", theirs, "main:main");
      expect(await read()).toEqual([]);
    } finally {
      rmSync(theirs, { recursive: true, force: true });
    }
  });

  it("is over once it was merged, also without its commits", async () => {
    save("src/orders/export.ts", "导出", branchOff("feat/export"));
    project.git("merge", "-q", "--squash", "feat/export");
    project.git("commit", "-m", "导出 (squashed)");
    save("src/orders/export.ts", "这里又改了");
    expect(await read()).toEqual([]);
  });

  it("is not what was left lying about long ago", async () => {
    const longAgo = new Date(Date.now() - 10 * 24 * HOUR);
    save("src/orders/old.ts", "没做完的", branchOff("feat/old"), longAgo);
    expect(await read()).toEqual([]);
  });

  it("is found from a worktree and in a project that is only a folder of the repository", async () => {
    const other = branchOff("feat/util");
    save("pkg/deep/util.ts", "chore: 换个写法", other);
    save("src/login/a.ts", "登录", branchOff("feat/login"));
    const inFolder = placeWork((await findWork(path.join(project.dir, "pkg/deep"))).work, [
      { id: "util", expectedFiles: ["util.ts"] },
    ]);
    expect(inFolder.map(({ name, nodeIds }) => [name, nodeIds])).toEqual([["feat/util", ["util"]]]);
    save("src/login/b.ts", "主干也往前走了");
    expect((await read(other)).map(({ name }) => name).sort()).toEqual(["feat/login", "main"]);
  });
});

describe("what somebody writes in another worktree right now", () => {
  it("shows before anything is committed", async () => {
    const folder = branchOff("fix/login");
    const file = path.join(folder, "src/login/index.ts");
    writeFileSync(file, "export const fixed = 1;\n");
    writeFileSync(path.join(folder, "src/login/more.ts"), "export const more = 1;\n");
    const [item] = await read();
    expect(item).toMatchObject({ name: "fix/login", openFiles: 2, nodeIds: ["login"] });
    expect(item!.title).toBeUndefined();

    save("src/orders/list.ts", "列表", folder);
    writeFileSync(file, "export const fixed = 2;\n");
    const [both] = await read();
    expect(both).toMatchObject({ title: "列表", openFiles: 1, nodeIds: ["login", "orders"] });
  });

  it("is not what an agent forgot there", async () => {
    const folder = branchOff("agent-1");
    const file = path.join(folder, "src/login/index.ts");
    writeFileSync(file, "export const left = 1;\n");
    const before = new Date(Date.now() - HOUR);
    utimesSync(file, before, before);
    expect(await read()).toEqual([]);
  });

  it("has the name of its folder where no branch is checked out", async () => {
    const folder = path.join(project.dir, ".worktrees", "try-out");
    project.git("worktree", "add", "-q", "--detach", folder);
    writeFileSync(path.join(folder, "src/login/index.ts"), "export const tried = 1;\n");
    expect(await read()).toMatchObject([{ name: "try-out", openFiles: 1 }]);
  });
});

describe("the service", () => {
  it("tells the page, and takes nothing done in a worktree inside for a change here", async () => {
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    const folder = branchOff("feat/export");
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const state = async () =>
      (await (await fetch(`${server!.url}/api/state`)).json()) as {
        otherWork: OtherWork[];
        live: { recentActivity: Array<{ path?: string }> };
      };
    expect((await state()).otherWork).toEqual([]);
    writeFileSync(path.join(folder, "src/login/index.ts"), "export const other = 1;\n");
    project.write("src/login/index.ts", "export const own = 1;\n");
    await vi.waitFor(
      async () => {
        const { live } = await state();
        expect(live.recentActivity.map((event) => event.path)).toContain("src/login/index.ts");
      },
      { timeout: 10_000, interval: 200 },
    );
    const { otherWork, live } = await state();
    const byName = [...otherWork].sort((a, b) => a.name.localeCompare(b.name));
    expect(byName).toMatchObject([
      { name: "feat/export", nodeIds: ["login"] },
      { name: "main", isHere: true, openFiles: 1, nodeIds: ["login"] },
    ]);
    const paths = live.recentActivity.map((event) => event.path ?? "");
    expect(paths.filter((file) => file.startsWith(".worktrees"))).toEqual([]);
  });
});

it("says nothing without git", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const folder = mkdtempSync(path.join(tmpdir(), "planlens-nogit-"));
  expect(await findWork(folder)).toEqual({ work: [], nested: [], crews: [] });
  rmSync(folder, { recursive: true, force: true });
});
