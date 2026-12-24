import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeFleetServer } from "../src/engine/fleetRegistry.js";
import { describeStanding } from "../src/engine/standing.js";
import { FleetOverview } from "../ui/src/components/FleetOverview.js";
import { RunnerNote } from "../ui/src/components/RunnerNote.js";
import { changeExamples } from "../ui/src/exampleChanges.js";
import { countBroken, keepTarget, noteWaiting, toneOf } from "../ui/src/fleet.js";
import { MESSAGES } from "../ui/src/i18n.js";
import { type Feed, type FeedView, openFeed } from "../ui/src/projectFeed.js";
import { planRerun } from "../ui/src/rerun.js";
import { ask, baseOf, nameOwnProject } from "../ui/src/service.js";
import type {
  CheckLine,
  FleetServerStatus,
  ReconciledNode,
  RunnerInfo,
  WorkbenchSnapshot,
} from "../ui/src/types.js";

/** Stands for the service. An answer is a status and a body, or nothing for nobody there. */
type Answer = [status: number, body: unknown] | undefined;
interface Asked {
  url: URL;
  answer: (answer?: Answer) => Promise<void>;
}
let asked: Asked[];
class FakeEvents extends EventTarget {
  static opened: FakeEvents[] = [];
  isClosed = false;
  onopen: () => void = () => undefined;
  onerror: () => void = () => undefined;
  constructor(readonly url: string) {
    super();
    FakeEvents.opened.push(this);
  }
  tell(name: string, data: object = {}): void {
    this.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }
  close(): void {
    this.isClosed = true;
  }
}

const START = Date.parse("2026-12-23T10:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  asked = [];
  FakeEvents.opened = [];
  nameOwnProject(undefined);
  vi.stubGlobal("EventSource", FakeEvents);
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    return new Promise<Response>((resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("", "AbortError")));
      asked.push({
        url: new URL(url, "http://127.0.0.1"),
        answer: async (reply) => {
          if (reply) resolve(new Response(JSON.stringify(reply[1]), { status: reply[0] }));
          else reject(new TypeError("Failed to fetch"));
          await vi.advanceTimersByTimeAsync(0);
        },
      });
    });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const state = (title: string, { id = "shop", ...more }: { id?: string; live?: object } = {}) =>
  [200, { nodes: [], blueprint: { title }, workspace: { id, name: id }, ...more }] as Answer;
/** Lets time pass, in which a service that is well sends a sign every 20 seconds. */
async function wait(seconds: number, isWell = true): Promise<void> {
  for (let left = seconds; left > 0; left -= 20) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 20) * 1_000);
    const connected = isWell && left >= 20 ? FakeEvents.opened : [];
    for (const one of connected) if (!one.isClosed) one.tell("heartbeat");
  }
}
const events = () => FakeEvents.opened.at(-1)!;

function open(apiBase = "", isSeen = true) {
  let view = {} as FeedView;
  const feed: Feed = openFeed({
    ...{ apiBase, locale: "zh", isSeen },
    onChange: (next) => {
      view = next;
    },
    onState: () => undefined,
    onActivity: () => undefined,
    onOutput: () => undefined,
  });
  return {
    feed,
    view: () => view,
    title: () => view.snapshot?.blueprint.title,
    trouble: () => view.trouble && [view.trouble.error.message, view.trouble.since - START],
  };
}

describe("how the page stays up to date", () => {
  it("asks once for many quick changes, and never twice at the same time", async () => {
    const { feed, title } = open();
    events().onopen();
    for (let i = 0; i < 5; i += 1) events().tell("update");
    const latest = feed.read();
    expect(asked).toHaveLength(1);
    await asked[0]!.answer(state("first"));
    expect([title(), asked.length]).toEqual(["first", 2]);
    await asked[1]!.answer(state("second"));
    // Whoever asked meanwhile gets what was found out after that.
    expect((await latest)?.blueprint.title).toBe("second");
    await wait(60);
    expect([title(), asked.length]).toEqual(["second", 2]);
  });

  it("lets no older answer cover a newer one, and none of a project it has left", async () => {
    const { feed, title } = open();
    const early = feed.expect();
    await asked[0]!.answer(state("first"));
    const late = feed.expect();
    const saved = (name: string) => ({ blueprint: { title: name } }) as WorkbenchSnapshot;
    expect([late(saved("late")), early(saved("early")), title()]).toEqual([true, false, "late"]);
    const left = feed.expect();
    const read = feed.read();
    feed.close();
    expect([left(saved("left")), await read, title()]).toEqual([false, null, "late"]);
    expect(events().isClosed).toBe(true);
  });

  it("says what is wrong and since when, keeps what it shows, and goes on by itself", async () => {
    const { view, title, trouble } = open();
    events().onopen();
    await asked[0]!.answer(state("shop"));
    await wait(50);
    events().tell("update");
    const file = ".planlens/blueprint.json";
    await asked[1]!.answer([500, { code: "FILE_UNREADABLE", file, line: 15, error: "Invalid" }]);
    expect(trouble()).toEqual([expect.stringMatching(/计划文件.*第 15 行/), 50_000]);
    expect([title(), view().isLive]).toEqual(["shop", true]);
    await wait(3);
    // Now something else has the address, and answers in its own way.
    await asked[2]!.answer([200, { ok: true }]);
    expect(trouble()).toEqual(["连不上本机的 PlanLens。", 50_000]);
    await wait(3);
    await asked[3]!.answer(state("repaired"));
    expect([title(), trouble()]).toEqual(["repaired", null]);
    await wait(60);
    expect(asked).toHaveLength(4);
  });

  it("notices that the service is gone, and connects again when it is back", async () => {
    const { view, trouble } = open();
    events().onopen();
    await asked[0]!.answer(state("shop"));
    await wait(100);
    events().onerror();
    expect([view().isLive, trouble()]).toEqual([false, null]);
    await wait(3);
    await asked[1]!.answer(undefined);
    expect(trouble()).toEqual(["连不上本机的 PlanLens。", 100_000]);
    events().onerror();
    await wait(3);
    expect(FakeEvents.opened).toHaveLength(3);
    events().onopen();
    await asked[2]!.answer(state("shop"));
    expect([view().isLive, trouble()]).toEqual([true, null]);
  });

  it("notices a service that hangs, which neither says anything nor ends the connection", async () => {
    const { view, title, trouble } = open();
    events().onopen();
    await asked[0]!.answer(state("shop"));
    await wait(200);
    expect(asked).toHaveLength(1);
    await wait(50, false);
    expect([asked.length, trouble()]).toEqual([2, null]);
    await wait(30, false);
    expect([title(), view().isLive]).toEqual(["shop", true]);
    expect(trouble()?.[0]).toMatch(/PlanLens 现在没有回答/);
  });

  it("does not turn into the project that has the address by now", async () => {
    const { title, trouble } = open();
    await asked[0]!.answer(state("shop"));
    events().tell("update");
    expect(asked[1]!.url.searchParams.get("project")).toBe("shop");
    await asked[1]!.answer([409, { code: "OTHER_PROJECT", detail: "bank" }]);
    expect([title(), trouble()?.[0]]).toEqual(["shop", "这个地址现在是另一个项目“bank”了。"]);
    // An older service does not compare.
    await wait(3);
    await asked[2]!.answer(state("Bank", { id: "bank" }));
    expect([title(), trouble()?.[0]]).toEqual(["shop", "这个地址现在是另一个项目“bank”了。"]);
    // Nor would it refuse what is meant for this one, so nothing is sent.
    const count = asked.length;
    const own = { apiBase: "", locale: "zh" } as const;
    await expect(ask(own, "/api/rules", { action: "set" })).rejects.toThrow("另一个项目“bank”");
    expect(asked).toHaveLength(count);
    await wait(3);
    await asked.at(-1)!.answer(state("shop"));
    void ask(own, "/api/rules", { action: "set" });
    expect(asked.at(-1)!.url.pathname).toBe("/api/rules");

    const other = open(baseOf("a/b"));
    expect(asked.at(-1)!.url.pathname).toBe("/api/fleet/proxy/a%2Fb/api/state");
    expect(asked.at(-1)!.url.searchParams.get("project")).toBe("a/b");
    await asked.at(-1)!.answer(state("Other", { id: "a/b" }));
    expect(other.title()).toBe("Other");
  });

  it("keeps no connection while nobody sees it, looks now and then, and at once when seen", async () => {
    const { feed, view, title } = open("", false);
    expect(FakeEvents.opened).toHaveLength(0);
    const live = { terminalWaiterCount: 2, recentActivity: [] };
    await asked[0]!.answer(state("first", { live }));
    expect([title(), view().waiting]).toEqual(["first", 2]);
    await wait(30);
    await asked[1]!.answer(state("second"));
    expect(title()).toBe("second");

    await wait(5);
    feed.update({ locale: "zh", isSeen: true });
    expect([asked.length, FakeEvents.opened.length]).toEqual([3, 1]);
    events().onopen();
    await asked[2]!.answer(state("third"));
    await wait(120);
    expect(asked).toHaveLength(3);
    feed.update({ locale: "zh", isSeen: false });
    expect([events().isClosed, view().isLive]).toEqual([true, false]);
    await wait(30);
    expect(asked).toHaveLength(4);
  });

  it("knows which check runs by itself, from events and from the state", async () => {
    const { feed, view } = open();
    const event = (id: number, kind: string, isAuto?: true) => ({
      ...{ id: `${id}`, ts: new Date(START + id).toISOString(), kind, message: `check ${id}` },
      ...(isAuto ? { isAuto } : {}),
    });
    const running = () => view().checking;
    events().onopen();
    events().tell("connected", {
      terminalWaiterCount: 0,
      recentActivity: [event(3, "file_changed"), event(2, "verify_start", true)],
    });
    expect(running()).toBe("check 2");
    events().tell("activity", event(4, "verify_done", true));
    expect(running()).toBeUndefined();
    events().tell("activity", event(5, "verify_start", true));
    events().tell("activity", event(6, "file_changed"));
    // While it is connected, what a state remembers is older than what it was told.
    const live = { terminalWaiterCount: 0, recentActivity: [event(4, "verify_done", true)] };
    await asked[0]!.answer(state("shop", { live }));
    expect(running()).toBe("check 5");
    // This one somebody asked for.
    events().tell("activity", event(7, "verify_start"));
    expect(running()).toBeUndefined();
    // And this one was killed, so that nobody told how it ended.
    events().tell("activity", event(8, "verify_start", true));
    await wait(9 * 60);
    expect(running()).toBe("check 8");
    await wait(2 * 60);
    expect(running()).toBeUndefined();
    feed.close();
  });
});

describe("what the page asks for", () => {
  it("ends in words the owner can read when there is no answer", async () => {
    const own = { apiBase: "", locale: "zh" } as const;
    const failing = async (work: Promise<unknown>, answer: () => Promise<unknown>) => {
      const reason = work.then(
        () => "nothing",
        (error: Error) => error.message,
      );
      await answer();
      return Promise.race([reason, "still waiting"]);
    };
    const gone = "连不上本机的 PlanLens。";
    const last = () => asked.at(-1)!;
    expect(await failing(ask(own, "/api/verify", {}), () => last().answer())).toBe(gone);
    // Something else has the address, and does not answer in JSON.
    const page = failing(ask(own, "/api/state"), () => last().answer([200, undefined]));
    expect(await page).toBe(gone);
    // Checks may take their time, reading may not.
    expect(await failing(ask(own, "/api/state"), () => wait(30))).toMatch(/PlanLens 现在没有回答/);
    expect(await failing(ask(own, "/api/verify", {}), () => wait(600))).toBe("still waiting");
    expect(await failing(ask(own, "/api/state"), () => last().answer([502, null]))).toBe(
      "HTTP 502",
    );
  });

  it("tells a check that did not run from something that was not saved", async () => {
    const refusalOf = async (action: "run" | "drop", answer?: Answer) => {
      const change = changeExamples({ apiBase: "", locale: "zh" }, { action });
      await asked.at(-1)!.answer(answer);
      return (await change).refusal;
    };
    expect(await refusalOf("run")).toEqual({ text: "检查没跑成：连不上本机的 PlanLens。" });
    expect(await refusalOf("drop")).toEqual({ text: "没保存，字还在：连不上本机的 PlanLens。" });
    const stale = { code: "stale-base", detail: "EX-001@4", error: "Outdated" };
    expect(await refusalOf("drop", [409, stale])).toMatchObject({ code: "stale-base" });
  });
});

describe("the list of all projects", () => {
  it("does not count as news what was only out of reach for a moment", () => {
    const project = (workspaceId: string, attentionCount: number, code?: string) =>
      ({
        workspaceId,
        attentionCount,
        ...(code ? { problem: { code } } : {}),
      }) as FleetServerStatus;
    const before = noteWaiting(new Map(), [project("shop", 2), project("bank", 3)]);
    const now = noteWaiting(before, [project("shop", 0), project("bank", 0, "NO_ANSWER")]);
    expect(Object.fromEntries(now)).toEqual({ shop: 0, bank: 3 });
    expect(Object.fromEntries(noteWaiting(now, [project("new", 0, "NO_ANSWER")]))).toEqual({
      new: 0,
    });
  });

  it("counts what is broken like the sentence on the home page", () => {
    const others = ["login", "mail"].map((nodeId) => ({ nodeId, title: nodeId }));
    const example = { kind: "broken" as const, exampleId: "e", label: "EX-001", title: "Export" };
    const now = [
      { kind: "failing" as const, nodeId: "shop", title: "Shop", culprits: ["npm test"], others },
      { ...example, advice: "fix" as const },
      { ...example, advice: "wording-waits" as const },
      { kind: "decide" as const, nodeId: "pay", title: "Pay", questions: 1 },
    ];
    const later = { ruleChanges: [], forgotten: [], deadEnds: [] };
    const entry = { workspaceId: "shop", name: "shop", cwd: "/shop", port: 1 };
    const project = describeFleetServer(entry, { attention: { now, later } }, false);
    expect(describeStanding(now, [], "en", { git: { isGitRepo: true } }).text).toMatch(
      /^4 finished things fail now/,
    );
    expect(countBroken(project as FleetServerStatus)).toBe(4);
  });
});

describe("the overview of all projects", () => {
  it("says how many there are, wait and are broken, and shows progress only of a plan", () => {
    const entry = (name: string) => ({ workspaceId: name, name, cwd: `/${name}`, port: 1 });
    const broken = {
      ...{ id: "pay", title: "Pay", humanState: "human_accepted" },
      checks: { level: "failed" as const, passed: 0, total: 1 },
    };
    const fleet = [
      describeFleetServer(entry("shop"), { nodes: [broken] }, false),
      describeFleetServer(entry("scripts"), {}, false),
    ];
    const html = renderToStaticMarkup(
      createElement(FleetOverview, {
        ...{ fleet, locale: "en", activeWorkspaceId: null, notifyEnabled: false },
        ...{ onToggleNotify: () => undefined, onSelectWorkspace: () => undefined },
      }),
    );
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toMatch(/^ Projects 2 Needs you 1 Broken 1 All projects /);
    expect(text.match(/\d+\/\d+ done/g)).toEqual(["1/1 done"]);
  });

  it("says of each what its home page says, and that all is clear only when every page does", () => {
    const nobody = { rules: [], deadEnds: [], examples: [] };
    const none = { level: "none" as const, passed: 0, total: 0 };
    /** As the service of a project tells it, with these checks on its one milestone. */
    const told = (checks: CheckLine) => ({
      git: { isGitRepo: true },
      nodes: [{ id: "pay", title: "Pay", humanState: "human_accepted", checks }],
      attention: { now: [], later: { ruleChanges: [], forgotten: [], deadEnds: [] } },
      cards: { milestones: {}, areas: [], project: { ...nobody, checks: none } },
    });
    const well = told({ level: "self", passed: 0, total: 0 });
    const failedLast = told({ level: "changed", lastFailed: true, passed: 0, total: 0 });
    const { attention: _, ...older } = well;
    const show = (locale: "zh" | "en", ...states: object[]) => {
      const fleet = states.map((state, i) =>
        describeFleetServer(
          { workspaceId: `${i}`, name: "", cwd: "", port: i },
          state,
          false,
          locale,
        ),
      );
      const html = renderToStaticMarkup(
        createElement(FleetOverview, {
          ...{ fleet, locale, activeWorkspaceId: null, notifyEnabled: false },
          ...{ onToggleNotify: () => undefined, onSelectWorkspace: () => undefined },
        }),
      );
      const isClear = new RegExp(
        `badge-success-bg[^>]*>(<svg.*?</svg>)?${MESSAGES[locale].attentionAllClear}`,
      );
      return {
        html,
        isClear: isClear.test(html),
        said: fleet.map(({ standing }) => standing),
        tones: fleet.map(toneOf),
      };
    };

    const good = show("en", well, well);
    expect([good.isClear, good.said[0]]).toEqual([true, { tone: "success", text: "All is well" }]);
    expect(good.html.match(/All is well/g)).toHaveLength(2);
    const bad = show("zh", well, failedLast);
    expect([bad.isClear, bad.said[1]?.text]).toEqual([false, "有 1 处上次没过，还没重查"]);
    expect(bad.html).toContain("有 1 处上次没过，还没重查");
    // It sends no sentence, so nobody knows whether all is well there.
    const unknown = show("zh", well, older);
    expect([unknown.isClear, unknown.said[1]]).toEqual([false, undefined]);
    // The same in the list of the search box.
    expect([...bad.tones, unknown.tones[1]]).toEqual(["success", "neutral", "neutral"]);
  });
});

describe("a request that somebody is writing", () => {
  it("stays with the project it is meant for while that is away for a moment", () => {
    const project = (workspaceId: string) => ({ workspaceId }) as FleetServerStatus;
    const both = [project("bank"), project("shop")];
    expect(keepTarget("", both, ["shop", "bank"])).toBe("shop");
    expect(keepTarget("", both, [undefined, "gone"])).toBe("bank");
    expect(keepTarget("shop", [project("bank")], ["bank"])).toBe("shop");
    expect(keepTarget("", [], ["shop"])).toBe("");
  });

  it("shows all of what a command from the repository will run, the chosen model included", () => {
    const repoCommand = '/bin/sh -c "echo plan" --model {{model}} {{prompt}}';
    const runner = { id: "x", label: "X", repoCommand } as RunnerInfo;
    const show = (model: string) =>
      renderToStaticMarkup(
        createElement(RunnerNote, { runner, model, leftOut: [], t: MESSAGES.zh }),
      );
    expect(show("; ./tools/other.sh")).toContain("--model ; ./tools/other.sh {{prompt}}");
    expect(show("")).toContain("--model {{model}} {{prompt}}");
  });
});

describe("a run of everything", () => {
  it("counts a shared command once, and leaves out work that is not here", () => {
    const node = (verifyCmd: string, status = "verified", level = "self") =>
      ({ verifyCmd, status, humanState: "in_progress", checks: { level } }) as ReconciledNode;
    const nodes = [
      ...[node("npm test"), node(" npm test "), node("npm run e2e")],
      ...[
        node("make new", "not_started", "not-started"),
        node("make far", "verified", "elsewhere"),
      ],
      node(""),
    ];
    expect(planRerun(nodes, [])).toMatchObject({ checks: 2, total: 2 });
  });
});
