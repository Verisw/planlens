import { appendFileSync, existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteCommand } from "../src/engine/knownCommands.js";
import { type ActivityEvent, type PlanlensServer, startServer } from "../src/server/httpServer.js";
import { createProject, type TestProject } from "./support/project.js";

/** Made up for this test. */
const KEY = "Zq8vL2nR5tXw9KbM4cJd";

let project: TestProject;
let server: PlanlensServer | undefined;

beforeEach(() => {
  project = createProject();
  vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  vi.unstubAllEnvs();
  project.remove();
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(isDone: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await isDone())) {
    if (Date.now() > deadline) throw new Error("Waited 10 seconds in vain");
    await pause(25);
  }
}

function setMilestones(checks: Record<string, string>): void {
  const base = { summary: "", assumptions: [] };
  project.write(".planlens/blueprint.json", {
    ...project.json(".planlens/blueprint.json"),
    nodes: Object.entries(checks).map(([id, verifyCmd]) => ({
      ...base,
      id,
      title: `Milestone ${id}`,
      expectedFiles: [`src/${id}/**`],
      verifyCmd,
    })),
  });
}

/** Everything a page is told while it is open, by kind. */
async function listen(url: string) {
  let text = "";
  const request = http.get(`${url}/api/events`, (res) => {
    res.setEncoding("utf8").on("data", (part: string) => {
      text += part;
    });
  });
  await new Promise((resolve) => request.once("response", resolve));
  return <T>(kind: string): T[] =>
    text
      .split("\n\n")
      .filter((event) => event.startsWith(`event: ${kind}\n`))
      .map((event) => JSON.parse(event.split("\ndata: ")[1]!) as T);
}

describe("what a page may show", () => {
  it("never holds a secret, not in live output cut in two and not in a line of code", async () => {
    project.write(".gitignore", ".planlens/\n.registry.json\n.env\n");
    project.write(".env", `STRIPE_API_KEY=${KEY}\n`);
    project.write("src/a/pay.ts", `const k = "${KEY}"; // TODO move it to .env\n`);
    const [head, tail] = [KEY.slice(0, 9), KEY.slice(9)];
    project.write(
      ".planlens/slow.cjs",
      `const say = (text) => process.stdout.write(text);
       say("one\\nkey ${head}");
       setTimeout(() => { say("${tail}\\ntwo"); }, 300);`,
    );
    setMilestones({ a: "node .planlens/slow.cjs" });
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const told = await listen(server.url);
    const body = JSON.stringify({ nodeId: "a" });
    await fetch(`${server.url}/api/verify`, { method: "POST", body });

    const chunks = () => told<{ chunk: string }>("verify-chunk").map(({ chunk }) => chunk);
    await until(() => chunks().join("").endsWith("two"));
    const shown = chunks();
    // It is shown while it is written, and nothing is missing.
    expect(shown.length).toBeGreaterThan(1);
    expect(shown.join("")).toMatch(/^one\nkey \S+\ntwo$/);
    const state = await (await fetch(`${server.url}/api/state`)).text();
    const { nodes } = JSON.parse(state) as { nodes: Array<{ findings: { snippet: string }[] }> };
    expect(nodes[0]!.findings[0]!.snippet).toContain("TODO move it to .env");
    for (const text of [shown.join(""), state]) {
      expect(text).not.toContain(head);
      expect(text).not.toContain(tail);
    }

    // Nor what an agent reports, although this one is in no file of the project.
    const token = `ghp_${"a1B2c3".repeat(6)}`;
    const note = JSON.stringify({ message: `ran: curl -u me:${token} example.org` });
    await fetch(`${server.url}/api/activity`, { method: "POST", body: note });
    const notes = () => told<ActivityEvent>("activity").filter(({ kind }) => kind === "agent_note");
    await until(() => notes().length > 0);
    expect(notes()[0]!.message).toMatch(/^ran: curl .* example\.org$/);
    expect(notes()[0]!.message).not.toContain(token);
  });
});

describe("a file that something writes all the time", () => {
  it("does not keep the page from hearing of the rest, and is not told each time", async () => {
    server = await startServer({ cwd: project.dir, port: 0, disableAutoVerify: true });
    const told = await listen(server.url);
    const startedAt = Date.now();
    let heardAt = 0;
    while (Date.now() - startedAt < 4_000) {
      appendFileSync(path.join(project.dir, "dev.log"), "still here\n");
      if (heardAt === 0 && told("update").length > 0) heardAt = Date.now() - startedAt;
      await pause(50);
    }
    expect(heardAt).toBeGreaterThan(0);
    expect(heardAt).toBeLessThan(2_500);
    expect(told("update").length).toBeLessThanOrEqual(3);
  });
});

describe("checks that change each other's files", () => {
  /** Two checks that each write into the other's folder. Each notes the code that it has seen. */
  const BUILD = `const fs = require("node:fs");
    const [name, into] = process.argv.slice(2);
    const code = fs.readFileSync("src/" + name + "/" + name + ".ts", "utf8").trim();
    fs.appendFileSync(".planlens/ran.log", name + " " + code + "\\n");
    setTimeout(() => fs.writeFileSync(into.replace("%", process.hrtime.bigint()), code), 300);`;
  const ran = () => {
    const log = path.join(project.dir, ".planlens/ran.log");
    return existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  };
  const save = (id: string, code: string) => project.write(`src/${id}/${id}.ts`, `${code}\n`);

  async function start(output: string) {
    const checks = {
      a: `node .planlens/build.cjs a src/b/${output}`,
      b: `node .planlens/build.cjs b src/a/${output}`,
    };
    project.write(".planlens/build.cjs", BUILD);
    setMilestones(checks);
    for (const command of Object.values(checks)) noteCommand(project.dir, command, 1);
    for (const id of ["a", "b"]) save(id, "one");
    server = await startServer({
      cwd: project.dir,
      port: 0,
      autoVerifyQuietMs: 100,
      isBusy: () => false,
    });
    const { url } = server;
    return {
      url,
      /** As an open page does, which asks again and again. */
      askUntil: (isDone: () => boolean) =>
        until(async () => {
          await fetch(`${url}/api/state`);
          return isDone();
        }),
    };
  }
  /** Everything that ran, once nothing does any more. More than `limit` is no end. */
  async function settle(limit: number): Promise<string[]> {
    let before: string[];
    do {
      before = ran();
      await pause(1_500);
    } while (ran().length > before.length && before.length <= limit);
    return ran();
  }

  it("run one more round at most, and again for what somebody else changes meanwhile", async () => {
    const { url, askUntil } = await start("built.txt");
    const told = await listen(url);
    await askUntil(() => ran().length >= 3);
    expect(await settle(4)).toEqual(["a one", "b one", "a one"]);

    for (const id of ["a", "b"]) save(id, "two");
    await askUntil(() => ran().length >= 6);
    // The second round is on, which is for what the checks have changed.
    save("b", "three");
    await askUntil(() => ran().includes("b three"));
    expect(ran().slice(3, 7)).toEqual(["a two", "b two", "a two", "b three"]);
    expect((await settle(9)).length).toBeLessThanOrEqual(9);

    // The page tells these apart from what the owner asked for.
    await fetch(`${url}/api/verify`, { method: "POST", body: '{"nodeId":"a"}' });
    const starts = told<ActivityEvent>("activity").filter(({ kind }) => kind === "verify_start");
    const asked = starts.pop()!;
    expect([asked.nodeId, asked.isAuto]).toEqual(["a", undefined]);
    expect(starts.every(({ isAuto }) => isAuto)).toBe(true);
    expect(starts[0]!.message).toMatch(/^Milestone [ab]$/);
  });

  it("come to an end when they write a file of another name each time", async () => {
    const { askUntil } = await start("run-%.txt");
    await askUntil(() => ran().length >= 2);
    expect((await settle(8)).length).toBeLessThanOrEqual(8);
  });
});
