import { listAttention } from "./statusLines";
import type { ReconciledNode } from "./types";

/**
 * Which milestone is selected in the next state of a project. One that is `gone` never turns into
 * another one, which the owner would judge in its place: its details close instead.
 */
export function followSelection(
  next: ReconciledNode[],
  known: {
    selected: string | null;
    /** To be shown as soon as it is there. */
    wanted: string | null;
    /** The milestones as they were shown until now. */
    before: ReconciledNode[];
  },
): { selected: string | null; gone?: string } {
  const { selected, wanted, before } = known;
  const isThere = (id: string | null) => next.some((node) => node.id === id);
  if (isThere(wanted)) return { selected: wanted };
  const isFirst = before.length === 0;
  // Without anything to look at, the graph as a whole says more than one part of it.
  if (isFirst && wanted === null) return { selected: listAttention(next)[0]?.id ?? null };
  const meant = isFirst ? wanted : selected;
  if (meant === null || isThere(meant)) return { selected: meant };
  return { selected: null, gone: meant };
}
