import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Attention,
  type AttentionInput,
  type AttentionItem,
  describeAttention,
  listAttention,
} from "../src/engine/attention.js";
import type { CardsView } from "../src/engine/cards.js";
import { getDeliveryStatus } from "../src/engine/delivery.js";
import { createDemoSnapshot } from "../src/engine/demoData.js";
import type { ExampleView } from "../src/engine/exampleViews.js";
import { formatReviewFeedback } from "../src/engine/feedback.js";
import { describeFleetServer } from "../src/engine/fleetRegistry.js";
import { inspectGit, readAddedLines } from "../src/engine/gitInspector.js";
import { appendJournalEvents, type RuleEvent } from "../src/engine/journal.js";
import type { HumanNodeState, ReconciledNode } from "../src/engine/reconciler.js";
import { markSeen, retireRule, setRule } from "../src/engine/ruleStore.js";
import { heardLabel, heardRuleId, type Rule } from "../src/engine/rules.js";
import type { RequirementRequest } from "../src/engine/runners.js";
import { hashStatement } from "../src/engine/schema.js";
import { findPlanInWork, HOUSEKEEPING } from "../src/engine/tasks.js";
import { loadBlueprintFromDisk, loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { type PlanlensServer, startServer } from "../src/server/httpServer.js";
import { loadRuleTable } from "../src/server/ruleTable.js";
import { examplesOf } from "./support/examples.js";
import { gitCallsDuring } from "./support/gitCalls.js";
import { createProject, type TestProject } from "./support/project.js";

const DAY = "2026-12-20T00:00:00.000Z";
const EN = { locale: "en" } as const;

describe("what needs the owner", () => {
  const node = (id: string, humanState: HumanNodeState, facts: Partial<ReconciledNode> = {}) =>
    ({
      id,
      title: `${id} title`,
      humanState,
      checks: { level: "self", passed: 0, total: 0 },
      assumptionStates: [],
      ...facts,
    }) as unknown as ReconciledNode;
  const failing = (id: string, ...culprits: string[]) =>
    node(id, "human_accepted", { checks: { level: "failed", passed: 0, total: 1, culprits } });
  const question = (state: "pending" | "approved") =>
    ({ state }) as ReconciledNode["assumptionStates"][number];

  /** A proposal that passes, unless `facts` say otherwise. */
  const example = (id: string, facts: Partial<ExampleView> = {}) =>
    ({
      exampleId: id,
      label: id,
      title: `${id} title`,
      counts: true,
      isConfirmed: false,
      isBroken: false,
      state: "passed",
      ...facts,
    }) as ExampleView;
  const madeFor = (id: string) => ({ about: { nodeId: id, title: `${id} title` } });
  const caught = { caught: { at: DAY, output: "wrong" } };
  const broken = (advice: ExampleView["advice"]) => ({
    isConfirmed: advice !== "unconfirmed",
    isBroken: true,
    state: "failed" as const,
    advice,
  });
  const proposal = { title: "", state: "passed" } as unknown as ExampleView["proposal"];

  const list = (nodes: ReconciledNode[], examples: ExampleView[] = [], rest: object = {}) =>
    listAttention({
      ...{ nodes, examples, blueprint: {}, rules: [], events: [], deadEnds: [], ...rest },
    } as unknown as AttentionInput);

  it("comes in the order it matters", () => {
    const version = (id: string, title: string) =>
      ({ id, at: DAY, title, text: title, status: "active", paths: [] }) as unknown as RuleEvent;
    const heads = [version("a", "Two decimals"), version("b", "Three decimals")];
    const disputed = { ruleId: "rule:1", label: "REQ-001", versions: heads, heads } as Rule;
    const { now, later } = list(
      [
        node("poster", "ready_for_review", {
          humanSignoff: { nodeId: "poster", action: "rework", updatedAt: DAY },
        }),
        node("export", "ready_for_review"),
        node("login", "needs_decision", {
          assumptionStates: [question("pending"), question("approved"), question("pending")],
        }),
        failing("core", "EX-2", "npm test"),
      ],
      [
        example("EX-1", madeFor("export")),
        example("EX-2", { ...broken("fix"), ...madeFor("core") }),
        example("EX-3", broken("rule-changed")),
        example("EX-4", { state: "not-run" }),
        example("EX-5", caught),
        example("EX-6", { isConfirmed: true, proposal }),
        example("EX-7", { ...caught, ...madeFor("core") }),
        example("EX-8", broken("unconfirmed")),
      ],
      {
        rules: [{ ...disputed, current: heads[1] }],
        lostVerdicts: [{ eventId: "mem-1", kind: "rework", nodeId: "x", title: "Wall", at: DAY }],
      },
    );
    expect(now).toEqual([
      {
        kind: "failing",
        nodeId: "core",
        title: "core title",
        culprits: ["EX-2", "npm test"],
        others: [],
      },
      {
        kind: "broken",
        exampleId: "EX-3",
        label: "EX-3",
        title: "EX-3 title",
        advice: "rule-changed",
      },
      { kind: "decide", nodeId: "login", title: "login title", questions: 2 },
      { kind: "conflict", ruleId: "rule:1", label: "REQ-001", title: "Three decimals" },
      { kind: "lost", eventId: "mem-1", title: "Wall" },
      {
        kind: "review",
        nodeId: "poster",
        title: "poster title",
        isRecheck: true,
        examples: [],
      },
      {
        kind: "review",
        nodeId: "export",
        title: "export title",
        isRecheck: false,
        examples: ["EX-1"],
      },
      { kind: "example", exampleId: "EX-6" },
    ]);
    // Whether they were ever confirmed or not, these guard the project already.
    const examples = ["EX-4", "EX-5", "EX-7", "EX-8"];
    expect(later).toEqual({ ruleChanges: [], forgotten: [], deadEnds: [], examples });
  });

  const short = (item: AttentionItem): string => {
    switch (item.kind) {
      case "failing":
        return `failing ${[item, ...item.others].map(({ nodeId }) => nodeId).join("+")}: ${item.culprits.join("+")}`;
      case "review":
        return [`${item.isRecheck ? "recheck" : "review"} ${item.nodeId}`, ...item.examples].join(
          " with ",
        );
      case "example":
        return `example ${item.exampleId}`;
      case "broken":
        return `broken ${item.exampleId}`;
      default:
        return item.kind;
    }
  };

  it.each<[string, ReconciledNode[], ExampleView[], string[]]>([
    [
      "work that is an agent's turn",
      (["needs_rework", "in_progress", "blocked_upstream", "waiting"] as const).map((state) =>
        node(state, state),
      ),
      [],
      [],
    ],
    [
      "proposals for work that is not finished",
      [node("a", "in_progress"), node("b", "waiting"), node("c", "needs_decision")],
      [example("EX-1", madeFor("a")), example("EX-2", madeFor("b")), example("EX-3", madeFor("c"))],
      ["decide"],
    ],
    ["an example that guards another branch", [], [example("EX-1", { counts: false })], []],
    ["a confirmed example that passes", [], [example("EX-1", { isConfirmed: true })], []],
    [
      "milestones that fail for the same command",
      [
        failing("a", "npm test"),
        failing("b", "EX-1"),
        failing("c", "npm test"),
        failing("d", "EX-2", "npm test"),
        failing("e", "npm run lint"),
      ],
      [],
      ["failing a+c+d: npm test+EX-2", "failing b: EX-1", "failing e: npm run lint"],
    ],
    [
      "an example that cannot run or was not run again, in a milestone that fails for another reason",
      [failing("a", "npm test")],
      [
        example("EX-1", {
          isConfirmed: true,
          state: "cannot-run",
          advice: "cannot-run",
          ...madeFor("a"),
        }),
        example("EX-2", {
          isConfirmed: true,
          state: "changed",
          advice: "unchecked",
          ...madeFor("a"),
        }),
      ],
      ["failing a: npm test", "broken EX-1", "broken EX-2"],
    ],
    [
      "an example whose milestone says the same",
      [failing("a", "EX-1")],
      [example("EX-1", { ...broken("fix"), ...madeFor("a"), proposal })],
      ["failing a: EX-1"],
    ],
    [
      "a confirmed example that broke while its milestone is still open",
      [node("a", "in_progress")],
      [example("EX-1", { ...broken("fix"), ...madeFor("a") })],
      ["broken EX-1"],
    ],
    [
      "milestones whose examples wait for the owner to choose a wording",
      [node("a", "human_accepted"), failing("b", "npm test")],
      [
        example("EX-1", { ...broken("wording-waits"), ...madeFor("a"), proposal }),
        example("EX-2", { ...broken("wording-waits"), ...madeFor("b"), proposal }),
      ],
      ["failing b: npm test", "broken EX-1", "broken EX-2"],
    ],
    [
      "new examples that come with work to look at, and another wording of a confirmed one",
      [node("a", "ready_for_review")],
      [
        example("EX-1", madeFor("a")),
        example("EX-2", { isConfirmed: true, proposal, ...madeFor("a") }),
      ],
      ["review a with EX-1", "example EX-2"],
    ],
    [
      "work that follows another decision by now",
      [node("a", "ready_for_review", { previousReworkNote: "MySQL" })],
      [],
      ["recheck a"],
    ],
  ])("does not repeat or mix up: %s", (_situation, nodes, examples, expected) => {
    expect(list(nodes, examples).now.map(short)).toEqual(expected);
  });

  it("leaves what an agent wrote for open work to the agent, and asks nobody about the rest", () => {
    const examples = [
      example("EX-1", madeFor("a")),
      example("EX-2", { about: { nodeId: "b", title: "What b was before" } }),
      example("EX-3", madeFor("b")),
      example("EX-4", madeFor("c")),
    ];
    const nodes = [node("a", "human_accepted"), node("b", "in_progress"), node("c", "checked")];
    const { now, later } = list(nodes, examples);
    expect([now, later.examples]).toEqual([[], ["EX-1", "EX-2", "EX-4"]]);
  });

  describe("an AI that was sent out and did not do it", () => {
    const at = (minute: number) => new Date(Date.parse(DAY) + minute * 60_000).toISOString();
    /** Sent out in minute 10, over in minute 12. */
    const task = (id: string, facts: Partial<RequirementRequest> = {}) =>
      ({
        id,
        title: `${id} task`,
        runnerLabel: "Codex",
        status: "failed",
        createdAt: at(10),
        updatedAt: at(12),
        outputTail: "Reading\n\u001b[31mError: not logged in.\u001b[0m\n}\n",
        ...facts,
      }) as RequirementRequest;
    const untouched = { matchedFiles: [], latestEvidence: null };
    const verdict = (nodeId: string, action: "accepted" | "rework", minute: number) => ({
      humanSignoff: { nodeId, action, updatedAt: at(minute) },
    });
    const sentBack = (id: string, facts: Partial<ReconciledNode> = {}) =>
      node(id, "needs_rework", { ...untouched, ...verdict(id, "rework", 5), ...facts });
    const accepted = (minute: number) =>
      node("poster", "human_accepted", { ...untouched, ...verdict("poster", "accepted", minute) });
    const planned = (id: string) => node(id, "waiting", untouched);
    const undone = (nodes: ReconciledNode[], requests: RequirementRequest[], rest: object = {}) =>
      list(nodes, [], { requests, ...rest }).now.filter(({ kind }) => kind === "task");
    const forPoster = task("r1", { targetNodeId: "poster" });

    it("is named with its reason, before what the owner has to look at", () => {
      const nodes = [node("export", "ready_for_review"), sentBack("poster"), failing("core", "x")];
      const { now } = list(nodes, [], { requests: [forPoster] });
      expect(now.map(({ kind }) => kind)).toEqual(["failing", "task", "review"]);
      expect(now[1]).toEqual({
        ...{ kind: "task", requestId: "r1", nodeId: "poster", title: "poster title" },
        ...{ others: [], runner: "Codex", reason: "Error: not logged in." },
      });
      const say = (locale: "zh" | "en") => describeAttention(now[1]!, { nodes }, locale);
      expect(say("zh")).toBe("AI 没做成：poster title (poster)，Codex：Error: not logged in.");
      expect(say("en")).toBe(
        "The AI did not do it: poster title (poster), Codex: Error: not logged in.",
      );
      // A new request is a milestone of its own.
      expect(undone([planned("r2")], [task("r2", { outputTail: "" })])).toMatchObject([
        { requestId: "r2", nodeId: "r2", reason: "" },
      ]);
    });

    const file = (minute: number) =>
      ({ path: "a.ts", mtimeMs: Date.parse(at(minute)) }) as ReconciledNode["matchedFiles"][number];
    const run = (minute: number) =>
      ({ finishedAt: at(minute), exitCode: 1 }) as ReconciledNode["latestEvidence"];
    const result = { at: at(13), outcome: "passed" as const, output: "" };
    const again = (facts: Partial<RequirementRequest>) => [
      task("r2", { targetNodeId: "poster", createdAt: at(20), updatedAt: at(20), ...facts }),
      forPoster,
    ];

    const ofPoster = [example("EX-1", { isConfirmed: true, result, ...madeFor("poster") })];
    const putAway = [{ kind: "seen", targetIds: ["r1"] }];
    it.each<[string, string[], ReconciledNode, RequirementRequest[]?, object?]>([
      ["files changed while it worked", ["r1"], sentBack("poster", { matchedFiles: [file(11)] })],
      ["files changed since", [], sentBack("poster", { matchedFiles: [file(13)] })],
      ["checked while it worked", ["r1"], sentBack("poster", { latestEvidence: run(11) })],
      ["checked since", [], sentBack("poster", { latestEvidence: run(13) })],
      ["an example of it ran since", [], sentBack("poster"), [forPoster], { examples: ofPoster }],
      ["accepted before", ["r1"], accepted(5)],
      ["accepted while it worked", [], accepted(11)],
      ["accepted since", [], accepted(13)],
      ["sent back once more", ["r1"], sentBack("poster", verdict("poster", "rework", 13))],
      ["another AI is at it", [], sentBack("poster"), again({ status: "running" })],
      ["another AI failed as well", ["r2"], sentBack("poster"), again({})],
      ["the owner put it away", [], sentBack("poster"), [forPoster], { events: putAway }],
      ["it has left the plan", [], sentBack("export")],
    ])("stays until something newer says otherwise: %s", (_name, left, one, requests, rest) => {
      const items = undone([one], requests ?? [forPoster], rest);
      expect(items.map((item) => item.kind === "task" && item.requestId)).toEqual(left);
    });

    it("is about all that went out with the feedback, and about the map until it is drawn", () => {
      const feedback = (id: string, facts: Partial<RequirementRequest> = {}) =>
        task(id, { title: HOUSEKEEPING.feedback.en, ...facts });
      const late = sentBack("late", verdict("late", "rework", 13));
      const nodes = [sentBack("poster"), sentBack("export"), late, planned("mail")];
      const said = { poster: 5, export: 5, late: 13 };
      const events = Object.entries(said).map(([nodeId, minute]) => ({
        ...{ kind: "signoff", action: "rework", nodeId, at: at(minute) },
      }));
      const names = (requests: RequirementRequest[]) =>
        undone(nodes, requests, { events }).map(
          (item) => item.kind === "task" && [item.title, ...item.others.map(({ title }) => title)],
        );
      expect(names([feedback("f1")])).toEqual([["poster title", "export title"]]);
      const alone = task("r2", { targetNodeId: "poster", status: "running", createdAt: at(20) });
      expect(names([alone, feedback("f1")])).toEqual([["export title"]]);
      const second = feedback("f2", { status: "dispatched", createdAt: at(20) });
      expect(names([second, feedback("f1")])).toEqual([]);
      // Words about the project as a whole name no milestone, and wait until more are sent.
      for (const one of [planned("mail"), accepted(5)]) {
        const [item] = undone([one], [feedback("f1")], { events });
        expect(item).toMatchObject({ title: HOUSEKEEPING.feedback.en, others: [] });
        expect(item).not.toHaveProperty("nodeId");
        expect(undone([one], [second, feedback("f1")], { events })).toEqual([]);
      }
      expect(undone([accepted(13)], [feedback("f1")], { events })).toEqual([]);

      const plan = task("p1", { title: HOUSEKEEPING.plan.zh });
      const drawn = (minute: number) => ({ blueprint: { mappedAt: at(minute) } });
      for (const [nodes, rest] of [[[]], [[planned("mail")]], [[], drawn(5)]] as const) {
        expect(undone([...nodes], [plan], rest)).toMatchObject([{ requestId: "p1", isPlan: true }]);
      }
      expect(undone([], [plan], drawn(11))).toEqual([]);
      // Older versions had the AI write a plan, and did not note when.
      const old = task("p0", { title: "让 AI 整理计划" });
      expect(undone([], [old])).toHaveLength(1);
      expect(undone([planned("mail")], [old])).toEqual([]);
      const newer = task("p2", { title: HOUSEKEEPING.plan.en, status: "done", createdAt: at(20) });
      expect(undone([], [newer, plan])).toEqual([]);
    });

    it("keeps nobody from asking for a plan once it cannot be at it any more", () => {
      const isAtIt = (facts: Partial<RequirementRequest>, minutesAgo = 0) => {
        const updatedAt = new Date(Date.now() - minutesAgo * 60_000).toISOString();
        const plan = task("p1", { title: HOUSEKEEPING.plan.zh, updatedAt, ...facts });
        return findPlanInWork([plan], () => ({ mappedAt })) !== undefined;
      };
      let mappedAt: string | undefined;
      const gone = spawnSync(process.execPath, ["-e", ""]).pid;
      expect([
        isAtIt({ status: "running", pid: process.pid }, 90),
        // Its service was stopped, and never heard how it ended.
        isAtIt({ status: "running", pid: gone }),
        // A terminal took it, and does not say when it is done.
        isAtIt({ status: "dispatched" }, 10),
        isAtIt({ status: "dispatched" }, 40),
        isAtIt({ status: "queued" }),
        isAtIt({ status: "running", title: "Another task" }),
      ]).toEqual([true, false, true, false, false, false]);
      mappedAt = at(15);
      expect(isAtIt({ status: "dispatched" }, 10)).toBe(false);
    });
  });

  it("reads in one line on the command line, each cause once and with what to do", () => {
    const mark = { path: "src/a.ts", line: 1, marker: "TODO", snippet: "" };
    const nodes = [
      ...["a", "b", "c"].map((id) => failing(id, "npm test")),
      node("d", "ready_for_review", { isUnproven: true, findings: [mark] }),
    ];
    const examples = [
      example("EX-1", { isConfirmed: true, state: "cannot-run", advice: "cannot-run" }),
      example("EX-2", { ...broken("sent-back") }),
      example("EX-3", { state: "failed", ...madeFor("d") }),
    ];
    const say = (locale: "zh" | "en") =>
      list(nodes, examples).now.map((item) => describeAttention(item, { nodes, examples }, locale));
    expect(say("zh")).toEqual([
      "做好的东西现在没过：a title (a) 等 3 个，npm test",
      "确认过的例子跑不起来：EX-1 EX-1 title，运行 `planlens verify EX-1`",
      "例子写的可能是旧要求：EX-2 EX-2 title",
      "改过了，没有检查能证明，等你看：d title (d)，例子 EX-3 没过，带 1 条例子，代码里有 1 处“TODO”这类记号",
    ]);
    expect(say("en")).toEqual([
      "Finished, but fails now: a title (a) and 2 more, npm test",
      "Confirmed example cannot run: EX-1 EX-1 title, run `planlens verify EX-1`",
      "This example may show the old requirement: EX-2 EX-2 title",
      "Changed, but no check can prove it, look at: d title (d), example EX-3 fails, with 1 example(s), 1 mark(s) like “TODO” left in the code",
    ]);
  });

  it("is there in the demo, which reads no project", () => {
    const { attention, cards } = createDemoSnapshot();
    expect(attention.now.map(short)).toEqual(["broken demo-example-2", "decide", "decide"]);
    expect(attention.later.examples).toEqual(["demo-example-3"]);
    const { examples } = cards.milestones["retry-policy"]!;
    expect(examples).toEqual(["demo-example-1", "demo-example-3"]);
  });

  const entry = { workspaceId: "w", name: "Demo", cwd: "/x", port: 1 };

  it("is no failure in the overview when nothing is known to be broken", () => {
    const stateFor = (advice: ExampleView["advice"]) => {
      const examples = [example("EX-1", { ...broken(advice), proposal })];
      const state = { nodes: [], examples, attention: list([], examples) };
      const [item] = describeFleetServer(entry, state, false).attentionItems;
      return [item!.advice, item!.humanState];
    };
    const states = (["fix", "wording-waits", "cannot-run", "sent-back"] as const).map(stateFor);
    expect(states).toEqual([
      ["fix", "human_accepted"],
      ["wording-waits", "needs_decision"],
      ["cannot-run", "needs_decision"],
      ["sent-back", "needs_decision"],
    ]);
  });

  it("says once in the overview what several milestones fail for", () => {
    const nodes = ["a", "b", "c"].map((id) => failing(id, "npm test"));
    const { attentionItems, failingCount } = describeFleetServer(
      entry,
      { nodes, attention: list(nodes) },
      false,
    );
    expect(attentionItems).toMatchObject([{ kind: "failing", title: "a title", others: 2 }]);
    expect(failingCount).toBe(3);
  });

  it("is counted as before for a project that an older version serves", () => {
    const nodes = [failing("a", "npm test"), node("b", "needs_rework"), node("c", "in_progress")];
    const { attentionCount, attentionItems } = describeFleetServer(entry, { nodes }, false);
    expect([attentionCount, attentionItems.map(({ nodeId }) => nodeId)]).toEqual([2, ["a", "b"]]);
  });
});

/** What a page reads of an answer. */
interface State {
  attention: Attention;
  cards: CardsView;
  scopeDriftFiles: unknown[];
  nodes: ReconciledNode[];
  code?: string;
  [key: string]: unknown;
}

describe("in a real project", () => {
  const CORE = { id: "core", title: "Core storage", summary: "Rows", expectedFiles: ["src/**"] };
  const DATABASE = { id: "A-1", statement: "Which database?", risk: "high" };
  const PLAN = ".planlens/blueprint.json";

  let project: TestProject;
  let dir: string;
  const servers: PlanlensServer[] = [];
  const registry = process.env.PLANLENS_REGISTRY_PATH;

  const open = (nodes: object[] = []) => {
    project = createProject(nodes);
    dir = project.dir;
    process.env.PLANLENS_REGISTRY_PATH = path.join(dir, ".registry.json");
  };
  const serve = async (options: { cwd?: string; demo?: boolean; readonly?: boolean } = {}) => {
    const server = await startServer({ cwd: dir, port: 0, disableAutoVerify: true, ...options });
    servers.push(server);
    return server;
  };
  const call = async (url: string, body?: object): Promise<State & { status: number }> => {
    const res = await fetch(url, body ? { method: "POST", body: JSON.stringify(body) } : {});
    return { ...((await res.json()) as State), status: res.status };
  };
  const load = () => loadWorkspaceSnapshot(dir, EN);
  const writePlan = (change: object) => project.write(PLAN, { ...project.json(PLAN), ...change });
  const rule = (text: string, paths: string[], source: "agent" | "human" = "human") =>
    setRule(dir, { text, paths, source }, EN).rule;

  beforeEach(() => open());
  afterEach(async () => {
    while (servers.length > 0) await servers.pop()!.close();
    if (registry === undefined) delete process.env.PLANLENS_REGISTRY_PATH;
    else process.env.PLANLENS_REGISTRY_PATH = registry;
    project.remove();
  });

  it("shows the same list on the page, in the overview and on the command line", async () => {
    project.remove();
    const print = { ...CORE, id: "print", title: "Wall poster", assumptions: [DATABASE] };
    open([{ ...CORE, look: ["Open the invoice"] }, print]);
    project.write("src/core.ts", "export const v = 2;\n");
    const { propose, confirm, ran, reword } = examplesOf(dir);
    const guard = propose("Rounds totals");
    confirm(guard.label);
    await ran([guard.current], "failed");
    for (let i = 0; i < 9; i += 1) {
      const { label, current } = propose(`Proposal ${i}`);
      confirm(label);
      await ran([current], "passed");
      reword(label, `print more ${i}`);
    }

    const { url } = await serve();
    const { now } = (await call(`${url}/api/state?lang=en`)).attention;
    expect(now.map(({ kind }) => kind)).toEqual([
      ...["broken", "decide", "review"],
      ...Array(9).fill("example"),
    ]);

    const overview = async (lang: string) => {
      const answer = (await call(`${url}/api/fleet?lang=${lang}`)) as unknown;
      return (answer as { fleet: Array<ReturnType<typeof describeFleetServer>> }).fleet;
    };
    const fleet = await overview("en");
    expect(fleet[0]!.attentionCount).toBe(now.length);
    expect(fleet[0]!.attentionItems.map(({ kind, title }) => [kind, title])).toEqual([
      ["broken", "Rounds totals"],
      ["decide", "Wall poster"],
      ["review", "Core storage"],
      ...Array.from({ length: 9 }, (_, i) => ["example", `Proposal ${i}`]),
    ]);

    for (const [sentence, heading, table, options] of [
      ["1 个做好的东西现在没过，先看它；另外 11 件事等你", "需要负责人处理", "模块", []],
      [
        "1 finished thing fails now, look at it first; 11 more wait for you",
        "Needs the Owner",
        "PART",
        ["--lang", "en"],
      ],
    ] as const) {
      const { stdout, status } = project.cli(["status", ...options]);
      expect(status).toBe(2);
      // The same sentence as at the top of the page, and on the card of the project.
      expect(stdout.split("\n")[0]).toBe(sentence);
      const [card] = await overview(options[1] ?? "zh");
      expect(card!.standing).toEqual({ tone: "danger", text: sentence });
      const block = stdout.slice(stdout.indexOf(heading)).split("\n\n")[0]!.split("\n");
      expect(block.length).toBeLessThanOrEqual(10);
      expect(block[0]).toContain("12");
      ["Rounds totals", "Wall poster", "Core storage", "Proposal 0"].forEach((title, i) => {
        expect(block[i + 1]).toContain(title);
      });
      // What is not shown is counted: twelve things, a heading and this line.
      expect(block.at(-1)).toContain(String(12 - (block.length - 2)));
      expect(stdout.indexOf(heading)).toBeLessThan(stdout.indexOf(table));
    }
  });

  it("keeps apart what can wait, until the owner has dealt with it", async () => {
    const { ruleId, versions } = rule("Amounts use two decimals", [], "agent");
    rule("Use SQLite", []);
    const text = "From now on use tabs";
    const said = { ruleId: heardRuleId(text), label: heardLabel(text), title: text, text };
    const attempt = { kind: "attempt", source: "agent", result: "failed", files: [] } as const;
    const [, noticed] = appendJournalEvents(dir, [
      {
        ...said,
        kind: "rule",
        source: "human",
        revision: 1,
        baseEventIds: [],
        status: "suggested",
        paths: [],
        at: new Date(Date.now() - 3_600_000).toISOString(),
      },
      { ...attempt, text: "Dropped the cache", unconfirmed: true },
      { ...attempt, text: "Regex for CSV", reason: "Breaks on quotes" },
      // The plan no longer asks this, so the owner should hear that the answer still holds.
      {
        kind: "decision",
        source: "human",
        change: "made",
        assumptionId: DATABASE.id,
        nodeId: "gone",
        statement: DATABASE.statement,
        statementHash: hashStatement(DATABASE.statement),
        action: "override",
        selectedOption: "SQLite",
      },
    ]);
    const { now, later } = (await load()).attention;
    expect(now).toEqual([]);
    const { recent } = loadRuleTable(dir, EN);
    expect(recent.map((change) => change.label)).toEqual([DATABASE.id, "REQ-001"]);
    expect(later).toEqual({
      ruleChanges: recent.map((change) => change.ruleId),
      forgotten: [said.ruleId],
      deadEnds: [noticed!.id],
      examples: [],
    });
    expect(recent[1]!.ruleId).toBe(ruleId);

    markSeen(dir, [versions[0]!.id]);
    expect((await load()).attention.later.ruleChanges).toEqual([recent[0]!.ruleId]);
  });

  it("calls nothing unplanned while the plan has nothing open", async () => {
    const batch = { label: "One", nodeIds: ["core"] };
    const plans: Array<[string, () => void]> = [
      ["an empty plan", () => {}],
      [
        "a plan with everything delivered",
        () => {
          const iterations = [{ ...batch, id: "iter-1", deliveredAt: DAY }];
          writePlan({ nodes: [{ ...CORE, iterationId: "iter-1" }], iterations });
          const delivery = { ...batch, iterationId: "iter-1", at: DAY };
          appendJournalEvents(dir, [{ ...delivery, kind: "milestone", source: "system" }]);
        },
      ],
      ["no plan at all", () => rmSync(path.join(dir, PLAN))],
    ];
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    project.write("notes/new.txt", "new\n");
    for (const [name, set] of plans) {
      set();
      const snapshot = await load();
      expect(snapshot.git.files, name).toHaveLength(2);
      expect(snapshot.scopeDriftFiles, name).toEqual([]);
      const { blockers } = await getDeliveryStatus(dir, snapshot, "en");
      expect(blockers, name).toEqual([]);
      const feedback = formatReviewFeedback(snapshot, "en");
      expect(feedback, name).not.toMatch(/Scope Drift \(|revert/);
      expect(project.cli(["status"]).status, name).toBe(0);
    }
    // Nobody planned anything, so nothing is made up from the folders that changed.
    expect((await load()).nodes).toEqual([]);

    // The owner has seen these changes, which has to be written down somewhere.
    const { url } = await serve();
    project.git("add", "-A");
    project.git("commit", "-qm", "work", "--no-verify");
    expect((await call(`${url}/api/scope/rebase`, {})).status).toBe(200);
    const plan = project.json(PLAN);
    expect(plan).toMatchObject({ nodes: [], baseRef: project.git("rev-parse", "HEAD").trim() });
  });

  it("gives a rule on a folder a card, which keeps the name the owner gives it", async () => {
    const { ruleId } = rule("No clever types", ["pkg/deep/util.ts"]);
    const { label: old, base: read } = rule("Only classes", ["pkg/deep/util.ts"]);
    retireRule(dir, { id: old, base: read, source: "human" }, EN);
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    project.write("src/core.ts", "export const v = 2;\n");
    const { url } = await serve();
    const [grown] = (await call(`${url}/api/state`)).cards.areas;
    expect(grown).toMatchObject({
      name: "pkg/deep",
      isNamed: false,
      attached: { rules: [ruleId], deadEnds: [], examples: [] },
      checks: { level: "none" },
      changedFiles: ["pkg/deep/util.ts"],
    });

    const { id, base } = grown!;
    const change = (body: object, at = url) => call(`${at}/api/areas?lang=en`, body);
    const renamed = await change({ action: "rename", id, base, name: "Helpers" });
    expect([renamed.status, renamed.nodes]).toEqual([200, []]);
    const [named] = renamed.cards.areas;
    expect(named).toMatchObject({ name: "Helpers", attached: { rules: [ruleId] } });
    const later = rule("Keep it small", ["pkg/deep/later.ts"]);
    const [kept] = (await call(`${url}/api/state`)).cards.areas;
    expect(kept).toMatchObject({ id: named!.id, name: "Helpers" });
    expect(kept!.attached.rules).toEqual([ruleId, later.ruleId].sort());

    const refused = async (body: object) => {
      const { status, code } = await change(body);
      return [status, code];
    };
    const target = { id: named!.id, base: named!.base };
    expect(await refused({ action: "rename", id, base, name: "x" })).toEqual([404, "unknown"]);
    expect(await refused({ ...target, action: "rename", base, name: "x" })).toEqual([
      409,
      "stale-base",
    ]);
    expect(await refused({ ...target, action: "rename", name: " " })).toEqual([400, "empty"]);
    expect(await refused({ action: "merge", items: [target] })).toEqual([400, "empty"]);
    expect(await refused({ action: "merge", items: ["core"] })).toEqual([400, undefined]);
    expect(await refused({ action: "burn" })).toEqual([400, undefined]);

    const other = rule("Rows only", ["src/core.ts"]);
    const both = (await call(`${url}/api/state`)).cards.areas;
    const items = both.map((area) => ({ id: area.id, base: area.base }));
    const merged = (await change({ action: "merge", items, name: "Code" })).cards.areas;
    expect(merged).toMatchObject([
      { name: "Code", changedFiles: ["pkg/deep/util.ts", "src/core.ts"] },
    ]);
    expect(merged[0]!.attached.rules).toContain(other.ruleId);
    const forgotten = { action: "remove", id: merged[0]!.id, base: merged[0]!.base };
    for (const mode of [{ readonly: true }, { demo: true }]) {
      expect((await change(forgotten, (await serve(mode)).url)).status).toBe(403);
    }
    const left = (await change(forgotten)).cards.areas;
    expect(left.map(({ name }) => name)).toEqual(["pkg/deep", "src"]);
  });

  it("changes the cards of another project through the overview", async () => {
    const other = createProject();
    try {
      const target = await serve({ cwd: other.dir });
      const overview = await serve();
      setRule(other.dir, { text: "x", paths: ["pkg/deep/**"], source: "human" }, EN);
      const { workspace, cards } = await call(`${target.url}/api/state`);
      const proxy = `${overview.url}/api/fleet/proxy/${(workspace as { id: string }).id}`;
      const { id, base } = cards.areas[0]!;
      const done = await call(`${proxy}/api/areas`, { action: "rename", id, base, name: "Tools" });
      expect(done).toMatchObject({ status: 200, cards: { areas: [{ name: "Tools" }] } });
    } finally {
      while (servers.length > 0) await servers.pop()!.close();
      other.remove();
    }
  });

  it("judges areas and the whole project by the examples on them, milestones as before", async () => {
    writePlan({ nodes: [CORE, { ...CORE, id: "gen", expectedFiles: ["pkg/deep/gen/**"] }] });
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    project.write("pkg/deep/gen/a.ts", "the milestone's own\n");
    const { propose, confirm, ran } = examplesOf(dir);
    const about = { ...CORE, nodeId: CORE.id };
    const made = propose("Stores rows", { about });
    // Its milestone is gone, and another one has the id by now.
    const former = { ...about, title: "Old storage" };
    const local = propose("Helps", { about: former, paths: ["pkg/deep/util.ts"] });
    const everywhere = propose("Starts", { paths: [] });
    const weak = propose("Builds", { paths: [], check: { run: "make", expect: {} } });
    for (const { label } of [made, local, everywhere]) confirm(label);
    const [dead] = appendJournalEvents(dir, [
      {
        kind: "attempt",
        source: "agent",
        result: "failed",
        text: "Cache rows",
        files: ["src/core.ts"],
      },
    ]);
    await ran([made.current, everywhere.current, weak.current], "passed");
    await ran([local.current], "failed");

    const { cards } = await load();
    expect(cards.milestones).toEqual({
      core: { rules: [], deadEnds: [dead!.id], examples: [made.exampleId] },
      gen: { rules: [], deadEnds: [], examples: [] },
    });
    expect(cards.areas).toMatchObject([
      {
        name: "pkg/deep",
        changedFiles: ["pkg/deep/util.ts"],
        attached: { examples: [local.exampleId] },
        checks: { level: "failed", passed: 0, total: 1, culprits: [local.label] },
      },
    ]);
    expect(cards.project).toEqual({
      rules: [],
      deadEnds: [],
      examples: [everywhere.exampleId, weak.exampleId].sort(),
      checks: { level: "examples", passed: 1, total: 1 },
    });
  });

  it("leaves out the milestone older versions put into every plan, and keeps the file", async () => {
    const starter = {
      id: "initial-task",
      title: "Initial Task",
      summary: "Replace this starter node with your real implementation steps",
      expectedFiles: ["src/**"],
      assumptions: [
        {
          id: "a-scope",
          statement: "Keep changes strictly within expectedFiles listed above",
          risk: "medium",
          options: ["Keep strict scope boundary", "Allow related refactors if needed"],
          recommended: "Keep strict scope boundary",
        },
      ],
    };
    const next = { ...CORE, id: "next", title: "Next" };
    const edges = [{ from: "initial-task", to: "next" }];
    writePlan({ nodes: [starter] });
    const stored = () => readFileSync(path.join(dir, PLAN), "utf8");
    const before = stored();
    const { nodes, attention } = await load();
    expect([nodes, attention.now, stored()]).toEqual([[], [], before]);

    writePlan({ nodes: [starter, next], edges });
    expect(loadBlueprintFromDisk(dir)).toMatchObject({ nodes: [{ id: "next" }], edges: [] });
    // Somebody made it their own.
    writePlan({ nodes: [{ ...starter, verifyCmd: "npm test" }, next], edges });
    expect(loadBlueprintFromDisk(dir)).toMatchObject({ nodes: [{}, {}], edges });

    // Real work takes its place instead of depending on it.
    writePlan({ nodes: [starter], edges: [] });
    const { url } = await serve();
    const task = { title: "CSV export", expectedOutcome: "Works", runnerId: "inbox-only" };
    expect((await call(`${url}/api/requests`, task)).status).toBe(201);
    expect(project.json(PLAN)).toMatchObject({ nodes: [{ title: "CSV export" }], edges: [] });
  });

  it("lists all files only where something is on no milestone, and then once", async () => {
    writePlan({ nodes: [CORE, { ...CORE, id: "print", expectedFiles: ["poster/**"] }] });
    project.write("src/core.ts", "export const v = 2;\n");
    const { baseRef } = project.json<{ baseRef: string }>(PLAN);
    const needed = await gitCallsDuring(project, async () => {
      const git = await inspectGit(dir, baseRef);
      await readAddedLines(dir, git.files, git.baseRef);
    });
    const asked = async () => (await gitCallsDuring(project, load)).sort();
    await load();
    expect(await asked()).toEqual(needed.sort());
    rule("Everywhere", []);
    rule("In a milestone", ["src/core.ts"]);
    expect(await asked()).toEqual(needed);

    rule("Somewhere else", ["pkg/deep/**"]);
    const lists = (await asked()).filter((line) => line.includes("ls-files"));
    expect(lists.filter((line) => line.includes("--cached"))).toHaveLength(1);
  });

  it("sees at every look what a result stands for, also after a change nobody listed", async () => {
    const { propose, ran } = examplesOf(dir);
    const { current } = propose("Rounds totals", { paths: ["src/**"] });
    await ran([current], "passed");
    const look = async () => {
      const { state, isEarlier } = (await load()).examples![0]!;
      return isEarlier ? "earlier" : state;
    };
    expect(await look()).toBe("passed");
    project.write("src/core.ts", "export const v = 2;\n");
    expect(await look()).toBe("changed");
    // Back to what it was, which is no longer listed as changed.
    project.git("checkout", "-q", "--", "src/core.ts");
    expect(await look()).toBe("passed");

    project.write("go.sh", "echo hi\n");
    expect(await look()).toBe("earlier");
    chmodSync(path.join(dir, "go.sh"), 0o755);
    await ran([current], "passed");
    expect(await look()).toBe("passed");

    // Git cannot name what changed since a commit it does not have.
    writePlan({ baseRef: "0".repeat(40) });
    project.write("src/core.ts", "export const v = 3;\n");
    expect(await look()).toBe("changed");
  });
});
