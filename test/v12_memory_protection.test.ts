import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildProjectContextSnapshot,
  defaultProjectContextConfig,
} from "../src/engine/contextManager.js";
import { appendJournalEvents, getJournalPath, readJournal } from "../src/engine/journal.js";
import { nextIterationIndex } from "../src/engine/projectMemory.js";
import type { WorkbenchSnapshot } from "../src/engine/reconciler.js";
import { loadRequests } from "../src/engine/runners.js";
import { hashStatement } from "../src/engine/schema.js";
import {
  loadReviewFromDisk,
  loadStrictBlueprint,
  loadWorkspaceSnapshot,
} from "../src/engine/workspace.js";
import { type PlanlensServer, startServer } from "../src/server/httpServer.js";

const STATEMENT = "Which database should we use";
let dir: string;
let server: PlanlensServer | null = null;
const originalRegistry = process.env.PLANLENS_REGISTRY_PATH;

const state = (...parts: string[]) => path.join(dir, ".planlens", ...parts);
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });

async function call(method: string, route: string, body?: unknown) {
  const res = await fetch(`${server!.url}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test helper over many payload shapes
  return { status: res.status, body: (await res.json()) as any };
}

const start = async () => {
  server = await startServer({ cwd: dir, port: 0 });
};
const restart = async () => {
  await server?.close();
  await start();
};

/** Repeating the time already on file is the same verdict resubmitted; any other is given now. */
const sign = (action: string, updatedAt = new Date().toISOString(), note?: string) =>
  call("POST", "/api/review", {
    decisions: [decide("SQLite")],
    nodeSignoffs: [{ nodeId: "core", action, updatedAt, ...(note ? { note } : {}) }],
  });

const writeAcceptedReview = (updatedAt: string) =>
  writeFileSync(
    state("review.json"),
    JSON.stringify({
      blueprintVersion: "1",
      reviewedAt: updatedAt,
      overallStatus: "approved",
      decisions: [decide("SQLite")],
      nodeSignoffs: [{ nodeId: "core", action: "accepted", updatedAt }],
    }),
  );

const writeDispatchedRequest = (createdAt: string) =>
  writeFileSync(
    state("requests.json"),
    JSON.stringify([
      {
        id: "req-1",
        targetNodeId: "core",
        title: "Core",
        expectedOutcome: "Works",
        dependsOnNodeIds: [],
        runnerId: "inbox-only",
        runnerLabel: "Inbox",
        status: "dispatched",
        createdAt,
        updatedAt: createdAt,
      },
    ]),
  );

const decide = (selectedOption: string, statement = STATEMENT) => ({
  assumptionId: "a-db",
  nodeId: "core",
  statementHash: hashStatement(statement),
  action: "approve",
  selectedOption,
});

function writeBlueprint(patch: Record<string, unknown> = {}, statement = STATEMENT): void {
  writeFileSync(
    state("blueprint.json"),
    JSON.stringify({
      version: "1",
      title: "Demo",
      goal: "Remember everything",
      baseRef: git("rev-list", "--max-parents=0", "HEAD").trim(),
      source: "blueprint-json",
      nodes: [
        {
          id: "core",
          title: "Core",
          summary: "Core service",
          expectedFiles: ["src/core.ts"],
          assumptions: [{ id: "a-db", statement, risk: "high", options: ["SQLite", "Postgres"] }],
        },
      ],
      edges: [],
      ...patch,
    }),
  );
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "planlens-protect-"));
  process.env.PLANLENS_REGISTRY_PATH = path.join(dir, ".registry.json");
  git("init", "-b", "main");
  git("config", "user.email", "test@planlens.local");
  git("config", "user.name", "PlanLens Test");
  mkdirSync(path.join(dir, "src"));
  mkdirSync(state());
  writeFileSync(path.join(dir, ".gitignore"), ".planlens/\n.registry.json\n");
  writeFileSync(path.join(dir, "src", "core.ts"), "export const v = 1;\n");
  git("add", ".");
  git("commit", "-m", "init");
  writeBlueprint();
});

afterEach(async () => {
  await server?.close();
  server = null;
  rmSync(dir, { recursive: true, force: true });
  if (originalRegistry === undefined) delete process.env.PLANLENS_REGISTRY_PATH;
  else process.env.PLANLENS_REGISTRY_PATH = originalRegistry;
});

describe("concurrent and damaged state files", () => {
  it("keeps every requirement when six are dispatched at once", async () => {
    await start();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        call("POST", "/api/requests", {
          title: `Feature ${i}`,
          expectedOutcome: `Outcome ${i}`,
          runnerId: "inbox-only",
        }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(loadRequests(dir)).toHaveLength(6);
    expect(loadStrictBlueprint(dir)!.nodes).toHaveLength(7);
  });

  it.each([
    ["is cut off", '[{"id":"req-old", broken'],
    ["has an entry without a status", '[{"id":"req-old","title":"Half an entry"}]'],
  ])("backs up a request list that %s before writing over it", async (_case, content) => {
    writeFileSync(state("requests.json"), content);
    await start();
    await call("POST", "/api/requests", {
      title: "New",
      expectedOutcome: "Works",
      runnerId: "inbox-only",
    });
    const backup = readdirSync(state()).find((n) => n.startsWith("requests.json.corrupt-"));
    expect(readFileSync(state(backup!), "utf8")).toContain("req-old");
    const ctx = await call("GET", "/api/context");
    expect(ctx.body.health.issues.map((i: { category: string }) => i.category)).toContain(
      "state_backup",
    );
  });
});

describe("unreadable rules file", () => {
  it("keeps the last context pack, warns, and blocks dispatch until forced", async () => {
    writeFileSync(state("context.json"), '{ "invariants": [ broken');
    writeFileSync(state("context-pack.md"), "LAST GOOD RULES\n");
    await start();

    const ctx = await call("GET", "/api/context");
    expect(ctx.body.config.loadError).toBeTruthy();
    expect(ctx.body.health.status).toBe("drifted");
    expect(ctx.body.compiledPacket.markdown).toContain("规矩读不出来");

    const requirement = { title: "X", expectedOutcome: "Y", runnerId: "inbox-only" };
    const blocked = await call("POST", "/api/requests", requirement);
    expect([blocked.status, blocked.body.code]).toEqual([409, "CONTEXT_RULES_UNREADABLE"]);
    const node = { nodeId: "core", runnerId: "inbox-only" };
    expect((await call("POST", "/api/nodes/dispatch", node)).status).toBe(409);

    const force = { forceDispatch: true };
    expect((await call("POST", "/api/requests", { ...requirement, ...force })).status).toBe(201);
    expect((await call("POST", "/api/nodes/dispatch", { ...node, ...force })).status).toBe(201);
    await call("POST", "/api/review", { decisions: [decide("SQLite")] });
    expect(readFileSync(state("context-pack.md"), "utf8")).toBe("LAST GOOD RULES\n");
  });

  it("does the same when the journal, which holds newer rules, cannot be read", async () => {
    // A folder in its place fails to read on every system, whoever runs the test.
    mkdirSync(getJournalPath(dir), { recursive: true });
    writeFileSync(state("context-pack.md"), "LAST GOOD RULES\n");
    await start();

    const ctx = await call("GET", "/api/context");
    expect(ctx.body.unreadableRules.join()).toContain(path.basename(getJournalPath(dir)));
    expect(ctx.body.health.status).toBe("drifted");
    expect(ctx.body.compiledPacket.markdown).toContain("规矩读不出来");

    const requirement = { title: "X", expectedOutcome: "Y", runnerId: "inbox-only" };
    const blocked = await call("POST", "/api/requests", requirement);
    expect([blocked.status, blocked.body.code]).toEqual([409, "CONTEXT_RULES_UNREADABLE"]);
    const node = { nodeId: "core", runnerId: "inbox-only" };
    expect((await call("POST", "/api/nodes/dispatch", node)).status).toBe(409);

    const force = { forceDispatch: true };
    expect((await call("POST", "/api/nodes/dispatch", { ...node, ...force })).status).toBe(201);
    expect(readFileSync(state("context-pack.md"), "utf8")).toBe("LAST GOOD RULES\n");
  });

  it("does not let saved settings replace the damaged file", async () => {
    const damaged = '{ "invariants": [ "rule text" broken';
    writeFileSync(state("context.json"), damaged);
    await start();
    const saved = await call("POST", "/api/context", {
      config: defaultProjectContextConfig(),
    });
    expect(saved.status).toBe(409);
    expect(readFileSync(state("context.json"), "utf8")).toBe(damaged);
  });

  it("keeps the rules when only the settings are saved", async () => {
    const about = { category: "product", enabled: true, createdAt: "2026-12-01T00:00:00.000Z" };
    const invariants = [{ id: "inv-1", title: "Money", rule: "Two decimals.", ...about }];
    writeFileSync(state("context.json"), JSON.stringify({ version: "1", invariants }));
    await start();
    const settings = { version: "1", tokenBudget: 3000 };
    expect((await call("POST", "/api/context", settings)).status).toBe(200);
    const kept = JSON.parse(readFileSync(state("context.json"), "utf8"));
    expect(kept).toMatchObject({ ...settings, invariants });
  });
});

describe("decision history", () => {
  const history = () =>
    readJournal(dir).events.flatMap((e) =>
      e.kind === "decision" ? [[e.change, e.selectedOption, e.previous?.selectedOption]] : [],
    );

  it("records A to B to A, and ignores saves that change nothing", async () => {
    await start();
    await call("POST", "/api/review", { decisions: [decide("SQLite")] });
    const first = loadReviewFromDisk(dir)!.decisions[0]!.decidedAt;
    expect(first).toBeTruthy();
    await call("POST", "/api/review", { decisions: [decide("SQLite")] });
    expect(loadReviewFromDisk(dir)!.decisions[0]!.decidedAt).toBe(first);
    await call("POST", "/api/review", { decisions: [decide("Postgres")] });
    await call("POST", "/api/review", { decisions: [decide("SQLite")] });
    expect(history()).toEqual([
      ["made", "SQLite", undefined],
      ["changed", "Postgres", "SQLite"],
      ["changed", "SQLite", "Postgres"],
    ]);
  });

  it("keeps the original question when a reworded one drops the decision", async () => {
    await start();
    await call("POST", "/api/review", { decisions: [decide("SQLite")] });
    writeBlueprint({}, "Pick a storage engine");
    await call("POST", "/api/review", { decisions: [], generalNotes: "unrelated" });
    expect(loadReviewFromDisk(dir)!.decisions).toEqual([]);
    const last = readJournal(dir).events.at(-1);
    expect(last).toMatchObject({
      kind: "decision",
      change: "invalidated",
      reason: "statement_changed",
      statement: STATEMENT,
      selectedOption: "SQLite",
    });
  });

  it("records every time an undated decision is dropped, not only the first", async () => {
    await start();
    for (const day of ["01", "02"]) {
      writeFileSync(
        state("review.json"),
        JSON.stringify({
          blueprintVersion: "1",
          reviewedAt: `2026-01-${day}T00:00:00.000Z`,
          overallStatus: "approved",
          decisions: [decide("Postgres")],
        }),
      );
      writeBlueprint({}, "Pick a storage engine");
      await call("POST", "/api/review", { decisions: [], generalNotes: "unrelated" });
      writeBlueprint();
    }
    expect(history().filter(([change]) => change === "invalidated")).toHaveLength(2);
  });

  it("imports decisions made before the journal existed, once", async () => {
    writeFileSync(
      state("review.json"),
      JSON.stringify({
        blueprintVersion: "1",
        reviewedAt: "2026-01-01T00:00:00.000Z",
        overallStatus: "approved",
        decisions: [decide("Postgres")],
      }),
    );
    await start();
    await restart();
    expect(history()).toEqual([["baseline", "Postgres", undefined]]);
    expect(readJournal(dir).events[0]!.at).toBe("2026-01-01T00:00:00.000Z");
  });
});

describe("iterations and request lifecycle", () => {
  const delivered = (id: string, nodeIds = ["core"]) => ({
    id,
    label: "Round one",
    deliveredAt: "2026-02-01T00:00:00.000Z",
    nodeIds,
  });

  it("rebuilds a missing archive, says so, and never overwrites one", async () => {
    writeBlueprint({ iterations: [delivered("iter-1", ["core", "gone"]), delivered("iter-2")] });
    mkdirSync(state("iterations"));
    writeFileSync(state("iterations", "iter-2.md"), "ORIGINAL\n");
    await start();
    const rebuilt = readFileSync(state("iterations", "iter-1.md"), "utf8");
    expect(rebuilt).toContain("事后补写");
    expect(rebuilt).toContain("`gone`");
    expect(readFileSync(state("iterations", "iter-2.md"), "utf8")).toBe("ORIGINAL\n");
  });

  it("does not reuse an iteration number after the blueprint lost its list", async () => {
    writeBlueprint({ iterations: [delivered("iter-1"), delivered("iter-2")] });
    writeAcceptedReview("2026-01-01T00:00:00.000Z");
    await start();
    writeBlueprint();
    rmSync(state("iterations"), { recursive: true });
    expect(nextIterationIndex(dir, loadStrictBlueprint(dir)!)).toBe(3);
  });

  it("closes a request on acceptance and reopens it when sent back", async () => {
    await start();
    writeDispatchedRequest("2026-01-01T00:00:00.000Z");
    writeFileSync(path.join(dir, "src", "core.ts"), "export const v = 2;\n");
    expect((await sign("accepted")).status).toBe(200);
    expect(loadRequests(dir)[0]!.status).toBe("done");
    // Later edits do not end the acceptance; only the owner withdraws it.
    writeFileSync(path.join(dir, "src", "core.ts"), "export const v = 3;\n");
    await restart();
    expect(loadRequests(dir)[0]!.status).toBe("done");
    await sign("rework");
    expect(loadRequests(dir)[0]!.status).toBe("dispatched");
  });

  it("keeps follow-up work open when the milestone was accepted before it was asked for", async () => {
    const day = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
    const file = path.join(dir, "src", "core.ts");
    writeFileSync(file, "export const v = 2;\n");
    utimesSync(file, new Date(day(1)), new Date(day(1)));
    writeAcceptedReview(day(2));
    writeDispatchedRequest(day(3));
    await start();
    await sign("accepted", day(2));
    await restart();
    expect((await loadWorkspaceSnapshot(dir)).nodes[0]!.humanState).toBe("human_accepted");
    expect(loadRequests(dir)[0]!.status).toBe("dispatched");
    await sign("accepted");
    expect(loadRequests(dir)[0]!.status).toBe("done");
  });
});

describe("sign-off history", () => {
  beforeEach(() => writeFileSync(path.join(dir, "src", "core.ts"), "export const v = 2;\n"));

  const openRecords = () =>
    readJournal(dir).entries.flatMap(({ event, resolvedBy, retracted }) =>
      !resolvedBy && !retracted && (event.kind === "attempt" || event.kind === "signoff")
        ? [event.kind === "attempt" ? event.text : event.action]
        : [],
    );

  it("reopens what an acceptance had settled once that acceptance is withdrawn", async () => {
    await start();
    await sign("rework", undefined, "Totals are wrong");
    appendJournalEvents(dir, [
      {
        kind: "attempt",
        result: "failed",
        source: "agent",
        nodeId: "core",
        text: "Rounded each line",
        files: [],
      },
    ]);
    await sign("accepted");
    expect(openRecords()).toEqual(["accepted"]);
    await call("POST", "/api/review", { decisions: [], clearNodeSignoffs: ["core"] });
    expect(openRecords()).toEqual(["rework", "Rounded each line"]);
  });

  it("records a second send-back with the same words, but not a resubmitted one", async () => {
    await start();
    const note = "Totals are wrong";
    await sign("rework", undefined, note);
    await sign("rework", loadReviewFromDisk(dir)?.nodeSignoffs?.[0]?.updatedAt, note);
    expect(openRecords()).toEqual(["rework"]);
    await sign("rework", undefined, note);
    expect(openRecords()).toEqual(["rework", "rework"]);
  });
});

describe("context packet trimming", () => {
  it("prints the target's own decisions and names the newest of the others", () => {
    const count = 60;
    const nodes = Array.from({ length: count }, (_, i) => {
      const statement = `Question ${i} about a lasting architectural direction and everything it touches`;
      return {
        id: `n${i}`,
        title: `Milestone ${i}`,
        summary: "Durable capability",
        expectedFiles: [`src/${i}.ts`],
        matchedFiles: [],
        findings: [],
        reworkReasons: [],
        downstreamNodeIds: [],
        unmatchedExpectedGlobs: [],
        latestEvidence: null,
        evidenceStale: false,
        status: "verified",
        humanState: "waiting",
        assumptions: [{ id: `d${i}`, statement, risk: "high" }],
        assumptionStates: [],
      };
    });
    const decisions = nodes.map(({ id, assumptions }, i) => ({
      assumptionId: `d${i}`,
      nodeId: id,
      statementHash: hashStatement(assumptions[0]!.statement),
      action: "approve",
      selectedOption: `Option ${i}`,
      // d0 is the target's own, and the oldest; d1 predates timestamps.
      ...(i === 1 ? {} : { decidedAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString() }),
    }));
    const snapshot = {
      blueprint: {
        version: "1",
        title: "T",
        goal: "G",
        source: "blueprint-json",
        nodes,
        edges: [],
      },
      nodes,
      edges: [],
      scopeDriftFiles: [],
      review: {
        blueprintVersion: "1",
        reviewedAt: "2026-02-01T00:00:00.000Z",
        overallStatus: "approved",
        decisions,
      },
      git: { headSha: "a", baseRef: "a", branch: "main" },
    } as unknown as WorkbenchSnapshot;
    const { compiledPacket } = buildProjectContextSnapshot({
      cwd: undefined,
      snapshot,
      config: { ...defaultProjectContextConfig(), tokenBudget: 1600 },
      targetNodeId: "n0",
    });
    expect(compiledPacket.markdown).toContain("[d0 | src/0.ts]");
    expect(compiledPacket.markdown).toContain("Option 0");
    const named = nodes
      .map((_, i) => i)
      .filter((i) => compiledPacket.markdown.includes(`d${i} (src/${i}.ts)`));
    expect(named.length).toBeGreaterThan(0);
    expect(named).toEqual(Array.from({ length: named.length }, (_, i) => count - named.length + i));
    expect(named).not.toContain(1);
    expect(compiledPacket.skippedRuleCount).toBe(count - 1 - named.length);
  });
});

it("keeps the journal out of the working tree", async () => {
  await start();
  await call("POST", "/api/review", { decisions: [decide("SQLite")] });
  git("add", "-A");
  expect(git("diff", "--cached", "--name-only").trim()).toBe("");
  expect(existsSync(state("memory"))).toBe(false);
});
