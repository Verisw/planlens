import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listFailures } from "../src/engine/brokenWork.js";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import { setManualOnly } from "../src/engine/exampleStore.js";
import { formatReviewFeedback } from "../src/engine/feedback.js";
import { appendJournalEvents } from "../src/engine/journal.js";
import { buildResumeBrief, renderResume } from "../src/engine/resume.js";
import { type ReviewChanges, saveReview } from "../src/engine/reviewSave.js";
import { buildNodeDispatchPrompt } from "../src/engine/runners.js";
import { hashStatement } from "../src/engine/schema.js";
import { formatStatusReport, needsRepair } from "../src/engine/statusReport.js";
import { loadBlueprintFromDisk, loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { examplesOf } from "./support/examples.js";
import { createProject, type TestProject } from "./support/project.js";

const EXPORT = { id: "export", title: "导出订单", summary: "", expectedFiles: ["src/**"] };
const ABOUT = { about: { ...EXPORT, nodeId: EXPORT.id }, paths: EXPORT.expectedFiles };
const ASKED = "标记改成方括号 [ITEM]";

let project: TestProject;
let dir: string;
let examples: ReturnType<typeof examplesOf>;

beforeEach(() => {
  project = createProject([EXPORT]);
  dir = project.dir;
  examples = examplesOf(dir);
});

afterEach(() => project.remove());

const print = (text: string) => project.write("src/core.ts", `${text}\n`);
/** What the owner decides on the page, as the page stores it. */
const say = (action: "accepted" | "rework", note?: string) =>
  appendJournalEvents(dir, [
    { kind: "signoff", source: "human", action, nodeId: "export", title: "导出订单", note },
  ]);
const accept = () => {
  const at = new Date().toISOString();
  project.write(".planlens/review.json", {
    blueprintVersion: "1",
    reviewedAt: at,
    overallStatus: "approved",
    decisions: [],
    nodeSignoffs: [{ nodeId: "export", action: "accepted", updatedAt: at }],
  });
};
/** The same state for everybody who tells somebody about it. */
const told = async () => {
  const snapshot = await loadWorkspaceSnapshot(dir);
  const [example] = snapshot.examples ?? [];
  const { blockers } = await getDeliveryStatus(dir, snapshot);
  return {
    advice: example?.advice,
    list: snapshot.attention.now.map((item) =>
      "advice" in item ? `${item.kind} ${item.advice}` : item.kind,
    ),
    // Without the lines at the end about how to record something.
    brief: renderResume(await buildResumeBrief(dir, { locale: "zh", snapshot }), "zh").split(
      "\n负责人提出以后",
    )[0]!,
    feedback: formatReviewFeedback(snapshot, "zh"),
    status: formatStatusReport(snapshot, "zh"),
    delivery: blockers.join("\n"),
    failsStatus: needsRepair(snapshot),
  };
};

describe("an example that shows what the owner no longer wants", () => {
  it("is to be changed, until the owner accepted the work with it", async () => {
    print("<<ITEM>>");
    const { label, current } = examples.propose("导出用尖括号标记", ABOUT);
    const { base } = examples.confirm(label);
    await examples.ran([current], "passed");
    say("accepted");
    print("broken");
    await examples.ran([current], "failed");
    expect((await told()).advice).toBe("fix");

    say("rework", ASKED);
    print("[ITEM]");
    await examples.ran([current], "failed");
    const { advice, list, brief, feedback } = await told();
    expect([advice, list]).toEqual(["sent-back", ["broken sent-back"]]);
    for (const text of [brief, feedback]) {
      expect(text).toContain(
        `负责人确认它以后又说过“${ASKED}”，照新说的做。例子写的是旧要求，就用 \`example set ${label} --base ${base} --quote "<负责人原话>"\` 提新写法，不要把代码改回去；和这个要求无关，才是代码坏了，要修。`,
      );
      expect(text).not.toContain("修代码");
    }
    expect(brief).toContain(`负责人打回了：${ASKED}`);
    // Otherwise nobody hears that nothing was left to change.
    expect(brief).toContain("如果代码本来就符合要求，就存一条能看出来的例子跑通它");
    expect(brief).toContain("已有的例子写的是旧要求，就改那一条，不要另存");

    say("accepted");
    expect((await told()).advice).toBe("fix");
  });

  it("is a choice and no failure anywhere once a new wording passes", async () => {
    print("<<ITEM>>");
    const { label, current } = examples.propose("导出用尖括号标记", ABOUT);
    examples.confirm(label);
    await examples.ran([current], "passed");
    accept();
    print("[ITEM]");
    await examples.ran([current], "failed");
    await examples.ran([examples.reword(label, "print new", ASKED)], "passed");

    const { list, brief, feedback, status, delivery, failsStatus } = await told();
    expect([list, failsStatus]).toEqual([["broken wording-waits"], false]);
    for (const [name, text] of Object.entries({ brief, feedback, status, delivery })) {
      expect(text.match(new RegExp(label, "g")), name).toHaveLength(1);
      expect(text, name).not.toMatch(/没过|没通过/);
    }
    expect(status.split("\n")[0]).toBe("没有东西坏着，1 件事等你");
  });

  it("is changed instead of joined by a second one, as the dispatched task says", () => {
    const prompt = buildNodeDispatchPrompt({
      projectRoot: dir,
      blueprint: loadBlueprintFromDisk(dir),
      node: { ...EXPORT, reworkReasons: [`负责人打回了：${ASKED}`] },
    });
    expect(prompt).toMatch(/已有例子写的是旧要求，就改那一条，不要另存.*example set <编号>/);
    expect(prompt).toContain("代码本来就符合要求、不用改的，也存一条能看出来的例子跑通它");
  });
});

describe("the feedback on a review", () => {
  it("says what was asked and what the owner answered, in the words of its language", async () => {
    const ask = (id: string, statement: string) => ({ id, statement, risk: "high" as const });
    const questions = [ask("A-1", "金额怎么显示"), ask("A-2", "文件编码"), ask("A-3", "谁来发")];
    const plan = project.json(".planlens/blueprint.json");
    const nodes = [{ ...EXPORT, assumptions: questions }];
    project.write(".planlens/blueprint.json", { ...plan, nodes });
    const answer = (
      i: number,
      action: string,
      selectedOption: string | undefined,
      note: string,
    ) => {
      const { id: assumptionId, statement } = questions[i]!;
      const statementHash = hashStatement(statement);
      return { assumptionId, nodeId: "export", statementHash, action, selectedOption, note };
    };
    saveReview(dir, loadBlueprintFromDisk(dir), {
      decisions: [
        answer(0, "override", "两位小数", "和发票一致"),
        answer(1, "approve", "UTF-8", "加 BOM"),
        answer(2, "reject", undefined, "先不发"),
      ],
      nodeSignoffs: [],
    } as ReviewChanges);
    print("<<ITEM>>");
    const { label, current } = examples.propose("导出用尖括号标记");
    examples.confirm(label);
    await examples.ran([current], "passed");
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    await examples.ran([current], "failed");

    const text = async (locale: "zh" | "en") =>
      formatReviewFeedback(await loadWorkspaceSnapshot(dir, { locale }), locale, dir);
    const zh = await text("zh");
    for (const line of [
      "- **[导出订单]** 金额怎么显示 `A-1` → **两位小数**：和发票一致",
      "- **[导出订单]** 谁来发 `A-3`：先不发",
      "- **[导出订单]** 文件编码 `A-2` → **UTF-8**：加 BOM",
      "- `pkg/deep/util.ts` (改过, +1/-1)",
      "负责人把「金额怎么显示」改选成“两位小数”：和发票一致；负责人驳回了「谁来发」：先不发",
      `<命令> --project "${dir}"\``,
    ]) {
      expect(zh).toContain(line);
    }
    const sha = project.git("rev-parse", "HEAD").trim();
    expect([zh.includes(sha), zh.includes(`从 \`${sha.slice(0, 7)}\` 算起`)]).toEqual([
      false,
      true,
    ]);
    const en = await text("en");
    expect(en).toContain('The owner chose "两位小数" for "金额怎么显示": 和发票一致');
    expect(en).toContain("- 1 more as recommended.");
    expect(en).toContain("- `pkg/deep/util.ts` (modified, +1/-1)");
  });
});

describe("a confirmed example that guards nothing", () => {
  const stuck = { trouble: { kind: "prepare", detail: "tsc: error TS2304" } } as const;

  it.each([
    [
      "cannot run",
      "cannot-run",
      "有 1 处跑不起来",
      "[FAIL] EX-001",
      async (version: Parameters<typeof examples.ran>[0][number]) => {
        // It never passed here, so nobody can say that the code broke it.
        await examples.ran([version], "failed", { ...stuck, outcome: "cannot-run" });
      },
    ],
    [
      "never ran for want of a value",
      "cannot-run",
      "有 1 处跑不起来",
      "[SKIP] EX-001",
      async (version: Parameters<typeof examples.ran>[0][number]) => {
        const trouble = { kind: "missing-variable", detail: "SHOP_TOKEN" } as const;
        await examples.ran([version], "failed", { trouble, outcome: "cannot-run" });
        // Another code does not bring the value, and nothing runs it again.
        project.write("README.md", "Another file.\n");
      },
      "没找到 SHOP_TOKEN 的值",
    ],
    [
      "failed last and does not run again by itself",
      "unchecked",
      "有 1 处上次没过，还没重查",
      "不会自动跑",
      async (version: Parameters<typeof examples.ran>[0][number]) => {
        await examples.ran([version], "failed");
        project.write("README.md", "Another file.\n");
      },
    ],
  ])("is named everywhere with what to do when it %s", async (...situation) => {
    const [, expected, sentence, verdict, run, why = ""] = situation;
    print("x");
    const { label } = examples.propose("下一单", ABOUT);
    // It runs only when somebody asks for it.
    setManualOnly(dir, { id: label, base: examples.confirm(label).base, value: true });
    await run(examples.find(label).current);

    const { advice, list, brief, feedback, status, delivery, failsStatus } = await told();
    expect([advice, list[0], failsStatus]).toEqual([expected, `broken ${expected}`, true]);
    for (const [name, text] of Object.entries({ brief, feedback, status, delivery })) {
      expect(text, name).toContain(`${label} 下一单`);
      expect(text, name).toContain(why);
    }
    expect(listFailures(dir).size).toBe(1);
    for (const text of [brief, status, delivery]) expect(text).toContain(`verify ${label}\``);
    expect(status).toContain(sentence);
    const verify = project.cli(["verify", "--lang", "zh"]);
    expect([verify.stdout, verify.stdout, verify.status]).toEqual([
      expect.stringContaining(verdict),
      expect.stringContaining(why),
      // What never ran says nothing against the code.
      verdict.startsWith("[FAIL]") ? 1 : 0,
    ]);
  });
});

describe("planlens verify without a name", () => {
  it("names a check that only runs when somebody asks for it", () => {
    const plan = project.json(".planlens/blueprint.json");
    // A plan can come from anybody, so what never ran on this computer does not run by itself.
    const nodes = [{ ...EXPORT, verifyCmd: "node --version" }];
    project.write(".planlens/blueprint.json", { ...plan, nodes });
    const verify = (...names: string[]) => {
      const { stdout, status } = project.cli(["verify", ...names, "--lang", "zh"]);
      return [stdout.includes("没有要跑的："), stdout.includes("verify export "), status];
    };
    // There is nothing to check yet.
    expect(verify()).toEqual([true, false, 0]);
    print("<<ITEM>>");
    expect(verify()).toEqual([false, true, 0]);
    verify("export");
    expect(verify()).toEqual([true, false, 0]);
  });

  it("still says that nobody can tell what changed where there is no git", () => {
    rmSync(`${dir}/.git`, { recursive: true });
    const { label } = examples.propose("Lists the orders");
    setManualOnly(dir, { id: label, base: examples.confirm(label).base, value: true });
    const { stdout } = project.cli(["verify", "--lang", "zh"]);
    expect(stdout).toContain("这里没有 git");
    expect(stdout).toContain(`verify ${label} `);
  });
});

describe("a plan that does not say from which commit changes count", () => {
  const warned = async (baseRef: string | undefined, nodes: object[] = [EXPORT]) => {
    const plan = project.json(".planlens/blueprint.json");
    project.write(".planlens/blueprint.json", { ...plan, baseRef, nodes });
    const said = async (locale: "zh" | "en") => {
      const snapshot = await loadWorkspaceSnapshot(dir, { locale });
      const texts = [formatStatusReport(snapshot, locale), formatReviewFeedback(snapshot, locale)];
      return texts.map((text) => text.split("\n").find((line) => /提醒：|Warning:/.test(line)));
    };
    return [...(await said("zh")), ...(await said("en"))];
  };

  it("is told how to settle that, where it matters and with what helps", async () => {
    for (const baseRef of ["HEAD", undefined]) {
      for (const text of await warned(baseRef)) expect(text).toContain("`planlens init`");
    }
    const [status, feedback] = await warned("gone");
    expect([status, feedback].every((text) => text!.includes("和起点 gone 比较不了"))).toBe(true);
    const nothing = [undefined, undefined, undefined, undefined];
    // Without milestones nobody needs it, and without git there are no commits.
    expect(await warned("HEAD", [])).toEqual(nothing);
    rmSync(`${dir}/.git`, { recursive: true });
    expect(await warned("HEAD")).toEqual(nothing);
  });
});

describe("the owner's view in the feedback", () => {
  it("does not take silence for a yes", async () => {
    const look = ["打开导出的文件"];
    const plan = project.json(".planlens/blueprint.json");
    project.write(".planlens/blueprint.json", { ...plan, nodes: [{ ...EXPORT, look }] });
    const view = async () =>
      /负责人的意见：\*\* (.*)/.exec(
        formatReviewFeedback(await loadWorkspaceSnapshot(dir), "zh"),
      )?.[1];
    expect(await view()).toBe("没有要改的");
    print("one");
    expect(await view()).toBe("没有要改的，还有 1 个没看");
    say("accepted");
    accept();
    expect(await view()).toBe("都做完了");
    say("rework", ASKED);
    expect(await view()).toBe("有要改的");
  });
});

describe("planlens status", () => {
  it("shows what no milestone covers, so that the sentence can be looked up", async () => {
    const { label, current } = examples.propose("Helps", { paths: ["pkg/deep/util.ts"] });
    examples.confirm(label);
    await examples.ran([current], "passed");
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    const lines = formatStatusReport(await loadWorkspaceSnapshot(dir), "zh").split("\n");
    expect(lines[0]).toBe("没有东西坏着；有 1 处还没用现在的代码查过");
    expect(lines.filter((line) => /^代码已变\s+pkg\/deep\s+1$/.test(line))).toHaveLength(1);
  });

  it("speaks the language of the call and says why it is not the owner's turn", async () => {
    project.write(".planlens/blueprint.json", {
      ...project.json(".planlens/blueprint.json"),
      baseRef: "HEAD",
      nodes: [
        { ...EXPORT, expectedFiles: ["src/core.ts", "src/two.ts"] },
        { ...EXPORT, id: "print", title: "海报", expectedFiles: ["poster/**"] },
      ],
    });
    print("export const v = 2;");
    project.write("poster/a.ts", "export const p = 1; // TODO: colour\n");
    const zh = project.cli(["status"]).stdout;
    expect(zh).toContain("还没动过：src/two.ts");
    expect(zh).toContain("再运行一次 `planlens init` 就定好了");
    // Names of milestones, files and branches, and what stands in the code, stay as they are.
    const names =
      /\b[0-9a-f]{7}\b|src\/\S+|poster\/\S+|baseRef|(const p.*)?TODO(: colour)?|Demo|main|HEAD|export|print|planlens init/g;
    expect(zh.replace(names, "")).not.toMatch(/[A-Za-z]{4,}/);
    const en = project.cli(["status", "--lang", "en"]).stdout;
    expect(en).toContain("nobody has changed: src/two.ts");
    expect(en.replace(/导出订单|海报/g, "")).not.toMatch(/\p{Script=Han}/u);
  });
});
