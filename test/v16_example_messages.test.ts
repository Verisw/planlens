import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildProjectContextSnapshot,
  loadProjectContextConfig,
} from "../src/engine/contextManager.js";
import type { ExampleRun } from "../src/engine/exampleResults.js";
import { formatReviewFeedback } from "../src/engine/feedback.js";
import { generateCodexAgentsBlock, type TerminalName } from "../src/engine/hookInstall.js";
import { addProjectMemory } from "../src/engine/newWorktree.js";
import { buildResumeBrief, renderResume, renderSubagentBrief } from "../src/engine/resume.js";
import { loadRules, setRule } from "../src/engine/ruleStore.js";
import {
  buildFeedbackPrompt,
  buildMapPrompt,
  buildNodeDispatchPrompt,
  buildRequirementPrompt,
} from "../src/engine/runners.js";
import { answerSessionHook } from "../src/engine/sessionDelivery.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { examplesOf } from "./support/examples.js";
import { gitCallsDuring } from "./support/gitCalls.js";
import { createProject, type TestProject } from "./support/project.js";
import { sizeOf } from "./support/texts.js";

const LOCALES = ["zh", "en"] as const;
type Locale = (typeof LOCALES)[number];
const HEADING = { zh: "做好的东西现在没过检查", en: "Finished Work That Fails Now" };
const CORE = {
  id: "core",
  title: "Core storage",
  summary: "Persist invoices",
  expectedFiles: ["src/**"],
  verifyCmd: "node .planlens/check.cjs",
};

let project: TestProject;
let dir: string;
let examples: ReturnType<typeof examplesOf>;
let edits = 1;

beforeEach(() => {
  project = createProject([CORE]);
  dir = project.dir;
  examples = examplesOf(dir);
});

afterEach(() => project.remove());

/** Without a number, to something that was never there. */
const change = (n = ++edits) => project.write("src/core.ts", `export const v = ${n};\n`);
/** Examples that passed and fail since the code changed. */
const breakAll = async (titles: string[], why?: Partial<ExampleRun>) => {
  const added = titles.map(
    (title) => examples.propose(title, { paths: CORE.expectedFiles }).current,
  );
  await examples.ran(added, "passed");
  change();
  await examples.ran(added, "failed", why);
  return added;
};
const briefs = async (locale: Locale) => {
  const brief = await buildResumeBrief(dir, { locale });
  return { main: renderResume(brief, locale), helper: renderSubagentBrief(brief, locale) };
};
/** The lines of the section about what is broken. */
const brokenIn = (text: string, locale: Locale) =>
  (text.split(`# ${HEADING[locale]}\n`)[1] ?? "").split("\n\n")[0]!.trimEnd().split("\n");

describe("what every agent is told to keep", () => {
  /** Everything PlanLens writes for an agent to work with, except notes about single records. */
  const allTexts = async (locale: Locale) => {
    const snapshot = await loadWorkspaceSnapshot(dir, { locale });
    const { blueprint } = snapshot;
    const contextPacket = buildProjectContextSnapshot({
      cwd: dir,
      snapshot,
      config: loadProjectContextConfig(dir),
      locale,
    }).compiledPacket;
    const at = new Date().toISOString();
    const common = { projectRoot: dir, contextPacket, locale };
    const request = {
      id: "req-1",
      title: "Export",
      expectedOutcome: "A CSV file",
      dependsOnNodeIds: [],
      runnerId: "claude",
      runnerLabel: "Claude",
      status: "queued" as const,
      createdAt: at,
      updatedAt: at,
    };
    const sentBack = { ...CORE, reworkReasons: ["The total is off by one cent"] };
    return {
      ...(await briefs(locale)),
      worktree: await addProjectMemory("", dir, { locale }),
      requirement: buildRequirementPrompt({ ...common, blueprint, request }),
      milestone: buildNodeDispatchPrompt({ ...common, blueprint, node: CORE }),
      rework: buildNodeDispatchPrompt({ ...common, blueprint, node: sentBack }),
      feedback: buildFeedbackPrompt({
        ...common,
        feedback: formatReviewFeedback(snapshot, locale),
      }),
      map: buildMapPrompt({ projectRoot: dir, headSha: "abc", nodes: blueprint.nodes, locale }),
    };
  };

  beforeEach(() =>
    setRule(dir, { source: "human", text: "Amounts include tax" }, { locale: "en" }),
  );

  it.each(LOCALES)("says how to store an example wherever work begins (%s)", async (locale) => {
    const { map, ...texts } = await allTexts(locale);
    for (const [name, text] of Object.entries(texts)) {
      expect(text, name).toMatch(/`[^`\n]*\bexample add\b[^`\n]*`/);
    }
    expect(generateCodexAgentsBlock()).toContain("`planlens example add`");
    // Work that came back starts with the example, before the instructions to fix and check it.
    const first = { zh: /1\. .*例子.*没过/, en: /1\. .*example.*fail/ }[locale];
    expect(texts.rework).toMatch(first);
    expect(texts.feedback).toMatch(first);
    expect(texts.milestone).not.toMatch(first);
    for (const id of ["core", "req-1"]) {
      expect(Object.values(texts).some((text) => text.includes(`verify ${id}`))).toBe(true);
    }
  });

  it("describes nothing that is gone: neither in prompts nor in the files for agents", async () => {
    const template = (name: string) =>
      readFileSync(new URL(`../templates/${name}`, import.meta.url), "utf8");
    const texts = {
      ...(await allTexts("zh")),
      ...Object.fromEntries(
        Object.entries(await allTexts("en")).map(([name, text]) => [`${name} (en)`, text]),
      ),
      agents: generateCodexAgentsBlock(),
      skill: template("SKILL.md"),
      blueprint: template("BLUEPRINT.md"),
    };
    for (const [name, text] of Object.entries(texts)) {
      expect(text, name).not.toMatch(
        /tryIt|try-it|concreteExample|behaviorProofs|试跑|evidence\.json/i,
      );
    }
    expect(texts.skill).toContain("planlens example add");
    expect(texts.skill.split("\n").length).toBeLessThanOrEqual(40);
  });
});

describe("the brief about examples that broke", () => {
  it("says for each what differs and what to do about it", async () => {
    const text = "Money is kept in cents";
    const rule = setRule(dir, { source: "agent", text }, { locale: "en" }).rule;
    const titles = ["proposed", "fix", "reworded", "rule"];
    const added = titles.map((title) => {
      const { label } = examples.propose(title, title === "rule" ? { rules: ["REQ-001"] } : {});
      return title === "proposed" ? label : examples.confirm(label).label;
    });
    const versions = added.map((label) => examples.find(label).current);
    await examples.ran(versions, "passed");
    change();
    await examples.ran(versions.slice(1), "failed");
    const trouble = { kind: "not-found", detail: "sh: print: not found" } as const;
    await examples.ran(versions.slice(0, 1), "failed", { trouble });
    const said = "Use the new marks";
    await examples.ran([examples.reword("EX-003", "print new", said)], "passed");
    const again = { source: "agent" as const, id: "REQ-001", base: rule.base };
    setRule(dir, { ...again, text: `${text}, always` }, { locale: "en" });

    const zh = await briefs("zh");
    const why = '第 1 行应该是 "right"，实际是 "wrong"。';
    const { base } = examples.find("EX-002");
    const newWording = (words: string) =>
      `\`example set EX-002 --base ${base} --quote "${words}"\``;
    const lines = [
      `- EX-002 fix：${why}修代码，不要改例子来凑。负责人改了要求，才用 ${newWording("<原话>")} 提新写法。`,
      `- EX-004 rule：${why}关联的规矩 REQ-001 改过，先看清是代码错了还是例子旧了。`,
      "- EX-001 proposed：改完以后跑不起来了：要运行的命令找不到，或者不能执行：sh: print: not found。负责人还没确认过它，也可能是例子错了。",
      "改好后再跑一次：`verify EX-002 EX-004 EX-001`",
    ];
    expect(brokenIn(zh.main, "zh")).toEqual(lines);
    expect(brokenIn(zh.helper, "zh")).toEqual(lines);
    // Nothing is broken there: it waits for the owner, and that is said once.
    const choice = `- EX-003 reworded：负责人说过“${said}”，新写法在等负责人确认，不要把代码改回去。`;
    for (const text of [zh.main, zh.helper]) {
      expect(text).toContain(`## 等负责人选新旧写法\n${choice}\n`);
      expect(text.match(/EX-003/g)).toHaveLength(1);
    }
    const en = await briefs("en");
    const because = 'Line 1 should be "right" but is "wrong".';
    expect(brokenIn(en.main, "en")).toEqual([
      `- EX-002 fix: ${because} Fix the code; do not change the example to make it pass. Only if the owner changed the requirement, propose a new wording with ${newWording("<their words>")}.`,
      `- EX-004 rule: ${because} Its rule REQ-001 has changed, so first find out whether the code is wrong or the example is out of date.`,
      "- EX-001 proposed: It no longer runs: The command cannot be found or executed: sh: print: not found. The owner has not confirmed it, so the example may be what is wrong.",
      "Run them again after the fix: `verify EX-002 EX-004 EX-001`",
    ]);
    expect(en.main).toContain(
      `- EX-003 reworded: The owner said "${said}", and a new wording waits for the owner. Do not change the code back.`,
    );
    // Short commands are spelled out once, and everyone else reads the same words.
    expect(en.main).toContain('<command> --lang en --project "');
    const snapshot = await loadWorkspaceSnapshot(dir, { locale: "zh" });
    const feedback = formatReviewFeedback(snapshot, "zh");
    expect(brokenIn(feedback, "zh")).toEqual(lines.slice(0, 3));
    expect(feedback).toContain(`## 等负责人选新旧写法\n${choice}\n`);
    expect(await addProjectMemory("", dir, { locale: "zh" })).not.toContain("EX-001");
  });

  it("points the next step at them, unless it is the owner's turn", async () => {
    project.write(".planlens/blueprint.json", {
      ...project.json(".planlens/blueprint.json"),
      nodes: [],
    });
    const [version] = await breakAll(["totals"]);
    examples.confirm("EX-001");
    const nextStep = async () => (await buildResumeBrief(dir, { locale: "en" })).nextStep.text;
    expect(await nextStep()).toContain("EX-001 totals");
    await examples.ran([examples.reword(version!.label, "print new", "Do it so")], "passed");
    expect(await nextStep()).not.toContain("EX-001");
  });

  it("keeps to its size with thirty of them, and names every rule", async () => {
    for (let i = 0; i < 30; i++) {
      const text = `Rule number ${i}: ${"amounts include tax ".repeat(8)}`;
      setRule(dir, { source: "human", text }, { locale: "en" });
    }
    // Where the rules alone fill it, the commands at its end are short and explained.
    const { main: onlyRules } = await briefs("en");
    expect(onlyRules).toContain("`example add`");
    expect(onlyRules).toContain('<command> --lang en --project "');
    const titles = Array.from(
      { length: 30 },
      (_, i) => `Export number ${i} ${"by date ".repeat(8)}`,
    );
    const actual = "wrong ".repeat(60);
    await breakAll(titles, { difference: { kind: "equals", line: 1, expected: "right", actual } });
    for (const locale of LOCALES) {
      const { main, helper } = await briefs(locale);
      expect(sizeOf(main)).toBeLessThanOrEqual(6_000);
      expect(sizeOf(helper)).toBeLessThanOrEqual(2_500);
      const items = brokenIn(main, locale).filter((line) => line.startsWith("- EX-"));
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThanOrEqual(6);
      expect(main).toMatch(
        locale === "zh"
          ? new RegExp(`另有 ${30 - items.length} 条`)
          : new RegExp(`${30 - items.length} more`),
      );
      for (const { label } of loadRules(dir, { locale }).rules) expect(main).toContain(label);
      // Where there is no room for every rule, how to record something goes first.
      expect(helper).toContain("REQ-030");
      expect(helper).not.toContain("example add");
    }
  });
});

describe("the owner's next message", () => {
  const textOf = (answer: Record<string, unknown> | null): string => {
    const output = answer?.hookSpecificOutput as { additionalContext: string } | undefined;
    const steps = answer?.injectSteps as
      | Array<{ systemMessage: { systemMessage: string } }>
      | undefined;
    return output?.additionalContext ?? steps?.[0]?.systemMessage.systemMessage ?? "";
  };
  const send = async (terminal: TerminalName, payload: Record<string, unknown>) =>
    textOf(await answerSessionHook({ root: dir, home: dir, terminal, payload, locale: "en" }));
  const start = (session = "s1", source = "startup") =>
    send("claude", { hook_event_name: "SessionStart", source, session_id: session });
  let calls = 0;
  const say: Record<string, (session?: string) => Promise<string>> = {
    claude: (session_id = "s1") =>
      send("claude", { hook_event_name: "UserPromptSubmit", session_id, prompt: "Go on" }),
    gemini: (session_id = "s1") =>
      send("gemini", { hook_event_name: "BeforeAgent", session_id, prompt: "Go on" }),
    antigravity: (conversationId = "s1") => {
      calls += 1;
      const payload = { conversationId, initialNumSteps: calls, lastUserInput: `Step ${calls}` };
      return send("antigravity", payload);
    },
  };
  const LINE = '- EX-001 totals: Line 1 should be "right" but is "wrong".';
  /** Whether a message without news took a look at the code. */
  const hasLooked = async (session?: string) => {
    let told = "";
    const calls = await gitCallsDuring(project, async () => {
      told = await say.claude!(session);
    });
    expect(told).toBe("");
    return calls.some((call) => call.includes("add -A"));
  };

  it.each(["claude", "gemini", "antigravity"])(
    "tells %s once what broke, and again when it breaks anew",
    async (terminal) => {
      const speak = say[terminal]!;
      // Antigravity gets its brief with the first call.
      await speak();
      expect(await speak()).toBe("");
      const [version] = await breakAll(["totals"]);
      const isTold = async (outcome: "passed" | "failed") => {
        await examples.ran([version!], outcome);
        return (await speak()).includes(LINE);
      };
      const told = await speak();
      expect(told).toContain(LINE);
      expect(told).toContain("`verify EX-001`");
      expect(told).toContain('<command> --lang en --project "');
      expect(await speak()).toBe("");

      project.write("pkg/deep/util.ts", "export const u = 2;\n");
      expect(await isTold("failed"), "after work on other files").toBe(false);
      change(100);
      expect(await isTold("failed"), "after a fix that did not help").toBe(true);
      change(200);
      expect(await isTold("passed")).toBe(false);
      change(100);
      expect(await isTold("failed"), "after a relapse").toBe(true);
      expect(await speak()).toBe("");
    },
  );

  it("does not repeat what the brief said, nor list more than three", async () => {
    const [known] = await breakAll(["totals"]);
    expect(await start()).toContain(LINE);
    expect(await say.claude!()).toBe("");
    expect(await say.claude!("s2")).toContain(LINE);
    const { current: other } = examples.propose("elsewhere", { paths: ["pkg/**"] });
    await examples.ran([other], "passed");
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    await examples.ran([known!, other], "failed");
    const news = await say.claude!();
    expect([news.includes("EX-002"), news.includes("EX-001")]).toEqual([true, false]);

    await breakAll(["one", "two", "three", "four", "five"]);
    const told = await say.claude!();
    expect(told.match(/^- EX-/gm)).toHaveLength(3);
    expect(told).toContain("- 2 more");
    expect(await say.claude!()).toBe("");
  });

  it("tells about a finished milestone whose own check fails as well", async () => {
    project.write(".planlens/check.cjs", "process.exit(1);");
    change();
    expect(project.cli(["verify", "core"]).status).toBe(1);
    // As long as somebody works on it, that is no news.
    expect(await hasLooked()).toBe(false);
    project.write(".planlens/review.json", {
      blueprintVersion: "1",
      reviewedAt: new Date().toISOString(),
      overallStatus: "approved",
      decisions: [],
      nodeSignoffs: [{ nodeId: "core", action: "accepted", updatedAt: new Date().toISOString() }],
    });
    expect(await say.claude!()).toContain(`- Core storage (core): ${CORE.verifyCmd}`);
    expect(await say.claude!()).toBe("");
  });

  it("looks at the code once for every result that failed, and never without one", async () => {
    await examples.ran([examples.propose("totals").current], "passed");
    expect(await hasLooked()).toBe(false);
    // A bug that was written down before it is fixed: it fails, but nothing broke.
    await examples.ran([examples.propose("bug").current], "failed");
    expect([await hasLooked(), await hasLooked()]).toEqual([true, false]);
    await start("s2");
    expect(await hasLooked("s2")).toBe(false);
    const broken = await breakAll(["exports"]);
    expect(await say.claude!()).toContain("EX-003");
    await examples.ran(broken, "failed");
    expect(await hasLooked()).toBe(false);
  });
});
