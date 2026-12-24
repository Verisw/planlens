import {
  isDecisionEqual,
  isNewVerdict,
  type NodeSignoff,
  type NodeSignoffAction,
  type ReconciledNode,
  type ReviewDecision,
} from "./types";

/** What the owner said on this page and has not saved. */
export interface Drafts {
  /** By question. */
  answers: Record<string, ReviewDecision>;
  /** By milestone. Null takes the saved verdict back. */
  verdicts: Record<string, NodeSignoff | null>;
}

/** What of it is about one milestone. */
export interface Unsaved {
  answers: ReviewDecision[];
  verdict?: NodeSignoff | null;
}

/** Undefined when saving would change nothing about the milestone. */
export function findUnsaved(
  node: ReconciledNode,
  { answers, verdicts }: Drafts,
): Unsaved | undefined {
  const changed = node.assumptionStates.flatMap(({ id, decision }) => {
    const draft = answers[id];
    return draft && !isDecisionEqual(draft, decision) ? [draft] : [];
  });
  const verdict = verdicts[node.id];
  const isNew =
    node.id in verdicts &&
    (verdict ? isNewVerdict(verdict, node) : node.humanSignoff !== undefined);
  if (!isNew && changed.length === 0) return undefined;
  return { answers: changed, ...(isNew ? { verdict: verdict ?? null } : {}) };
}

/** What was written with a verdict before the owner chose the other one. */
export type SetAside = Partial<Record<NodeSignoffAction, Pick<NodeSignoff, "note" | "noteScope">>>;

/**
 * The verdict after a click on one of the two. What was written with the other one was about that
 * one: it is set aside, and comes back with it.
 */
export function chooseVerdict(
  { id: nodeId, humanSignoff: saved }: Pick<ReconciledNode, "id" | "humanSignoff">,
  action: NodeSignoffAction,
  draft?: NodeSignoff | null,
  aside: SetAside = {},
): { verdict: NodeSignoff; aside: SetAside } {
  const { [action]: own, ...others } = aside;
  const kept = own ?? [draft, saved].find((one) => one?.action === action);
  const isLeft = draft?.note && draft.action !== action;
  const isTyped = isLeft && !(saved?.action === draft.action && saved.note === draft.note);
  return {
    verdict: {
      nodeId,
      action,
      ...(kept?.note ? { note: kept.note } : {}),
      ...(kept?.note && kept.noteScope ? { noteScope: kept.noteScope } : {}),
      updatedAt: new Date().toISOString(),
    },
    aside: isTyped
      ? { ...others, [draft.action]: { note: draft.note, noteScope: draft.noteScope } }
      : others,
  };
}
