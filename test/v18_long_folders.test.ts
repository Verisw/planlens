import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, inject, it } from "vitest";
import { appendJournalEvents, type JournalEventInput } from "../src/engine/journal.js";
import { autoTitle } from "../src/engine/rules.js";
import { createProject, type TestProject } from "./support/project.js";

/** What the agents' programs take at most from a hook. */
const HARD_LIMIT = 10_000;

let project: TestProject;
let base: string;

beforeEach(() => {
  project = createProject([
    { id: "core", title: "Core storage", summary: "", expectedFiles: ["src/**"] },
    { id: "pkg", title: "Package", summary: "", expectedFiles: ["pkg/**"] },
  ]);
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "planlens-folders-")));
});

afterEach(() => {
  project.remove();
  rmSync(base, { recursive: true, force: true });
});

/** Everything with a limit that an agent reads, from a copy of PlanLens and the project in there. */
async function readIn(folder: string): Promise<string[]> {
  const root = path.join(folder, "demo");
  cpSync(project.dir, root, { recursive: true });
  // The name is one that vitest leaves to node.
  const app = path.join(folder, "planlens-build-copy");
  const compiled = inject("compiledDir");
  cpSync(compiled, path.join(app, "dist"), { recursive: true });
  cpSync(path.join(compiled, "..", "package.json"), path.join(app, "package.json"));
  const load = (name: string) =>
    import(pathToFileURL(path.join(app, "dist", "engine", `${name}.js`)).href);

  const resume = (await load("resume")) as typeof import("../src/engine/resume.js");
  const context = (await load(
    "contextManager",
  )) as typeof import("../src/engine/contextManager.js");
  const { answerToolHook } = await load("sessionDelivery");
  const { loadWorkspaceSnapshot } = await load("workspace");

  const texts: string[] = [];
  for (const locale of ["zh", "en"] as const) {
    const brief = await resume.buildResumeBrief(root, { locale });
    const payload = { session_id: locale, tool_name: "Edit" };
    const call = { root, home: root, terminal: "claude", payload, locale };
    const { hookSpecificOutput: notes } = await answerToolHook(call, ["src/core.ts"]);
    const { compiledPacket } = context.buildProjectContextSnapshot({
      cwd: root,
      snapshot: await loadWorkspaceSnapshot(root, { locale }),
      config: context.loadProjectContextConfig(root),
      targetNodeId: "core",
      locale,
    });
    texts.push(
      resume.renderResume(brief, locale),
      resume.renderSubagentBrief(brief, locale),
      notes.additionalContext,
      compiledPacket.markdown,
    );
  }
  for (const text of texts) expect(text.length).toBeLessThan(HARD_LIMIT);
  // Without how to run a command, and without the milestones, which only fill what is left.
  const isCounted = (line: string) => !line.includes(root) && !line.startsWith("> - ");
  return texts.map((text) => text.split("\n").filter(isCounted).join("\n"));
}

it("where PlanLens and the project lie deep on the disk, an agent reads the same", async () => {
  // With the branch, git need not be asked for each of them.
  const by = { source: "human" as const, branch: "main" };
  const rules = Array.from({ length: 40 }, (_, i): JournalEventInput => {
    const text = `Rule number ${i}: ${"amounts include tax ".repeat(6)}`;
    return {
      ...{ ...by, kind: "rule", ruleId: `rule:${i}`, label: `REQ-0${10 + i}`, revision: 1 },
      ...{ baseEventIds: [], status: "active", title: autoTitle(text), text },
      paths: i % 4 === 0 ? ["src/**"] : i % 4 === 1 ? ["pkg/**"] : [],
    };
  });
  const failed = Array.from({ length: 12 }, (_, i): JournalEventInput => {
    const text = `Approach ${i} ${"x".repeat(150)}`;
    return { ...by, kind: "attempt", result: "failed", text, files: ["src/core.ts"] };
  });
  const nodeIds = Array.from({ length: 150 }, (_, i) => `built-earlier-${i}`);
  appendJournalEvents(project.dir, [
    ...rules,
    ...failed,
    { ...by, kind: "milestone", iterationId: "iter-1", label: "First", nodeIds },
  ]);

  const short = await readIn(path.join(base, "a"));
  // None of them has room for the full text of every rule it is about.
  for (const text of short) {
    expect(text).toMatch(/REQ-0\d\d/);
    expect(text.match(/: (?:amounts include tax ?){6}/g)?.length ?? 0).toBeLessThan(30);
  }
  expect(await readIn(path.join(base, "a-folder-with-a-long-name/".repeat(12)))).toEqual(short);
});
