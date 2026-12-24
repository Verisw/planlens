import { describe, expect, it } from "vitest";
import { listAttention as listForOwner } from "../src/engine/attention.js";
import { readExampleInput } from "../src/engine/exampleCheck.js";
import { formOf, listHomelessExamples, openDraft, toRequest } from "../ui/src/exampleForm.js";
import {
  describeCheck,
  describeExample,
  followOwnChange,
  isTicked,
  listFixed,
  listMoved,
  listWaiting,
  markSeen,
  setTick,
  splitExamples,
  toConfirm,
  updateSeen,
} from "../ui/src/examples.js";
import { MESSAGES } from "../ui/src/i18n.js";
import {
  checksOf,
  type DraftedNode,
  describeChecks,
  describeNode,
  listAttention,
  type StatusLine,
  stageBadge,
} from "../ui/src/statusLines.js";
import type { CheckLine, ExampleCheck, ExampleView, ReconciledNode } from "../ui/src/types.js";

const zh = MESSAGES.zh;
const SIGNED = "2026-12-20T12:00:00.000Z";
const SENT_BACK = "2026-12-21T12:00:00.000Z";

const nodeWith = (facts: Partial<ReconciledNode>): ReconciledNode => ({
  id: "export",
  title: "Export",
  summary: "",
  expectedFiles: ["src/export/**"],
  status: "implemented_unverified",
  humanState: "waiting",
  reworkReasons: [],
  downstreamNodeIds: [],
  matchedFiles: [],
  findings: [],
  latestEvidence: null,
  evidenceStale: false,
  unmatchedExpectedGlobs: [],
  assumptionStates: [],
  ...facts,
});
const checks = (level: CheckLine["level"], facts: Partial<CheckLine> = {}): CheckLine => ({
  level,
  passed: 0,
  total: 0,
  ...facts,
});
const textOf = (line: StatusLine | null) =>
  line && [line.text, line.note].filter(Boolean).join(" ");

describe("the two lines of a milestone", () => {
  const CHECKS: Array<[text: string, tone: StatusLine["tone"], CheckLine]> = [
    ["没通过", "danger", checks("failed", { passed: 1, total: 2, culprits: ["EX-002"] })],
    ["跑不起来", "warn", checks("cannot-run", { total: 1 })],
    [
      "还缺 node_modules、.env，装好后自动再查",
      "warn",
      checks("cannot-run", { lacks: ["node_modules", ".env"] }),
    ],
    ["还没在这里查过", "neutral", checks("not-run", { total: 1 })],
    ["代码已变", "neutral", checks("changed")],
    ["代码已变，等重跑", "neutral", checks("changed", { willRerun: true })],
    ["代码已变（上次没过）", "neutral", checks("changed", { lastFailed: true })],
    [
      "代码已变（上次没过），等重跑",
      "neutral",
      checks("changed", { lastFailed: true, willRerun: true }),
    ],
    ["例子通过 3/3", "success", checks("examples", { passed: 3, total: 3 })],
    [
      "例子通过 3/3（改动前的结果）",
      "success",
      checks("examples", { passed: 3, total: 3, isEarlier: true }),
    ],
    ["只有自测通过", "neutral", checks("self")],
    ["例子还没确认", "neutral", checks("unconfirmed")],
    [
      "在 feat-export 分支上，这里还没有",
      "neutral",
      checks("elsewhere", { madeIn: "feat-export" }),
    ],
    ["在别的分支上，这里还没有", "neutral", checks("elsewhere")],
    ["没有检查", "neutral", checks("none")],
    ["未开始", "neutral", checks("not-started")],
  ];
  const accepted = { nodeId: "export", action: "accepted" as const, updatedAt: SIGNED };
  const sentBack = { nodeId: "export", action: "rework" as const, updatedAt: SENT_BACK };
  const reason = (kind: "signoff" | "override" | "upstream", sourceNodeId = "export") => ({
    reworkDetails: [{ kind, sourceNodeId, sourceNodeTitle: "" }],
  });
  const mark = { path: "src/cal.js", line: 1, marker: "TODO", snippet: "// TODO" };
  /** `isJudged`: there was something the owner could look at, so the work has begun. */
  const OWNER: Array<[text: string | null, isJudged: boolean, Partial<ReconciledNode>]> = [
    [null, false, { humanState: "waiting" }],
    [null, false, { humanState: "in_progress" }],
    [
      "还没动过：src/two.js",
      false,
      { humanState: "in_progress", openBecause: { files: ["src/two.js"] } },
    ],
    [
      "没过的是：npm test、EX-002",
      false,
      { humanState: "in_progress", openBecause: { failing: ["npm test", "EX-002"] } },
    ],
    ["检查通过就算做完", false, { humanState: "in_progress", openBecause: { unchecked: true } }],
    [
      "也没写怎么看，轮到 AI 补",
      false,
      { humanState: "in_progress", openBecause: { noCheck: true } },
    ],
    ["等你拍板", false, { humanState: "needs_decision" }],
    ["等你看", true, { humanState: "ready_for_review" }],
    ["程序查过，不用你看", true, { humanState: "checked" }],
    ["已有", true, { humanState: "existing" }],
    [
      "已有 仓库里记着验收过，最近改过",
      true,
      {
        humanState: "existing",
        broughtVerdict: { action: "accepted" },
        changedSinceAccepted: true,
      },
    ],
    [
      "等你看 代码里有 1 处“TODO”这类记号",
      true,
      { humanState: "ready_for_review", findings: [mark] },
    ],
    ["改过了，没有检查能证明", true, { humanState: "ready_for_review", isUnproven: true }],
    [
      "仓库里记着打回过，等你在这台电脑上确认：字太小",
      true,
      { humanState: "ready_for_review", broughtVerdict: { action: "rework", note: "字太小" } },
    ],
    ["12-20 验收过", true, { humanState: "human_accepted", humanSignoff: accepted }],
    [
      "12-20 验收过 之后改过",
      true,
      { humanState: "human_accepted", humanSignoff: accepted, changedSinceAccepted: true },
    ],
    [
      "12-20 验收过 之后改过，上游打回中",
      true,
      {
        humanState: "human_accepted",
        humanSignoff: accepted,
        changedSinceAccepted: true,
        upstreamSentBack: true,
      },
    ],
    ["验收过", true, { humanState: "human_accepted" }],
    [
      "12-21 打回，等 AI 重做",
      true,
      { humanState: "needs_rework", humanSignoff: sentBack, ...reason("signoff") },
    ],
    ["已重做，等你复看", true, { humanState: "ready_for_review", humanSignoff: sentBack }],
    ["你改了决定，等 AI 照着改", false, { humanState: "needs_rework", ...reason("override") }],
    ["被上游卡住", false, { humanState: "blocked_upstream", ...reason("upstream", "core") }],
    ["被上游卡住", false, { humanState: "needs_rework", ...reason("upstream", "core") }],
  ];

  it("says for every combination what the checks found and what the owner did, without a contradiction", () => {
    for (const [checkText, tone, line] of CHECKS) {
      expect(describeChecks(zh, line)).toMatchObject({ text: checkText, tone });
      for (const [ownerText, isJudged, facts] of OWNER) {
        const lines = describeNode(zh, nodeWith({ ...facts, checks: line }), "zh");
        // What the owner has judged was made, whatever this branch knows about it.
        const isImpossible = line.level === "not-started" && isJudged;
        const expected = [isImpossible ? "没有检查" : checkText, ownerText];
        expect([lines.checks.text, textOf(lines.owner)]).toEqual(expected);
      }
    }
  });

  it("does not call work red that was sent back anyway", () => {
    const failing = { checks: checks("failed", { culprits: ["EX-001"] }) };
    const toneOf = (facts: Partial<ReconciledNode>) =>
      describeNode(zh, nodeWith({ ...failing, ...facts }), "zh").checks.tone;
    expect(toneOf({ humanState: "needs_rework", ...reason("signoff") })).toBe("warn");
    expect(toneOf({ humanState: "human_accepted" })).toBe("danger");
  });

  it("writes the date the way each language does", () => {
    const node = nodeWith({ humanState: "human_accepted", humanSignoff: accepted });
    expect(textOf(describeNode(MESSAGES.en, node, "en").owner)).toBe("Accepted Dec 20");
  });

  it("works out the first line itself when the server is older than the page", () => {
    const ran = (exitCode: number, facts: Partial<ReconciledNode> = {}) => {
      const run = { id: "r", cmd: "npm test", exitCode, durationMs: 1, finishedAt: SIGNED };
      return { latestEvidence: { ...run, outputTail: "" }, ...facts };
    };
    const situations: Array<[text: string, Partial<ReconciledNode>]> = [
      ["未开始", { status: "not_started" }],
      ["没有检查", { status: "in_progress" }],
      ["只有自测通过", { status: "verified", ...ran(0) }],
      ["没通过", { status: "drift_or_failed", ...ran(1) }],
      ["代码已变", { ...ran(0, { evidenceStale: true }) }],
      ["代码已变，等重跑", { ...ran(0, { evidenceStale: true, needsAutoReverify: true }) }],
      ["代码已变（上次没过）", { ...ran(2, { evidenceStale: true }) }],
    ];
    for (const [text, facts] of situations) {
      expect(describeChecks(zh, checksOf(nodeWith(facts))).text).toBe(text);
    }
  });

  it("puts finished work that fails first and calls it that", () => {
    const failing = { checks: checks("failed"), humanState: "human_accepted" as const };
    const nodes = [
      nodeWith({ id: "waits", humanState: "ready_for_review" }),
      nodeWith({ id: "fine", humanState: "human_accepted", checks: checks("self") }),
      nodeWith({ id: "building", humanState: "in_progress", checks: checks("failed") }),
      nodeWith({ id: "broken", ...failing }),
      nodeWith({ id: "decide", humanState: "needs_decision" }),
      nodeWith({ id: "sent-back", humanState: "needs_rework", ...reason("signoff", "sent-back") }),
      nodeWith({ id: "stuck", humanState: "blocked_upstream", ...reason("upstream") }),
    ];
    const listed = listAttention(nodes).map(({ id }) => id);
    expect(listed).toEqual(["broken", "waits", "decide"]);
    // Whose turn it is, the server and the page see the same way.
    const input = { nodes, rules: [], events: [], deadEnds: [] } as unknown as Parameters<
      typeof listForOwner
    >[0];
    const now = listForOwner(input).now.flatMap((item) => ("nodeId" in item ? [item.nodeId] : []));
    expect([...now].sort()).toEqual([...listed].sort());
    expect(stageBadge(nodes[3]!, "human_accepted", "zh").label).toBe("没通过");
    expect(stageBadge(nodes[1]!, "human_accepted", "zh").label).toBe(zh.humanAccepted);
    expect(stageBadge(nodes[2]!, "in_progress", "zh").label).toBe(zh.humanInProgress);
  });
});

describe("what the owner said and has not saved", () => {
  const verdict = { nodeId: "export", action: "accepted" as const, updatedAt: SIGNED };
  const sentBack = { ...verdict, action: "rework" as const };
  const reason = (kind: "signoff" | "upstream", sourceNodeId = "export") => ({
    reworkDetails: [{ kind, sourceNodeId, sourceNodeTitle: "" }],
  });
  const answer = { nodeId: "export", statementHash: "h", action: "approve" as const };
  const two = [
    { ...answer, assumptionId: "A-1" },
    { ...answer, assumptionId: "A-2" },
  ];
  const nothing = { answers: [] };

  it("is said in the second line, wherever a milestone is shown", () => {
    type Draft = Partial<ReconciledNode> & Pick<DraftedNode, "unsaved">;
    const situations: Array<[string, ReconciledNode["humanState"], Draft]> = [
      [
        "答了 2 个，还没保存",
        "needs_decision",
        { humanState: "waiting", unsaved: { answers: two } },
      ],
      [
        "12-20 验收过（还没保存）",
        "ready_for_review",
        {
          humanState: "human_accepted",
          humanSignoff: verdict,
          unsaved: { answers: two, verdict },
        },
      ],
      [
        "12-20 打回，等 AI 重做（还没保存）",
        "human_accepted",
        {
          humanState: "needs_rework",
          humanSignoff: sentBack,
          ...reason("signoff"),
          unsaved: { ...nothing, verdict: sentBack },
        },
      ],
      [
        "收回了原来的结论（还没保存）",
        "human_accepted",
        { humanState: "ready_for_review", unsaved: { ...nothing, verdict: null } },
      ],
      // The question is still open, and that is what the line is about.
      ["等你拍板", "needs_decision", { humanSignoff: verdict, unsaved: { ...nothing, verdict } }],
      // Not said about this one, but about one that it builds on.
      [
        "被上游卡住（还没保存）",
        "waiting",
        { humanState: "blocked_upstream", ...reason("upstream", "core"), unsaved: nothing },
      ],
      ["等你看", "ready_for_review", { unsaved: nothing }],
    ];
    for (const [text, humanState, draft] of situations) {
      const saved = nodeWith({ humanState, checks: checks("self") });
      const { owner } = describeNode(zh, saved, "zh", { ...saved, ...draft });
      expect(textOf(owner)).toBe(text);
    }
  });
});

const command: ExampleCheck = { run: "npx export", expect: { equals: "1\t2\n\n3" } };
const example = (facts: Partial<ExampleView> = {}): ExampleView => ({
  exampleId: "example:1",
  label: "EX-001",
  base: "b1",
  kind: "command",
  title: "Export by date",
  check: command,
  contentId: "c1",
  showsResult: true,
  state: "passed",
  isConfirmed: true,
  isRetired: false,
  paths: [],
  counts: true,
  rules: [],
  runsByItself: true,
  isBroken: false,
  ...facts,
});
const milestone = nodeWith({});
const about = { nodeId: "export", title: "Export" };
const proposed = { isConfirmed: false, about };

describe("an example on the page", () => {
  it("describes its state, and a foreign one by where it comes from", () => {
    const situations: Array<[text: string, tone: StatusLine["tone"], Partial<ExampleView>]> = [
      ["通过", "success", {}],
      ["通过（改动前的结果）", "success", { isEarlier: true }],
      ["结果不稳定", "warn", { isUnstable: true }],
      ["没通过", "danger", { state: "failed", isUnstable: true }],
      // The owner asked for something else since, so the example may be what has to change.
      ["没通过", "warn", { state: "failed", advice: "sent-back" }],
      ["跑不起来", "warn", { state: "cannot-run" }],
      ["代码已变", "neutral", { state: "changed" }],
      ["代码已变（上次没过）", "neutral", { state: "changed", lastFailed: true }],
      ["还没跑过", "neutral", { state: "not-run" }],
      [
        "来自 feat-export，还没在这个分支通过过",
        "neutral",
        { state: "not-run", counts: false, madeIn: "feat-export" },
      ],
    ];
    for (const [text, tone, facts] of situations) {
      expect(describeExample(zh, example(facts))).toEqual({ text, tone });
    }
  });

  it("describes how it runs and what should come out, with codes only when they are unusual", () => {
    expect(describeCheck(zh, command)).toEqual({
      run: "$ npx export",
      output: "1\t2\n\n3",
      has: [],
      hasNot: [],
      errorHas: [],
    });
    const silent = describeCheck(zh, { run: "true", expect: { equals: "", exitCode: 0 } });
    expect(silent).toMatchObject({ remark: "什么都没有" });
    expect(silent.output).toBeUndefined();
    expect(describeCheck(zh, { run: "npm test", expect: {} }).remark).toBe(
      "只看能不能跑完，不看结果",
    );
    expect(
      describeCheck(zh, {
        run: "npx export --from x",
        expect: { exitCode: 2, stderr: ["bad date"], contains: ["a"], excludes: ["b"] },
      }),
    ).toMatchObject({ code: "退出码 2", errorHas: ["bad date"], has: ["a"], hasNot: ["b"] });
    const request = { method: "GET", path: "/api/orders" };
    expect(
      describeCheck(zh, {
        serve: "node server.js",
        request,
        expect: { status: 401, json: { error: "login" } },
      }),
    ).toMatchObject({
      run: "GET /api/orders",
      start: "node server.js",
      code: "状态码 401",
      output: '{\n  "error": "login"\n}',
    });
    const usual = describeCheck(zh, { serve: "x", request, expect: { status: 200 } });
    expect(usual.code).toBeUndefined();
  });

  it("offers to confirm together only new proposals that failed before the fix and pass now", () => {
    const caught = { at: SIGNED, output: "wrong" };
    const fixed = example({ ...proposed, caught });
    expect(listFixed([fixed])).toEqual([fixed]);
    const others = [
      example({ ...proposed }),
      example({ caught }),
      example({ ...proposed, caught, state: "failed" }),
      example({ ...proposed, caught, state: "changed" }),
      example({ ...proposed, caught, isEarlier: true }),
      example({ ...proposed, caught, isUnstable: true }),
      example({ caught, proposal: { ...example(), caught } }),
    ];
    expect(listFixed(others)).toEqual([]);
  });

  it("tells the examples of a milestone from those that only touch its files", () => {
    const own = example({ exampleId: "own", about, paths: ["src/export/**"] });
    const near = example({ exampleId: "near", paths: ["src/export/date.ts"] });
    const above = example({ exampleId: "above", paths: ["src/**"] });
    const far = example({ exampleId: "far", paths: ["src/pay/**"] });
    const everywhere = example({ exampleId: "everywhere", paths: [] });
    // The id was given to another milestone since.
    const reused = example({ exampleId: "reused", about: { nodeId: "export", title: "Import" } });
    const split = splitExamples([far, near, own, everywhere, reused, above], milestone);
    expect(split.own).toEqual([own]);
    expect(split.touching).toEqual([near, above]);
  });
});

describe("accepting a milestone together with its examples", () => {
  const first = example({ ...proposed, exampleId: "e1", base: "b1" });
  const second = example({ ...proposed, exampleId: "e2", base: "b2" });

  it("takes what waits for the owner here, unless the tick is off", () => {
    const others = [
      example({ about, exampleId: "agreed" }),
      // Accepting the work is no answer to whether another wording may take its place.
      example({ about, exampleId: "rewritten", proposal: example() }),
      example({ ...proposed, exampleId: "elsewhere", counts: false }),
      example({ isConfirmed: false, exampleId: "alone" }),
    ];
    const waiting = listWaiting([first, ...others, second], milestone);
    expect(waiting).toEqual([first, second]);
    expect(toConfirm(waiting, undefined)).toEqual([
      { id: "e1", base: "b1" },
      { id: "e2", base: "b2" },
    ]);
    const choice = setTick(undefined, second, false);
    expect(toConfirm(waiting, choice).map(({ id }) => id)).toEqual(["e1"]);
    const again = toConfirm(waiting, setTick(choice, second, true));
    expect(again.map(({ id }) => id)).toEqual(["e1", "e2"]);
  });

  it("leaves out what does not pass, unless the owner ticks it", () => {
    const wrong = example({ ...proposed, exampleId: "wrong", base: "w1", state: "failed" });
    const stuck = example({ ...proposed, exampleId: "stuck", state: "cannot-run" });
    const failedLast = { state: "changed" as const, lastFailed: true as const };
    const doubtful = example({ ...proposed, exampleId: "doubtful", ...failedLast });
    const waiting = [first, wrong, stuck, doubtful];
    const chosen = (choice?: Parameters<typeof toConfirm>[1], now = waiting) =>
      toConfirm(now, choice).map(({ id }) => id);
    expect(chosen()).toEqual(["e1"]);
    // Repaired after the owner accepted without it, so they have not agreed to it.
    const repaired = [first, { ...wrong, state: "passed" as const }];
    expect(chosen(markSeen(undefined, waiting), repaired)).toEqual(["e1"]);
    const ticked = setTick(undefined, wrong, true);
    expect(chosen(ticked)).toEqual(["e1", "wrong"]);
    expect(chosen(markSeen(ticked, waiting))).toEqual(["e1", "wrong"]);
  });

  it("still means the same example after the owner changed how it runs", () => {
    const seen = markSeen(undefined, [first, second]);
    const own = { id: "e1", from: "b1", to: "b1-manual" };
    const now = [{ ...first, base: "b1-manual" }, second];
    expect(toConfirm(now, followOwnChange(seen, own))[0]).toEqual({ id: "e1", base: "b1-manual" });
    // An agent was faster, and that version nobody has seen.
    const late = { ...own, from: "b7" };
    expect(toConfirm(now, followOwnChange(seen, late))[0]).toEqual({ id: "e1", base: "b1" });
  });

  it("confirms what was on the page when the owner accepted, not what an agent wrote afterwards", () => {
    const choice = markSeen(undefined, [first, second]);
    const changed = { ...first, base: "b9" };
    const late = example({ ...proposed, exampleId: "e4", base: "b4" });
    const now = [changed, second, late];
    // The old version is sent, so that the server refuses it.
    expect(toConfirm(now, choice)).toEqual([
      { id: "e1", base: "b1" },
      { id: "e2", base: "b2" },
    ]);
    expect(isTicked(late, choice)).toBe(false);
    expect(toConfirm(now, setTick(choice, late, true))).toContainEqual({ id: "e4", base: "b4" });
    // Accepting once more, or typing a note, does not count as having looked again.
    expect(toConfirm(now, markSeen(choice, now))).toContainEqual({ id: "e1", base: "b1" });
  });

  it("names what changed or was taken back, and goes by the present versions once it said so", () => {
    const third = example({ ...proposed, exampleId: "e3", base: "b3", label: "EX-003" });
    const refused = example({ ...proposed, exampleId: "e4", base: "b4" });
    const shown = [first, second, third, refused];
    // The tick was taken off before accepting.
    const choice = markSeen(setTick(undefined, refused, false), shown);
    const latest = [{ ...first, base: "b9", title: "Reworded" }, second, refused];
    expect(listMoved(zh, toConfirm(shown, choice), { shown, latest })).toEqual([
      "EX-001 Reworded",
      "EX-003 Export by date（已经撤回）",
    ]);
    expect(toConfirm(latest, updateSeen(choice, latest))).toEqual([
      { id: "e1", base: "b9" },
      { id: "e2", base: "b2" },
    ]);
  });
});

describe("the editor for an example", () => {
  const everything: ExampleCheck[] = [
    command,
    { run: "npx export", expect: { equals: "" } },
    {
      run: "npx export",
      prepare: "npm run build",
      input: "a\nb\n",
      timeoutSec: 90,
      expect: {
        exitCode: 2,
        contains: [" two  spaces", "two\nlines"],
        excludes: ["TODO"],
        stderr: ["bad"],
      },
    },
    {
      serve: "node server.js",
      port: 4000,
      request: {
        method: "POST",
        path: "/api/orders",
        headers: { Authorization: "Bearer $TOKEN" },
        body: '{"sent": "as text"}',
      },
      expect: { status: 201, json: [{ id: 1 }] },
    },
    {
      serve: "node server.js",
      request: { method: "PUT", path: "/x", body: { a: [1] } },
      expect: {},
    },
  ];

  it("loses nothing of an example when only its title changes", () => {
    for (const check of everything) {
      const before = { title: "Old", check, paths: ["src/a.ts", "src/b/**"] };
      const sent = toRequest({ ...formOf(before), title: "New" }, before);
      expect(sent).toEqual({ ...check, title: "New", paths: before.paths });
      expect(readExampleInput("/", sent).check).toEqual(check);
    }
  });

  it("keeps what was typed about an example that an agent took back meanwhile", () => {
    const typed = (from?: ExampleView) => {
      const draft = openDraft(from);
      return { ...draft, now: { ...draft.now, title: "My words", equals: "a\nb" } };
    };
    const gone = example({ exampleId: "gone", label: "EX-007" });
    const there = example({ exampleId: "there" });
    const kept = new Map([
      ["k1", typed(gone)],
      ["k2", typed(there)],
      ["k3", typed()],
    ]);
    expect(listHomelessExamples(kept, [there])).toEqual([
      { key: "k1", name: "EX-007 Export by date", text: "My words\nnpx export\na\nb" },
    ]);
  });

  it("writes what was typed in the form the server reads", () => {
    const blank = formOf();
    const typed = {
      ...blank,
      kind: "http" as const,
      title: "Needs a login",
      serve: "node server.js",
      request: "/api/orders",
      headers: "Accept: application/json\nX-Trace: a:b",
      body: '{"a": 1}',
      json: '{"error": "login"}',
      status: "401",
      paths: "src/api/**, src/auth.ts",
      // Left over from trying the other kind first.
      run: "npx export",
      stderr: "x",
    };
    const sent = toRequest(typed);
    expect(sent).toEqual({
      title: "Needs a login",
      serve: "node server.js",
      request: {
        method: "GET",
        path: "/api/orders",
        headers: { Accept: "application/json", "X-Trace": "a:b" },
        body: { a: 1 },
      },
      expect: { status: 401, json: { error: "login" } },
      paths: ["src/api/**", "src/auth.ts"],
    });
    expect(readExampleInput("/", sent).title).toBe("Needs a login");
    expect(toRequest({ ...typed, request: "post /x" }).request).toMatchObject({ method: "POST" });
    expect(() => toRequest({ ...typed, json: "{error" })).toThrow(SyntaxError);
    const prints = { ...blank, title: "T", run: "npx x", equals: "  a\nb\n" };
    expect(toRequest(prints).expect).toEqual({ equals: "  a\nb\n" });
    expect(toRequest({ ...prints, isSilent: true }).expect).toEqual({ equals: "" });
  });
});
