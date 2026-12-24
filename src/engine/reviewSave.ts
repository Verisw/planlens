import { readdirSync } from "node:fs";
import path from "node:path";
import { hashFile, readMilestoneFiles } from "./codeHash.js";
import { noteMoment } from "./codeMoment.js";
import { withFileLock } from "./fileStore.js";
import {
  appendJournalEvents,
  findRetractions,
  type JournalEvent,
  ownRecords,
  readJournal,
} from "./journal.js";
import { isMadeFor } from "./milestoneChecks.js";
import { type Brought, checkOwnerRecords, questionKey } from "./ownerVerdicts.js";
import { diffReviewEvents, stampDecisionTimes } from "./projectMemory.js";
import type { WorkbenchSnapshot } from "./reconciler.js";
import {
  atomicWriteJson,
  type Blueprint,
  hashStatement,
  type NodeSignoff,
  type ReviewDecision,
  type ReviewFile,
  reconcileReviewDecisions,
  validateReview,
} from "./schema.js";
import { loadReviewFromDisk, readReviewFile } from "./workspace.js";

/** `reviewedAt` of the review the page showed when the draft was started; null when there was none. */
interface Seen {
  seenAt?: string | null;
}

export interface ReviewChanges {
  decisions: Array<ReviewDecision & Seen>;
  nodeSignoffs?: Array<NodeSignoff & Seen>;
  clearNodeSignoffs?: Array<{ nodeId: string } & Seen>;
  generalNotes?: string;
  seenGeneralNotes?: string;
}

export interface ReviewConflict {
  kind: "signoff" | "decision" | "notes";
  id?: string;
  title?: string;
  changedAt?: string;
}

/** The owner's drafts were written against something that has changed since. */
export class ReviewConflictError extends Error {
  constructor(readonly conflicts: ReviewConflict[]) {
    super("The review changed after this page was loaded. Nothing was saved.");
    this.name = "ReviewConflictError";
  }
}

export class ReviewNotRecordedError extends Error {
  constructor(cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`The project history could not be written, so nothing was saved: ${reason}`);
    this.name = "ReviewNotRecordedError";
  }
}

const sameText = (a: string | undefined, b: string | undefined): boolean =>
  (a ?? "").trim() === (b ?? "").trim();

const sameSignoff = (a: NodeSignoff | undefined, b: NodeSignoff): boolean =>
  a?.action === b.action && sameText(a.note, b.note) && a.noteScope === b.noteScope;

const sameAnswer = (a: ReviewDecision | undefined, b: ReviewDecision): boolean =>
  a?.statementHash === b.statementHash &&
  a.action === b.action &&
  sameText(a.selectedOption, b.selectedOption) &&
  sameText(a.note, b.note);

/** Whether something given at `changedAt` was not on the page yet. Unknown pages are not checked. */
const isUnseen = (changedAt: string | undefined, seenAt: string | null | undefined): boolean => {
  if (!changedAt || seenAt === undefined) return false;
  return seenAt === null || !(Date.parse(changedAt) <= Date.parse(seenAt));
};

function findConflicts(
  blueprint: Blueprint,
  prior: ReviewFile | null,
  changes: ReviewChanges,
  own: JournalEvent[],
): ReviewConflict[] {
  const titles = new Map(blueprint.nodes.map((node) => [node.id, node.title]));
  const questions = new Map(
    blueprint.nodes.flatMap((node) => node.assumptions ?? []).map((a) => [a.id, a.statement]),
  );
  const signoffs = new Map((prior?.nodeSignoffs ?? []).map((item) => [item.nodeId, item]));
  const answers = new Map((prior?.decisions ?? []).map((item) => [item.assumptionId, item]));
  const retractions = findRetractions(own);
  const withdrawnAt = new Map<string, string>();
  for (const event of own) {
    const retraction = event.kind === "signoff" ? retractions.get(event.id) : undefined;
    if (event.kind === "signoff" && retraction) withdrawnAt.set(event.nodeId, retraction.at);
  }

  const conflicts: ReviewConflict[] = [];
  const checkSignoff = (nodeId: string, seenAt: string | null | undefined, isSame: boolean) => {
    const current = signoffs.get(nodeId);
    const changedAt = current ? current.updatedAt : withdrawnAt.get(nodeId);
    if (isSame || !changedAt || !isUnseen(changedAt, seenAt)) return;
    conflicts.push({ kind: "signoff", id: nodeId, title: titles.get(nodeId) ?? nodeId, changedAt });
  };
  for (const item of changes.nodeSignoffs ?? []) {
    // The milestone left the plan while the owner was writing about it.
    if (!titles.has(item.nodeId)) {
      conflicts.push({ kind: "signoff", id: item.nodeId });
      continue;
    }
    // Pages from before `seenAt` resend every verdict with its original time.
    const seenAt = item.seenAt === undefined ? item.updatedAt : item.seenAt;
    checkSignoff(item.nodeId, seenAt, sameSignoff(signoffs.get(item.nodeId), item));
  }
  for (const { nodeId, seenAt } of changes.clearNodeSignoffs ?? []) {
    checkSignoff(nodeId, seenAt, !signoffs.has(nodeId));
  }
  for (const item of changes.decisions) {
    const current = answers.get(item.assumptionId);
    if (sameAnswer(current, item)) continue;
    const question = questions.get(item.assumptionId);
    // An answer to other words is not an answer to this question.
    const isReworded = question === undefined || hashStatement(question) !== item.statementHash;
    if (!isReworded && !isUnseen(current?.decidedAt, item.seenAt)) continue;
    conflicts.push({
      kind: "decision",
      id: item.assumptionId,
      ...(question ? { title: question } : {}),
      ...(current?.decidedAt ? { changedAt: current.decidedAt } : {}),
    });
  }
  const { generalNotes, seenGeneralNotes } = changes;
  if (
    generalNotes !== undefined &&
    seenGeneralNotes !== undefined &&
    !sameText(prior?.generalNotes, seenGeneralNotes) &&
    !sameText(prior?.generalNotes, generalNotes)
  ) {
    conflicts.push({ kind: "notes" });
  }
  return conflicts;
}

/**
 * The titles of milestones that get a verdict although there is nothing to look at yet. Without git
 * nobody can tell.
 */
export function listNotStarted(
  { nodeSignoffs = [] }: ReviewChanges,
  { nodes, examples = [], git }: Pick<WorkbenchSnapshot, "nodes" | "examples" | "git">,
): string[] {
  if (!git.isGitRepo) return [];
  const hasRun = (node: WorkbenchSnapshot["nodes"][number]) =>
    examples.some((example) => example.result !== undefined && isMadeFor(example, node));
  return nodes
    .filter((node) => nodeSignoffs.some(({ nodeId }) => nodeId === node.id))
    .filter((node) => node.status === "not_started" && !hasRun(node))
    .map(({ title }) => title);
}

/** Git does not list `.env` files, but changing one can be all that a problem needed. */
function hashSettings(cwd: string): Record<string, string> {
  const names = readdirSync(cwd).filter((name) => name.startsWith(".env"));
  // One that is missing now can be made later.
  return Object.fromEntries([".env", ...names].map((name) => [name, hashFile(cwd, name)]));
}

/** Stores with verdicts and answers what the code was like, to be able to tell what came after. */
export async function noteFiles(
  cwd: string,
  blueprint: Blueprint,
  { decisions, nodeSignoffs = [] }: ReviewChanges,
): Promise<void> {
  const filed = loadReviewFromDisk(cwd);
  // Going back to the suggested answer asks for a change just as leaving it did.
  const asksForChange = ({ assumptionId, action }: ReviewDecision): boolean =>
    action !== "approve" ||
    filed?.decisions.some((d) => d.assumptionId === assumptionId && d.action !== "approve") ===
      true;
  const requests = [
    ...nodeSignoffs.filter(({ action }) => action === "rework"),
    ...decisions.filter(asksForChange),
  ];
  const accepted = nodeSignoffs.filter(({ action }) => action === "accepted");
  const ids = [...requests, ...accepted].map(({ nodeId }) => nodeId);
  if (ids.length === 0) return;

  const filesByNode = await readMilestoneFiles(cwd, blueprint, ids);
  const settings = hashSettings(cwd);
  const code = requests.length > 0 ? await noteMoment(cwd) : undefined;
  for (const item of requests) {
    const files = filesByNode.get(item.nodeId);
    if (code) Object.assign(item, { code, files: settings });
    else if (files) item.files = { ...files, ...settings };
  }
  for (const item of accepted) {
    // What was accepted earlier may be part of the base by now, and is no longer listed.
    const earlier = filed?.nodeSignoffs?.find(({ nodeId }) => nodeId === item.nodeId)?.files ?? {};
    const files = Object.keys(earlier)
      .filter((file) => !(file in settings))
      .map((file) => [file, hashFile(cwd, file)] as const);
    const all = { ...Object.fromEntries(files), ...filesByNode.get(item.nodeId) };
    // An empty list is what older versions stored with a verdict on work nobody had begun.
    if (Object.keys(all).length > 0) item.files = all;
  }
}

/** What was said on another computer stays, until the owner says something about the same here. */
function addBrought(
  own: ReviewFile,
  { decisions, nodeSignoffs, generalNotes }: Brought,
  said: Pick<ReviewChanges, "decisions"> & { judged: Set<string> },
): ReviewFile {
  const answered = new Set(said.decisions.map(questionKey));
  const signoffs = nodeSignoffs.filter(({ nodeId }) => !said.judged.has(nodeId));
  const all = [...(own.nodeSignoffs ?? []), ...signoffs];
  return {
    ...own,
    decisions: [...own.decisions, ...decisions.filter((item) => !answered.has(questionKey(item)))],
    ...(all.length > 0 ? { nodeSignoffs: all } : {}),
    ...(generalNotes && !own.generalNotes?.trim() ? { generalNotes } : {}),
  };
}

/**
 * Save what the owner changed on the review page: all of it, or nothing. Throws ReviewConflictError
 * when the page was out of date, ReviewNotRecordedError when the history cannot be written, and
 * LockBusyError while another save is running.
 */
export function saveReview(cwd: string, blueprint: Blueprint, changes: ReviewChanges): ReviewFile {
  const reviewPath = path.join(cwd, ".planlens", "review.json");
  const save = (): ReviewFile => {
    const { events } = readJournal(cwd);
    const own = ownRecords(cwd, events);
    const { review: filed, brought } = readReviewFile(cwd);
    const prior = checkOwnerRecords(cwd, { blueprint, review: filed }, events).review;
    const conflicts = findConflicts(blueprint, prior, changes, own);
    if (conflicts.length > 0) throw new ReviewConflictError(conflicts);

    const now = new Date().toISOString();
    const decisions = new Map((prior?.decisions ?? []).map((item) => [item.assumptionId, item]));
    for (const { seenAt: _, ...item } of changes.decisions) decisions.set(item.assumptionId, item);
    const signoffs = new Map((prior?.nodeSignoffs ?? []).map((item) => [item.nodeId, item]));
    const judged = new Set<string>();
    for (const { nodeId } of changes.clearNodeSignoffs ?? []) signoffs.delete(nodeId);
    for (const { seenAt, ...item } of changes.nodeSignoffs ?? []) {
      const before = signoffs.get(item.nodeId);
      const isResent =
        seenAt === undefined && sameSignoff(before, item) && before?.updatedAt === item.updatedAt;
      if (isResent) continue;
      signoffs.set(item.nodeId, { ...item, updatedAt: now });
      judged.add(item.nodeId);
    }
    const nodeSignoffs = [...signoffs.values()];
    const generalNotes = changes.generalNotes ?? prior?.generalNotes;
    const candidate: ReviewFile = {
      blueprintVersion: blueprint.version,
      reviewedAt: now,
      overallStatus: "pending_review",
      decisions: [...decisions.values()],
      ...(nodeSignoffs.length > 0 ? { nodeSignoffs } : {}),
      ...(generalNotes !== undefined ? { generalNotes } : {}),
    };
    const reconciled = reconcileReviewDecisions(blueprint, candidate);
    const next = validateReview({
      ...candidate,
      overallStatus: reconciled.overallStatus,
      decisions: stampDecisionTimes(prior, reconciled.decisions, now),
    });
    // History first: once review.json is replaced, the old value exists nowhere else.
    try {
      appendJournalEvents(cwd, diffReviewEvents({ blueprint, prior, next, history: own }));
    } catch (err: unknown) {
      throw new ReviewNotRecordedError(err);
    }
    atomicWriteJson(
      reviewPath,
      addBrought(next, brought, { decisions: changes.decisions, judged }),
    );
    return next;
  };
  return withFileLock(reviewPath, save, { mustHold: true });
}
