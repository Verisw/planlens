import type { ExampleView } from "./exampleViews.js";
import { isPidAlive } from "./fleetRegistry.js";
import type { JournalEvent } from "./journal.js";
import { isMadeFor } from "./milestoneChecks.js";
import type { ReconciledNode } from "./reconciler.js";
import type { RequirementRequest } from "./runners.js";
import type { Blueprint } from "./schema.js";

/** What was sent out to an AI: which milestones it is about, and whether it still waits. */

/** Tasks PlanLens words itself; their fixed titles say nothing about the work. */
export const HOUSEKEEPING = {
  plan: { zh: "让 AI 画出已有功能", en: "Have an AI map what is built" },
  feedback: { zh: "把你的反馈交给 AI", en: "Your feedback for the AI" },
};
/** With what older versions called them. */
const OLD_PLAN_TITLES = new Set([
  ...["让 AI 整理计划", "Have the AI write the plan"],
  ...["AI 整理白话蓝图", "AI Blueprint Synthesis"],
]);
const PLAN_TITLES = new Set([...Object.values(HOUSEKEEPING.plan), ...OLD_PLAN_TITLES]);
const FEEDBACK_TITLES = new Set([
  ...Object.values(HOUSEKEEPING.feedback),
  ...["评审反馈派发", "Review feedback dispatch"],
]);

type Titled = Pick<RequirementRequest, "title">;
const isPlanTask = ({ title }: Titled): boolean => PLAN_TITLES.has(title);
const isFeedback = ({ title }: Titled): boolean => FEEDBACK_TITLES.has(title);
export const isHousekeepingRequest = (request: Titled): boolean =>
  isPlanTask(request) || isFeedback(request);

/** The milestone a request produced, including nodes an agent renamed but kept a source link on. */
export function findRequestNode(
  req: Pick<RequirementRequest, "id" | "targetNodeId">,
  nodes: ReconciledNode[],
): ReconciledNode | undefined {
  return (
    nodes.find((n) => n.id === (req.targetNodeId ?? req.id)) ??
    nodes.find((n) => n.origin?.sourceRef?.includes(req.id))
  );
}

type Mapped = Pick<Blueprint, "mappedAt">;

/** Whether the map was stored after an AI was asked for it. */
export const hasDrawnMap = (request: RequirementRequest, { mappedAt = "" }: Mapped): boolean =>
  isPlanTask(request) && Date.parse(mappedAt) > Date.parse(request.createdAt);

/** Nobody says when an AI in a terminal gave up. After this long it can be asked for again. */
const PLAN_LIMIT_MS = 30 * 60_000;

/** The task of an AI that is reading the project right now to map what it has. */
export const findPlanInWork = (
  requests: RequirementRequest[],
  /** Only read when such a task is out. */
  readPlan: () => Mapped,
): RequirementRequest | undefined =>
  requests.find((request) => {
    const { status, pid, updatedAt } = request;
    if (!isPlanTask(request) || (status !== "running" && status !== "dispatched")) return false;
    if (hasDrawnMap(request, readPlan())) return false;
    // A service that was stopped meanwhile never heard that its AI ended.
    return pid === undefined ? Date.now() - Date.parse(updatedAt) < PLAN_LIMIT_MS : isPidAlive(pid);
  });

/** An AI that was sent out and did not do it. */
export interface UndoneTask {
  request: RequirementRequest;
  /** Those of its milestones that still wait. Empty when it was about the project as a whole. */
  nodes: ReconciledNode[];
  isPlan: boolean;
}

interface Project {
  /** Sent out from here. */
  requests?: RequirementRequest[];
  nodes: ReconciledNode[];
  examples?: ExampleView[];
  blueprint: Mapped;
  /** What the owner put away is among them. */
  events: JournalEvent[];
}

const AI_TURN = new Set<ReconciledNode["humanState"]>([
  "needs_rework",
  "blocked_upstream",
  "in_progress",
  "unfinished",
  "waiting",
]);

/** Feedback that names no milestone holds all the verdicts and answers the owner had given by then. */
const isForAll = (request: RequirementRequest): boolean =>
  isFeedback(request) && !request.targetNodeId;

function listMeant(
  request: RequirementRequest,
  { nodes, events }: Pick<Project, "nodes" | "events">,
): ReconciledNode[] {
  if (isForAll(request)) {
    const isAbout = (event: JournalEvent, { id }: ReconciledNode) =>
      (event.kind === "signoff" || event.kind === "decision") &&
      event.nodeId === id &&
      Date.parse(event.at) <= Date.parse(request.createdAt);
    return nodes.filter((node) => events.some((event) => isAbout(event, node)));
  }
  const node = findRequestNode(request, nodes);
  return node ? [node] : [];
}

/** Whether it was changed or checked since the AI gave up, or accepted since it was sent out. */
function hasNews(
  node: ReconciledNode,
  examples: ExampleView[],
  { createdAt, updatedAt }: RequirementRequest,
): boolean {
  const { matchedFiles, latestEvidence, humanSignoff } = node;
  const isAfter = (iso: string | undefined, then: string) =>
    iso !== undefined && Date.parse(iso) > Date.parse(then);
  const own = examples.filter((example) => isMadeFor(example, node));
  return (
    matchedFiles.some(({ mtimeMs }) => mtimeMs > Date.parse(updatedAt)) ||
    isAfter(latestEvidence?.finishedAt, updatedAt) ||
    own.some(({ result }) => isAfter(result?.at, updatedAt)) ||
    (humanSignoff?.action === "accepted" && isAfter(humanSignoff.updatedAt, createdAt))
  );
}

/** The tasks an AI did not do, as long as nothing newer says otherwise. */
export function listUndone(project: Project): UndoneTask[] {
  const { requests = [], nodes, examples = [], blueprint, events } = project;
  const putAway = new Set(
    events.flatMap((event) => (event.kind === "seen" ? event.targetIds : [])),
  );
  return requests.flatMap((request): UndoneTask[] => {
    if (request.status !== "failed" || putAway.has(request.id)) return [];
    const later = requests.filter(
      ({ createdAt }) => Date.parse(createdAt) > Date.parse(request.createdAt),
    );
    if (isPlanTask(request)) {
      // Older versions had the AI write the plan itself, and did not say when.
      const isDone = OLD_PLAN_TITLES.has(request.title)
        ? nodes.length > 0
        : hasDrawnMap(request, blueprint);
      return isDone || later.some(isPlanTask) ? [] : [{ request, nodes: [], isPlan: true }];
    }
    const meant = listMeant(request, project);
    const open = meant.filter(
      (node) =>
        !hasNews(node, examples, request) &&
        !later.some((other) => listMeant(other, project).includes(node)),
    );
    const isAll = isForAll(request);
    const left = isAll ? open.filter(({ humanState }) => AI_TURN.has(humanState)) : open;
    // Words about the project as a whole wait without any milestone, until more of them are sent.
    const isWhole = isAll && open.length === meant.length && !later.some(isFeedback);
    return left.length > 0 || isWhole ? [{ request, nodes: left, isPlan: false }] : [];
  });
}
