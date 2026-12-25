import { chmodSync, mkdirSync, readdirSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findAlike, renderAlike } from "../src/engine/alike.js";
import type { TerminalName } from "../src/engine/hookInstall.js";
import { answerSessionHook, answerToolHook } from "../src/engine/sessionDelivery.js";
import { SESSIONS_FOLDER } from "../src/engine/sessionState.js";
import { createProject, type TestProject } from "./support/project.js";

/** `about` as a comment above enough code to tell what it is going to be. */
const source = (about: string, ...names: string[]) =>
  [
    `/** ${about} */`,
    ...names.flatMap((name) => [
      `export function ${name}(input: string) {`,
      "  return input;",
      "}",
    ]),
    "",
  ].join("\n");

const THERE: Record<string, string> = {
  "src/orders/export.ts": source(
    "Writes orders into a spreadsheet, one line for each, with a heading above every column.",
    "writeSheet",
    "headingOf",
    "lineOf",
  ),
  "src/orders/list.ts": source("The orders of one day, the latest first.", "listOrders", "dayOf"),
  "src/orders/refund.ts": source("Gives the money for an order back.", "refund", "isPaid"),
  "src/login/index.ts": source("Lets staff in with a password.", "login", "logout"),
  "src/login/lock.ts": source("Locks an account after five wrong tries.", "lock", "unlock"),
  "src/money.ts": source("Rounds amounts by ISO4217, which says how many digits.", "round", "add"),
  "src/mail.ts": source("Sends a letter to a customer.", "send", "retry"),
  "src/stock.ts": source("Counts what is left on the shelves.", "count", "reserve"),
  "src/print.ts": source("Prints a receipt at the till.", "print", "cut"),
  "src/search.ts": source("Finds customers by their name.", "search", "index"),
  "docs/design.md": [
    "# Design",
    "",
    "## Export",
    "",
    "Orders leave the shop as a spreadsheet, one line for each order. Settled: no second format.",
    "",
    "## Login",
    "",
    "Staff log in with a password. After five wrong tries the account is locked for an hour.",
    "",
  ].join("\n"),
};
const NEW = "src/reports/download.ts";
const DOWNLOAD = source(
  "Download of all orders as a table: a column with a heading for every field, a line for each order.",
  "buildTable",
  "columnHeading",
  "orderLine",
);

let project: TestProject;
/** Commits as if that had been a while ago. */
const commitEarlier = (message: string, minutes = 120) => {
  const at = new Date(Date.now() - minutes * 60 * 1000).toISOString();
  vi.stubEnv("GIT_COMMITTER_DATE", at);
  project.git("add", ".");
  project.git("commit", "-q", "-m", message);
  vi.unstubAllEnvs();
};

beforeEach(() => {
  project = createProject();
  for (const [file, text] of Object.entries(THERE)) project.write(file, text);
  commitEarlier("the shop");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  project.remove();
});

const call = async (
  tool: string,
  input: Record<string, unknown>,
  { session = "s1", command = "", response = {}, locale = "en" as "en" | "zh", more = {} } = {},
) => {
  const payload = {
    ...{ hook_event_name: "PostToolUse", session_id: session, cwd: project.dir },
    ...{ tool_name: tool, tool_input: input, tool_response: response, ...more },
  };
  const place = { root: project.dir, home: project.dir, terminal: "claude" as const };
  const answer = await answerToolHook({ ...place, payload, locale }, [], { command });
  return (answer?.hookSpecificOutput as { additionalContext?: string })?.additionalContext ?? "";
};
const write = (file: string, text: string, options = {}) => {
  project.write(file, text);
  return call("Write", { file_path: path.join(project.dir, file) }, options);
};
const run = (command: string, options = {}) => call("Bash", { command }, { command, ...options });

/** Makes every mark look `ms` older, as if that much time had passed. */
const passTime = (ms: number) => {
  const parent = path.join(project.dir, SESSIONS_FOLDER);
  const at = new Date(Date.now() - ms);
  for (const session of readdirSync(parent).filter((name) => !name.startsWith("."))) {
    for (const mark of readdirSync(path.join(parent, session))) {
      utimesSync(path.join(parent, session, mark), at, at);
    }
  }
};

describe("an agent that begins a source file", () => {
  it("is told what is most like it, and asked for a decision", async () => {
    const text = await write(NEW, DOWNLOAD);
    const [title, , , first] = text.split("\n");
    expect(title).toBe(`# ${NEW} Is New: First Make Sure That It Is Not a Second Version`);
    expect(first).toBe(
      "- src/orders/export.ts: Writes orders into a spreadsheet, one line for each, with a heading above every column.",
    );
    expect(text).toContain('- docs/design.md:3 "Export"');
    expect(text).toMatch(/fold the new file into it.*ask the owner before.*say in your reply/);
    expect(text.length).toBeLessThan(1_800);

    const zh = await write("src/reports/again.ts", DOWNLOAD, { session: "s2", locale: "zh" });
    expect(zh).toMatch(/^# 刚新建了 src\/reports\/again\.ts：先确认不是重复造一份\n/);
    expect(zh).toMatch(/照方案做，想换做法先问负责人。确实要另写一份，就在回复里用一两句写明/);
  });

  it("is asked as well when a command wrote the file, wherever that went to", async () => {
    project.write(NEW, DOWNLOAD);
    const text = await run("cd src/reports && cat > download.ts <<'EOF'\n...\nEOF\nnpx tsc");
    expect(text).toContain("src/orders/export.ts");
  });

  it("is asked also when there is another file of that name where it began", async () => {
    project.write("mail.ts", THERE["src/mail.ts"]!);
    commitEarlier("a script");
    project.write("src/reports/mail.ts", DOWNLOAD);
    expect(await run("cd src/reports && cat > mail.ts")).toContain("src/reports/mail.ts Is New");
  });

  it("is asked when it has committed it in the same breath", async () => {
    project.write(NEW, DOWNLOAD);
    project.git("add", ".");
    project.git("commit", "-q", "-m", "download");
    expect(await run(`cat > ${NEW} && git add . && git commit -m download`)).toContain("Is New");
  });

  it("is asked once for what belongs together, and again some time later", async () => {
    expect(await write(NEW, DOWNLOAD)).toContain("Is New");
    expect(await run(`cat ${NEW}`)).toBe("");
    expect(await write("src/reports/columns.ts", DOWNLOAD)).toBe("");
    passTime(21 * 60 * 1000);
    expect(await run("npx tsc src/reports/columns.ts")).toBe("");
    const letter = source("Letters to customers who owe money.", "write", "send", "retry");
    expect(await write("src/reports/letters.ts", letter)).toContain("- src/mail.ts");
    // Another agent has not heard of it.
    expect(await write("src/reports/rows.ts", DOWNLOAD, { session: "s2" })).toContain("Is New");
  });

  it("hears first of what uses the same name, however little else they share", async () => {
    const about = "Reads which currency a customer pays in. The list of them comes from ISO4217.";
    const text = await write(
      "src/reports/currency.ts",
      source(about, "readCurrency", "isKnown", "nameOf"),
    );
    expect(text.split("\n")[3]).toContain("- src/money.ts: Rounds amounts by ISO4217");
  });

  it("hears of what was thrown away for it", async () => {
    project.git("rm", "-q", "src/orders/export.ts");
    const text = await write(NEW, DOWNLOAD);
    expect(text.split("\n")[3]).toContain("- src/orders/export.ts (no longer there): Writes");
  });

  it("is asked by one of the hooks only when two are installed", async () => {
    const files = Array.from({ length: 6 }, (_, i) => `src/reports/part${i}.ts`);
    for (const file of files) project.write(file, DOWNLOAD);
    const command = files.map((file) => `cat > ${file} <<EOF`).join("\n");
    for (const session of ["s1", "s2", "s3"]) {
      const both = [run(command, { session }), run(command, { session })];
      const asked = (await Promise.all(both)).filter((text) => text.includes("Is New"));
      expect(asked).toHaveLength(1);
    }
  });

  it("hears the rest of what there is to say, whatever stands in the command", async () => {
    project.write(NEW, DOWNLOAD);
    project.write("src/reports/secret.ts", DOWNLOAD);
    chmodSync(path.join(project.dir, "src/reports/secret.ts"), 0);
    const words = [`${"a".repeat(280)}.ts`, `${"订单".repeat(100)}.ts`, "src/reports/secret.ts"];
    expect(await run(`node ${words.join(" ")} && cat > ${NEW}`)).toContain(`# ${NEW} Is New`);
  });

  it("is asked in a project below a folder that is called test", async () => {
    const parent = path.join(os.tmpdir(), "test");
    mkdirSync(parent, { recursive: true });
    const before = project;
    vi.stubEnv("TMPDIR", parent);
    project = createProject();
    try {
      expect(project.dir).toContain("/test/");
      for (const [file, text] of Object.entries(THERE)) project.write(file, text);
      commitEarlier("the shop");
      expect(await write(NEW, DOWNLOAD)).toContain("Is New");
    } finally {
      project.remove();
      project = before;
    }
  });

  it("is not kept waiting by a command that holds a large file", async () => {
    project.write(NEW, DOWNLOAD);
    const blob = "QUJD".repeat(200_000);
    const at = Date.now();
    expect(await run(`echo ${blob} | base64 -d > a.png; cat > ${NEW}`)).toContain("Is New");
    expect(Date.now() - at).toBeLessThan(10_000);
  });

  it("hears of the closest one whatever ordinary words both use", async () => {
    const about =
      "Use this to get an export of all orders from the shop as a table, a line for each.";
    const text = await write(NEW, source(about, "buildTable", "columnHeading", "orderLine"));
    expect(text.split("\n")[3]).toContain("- src/orders/export.ts");
  });

  it("is told of what its own branch has, when another one was merged just now", async () => {
    project.git("branch", "old");
    const file = "src/orders/export.ts";
    project.git("mv", file, "src/orders/sheet.ts");
    commitEarlier("a better name", 90);
    project.git("checkout", "-q", "old");
    project.write("src/holiday.ts", source("Days on which the shop is closed.", "isClosed"));
    commitEarlier("holidays", 45);
    project.git("checkout", "-q", "main");
    project.git("merge", "-q", "--no-edit", "old");
    const text = await write(NEW, DOWNLOAD);
    expect(text).toContain("- src/orders/sheet.ts: Writes orders");
    expect(text).not.toContain(file);
  });

  it("hears what the map calls the part, also in a worktree of its own", async () => {
    const orders = { id: "orders", title: "Orders", summary: "", existing: true };
    const map = { nodes: [{ ...orders, expectedFiles: ["src/orders/**"] }], edges: [] };
    expect(project.cli(["map", "set"], { input: map }).status).toBe(0);
    const folder = path.join(project.dir, ".worktrees/other");
    project.git("worktree", "add", "-q", "-b", "feat/other", folder);
    for (const root of [project.dir, folder]) {
      project.write(path.relative(project.dir, path.join(root, NEW)), DOWNLOAD);
      const [first] = (await findAlike(root, [NEW]))!.files;
      expect(first).toMatchObject({ file: "src/orders/export.ts", part: "Orders" });
    }
  });

  it("is only asked the question where the computer is too busy to compare", async () => {
    project.write(NEW, DOWNLOAD);
    const alike = (await findAlike(project.dir, [NEW], 0))!;
    expect(alike).toEqual({ begun: NEW, files: [], sections: [] });
    expect(renderAlike(alike, "zh").split("\n")).toHaveLength(3);
  });

  it("is asked through the hook as it is installed", () => {
    project.write(NEW, DOWNLOAD);
    const { stdout, status } = project.cli(["hook", "post-tool", "--target", "claude"], {
      input: {
        ...{ hook_event_name: "PostToolUse", session_id: "s1", cwd: project.dir },
        ...{ tool_name: "Bash", tool_input: { command: `cat > ${NEW} <<EOF` } },
        tool_response: { stdout: "", stderr: "", interrupted: false },
      },
    });
    expect(status).toBe(0);
    expect(stdout).toContain("先确认不是重复造一份");
  });

  it("is asked with its next call where it cannot be spoken to at once", async () => {
    project.write(NEW, DOWNLOAD);
    const terminal: TerminalName = "antigravity";
    const place = { root: project.dir, home: project.dir, terminal, locale: "en" as const };
    const next = async (initialNumSteps: number) =>
      JSON.stringify(
        await answerSessionHook({ ...place, payload: { conversationId: "v1", initialNumSteps } }),
      );
    await next(0);
    await answerToolHook({ ...place, payload: { conversationId: "v1" } }, [NEW]);
    expect(await next(3)).toContain("src/orders/export.ts");
    expect(await next(4)).toBe("null");
    passTime(21 * 60 * 1000);
    project.write("src/reports/rows.ts", DOWNLOAD);
    const command = "cat > src/reports/rows.ts";
    await answerToolHook({ ...place, payload: { conversationId: "v1" } }, [], { command });
    expect(await next(5)).toContain("src/reports/rows.ts Is New");
  });
});

describe("nobody is asked", () => {
  it.each([
    ["a test", "src/reports/download.test.ts"],
    ["a text", "docs/download.md"],
    ["something for one time", "scripts/download.ts"],
    ["something for the database", "src/migrations/0007_orders.ts"],
    ["what a program wrote", "src/generated/orders.ts"],
  ])("about %s", async (_, file) => {
    expect(await write(file, DOWNLOAD)).toBe("");
  });

  it("who only reads what somebody else has begun", async () => {
    // It says how long the command took.
    project.write(NEW, DOWNLOAD);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    const quick = { more: { duration_ms: 40 } };
    expect(await run(`sed -n 1,80p ${NEW}`, { session: "reader", ...quick })).toBe("");
    vi.useRealTimers();
    // It does not. Then the file has to be younger than what the agent did before.
    await run("ls", { session: "other" });
    expect(await run(`cat ${NEW}`, { session: "other" })).toBe("");
    project.write("src/reports/rows.ts", DOWNLOAD);
    expect(await run("cat > src/reports/rows.ts", { session: "other" })).toContain("Is New");
    // And one that was sent to look things up begins nothing.
    const explore = { more: { agent_id: "a1", agent_type: "Explore" } };
    expect(await write("src/reports/seen.ts", DOWNLOAD, explore)).toBe("");
  });

  it("about what git ignores, or what lies in another worktree", async () => {
    project.write(".gitignore", ".planlens/\ndist/\n.venv/\n");
    commitEarlier("ignore");
    project.write("dist/orders/export.js", THERE["src/orders/export.ts"]!.repeat(2));
    project.write(".venv/lib/export.py", `# ${"Writes orders into a sheet.\n".repeat(12)}`);
    expect(await run("npm run build && node dist/orders/export.js .venv/lib/export.py")).toBe("");
    project.git("worktree", "add", "-q", "-b", "side", path.join(project.dir, "trees/side"));
    expect(await run("cat trees/side/src/orders/export.ts trees/side/src/mail.ts")).toBe("");
    // That was no question, so the next one is not put off.
    expect(await write(NEW, DOWNLOAD)).toContain("Is New");
  });

  it("about a file that was there, or that hardly holds anything yet", async () => {
    expect(await write("src/mail.ts", DOWNLOAD)).toBe("");
    project.write(NEW, DOWNLOAD);
    const input = { file_path: path.join(project.dir, NEW) };
    expect(await call("Write", input, { response: { type: "update" } })).toBe("");
    expect(await call("Edit", input)).toBe("");
    expect(await write("src/reports/rows.ts", "export {};\n")).toBe("");
    // It is once there is something in it.
    expect(await write("src/reports/rows.ts", DOWNLOAD)).toContain("Is New");
  });

  it("about files that came with a branch, or that were moved or split", async () => {
    project.git("checkout", "-q", "-b", "theirs");
    project.write(NEW, DOWNLOAD);
    commitEarlier("their download");
    project.git("checkout", "-q", "main");
    project.git("merge", "-q", "--ff-only", "theirs");
    expect(await run(`git merge theirs && cat ${NEW}`)).toBe("");

    // A rebase writes the files and the dates of the commits anew.
    project.git("checkout", "-q", "-b", "mine", "HEAD~1");
    project.write("src/reports/rows.ts", DOWNLOAD);
    const at = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    project.git("add", ".");
    project.git("commit", "-q", "-m", "mine", "--date", at);
    project.git("rebase", "-q", "main");
    expect(await run("git rebase main && cat src/reports/rows.ts")).toBe("");

    project.git("mv", "src/orders/export.ts", "src/orders/sheet.ts");
    expect(await run("git mv src/orders/export.ts src/orders/sheet.ts")).toBe("");
    const long = source("Everything about money.", "tax", "net", "gross", "share", "tip", "due");
    project.write("src/money.ts", long);
    commitEarlier("more about money");
    const [first, ...rest] = long.split("export ");
    project.write("src/money.ts", [first, ...rest.slice(0, 2)].join("export "));
    project.write("src/tips.ts", [first, ...rest.slice(2)].join("export "));
    expect(await run("node split.js src/money.ts src/tips.ts")).toBe("");
  });

  it("in a project that has only just begun", async () => {
    project.git("rm", "-q", "-r", "src/login", "src/orders");
    commitEarlier("less");
    expect(await write(NEW, DOWNLOAD)).toBe("");
  });
});
