import path from "node:path";
import { guardKeyOf } from "./attribution.js";
import { listWorktrees } from "./otherWork.js";
import { readKept } from "./passNotes.js";
import type { Blueprint, BlueprintNode, NodeSignoff } from "./schema.js";
import { projectCommand } from "./selfCommand.js";
import { findParts, loadBlueprintFromDisk, loadReviewFromDisk } from "./workspace.js";

/** The plan of the project, map included, in another worktree. */
export interface PlanElsewhere {
  plan: Blueprint;
  /** The project folder in that worktree. */
  folder: string;
  /** Missing where none is checked out. */
  branch?: string;
}

/**
 * The one with the latest map, else that of the main worktree. Unlike the journal a plan is kept in
 * one folder, so an agent in another one would think that nothing is there and nothing is open. For
 * the same reason it throws when all that there is cannot be read.
 */
export async function findPlanElsewhere(root: string): Promise<PlanElsewhere | undefined> {
  const { prefix, others } = await listWorktrees(root);
  let problem: Error | undefined;
  const found = others.flatMap(({ folder: top, branch, isMain = false }) => {
    const folder = path.join(top, prefix);
    try {
      const plan = loadBlueprintFromDisk(folder);
      return plan.nodes.length > 0 ? [{ plan, folder, branch, isMain }] : [];
    } catch (err: unknown) {
      const text = err instanceof Error ? err.message : String(err);
      problem ??= new Error(`${folder}: ${text}`);
      return [];
    }
  });
  const [latest] = found
    .filter(({ plan }) => plan.mappedRef)
    .sort((a, b) => (b.plan.mappedAt ?? "").localeCompare(a.plan.mappedAt ?? ""));
  const best = latest ?? found.find(({ isMain }) => isMain);
  if (!best && problem) throw problem;
  return best;
}

/** For somebody who asks here for what is kept there. Empty when there is nothing. */
export async function tellPlanElsewhere(
  root: string,
  locale: "zh" | "en",
  { command, isMapOnly = false }: { command: string; isMapOnly?: boolean },
): Promise<string> {
  const zh = locale === "zh";
  try {
    const other = await findPlanElsewhere(root);
    if (!other || (isMapOnly && !other.plan.mappedRef)) return "";
    const there = projectCommand(command, other.folder, locale);
    if (isMapOnly) {
      return zh
        ? `这个工作区里没有图，项目的图在 ${other.folder}。看和改都用那一份：${there}`
        : `This worktree has no map. That of the project is in ${other.folder}. Look at it and change it there: ${there}`;
    }
    return zh
      ? `这里只有这个工作区自己的改动。整个项目做好了哪些、还差哪些：${there}`
      : `This is only what changed in this worktree. What the whole project has and lacks: ${there}`;
  } catch (err: unknown) {
    const text = err instanceof Error ? err.message : String(err);
    return zh
      ? `项目的计划和图在另一个工作区里，没读出来：${text}`
      : `The plan and the map of the project are in another worktree and could not be read: ${text}`;
  }
}

export interface OpenElsewhere {
  id: string;
  title: string;
  /** `open`: nobody has said how far it is, only that it is not finished. */
  state: "unfinished" | "waiting" | "open";
  missing?: string;
  /** The owner sent it back. */
  sentBack?: Pick<NodeSignoff, "note">;
}

export interface BorrowedPlan extends PlanElsewhere {
  /** What the plan here does not have. */
  nodes: BlueprintNode[];
  /** Those of them that are not finished. */
  open: OpenElsewhere[];
  /** As in a brief: without what was there before. */
  progress: { accepted: number; done: number; total: number };
}

/**
 * How far that plan is, by what was written down there: what is missing, which checks passed on a
 * commit and what the owner said. To look at the code there as well would take as long as the rest
 * of a brief, and what is not committed there is nothing to build on here.
 */
export async function borrowPlan(root: string, own: Blueprint): Promise<BorrowedPlan | undefined> {
  const found = await findPlanElsewhere(root);
  if (!found) return undefined;
  const { plan, folder } = found;
  const known = new Set(own.nodes.map(({ id }) => id));
  const nodes = plan.nodes.filter(({ id }) => !known.has(id));
  const [{ existing, begun }, isKept] = await Promise.all([
    findParts(folder, plan, { isGitRepo: true, baseRef: plan.baseRef ?? "HEAD" }),
    readKept(folder),
  ]);
  const signoffs = loadReviewFromDisk(folder)?.nodeSignoffs ?? [];
  const verdicts = new Map(signoffs.map((signoff) => [signoff.nodeId, signoff]));

  const isDone = (node: BlueprintNode): boolean => {
    const verdict = verdicts.get(node.id)?.action;
    if (verdict) return verdict === "accepted";
    if (existing.has(node.id) || node.iterationId !== undefined) return true;
    const isForChecks = node.missing === undefined && !node.look;
    return isForChecks && isKept(guardKeyOf(node.id), node.expectedFiles);
  };
  const stateOf = (node: BlueprintNode): OpenElsewhere["state"] => {
    if (node.existing !== false) return "open";
    if (!begun.has(node.id)) return "waiting";
    return node.missing === undefined ? "open" : "unfinished";
  };
  const open = nodes
    .filter((node) => !isDone(node))
    .map((node): OpenElsewhere => {
      const { id, title, missing } = node;
      const verdict = verdicts.get(id);
      return {
        ...{ id, title, state: verdict ? "open" : stateOf(node) },
        ...(missing ? { missing } : {}),
        ...(verdict ? { sentBack: verdict } : {}),
      };
    });

  const stillOpen = new Set(open.map(({ id }) => id));
  const planned = nodes.filter(({ id }) => !existing.has(id) || stillOpen.has(id));
  const accepted = planned.filter(({ id }) => verdicts.get(id)?.action === "accepted").length;
  const progress = { accepted, done: planned.length - open.length, total: planned.length };
  return { ...found, nodes, open, progress };
}
