import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildProjectContextSnapshot,
  loadProjectContextConfig,
} from "../src/engine/contextManager.js";
import { listFileNotes } from "../src/engine/fileNotes.js";
import { appendJournalEvents, type JournalEventInput } from "../src/engine/journal.js";
import { buildResumeBrief, renderResume, renderSubagentBrief } from "../src/engine/resume.js";
import { setRule } from "../src/engine/ruleStore.js";
import { isUnsorted } from "../src/engine/rules.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { createProject, type TestProject } from "./support/project.js";

const NODES = [
  {
    ...{
      id: "core",
      title: "Core storage",
      summary: "Persist invoices",
      expectedFiles: ["src/**"],
    },
    look: ["Open an invoice"],
  },
  {
    ...{ id: "print", title: "Wall poster", summary: "Print a poster" },
    ...{ expectedFiles: ["poster/**"], look: ["Look at the poster"] },
  },
];
const NOTE = "From now on, posters show only the member number";

let project: TestProject;

beforeEach(() => {
  project = createProject(NODES);
});

afterEach(() => project.remove());

function signoff(
  nodeId: string,
  note: string,
  day: number,
  extra: { action?: "accepted" | "rework"; noteScope?: "standing" | "once" } = {},
) {
  return appendJournalEvents(project.dir, [
    {
      kind: "signoff",
      source: "human",
      action: "accepted",
      nodeId,
      title: nodeId === "core" ? "Core storage" : "Wall poster",
      at: `2026-12-0${day}T00:00:00.000Z`,
      ...(note ? { note } : {}),
      ...extra,
    } as JournalEventInput,
  ])[0]!;
}

const brief = () => buildResumeBrief(project.dir, { locale: "en" });
const texts = async () => (await brief()).rules.map((rule) => rule.current.text);
const fileNotes = (file: string) =>
  listFileNotes(project.dir, [file], { locale: "en" })
    .map((note) => note.text)
    .join("\n");

async function dispatchPacket(targetNodeId: string) {
  const { compiledPacket } = buildProjectContextSnapshot({
    cwd: project.dir,
    snapshot: await loadWorkspaceSnapshot(project.dir),
    config: loadProjectContextConfig(project.dir),
    targetNodeId,
    locale: "en",
  });
  return compiledPacket.markdown;
}

describe("what the owner wrote when accepting a milestone", () => {
  it("is a rule for later sessions, helpers, dispatches, and edits", async () => {
    signoff("core", NOTE, 1);
    const resume = await brief();
    expect(resume.rules.map(isUnsorted)).toEqual([true]);
    expect(renderResume(resume, "en").split(NOTE)).toHaveLength(2);
    expect(renderSubagentBrief(resume, "en")).toContain(NOTE);
    // It may be about more than the milestone it was written on.
    expect(await dispatchPacket("print")).toContain(NOTE);
    expect(fileNotes("src/a.ts")).toContain(NOTE);
    expect(fileNotes("poster/a.ts")).toContain(NOTE);
  });

  it("survives a later verdict on the same milestone", async () => {
    signoff("core", NOTE, 1);
    signoff("core", "Totals are wrong", 2, { action: "rework" });
    signoff("core", "Fine now", 3);
    expect(await texts()).toEqual([NOTE, "Fine now"]);
  });

  it("is a rule when work was sent back, unless it was only about that work", async () => {
    signoff("core", "Amounts always show two decimals", 1, {
      action: "rework",
      noteScope: "standing",
    });
    signoff("core", "The second row is misaligned", 2, { action: "rework", noteScope: "once" });
    signoff("print", "Ship it on Friday", 3, { noteScope: "once" });
    expect(await texts()).toEqual(["Amounts always show two decimals"]);
  });

  it("stops being a rule once the owner says it was only about this time", async () => {
    signoff("core", NOTE, 1, { noteScope: "standing" });
    signoff("print", "Prices include tax", 1, { noteScope: "standing" });
    signoff("core", NOTE, 2, { noteScope: "once" });
    expect(await texts()).toEqual(["Prices include tax"]);
    // The same words on another milestone are a separate remark.
    signoff("core", "Prices include tax", 3, { noteScope: "once" });
    expect(await texts()).toEqual(["Prices include tax"]);
    signoff("core", NOTE, 4, { noteScope: "standing" });
    expect(await texts()).toContain(NOTE);
  });

  it("lists a repeated note once and skips withdrawn or empty ones", async () => {
    signoff("core", NOTE, 1);
    signoff("core", NOTE, 2);
    signoff("print", "", 3);
    const withdrawn = signoff("print", "Never mind", 4);
    appendJournalEvents(project.dir, [
      { kind: "retract", source: "human", targetId: withdrawn.id } as JournalEventInput,
    ]);
    expect(await texts()).toEqual([NOTE]);
  });

  it("stops being sent once an agent wrote it down as a rule", async () => {
    signoff("print", NOTE, 1);
    const [note] = (await brief()).rules;
    const text = "Posters show the member number and nothing else";
    setRule(
      project.dir,
      { text, paths: ["poster/**"], from: [note!.label], source: "agent" },
      { locale: "en" },
    );
    expect(await texts()).toEqual([text]);
    expect(fileNotes("poster/a.ts")).toContain(text);
    expect(fileNotes("src/a.ts")).toBe("");
  });

  it("keeps every note visible in a dispatch when there are too many to print in full", async () => {
    for (let i = 0; i < 9; i += 1) signoff("print", `Remark ${i}. ${"y ".repeat(250)}`, i + 1);
    const packet = await dispatchPacket("core");
    for (let i = 0; i < 9; i += 1) expect(packet).toContain(`Remark ${i}`);
    expect(packet).toContain("Titles only from here on");
  });
});
