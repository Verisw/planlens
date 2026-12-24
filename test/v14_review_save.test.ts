import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendEvidenceRecord } from "../src/engine/hooks.js";
import {
  appendJournalEvents,
  getJournalPath,
  getLocalJournalPath,
  type JournalEventInput,
  readJournal,
} from "../src/engine/journal.js";
import { hashStatement } from "../src/engine/schema.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

const QUESTION = "Which database?";
const day = (n: number) => `2026-12-${String(n).padStart(2, "0")}T08:00:00.000Z`;
const node = (id: string, extra: object = {}) => ({
  id,
  title: `${id} title`,
  type: "backend",
  summary: "",
  expectedFiles: [`src/${id}/**`],
  ...extra,
});
const asks = (statement = QUESTION) => ({
  assumptions: [{ id: "A-1", statement, risk: "high", options: ["SQLite", "MySQL"] }],
});
const answer = (action: string, extra: object = {}) => ({
  assumptionId: "A-1",
  nodeId: "core",
  statementHash: hashStatement(QUESTION),
  action,
  ...extra,
});

interface SavedReview {
  reviewedAt: string;
  generalNotes?: string;
  decisions: Array<{ assumptionId: string; action: string; selectedOption?: string }>;
  nodeSignoffs?: Array<{ nodeId: string; action: string; note?: string; updatedAt: string }>;
}
interface Reply {
  status: number;
  body: {
    error?: string;
    code?: string;
    nodes?: Array<{ humanState: string }>;
    conflicts?: Array<{ kind: string; id?: string; title?: string; changedAt?: string }>;
    review?: SavedReview;
    lostVerdicts?: Array<{ eventId: string; nodeId: string }>;
  };
}

let project: TestProject;
let server: Awaited<ReturnType<typeof startServer>>;
let registryBefore: string | undefined;

beforeEach(async () => {
  project = createProject([node("core", asks()), node("print"), node("later")]);
  for (const id of ["core", "print"]) project.write(`src/${id}/index.ts`, "export {};\n");
  registryBefore = process.env.PLANLENS_REGISTRY_PATH;
  process.env.PLANLENS_REGISTRY_PATH = path.join(project.dir, ".registry.json");
  server = await startServer({ cwd: project.dir, port: 0 });
});

afterEach(async () => {
  await server.close();
  if (registryBefore === undefined) delete process.env.PLANLENS_REGISTRY_PATH;
  else process.env.PLANLENS_REGISTRY_PATH = registryBefore;
  project.remove();
});

const post = async (route: string, body: object): Promise<Reply> => {
  const res = await fetch(`${server.url.replace(/\/$/, "")}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Reply["body"] };
};
const save = (body: object) => post("/api/review", { decisions: [], ...body });
const sign = (nodeId: string, action: string, extra: object = {}) =>
  save({ nodeSignoffs: [{ nodeId, action, ...extra }] });

const reviewPath = () => path.join(project.dir, ".planlens/review.json");
const fileText = () => (existsSync(reviewPath()) ? readFileSync(reviewPath(), "utf8") : null);
const saved = () => project.json<SavedReview>(".planlens/review.json");
const verdict = (nodeId: string) => saved().nodeSignoffs?.find((item) => item.nodeId === nodeId);
const eventCount = () => readJournal(project.dir).events.length;
/** Runs a save that must be refused, and checks that it left no trace. */
const refused = async (request: () => Promise<Reply>): Promise<Reply> => {
  const before = { file: fileText(), events: eventCount() };
  const reply = await request();
  expect({ file: fileText(), events: eventCount() }).toEqual(before);
  return reply;
};

describe("saving from a page that shows an older state", () => {
  it("refuses to replace a verdict given after the draft was started", async () => {
    await sign("core", "accepted", { seenAt: null });
    const seenAt = saved().reviewedAt;
    await sign("core", "rework", { note: "The total is wrong", seenAt });
    const reply = await refused(() => sign("core", "accepted", { seenAt }));
    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe("REVIEW_CONFLICT");
    expect(reply.body.conflicts).toEqual([
      {
        kind: "signoff",
        id: "core",
        title: "core title",
        changedAt: verdict("core")?.updatedAt,
      },
    ]);
  });

  it("refuses old pages that resend a verdict with its original time", async () => {
    await sign("core", "accepted");
    const old = verdict("core");
    await sign("core", "rework", { note: "The total is wrong", seenAt: saved().reviewedAt });
    const reply = await refused(() => save({ nodeSignoffs: [old] }));
    expect(reply.status).toBe(409);
  });

  it("refuses a verdict on a milestone that has left the plan", async () => {
    const reply = await refused(() => sign("gone", "rework", { note: "Too slow", seenAt: null }));
    expect(reply.status).toBe(409);
    expect(reply.body.conflicts).toEqual([{ kind: "signoff", id: "gone" }]);
  });

  it("treats any verdict as newer when the page had none", async () => {
    await sign("core", "rework", { note: "The total is wrong", seenAt: null });
    expect((await refused(() => sign("core", "accepted", { seenAt: null }))).status).toBe(409);
  });

  it("keeps verdicts two pages gave on different milestones", async () => {
    await sign("core", "rework", { note: "The total is wrong", seenAt: null });
    expect((await sign("print", "accepted", { seenAt: null })).status).toBe(200);
    expect(verdict("core")?.action).toBe("rework");
    expect(verdict("print")?.action).toBe("accepted");
  });

  it("accepts the same verdict given twice", async () => {
    await sign("core", "accepted", { seenAt: null });
    expect((await sign("core", "accepted", { seenAt: null })).status).toBe(200);
  });

  it("refuses to replace a newer answer", async () => {
    await save({ decisions: [answer("approve", { seenAt: null })] });
    const seenAt = saved().reviewedAt;
    await save({ decisions: [answer("reject", { note: "No database", seenAt })] });
    const reply = await refused(() => save({ decisions: [answer("approve", { seenAt })] }));
    expect(reply.status).toBe(409);
    expect(reply.body.conflicts?.[0]).toMatchObject({
      kind: "decision",
      id: "A-1",
      title: QUESTION,
    });
  });

  it("reports an answer to a question that was reworded meanwhile", async () => {
    const reworded = "Which storage engine?";
    project.write(".planlens/blueprint.json", {
      ...project.json(".planlens/blueprint.json"),
      nodes: [node("core", asks(reworded)), node("print")],
    });
    const reply = await refused(() => save({ decisions: [answer("approve", { seenAt: null })] }));
    expect(reply.status).toBe(409);
    expect(reply.body.conflicts?.[0]).toMatchObject({ kind: "decision", title: reworded });
  });

  it("refuses to change a verdict that was withdrawn meanwhile", async () => {
    await sign("core", "accepted", { seenAt: null });
    const seenAt = saved().reviewedAt;
    await save({ clearNodeSignoffs: [{ nodeId: "core", seenAt }] });
    expect(verdict("core")).toBeUndefined();
    const reply = await refused(() => sign("core", "rework", { note: "Late", seenAt }));
    expect(reply.status).toBe(409);
  });

  it("refuses to withdraw a verdict that changed meanwhile", async () => {
    await sign("core", "accepted", { seenAt: null });
    const seenAt = saved().reviewedAt;
    await sign("core", "rework", { note: "The total is wrong", seenAt });
    const reply = await refused(() => save({ clearNodeSignoffs: [{ nodeId: "core", seenAt }] }));
    expect(reply.status).toBe(409);
  });

  it("refuses to replace general notes the page never showed", async () => {
    await save({ generalNotes: "Keep it simple", seenGeneralNotes: "" });
    const reply = await refused(() => save({ generalNotes: "Ship it", seenGeneralNotes: "" }));
    expect(reply.body.conflicts).toEqual([expect.objectContaining({ kind: "notes" })]);
    const again = { generalNotes: "Ship it", seenGeneralNotes: "Keep it simple" };
    expect((await save(again)).status).toBe(200);
    expect(saved().generalNotes).toBe("Ship it");
  });

  it("saves once the owner has seen the newer verdict", async () => {
    // A file dated earlier than what it holds must not make every retry a conflict.
    await sign("core", "rework", { note: "The total is wrong", seenAt: null });
    project.write(".planlens/review.json", { ...saved(), reviewedAt: day(1) });
    const shown = (await sign("print", "accepted", { seenAt: null })).body.review?.reviewedAt;
    expect((await sign("core", "accepted", { seenAt: shown })).status).toBe(200);
  });
});

describe("a verdict on work that nobody has begun", () => {
  it("is refused, and nothing is stored", async () => {
    for (const [action, locale, text] of [
      ["accepted", "zh", "还没开工"],
      ["rework", "en", "nothing to look at yet"],
    ]) {
      const nodeSignoffs = ["core", "later"].map((nodeId) => ({ nodeId, action, seenAt: null }));
      const { status, body } = await refused(() => save({ nodeSignoffs, locale }));
      expect([status, body.code]).toEqual([409, "not-started"]);
      expect(body.error).toContain(text);
      expect(body.error).toContain("later title");
    }
    project.write("src/later/index.ts", "export {};\n");
    expect((await sign("later", "accepted", { seenAt: null })).status).toBe(200);
  });
});

describe("what the owner asked for", () => {
  const CHECK = "npm test";
  const states = (body: Reply["body"]) => body.nodes?.map(({ humanState }) => humanState);
  const passes = async () => {
    const facts = { cwd: project.dir, cmd: CHECK, exitCode: 0, durationMs: 1, outputTail: "" };
    await appendEvidenceRecord(facts);
    const res = await fetch(`${server.url}/api/state`);
    return states((await res.json()) as Reply["body"]);
  };

  it("is done once the check passes on something that was changed for it", async () => {
    const nodes = [node("core", asks()), node("print"), node("later")];
    project.write(".planlens/blueprint.json", {
      ...project.json(".planlens/blueprint.json"),
      nodes: nodes.map((item) => ({ ...item, verifyCmd: CHECK })),
    });
    project.write("src/later/index.ts", "export {};\n");
    await save({ decisions: [answer("approve", { seenAt: null })] });
    expect(await passes()).toEqual(["checked", "checked", "checked"]);

    const reply = await save({
      decisions: [answer("override", { selectedOption: "MySQL" })],
      nodeSignoffs: ["print", "later"].map((nodeId) => ({ nodeId, action: "rework" })),
    });
    const open = ["needs_rework", "needs_rework", "needs_rework"];
    expect(states(reply.body)).toEqual(open);
    expect(await passes()).toEqual(open);

    project.write("src/print/index.ts", "export const total = 1;\n");
    expect(await passes()).toEqual(["needs_rework", "ready_for_review", "needs_rework"]);
    // It can be all that was wrong, and git does not list it.
    project.write(".env", "DATABASE=mysql\n");
    project.write(".gitignore", ".planlens/\n.registry.json\n.env\n");
    // Only what they sent back themselves is for them to look at.
    expect(await passes()).toEqual(["checked", "ready_for_review", "ready_for_review"]);
  });

  it("keeps the time of an older file, which held none of its own", async () => {
    const old = (nodeSignoffs: object[]) => {
      const decisions = [answer("override", { selectedOption: "MySQL" })];
      const head = { blueprintVersion: "1", reviewedAt: day(4), overallStatus: "approved" };
      project.write(".planlens/review.json", { ...head, decisions, nodeSignoffs });
    };
    const run = { id: "r", nodeId: "core", cmd: CHECK, exitCode: 0, durationMs: 1, outputTail: "" };
    project.write(".planlens/evidence.json", { runs: [{ ...run, finishedAt: day(5) }] });
    const written = new Date(day(2));
    utimesSync(path.join(project.dir, "src/core/index.ts"), written, written);
    for (const [state, signoffs] of [
      ["checked", []],
      ["human_accepted", [{ nodeId: "core", action: "accepted", updatedAt: day(3) }]],
    ] as const) {
      old([...signoffs]);
      expect(states((await save({ generalNotes: `Now ${state}` })).body)?.[0]).toBe(state);
    }
  });
});

describe("a save that cannot be completed", () => {
  it("times verdicts by the server's clock", async () => {
    await sign("core", "accepted", { seenAt: null, updatedAt: "2099-01-01T00:00:00.000Z" });
    expect(Date.parse(verdict("core")?.updatedAt ?? "")).toBeLessThanOrEqual(Date.now());
  });

  it("writes nothing when the history cannot be written", async () => {
    await sign("print", "accepted", { seenAt: null });
    const before = fileText();
    // A folder in the place of either history file makes every append fail.
    for (const file of [getJournalPath(project.dir), getLocalJournalPath(project.dir)]) {
      rmSync(file, { force: true });
      mkdirSync(file, { recursive: true });
    }
    const reply = await sign("core", "accepted", { seenAt: null });
    expect([reply.status, reply.body.code]).toEqual([500, "REVIEW_NOT_RECORDED"]);
    expect(fileText()).toBe(before);
  });

  it("asks to retry while another save is running", async () => {
    project.write(".planlens/review.json.lock", `${process.pid}-other`);
    const reply = await refused(() => sign("core", "accepted", { seenAt: null }));
    expect([reply.status, reply.body.code]).toEqual([503, "REVIEW_BUSY"]);
  }, 20_000);
});

describe("verdicts on milestones that left the plan", () => {
  const sentBack: JournalEventInput = {
    kind: "signoff",
    source: "human",
    action: "rework",
    nodeId: "gone",
    title: "gone title",
    note: "The total is wrong",
    at: day(2),
  };

  it("are closed when the owner marks them as handled", async () => {
    appendJournalEvents(project.dir, [sentBack]);
    const lost = (await sign("print", "accepted", { seenAt: null })).body.lostVerdicts ?? [];
    expect(lost.map((item) => item.nodeId)).toEqual(["gone"]);
    const reply = await post("/api/review/handled", { eventIds: [lost[0]?.eventId] });
    expect(reply.status).toBe(200);
    expect(reply.body.lostVerdicts).toBeUndefined();
  });

  it("are the only ones that can be marked", async () => {
    await sign("core", "rework", { note: "The total is wrong", seenAt: null });
    const live = readJournal(project.dir).events.at(-1)?.id;
    for (const eventIds of [[live], ["unknown"], [], "gone"]) {
      const reply = await refused(() => post("/api/review/handled", { eventIds }));
      expect(reply.status).toBe(400);
    }
  });
});
