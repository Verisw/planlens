import { describe, expect, it } from "vitest";
import {
  attentionOf,
  cardsOf,
  countAttached,
  describeAgo,
  describeDoneGroup,
  describeItem,
  describeStanding,
  groupCards,
  groupRows,
  lastCheckedAt,
  listRerun,
} from "../ui/src/home.js";
import { MESSAGES } from "../ui/src/i18n.js";
import { describeNode, type StatusLine } from "../ui/src/statusLines.js";
import type {
  AreaCard,
  AssumptionState,
  AttentionItem,
  CheckLine,
  ExampleView,
  ReconciledNode,
  RuleView,
  WorkbenchSnapshot,
} from "../ui/src/types.js";

const { zh } = MESSAGES;
const DAY = "2026-12-20T12:00:00.000Z";

const checks = (level: CheckLine["level"], facts: Partial<CheckLine> = {}): CheckLine => ({
  level,
  passed: 0,
  total: 0,
  ...facts,
});
const node = (id: string, facts: Partial<ReconciledNode> = {}): ReconciledNode =>
  ({
    id,
    title: `${id} title`,
    summary: "",
    expectedFiles: [],
    status: "implemented_unverified",
    humanState: "in_progress",
    checks: checks("self"),
    reworkReasons: [],
    matchedFiles: [],
    latestEvidence: null,
    assumptionStates: [],
    ...facts,
  }) as unknown as ReconciledNode;
const accepted = (id: string, line: CheckLine) =>
  node(id, { humanState: "human_accepted", checks: line });
const example = (id: string, facts: Partial<ExampleView> = {}): ExampleView => ({
  exampleId: id,
  label: id,
  base: "b1",
  kind: "command",
  title: `${id} title`,
  check: { run: "npx export", expect: { equals: "right" } },
  contentId: "c1",
  showsResult: true,
  state: "passed",
  result: { at: DAY, outcome: "passed", output: "right\n" },
  isConfirmed: true,
  isRetired: false,
  paths: [],
  counts: true,
  rules: [],
  runsByItself: true,
  isBroken: false,
  ...facts,
});
const area = (id: string, line: CheckLine): AreaCard => ({
  id,
  name: id,
  paths: [`${id}/**`],
  isNamed: false,
  base: "b1",
  attached: { rules: [], deadEnds: [], examples: [] },
  checks: line,
  changedFiles: [],
});

const failing = (id = "core", ...culprits: string[]): AttentionItem => ({
  kind: "failing",
  nodeId: id,
  title: `${id} title`,
  culprits,
  others: [],
});
const broken = (id: string, advice: ExampleView["advice"]): AttentionItem => ({
  kind: "broken",
  exampleId: id,
  label: id,
  title: `${id} title`,
  advice,
});
const review = (id: string, facts = {}): AttentionItem => ({
  kind: "review",
  nodeId: id,
  title: `${id} title`,
  isRecheck: false,
  examples: [],
  ...facts,
});
const reworded = (id: string): AttentionItem => ({ kind: "example", exampleId: id });

describe("the sentence at the top", () => {
  const CODE = { git: { isGitRepo: true } };
  const passes = [checks("examples"), checks("not-started")];
  const failedLast = checks("changed", { lastFailed: true });
  const lacking = (...lacks: string[]) => checks("cannot-run", { lacks });

  it("says the worst thing first and only calls it fine when every card is up to date", () => {
    const situations: Array<[StatusLine["tone"], string, AttentionItem[], CheckLine[]]> = [
      ["success", "一切正常", [], passes],
      ["warn", "没有东西坏着，2 件事等你", [review("a"), reworded("e")], passes],
      ["danger", "1 个做好的东西现在没过，先看它", [failing()], passes],
      // Nothing here is broken: the owner has to choose between two wordings.
      ["warn", "没有东西坏着，1 件事等你", [broken("e", "wording-waits")], passes],
      // Somebody changed the code since, and nobody knows whether that repaired it.
      ["neutral", "有 1 处上次没过，还没重查", [], [...passes, failedLast]],
      ["warn", "有 1 处上次没过，还没重查；另外 1 件事等你", [review("a")], [failedLast]],
      ["warn", "有 1 处上次没过，还没重查", [broken("e", "unchecked")], [failedLast]],
      ["warn", "有 1 处跑不起来", [broken("e", "cannot-run")], [checks("cannot-run")]],
      // Work that is not finished, or was sent back, is the agent's turn.
      ["neutral", "有 1 个还没做完的没过，轮到 AI 改", [], [...passes, checks("failed")]],
      [
        "warn",
        "有 1 个还没做完的没过，轮到 AI 改；另外 1 件事等你",
        [broken("e", "sent-back"), review("a")],
        [checks("failed")],
      ],
      [
        "neutral",
        "没有东西坏着；有 3 处还没用现在的代码查过",
        [],
        [...passes, checks("changed"), checks("examples", { isEarlier: true }), checks("not-run")],
      ],
      [
        "warn",
        "没有东西坏着，1 件事等你；有 1 处还没用现在的代码查过",
        [review("a")],
        [checks("changed", { willRerun: true })],
      ],
      // Said once, however many checks wait for it, unless something else is in the way as well.
      [
        "neutral",
        "这个工作区还缺 node_modules、.env，装好后会自动再查",
        [],
        [...passes, lacking("node_modules"), lacking("node_modules", ".env")],
      ],
      ["neutral", "有 2 处跑不起来", [], [lacking("node_modules"), checks("cannot-run")]],
      ["neutral", "没有事等你", [], [checks("not-started")]],
      ["neutral", "没有事等你", [], []],
    ];
    for (const [tone, text, now, lines] of situations) {
      expect(describeStanding(now, lines, "zh", CODE)).toMatchObject({ tone, text });
    }
  });

  it("does not call it fine where nobody can tell whether the code changed", () => {
    const pass = [checks("examples")];
    const without = { git: { isGitRepo: false } };
    const unread = { git: { isGitRepo: true }, codeGap: { files: ["private"] } };
    const noGit = "上次跑的都过了，但这里没有 git，看不出代码后来改没改";
    const unreadable = "上次跑的都过了，但 git 读不全代码，看不出后来改没改";
    expect(describeStanding([], pass, "zh", without)).toEqual({ tone: "neutral", text: noGit });
    expect(describeStanding([review("a")], pass, "zh", without)).toEqual({
      tone: "warn",
      text: `${noGit}，1 件事等你`,
    });
    expect(describeStanding([], pass, "zh", unread)).toEqual({ tone: "neutral", text: unreadable });
    expect(describeStanding([], pass, "en", without).text).toBe(
      "Everything passed when it last ran, but without git nobody can tell whether the code changed since",
    );
    expect(describeStanding([], pass, "en", unread).text).toBe(
      "Everything passed when it last ran, but git cannot read all of the code, so nobody can tell whether it changed since",
    );
    // Nothing ever ran, so there is nothing to doubt.
    expect(describeStanding([], [checks("none")], "zh", without).text).toBe("没有事等你");
  });

  it("says whose turn it is when something was sent back, once for all that builds on it", () => {
    const sentBack = (kind: string) => ({ humanState: "needs_rework", reworkDetails: [{ kind }] });
    const project = { ...CODE, nodes: [sentBack("signoff"), sentBack("upstream")] };
    const say = (now: AttentionItem[], locale: "zh" | "en" = "zh") =>
      describeStanding(now, passes, locale, project);
    expect(say([])).toEqual({ tone: "neutral", text: "没有东西坏着，1 个打回了等 AI 重做" });
    expect(say([review("a")]).text).toBe("没有东西坏着，1 件事等你，1 个打回了等 AI 重做");
    expect(say([], "en").text).toBe("Nothing is broken, 1 sent back for the AI to do again");
  });

  it("counts things, not rows, the way each language does", () => {
    const ten = {
      ...failing("a", "npm test"),
      others: Array.from({ length: 9 }, (_, i) => ({ nodeId: `n${i}`, title: "" })),
    };
    const now = [ten, broken("e", "fix"), review("a")];
    expect(describeStanding(now, passes, "zh", CODE).text.match(/\d+/g)).toEqual(["11", "1"]);
    const textOf = (items: AttentionItem[], lines: CheckLine[] = []) =>
      describeStanding(items, lines, "en", CODE).text;
    expect(textOf([review("a")])).toBe("Nothing is broken, 1 thing waits for you");
    expect(textOf(now)).toBe(
      "11 finished things fail now, look at them first; 1 more waits for you",
    );
    expect(textOf([], [failedLast, failedLast])).toBe(
      "2 checks failed last time and have not run again",
    );
    expect(textOf([], [checks("not-run")])).toBe(
      "Nothing is broken; 1 check has not run on the code as it is now",
    );
    expect(textOf([review("a")], [lacking("a", "b", "c", "d", "e")])).toBe(
      "This worktree still needs a, b, c, d and 1 more, and checks again by itself once that is there; 1 more waits for you",
    );
  });
});

describe("the list of what the owner has to do", () => {
  it("puts more than three of a kind into one row that opens, and keeps the order", () => {
    const reviews = ["a", "b", "c", "d"].map((id) => review(id));
    const rows = groupRows([
      failing(),
      broken("e1", "fix"),
      broken("e2", "wording-waits"),
      broken("e3", "rule-changed"),
      ...reviews,
      reworded("p1"),
    ]);
    expect(rows.map(({ kind, items, isFolded }) => [kind, items.length, isFolded])).toEqual([
      ["failing", 1, false],
      ["broken", 2, false],
      // Whether or not the code already follows the new one, the question is the same.
      ["wording", 2, false],
      ["review", 4, true],
    ]);
  });

  it("says in one line what differs, what was asked, and what came out", () => {
    const wrong = {
      at: DAY,
      outcome: "failed" as const,
      output: "25",
      explanation: "25, not 25.00",
    };
    const rewritten = {
      ...example("new"),
      check: { run: "npx export", expect: { equals: "id\nafter" } },
      quote: "use after",
    };
    const question = (id: string) =>
      ({ id, state: "pending", statement: `Which ${id}?`, options: ["x", "y"] }) as AssumptionState;
    const project = {
      nodes: [
        node("core"),
        node("one", { assumptionStates: [question("database")] }),
        node("two", { assumptionStates: [question("colour"), question("font")] }),
        node("poster", {
          humanSignoff: { nodeId: "poster", action: "rework", note: "Bigger", updatedAt: DAY },
        }),
        node("bare", {
          isUnproven: true,
          findings: [{ path: "src/a.js", line: 3, marker: "TODO", snippet: "" }],
        }),
      ],
      examples: [
        example("EX-1", { state: "failed", result: wrong }),
        example("EX-2", {
          state: "failed",
          result: wrong,
          rules: [{ label: "REQ-7", hasChanged: true }],
          advice: "rule-changed",
        }),
        example("EX-3", {
          check: { run: "npx export", expect: { equals: "id\nbefore" } },
          proposal: rewritten,
        }),
        example("EX-6", { state: "failed", result: wrong, advice: "sent-back", said: "use after" }),
        example("EX-7", { state: "cannot-run", result: { ...wrong, outcome: "cannot-run" } }),
        example("EX-8", { state: "changed", lastFailed: true, result: wrong }),
        example("EX-9", {
          state: "cannot-run",
          result: undefined,
          blocked: { at: DAY, explanation: "no TOKEN" },
        }),
      ],
      lostVerdicts: [
        {
          eventId: "l",
          kind: "rework" as const,
          nodeId: "x",
          title: "Wall",
          note: "Wider",
          at: DAY,
        },
      ],
    };
    const versions = [{ text: "Two" }, { text: "Four" }];
    const rules = [{ ruleId: "r", conflicts: versions }] as RuleView[];
    const decide = (nodeId: string, questions: number): AttentionItem => ({
      kind: "decide",
      nodeId,
      title: nodeId,
      questions,
    });
    const situations: Array<[AttentionItem, StatusLine["tone"], said: string[]]> = [
      [
        failing("core", "EX-1", "npm test"),
        "danger",
        ["core title", "EX-1 title", "25, not 25.00"],
      ],
      [failing("core", "npm test"), "danger", ["core title", "npm test"]],
      [
        {
          ...failing("core", "npm test"),
          others: [
            { nodeId: "one", title: "one title" },
            { nodeId: "two", title: "two title" },
          ],
        },
        "danger",
        ["core title 等 3 个", "npm test", "还有：one title、two title"],
      ],
      [broken("EX-1", "fix"), "danger", ["EX-1 title", "25, not 25.00"]],
      [broken("EX-2", "rule-changed"), "warn", ["EX-2 title", "25, not 25.00", "REQ-7"]],
      [broken("EX-3", "wording-waits"), "warn", ["EX-3 title", "before", "after", "use after"]],
      [broken("EX-6", "sent-back"), "warn", ["EX-6 title", "25, not 25.00", "use after"]],
      [broken("EX-7", "cannot-run"), "warn", ["EX-7 title", zh.checksCannotRun, "25, not 25.00"]],
      [broken("EX-8", "unchecked"), "warn", ["EX-8 title", "上次没过", "25, not 25.00", "点一次"]],
      [broken("EX-9", "cannot-run"), "warn", ["EX-9 title", zh.checksCannotRun, "no TOKEN"]],
      [reworded("EX-3"), "warn", ["EX-3 title", "before", "after", "use after"]],
      [decide("one", 1), "warn", ["Which database?", "one title"]],
      [decide("two", 2), "warn", ["two title", "2"]],
      [
        { kind: "conflict", ruleId: "r", label: "REQ-9", title: "Tabs" },
        "warn",
        ["Tabs", "Two", "Four"],
      ],
      [{ kind: "lost", eventId: "l", title: "Wall" }, "warn", ["Wall", "Wider"]],
      [review("core"), "warn", ["core title", zh.checksSelf]],
      [review("poster", { isRecheck: true }), "warn", ["poster title", "Bigger"]],
      [review("bare"), "warn", ["bare title", "没有检查能证明", "1 处“TODO”"]],
    ];
    for (const [item, tone, said] of situations) {
      const {
        title,
        state,
        command = "",
        detail = "",
        more = "",
      } = describeItem(zh, item, { ...project, rules });
      expect(state.tone, item.kind).toBe(tone);
      const row = [title, state.text, command, detail, more].join(" ");
      for (const text of said) expect(row).toContain(text);
      expect(detail).not.toMatch(/undefined|\{/);
    }
  });
});

describe("work that waits for the owner's look", () => {
  it("names an example that fails before anything else", () => {
    const wrong = { at: DAY, outcome: "failed" as const, output: "", explanation: "no mail" };
    const examples = [example("EX-1"), example("EX-2", { state: "failed", result: wrong })];
    const item = review("mail", { examples: ["EX-1", "EX-2"] });
    const { detail } = describeItem(zh, item, { nodes: [node("mail")], examples });
    expect(detail).toBe("有例子没过：EX-2 title：no mail");
  });
});

describe("the cards", () => {
  it("come in groups, the failing ones first, and no fold hides a failure", () => {
    const missing = "nobody calls it yet";
    const nodes = [
      node("later", { humanState: "waiting", checks: checks("not-started") }),
      node("half", { humanState: "unfinished", missing, checks: checks("self") }),
      accepted("fine", checks("examples", { passed: 1, total: 1 })),
      accepted("broken", checks("failed")),
      node("fixing", { checks: checks("failed") }),
      accepted("tested", checks("self")),
      accepted("bare", checks("none")),
      accepted("touched", checks("changed", { lastFailed: true })),
      accepted("branch", checks("elsewhere", { madeIn: "feat" })),
      node("shown", { humanState: "checked", checks: checks("self") }),
      node("old", { humanState: "existing", checks: checks("none") }),
      node("old and broken", { humanState: "existing", checks: checks("failed") }),
    ];
    const quiet = area("pkg", checks("none"));
    const red = area("src", checks("failed"));
    const none = { rules: ["r"], deadEnds: [], examples: [], checks: checks("none") };
    const project = { ...none, examples: ["e"], checks: checks("self") };
    const groups = groupCards(nodes, { milestones: {}, areas: [quiet, red], project });
    // One that failed last may have been repaired since, but nobody knows.
    const open = ["broken", "fixing", "old and broken", "touched"];
    expect(groups.open.map(({ id }) => id)).toEqual(open);
    // Its test passes, but it is neither done nor in work. The card says what is missing.
    expect(groups.waiting.map(({ id }) => id)).toEqual(["half", "later"]);
    const linesOf = (it: ReconciledNode) => {
      const { checks: first, owner } = describeNode(zh, it, "zh");
      return [first.text, owner?.text];
    };
    expect(linesOf(groups.waiting[0]!)).toEqual(["做了一半", missing]);
    const failing = { ...groups.waiting[0]!, checks: checks("failed") };
    expect(linesOf(failing)[1]).toBe(`做了一半：${missing}`);
    const empty = { milestones: {}, areas: [], project: none };
    expect(groupCards([nodes[0]!, failing], empty).open).toEqual([failing]);
    expect(groups.existing.map(({ id }) => id)).toEqual(["old"]);
    expect(groups.others.map(({ area }) => area?.id ?? "all")).toEqual(["src", "all", "pkg"]);
    // Whether the owner has looked at it or its checks tell, it is done.
    const done = ["fine", "tested", "bare", "branch", "shown"];
    expect(groups.done.map(({ id }) => id)).toEqual(done);
    expect(describeDoneGroup(zh, groups.done).match(/\d+/g)).toEqual(["5", "2", "1"]);
    expect(describeDoneGroup(zh, [nodes[1]!]).match(/\d+/g)).toEqual(["1"]);
    expect(groups.isEmpty).toBe(false);

    // Rules for the whole project alone make no card.
    const bare = groupCards([], { milestones: {}, areas: [], project: none });
    expect([bare.others, bare.isEmpty]).toEqual([[], true]);
  });

  it("count only what is there", () => {
    const attached = { rules: ["a", "b"], deadEnds: [], examples: ["c"] };
    expect(countAttached(zh, attached)).toBe("规矩 2 · 例子 1");
    expect(countAttached(zh, { rules: [], deadEnds: [], examples: [] })).toBe("");
  });
});

describe("checking everything again", () => {
  it("leaves out what only runs on a click, and counts it", () => {
    const { ids, leftOut } = listRerun([
      example("fails", { state: "failed" }),
      example("asked", { runsByItself: false, whyNot: "manual" }),
      example("proposed", { isConfirmed: false }),
      example("elsewhere", { counts: false }),
      example("touches", { runsByItself: false, whyNot: "touches" }),
      example("writes", { runsByItself: false, whyNot: "writes" }),
      example("once", { runsByItself: false, whyNot: "not-repeatable" }),
    ]);
    expect(ids).toEqual(["fails", "proposed"]);
    // What is not on this branch would not have run anyway.
    expect(leftOut).toBe(4);
  });

  it("says when something was last checked", () => {
    const run = (finishedAt: string) => ({ latestEvidence: { finishedAt } as never });
    const nodes = [node("a", run("2026-12-20T10:00:00.000Z")), node("b")];
    expect(lastCheckedAt(nodes, [example("e")])).toBe(DAY);
    expect(lastCheckedAt(nodes, [])).toBe("2026-12-20T10:00:00.000Z");
    expect(lastCheckedAt([node("b")], [])).toBeUndefined();

    const at = (minutes: number) => describeAgo(zh, DAY, "zh", Date.parse(DAY) + minutes * 60_000);
    expect([at(0.5), at(3), at(125), at(60 * 24 * 40)]).toEqual([
      "刚刚",
      "3 分钟前",
      "2 小时前",
      "12-20",
    ]);
  });
});

describe("a server that is older than the page", () => {
  it("still shows what needs the owner, worked out from the milestones", () => {
    const run = { cmd: "npm test", exitCode: 1, finishedAt: DAY };
    const old = { checks: undefined, verifyCmd: "npm test", latestEvidence: run as never };
    const snapshot = {
      nodes: [
        node("look", { humanState: "ready_for_review" }),
        node("ask", {
          humanState: "needs_decision",
          assumptionStates: [{ state: "pending" }, { state: "approved" }] as AssumptionState[],
        }),
        node("ai", { humanState: "needs_rework" }),
        node("core", { humanState: "human_accepted", ...old }),
      ],
      lostVerdicts: [{ eventId: "l", kind: "rework", nodeId: "x", title: "Wall", at: DAY }],
    } as unknown as WorkbenchSnapshot;
    expect(attentionOf(snapshot).now).toMatchObject([
      { kind: "failing", nodeId: "core", culprits: ["npm test"] },
      { kind: "decide", nodeId: "ask", questions: 1 },
      { kind: "lost", eventId: "l" },
      { kind: "review", nodeId: "look", isRecheck: false },
    ]);
    expect(cardsOf(snapshot)).toMatchObject({ milestones: {}, areas: [] });

    // It also asked for a look at examples that guard the project anyway.
    const later = { ruleChanges: ["r"], forgotten: [], deadEnds: [] };
    const asked = { kind: "example", exampleIds: ["e"], isFixed: true, isBroken: false };
    const attention = { now: [asked], later } as unknown as Attention;
    const seen = attentionOf({ ...snapshot, attention });
    expect(seen).toEqual({ now: [], later: { ...later, examples: [] } });
  });
});
