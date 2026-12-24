import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  buildProjectContextSnapshot,
  getIterationArchivePath,
  loadProjectContextConfig,
  writeIterationArchive,
} from "./contextManager.js";
import {
  appendJournalEvents,
  type DecisionValue,
  deriveEntries,
  type JournalEvent,
  type JournalEventInput,
  readJournal,
} from "./journal.js";
import { isMadeFor } from "./milestoneChecks.js";
import { isOwnerAnswer, questionKey } from "./ownerVerdicts.js";
import type { WorkbenchSnapshot } from "./reconciler.js";
import { keepDeliveredDecisions } from "./ruleStore.js";
import { loadRequests, type RequirementRequest, updateRequests } from "./runners.js";
import type {
  Blueprint,
  BlueprintIteration,
  NodeSignoff,
  ReviewDecision,
  ReviewFile,
} from "./schema.js";
import { findRequestNode, hasDrawnMap, isHousekeepingRequest } from "./tasks.js";

const digest = (parts: Array<string | undefined>): string =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16);

/** Same decision, same id: a retried or repeated write never shows up twice in the journal. */
function decisionEventId(d: ReviewDecision, suffix = ""): string {
  return `dec-${digest([d.assumptionId, d.statementHash, d.action, d.selectedOption, d.note, d.decidedAt, suffix])}`;
}

const milestoneEventId = (iteration: BlueprintIteration): string =>
  `ms-${digest([iteration.id, iteration.deliveredAt])}`;

const decisionValue = (d: ReviewDecision): DecisionValue => ({
  action: d.action,
  ...(d.selectedOption ? { selectedOption: d.selectedOption } : {}),
  ...(d.note ? { note: d.note } : {}),
});

const sameDecision = (a: ReviewDecision, b: ReviewDecision): boolean =>
  a.statementHash === b.statementHash &&
  a.action === b.action &&
  (a.selectedOption ?? "") === (b.selectedOption ?? "") &&
  (a.note ?? "").trim() === (b.note ?? "").trim();

/**
 * The UI resubmits every decision on each save, so the server alone decides when a decision really
 * changed. Older files hold no time for it, only that of the last save, which moves on with this
 * one. An acceptance settles such a decision whenever it was given, so there it stays unknown.
 */
export function stampDecisionTimes(
  prior: ReviewFile | null,
  next: ReviewDecision[],
  nowIso: string,
): ReviewDecision[] {
  const priorById = new Map((prior?.decisions ?? []).map((d) => [d.assumptionId, d]));
  const isAccepted = (id: string): boolean =>
    prior?.nodeSignoffs?.some(({ nodeId, action }) => nodeId === id && action === "accepted") ===
    true;
  return next.map((decision) => {
    const before = priorById.get(decision.assumptionId);
    if (!before || !sameDecision(before, decision)) return { ...decision, decidedAt: nowIso };
    const { nodeId } = decision;
    const decidedAt = before.decidedAt ?? (isAccepted(nodeId) ? undefined : prior?.reviewedAt);
    return { ...before, nodeId, ...(decidedAt ? { decidedAt } : {}) };
  });
}

function findStatement(events: JournalEvent[], d: ReviewDecision): string | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i]!;
    if (
      e.kind === "decision" &&
      e.assumptionId === d.assumptionId &&
      e.statementHash === d.statementHash
    ) {
      return e.statement;
    }
  }
  return undefined;
}

/** What a review save changes, expressed as journal events. Write these before review.json. */
export function diffReviewEvents(params: {
  blueprint: Blueprint;
  prior: ReviewFile | null;
  next: ReviewFile;
  history: JournalEvent[];
}): JournalEventInput[] {
  const { blueprint, prior, next, history } = params;
  const at = next.reviewedAt;
  const statementById = new Map<string, string>();
  for (const node of blueprint.nodes) {
    for (const a of node.assumptions ?? []) statementById.set(a.id, a.statement);
  }
  const titleById = new Map(blueprint.nodes.map((n) => [n.id, n.title]));
  const priorById = new Map((prior?.decisions ?? []).map((d) => [d.assumptionId, d]));
  const events: JournalEventInput[] = [];

  const notes = next.generalNotes?.trim() ?? "";
  if (notes !== (prior?.generalNotes?.trim() ?? "")) {
    events.push({ kind: "notes", at, source: "human", text: notes });
  }
  for (const d of next.decisions) {
    const before = priorById.get(d.assumptionId);
    priorById.delete(d.assumptionId);
    if (before && sameDecision(before, d)) continue;
    events.push({
      kind: "decision",
      id: decisionEventId(d),
      at: d.decidedAt ?? at,
      source: "human",
      change: before ? "changed" : "made",
      assumptionId: d.assumptionId,
      nodeId: d.nodeId,
      statement: statementById.get(d.assumptionId) ?? d.assumptionId,
      statementHash: d.statementHash,
      ...decisionValue(d),
      ...(before ? { previous: decisionValue(before) } : {}),
    });
  }
  for (const gone of priorById.values()) {
    events.push({
      kind: "decision",
      id: decisionEventId(gone, `invalidated ${prior?.reviewedAt}`),
      at,
      source: "system",
      change: "invalidated",
      assumptionId: gone.assumptionId,
      nodeId: gone.nodeId,
      statement: findStatement(history, gone) ?? gone.assumptionId,
      statementHash: gone.statementHash,
      ...decisionValue(gone),
      reason: statementById.has(gone.assumptionId) ? "statement_changed" : "node_removed",
    });
  }

  const priorSignoffs = new Map((prior?.nodeSignoffs ?? []).map((s) => [s.nodeId, s]));
  // The UI resubmits untouched verdicts with their original time, so a new time is a new verdict.
  const sameSignoff = (a: NodeSignoff | undefined, b: NodeSignoff): boolean =>
    a !== undefined &&
    a.action === b.action &&
    a.updatedAt === b.updatedAt &&
    a.noteScope === b.noteScope &&
    (a.note ?? "").trim() === (b.note ?? "").trim();
  for (const s of next.nodeSignoffs ?? []) {
    const before = priorSignoffs.get(s.nodeId);
    priorSignoffs.delete(s.nodeId);
    if (sameSignoff(before, s)) continue;
    events.push({
      kind: "signoff",
      id: `sign-${digest([s.nodeId, s.action, s.note, s.updatedAt, prior?.reviewedAt, ...(s.noteScope ? [s.noteScope] : [])])}`,
      at,
      source: "human",
      action: s.action,
      nodeId: s.nodeId,
      title: titleById.get(s.nodeId) ?? s.nodeId,
      ...(s.note ? { note: s.note } : {}),
      ...(s.note && s.noteScope ? { noteScope: s.noteScope } : {}),
    });
  }
  // Whatever is left was withdrawn by the owner; a removed milestone keeps its history.
  const withdrawn = Array.from(priorSignoffs.values()).filter((s) => titleById.has(s.nodeId));
  const entries = withdrawn.length > 0 ? deriveEntries(history).reverse() : [];
  for (const s of withdrawn) {
    const target = entries.find(
      ({ event, retracted }) =>
        !retracted &&
        event.kind === "signoff" &&
        event.nodeId === s.nodeId &&
        event.action === s.action,
    );
    if (!target) continue;
    events.push({
      kind: "retract",
      id: `ret-${digest([target.event.id, prior?.reviewedAt])}`,
      at,
      source: "human",
      targetId: target.event.id,
    });
  }
  return events;
}

/** Import decisions and iterations that predate the journal, so their history has a start. */
function ensureBaseline(cwd: string, snapshot: WorkbenchSnapshot): void {
  // Deliveries recorded before titles were kept are written once more, with them.
  const recorded = readJournal(cwd).events;
  const known = new Set(
    recorded.filter((e) => e.kind !== "milestone" || e.titles).map((e) => e.id),
  );
  // Once the history has the owner's answer, a different one in the file is not the owner's.
  const answered = new Set(recorded.filter(isOwnerAnswer).map(questionKey));
  const titleById = new Map(snapshot.blueprint.nodes.map((node) => [node.id, node.title]));
  const events: JournalEventInput[] = [];
  for (const node of snapshot.nodes) {
    for (const a of node.assumptionStates) {
      if (!a.decision) continue;
      if (answered.has(questionKey(a.decision))) continue;
      events.push({
        kind: "decision",
        id: decisionEventId(a.decision),
        at: a.decision.decidedAt ?? snapshot.review?.reviewedAt ?? new Date().toISOString(),
        source: "human",
        change: "baseline",
        assumptionId: a.id,
        nodeId: node.id,
        statement: a.statement,
        statementHash: a.decision.statementHash,
        ...decisionValue(a.decision),
      });
    }
  }
  for (const iteration of snapshot.blueprint.iterations ?? []) {
    const id = milestoneEventId(iteration);
    if (known.has(id)) continue;
    events.push({
      kind: "milestone",
      id,
      at: iteration.deliveredAt,
      source: "system",
      iterationId: iteration.id,
      label: iteration.label,
      nodeIds: iteration.nodeIds,
      titles: Object.fromEntries(
        iteration.nodeIds.flatMap((nodeId) => {
          const title = titleById.get(nodeId);
          return title ? [[nodeId, title]] : [];
        }),
      ),
      ...(iteration.commitSha ? { commitSha: iteration.commitSha } : {}),
    });
  }
  appendJournalEvents(cwd, events);
}

/** Iteration numbers are never reused, even after a blueprint lost its iteration list. */
export function nextIterationIndex(cwd: string, blueprint: Blueprint): number {
  const ids = (blueprint.iterations ?? []).map((it) => it.id);
  const archiveDir = path.join(cwd, ".planlens", "iterations");
  if (existsSync(archiveDir)) {
    ids.push(...readdirSync(archiveDir).map((name) => name.replace(/\.md$/, "")));
  }
  for (const e of readJournal(cwd).events) {
    if (e.kind === "milestone") ids.push(e.iterationId);
  }
  const used = ids.map((id) => Number(/^iter-(\d+)$/.exec(id)?.[1] ?? 0));
  return Math.max(blueprint.iterations?.length ?? 0, ...used) + 1;
}

function backfillIterationArchives(cwd: string, snapshot: WorkbenchSnapshot): string[] {
  const missing = (snapshot.blueprint.iterations ?? []).filter(
    (it) => !existsSync(getIterationArchivePath(cwd, it.id)),
  );
  if (missing.length === 0) return [];
  const { lockedDecisions } = buildProjectContextSnapshot({
    cwd,
    snapshot,
    config: loadProjectContextConfig(cwd),
  });
  return missing.map((iteration) =>
    writeIterationArchive(cwd, {
      iteration,
      nodes: snapshot.nodes,
      lockedDecisions,
      backfilled: true,
    }),
  );
}

/**
 * Whether the owner accepted the milestone after this was asked for. An older acceptance still
 * holds, but says nothing about the follow-up work.
 */
export function isAnsweredByAcceptance(
  req: RequirementRequest,
  { nodes, blueprint }: WorkbenchSnapshot,
): boolean {
  const node = findRequestNode(req, nodes);
  if (node?.humanState !== "human_accepted") return false;
  const batch = blueprint.iterations?.find((it) => it.id === node.iterationId);
  const acceptedAt = node.humanSignoff?.action === "accepted" ? node.humanSignoff.updatedAt : "";
  return [acceptedAt, batch?.deliveredAt ?? ""].some(
    (iso) => Date.parse(iso) > Date.parse(req.createdAt),
  );
}

/** Whether the checks of the milestone passed after this was asked for, which shows that it is done. */
function isAnsweredByChecks(
  req: RequirementRequest,
  { nodes, examples = [] }: WorkbenchSnapshot,
): boolean {
  const node = findRequestNode(req, nodes);
  if (node?.humanState !== "checked") return false;
  const own = examples.filter((example) => isMadeFor(example, node));
  return [node.latestEvidence?.finishedAt, ...own.map(({ result }) => result?.at)].some(
    (at = "") => Date.parse(at) > Date.parse(req.createdAt),
  );
}

/** Close dispatched requests whose work is done; reopen them when that no longer holds. */
export function settleRequests(cwd: string, snapshot: WorkbenchSnapshot): number {
  const iterations = snapshot.blueprint.iterations ?? [];
  const settle = (req: RequirementRequest): RequirementRequest => {
    const node = findRequestNode(req, snapshot.nodes);
    if (req.status === "dispatched") {
      const isDone = node
        ? isAnsweredByAcceptance(req, snapshot) || isAnsweredByChecks(req, snapshot)
        : hasDrawnMap(req, snapshot.blueprint) ||
          (isHousekeepingRequest(req) &&
            iterations.some((it) => Date.parse(it.deliveredAt) > Date.parse(req.createdAt)));
      return isDone
        ? {
            ...req,
            status: "done",
            settledBy: "node_accepted",
            updatedAt: new Date().toISOString(),
          }
        : req;
    }
    // The owner took the acceptance back, or its checks fail again.
    const withdrawn =
      node &&
      (node.humanSignoff
        ? node.humanSignoff.action === "rework"
        : !node.iterationId && node.humanState !== "checked");
    if (req.status === "done" && req.settledBy === "node_accepted" && withdrawn) {
      const { settledBy: _settledBy, ...rest } = req;
      return { ...rest, status: "dispatched", updatedAt: new Date().toISOString() };
    }
    return req;
  };
  // Cheap check first so ordinary refreshes never touch the file.
  if (loadRequests(cwd).every((req) => settle(req) === req)) return 0;
  let changed = 0;
  updateRequests(cwd, (current) =>
    current.map((req) => {
      const next = settle(req);
      if (next !== req) changed += 1;
      return next;
    }),
  );
  return changed;
}

/**
 * Bring every long-term record in line with the current workspace. Idempotent;
 * each step stands alone so one unreadable file cannot block the others.
 */
export function maintainProjectMemory(cwd: string, snapshot: WorkbenchSnapshot): string[] {
  const errors: string[] = [];
  const steps = [ensureBaseline, keepDeliveredDecisions, backfillIterationArchives, settleRequests];
  for (const step of steps) {
    try {
      step(cwd, snapshot);
    } catch (err: unknown) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return errors;
}
