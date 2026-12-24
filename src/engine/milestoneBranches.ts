import { guardKeyOf, isSameCommand, pickResult } from "./attribution.js";
import type { CodeState } from "./codeHash.js";
import { asStored } from "./evidenceStore.js";
import type { OwnerRecords } from "./ownerVerdicts.js";
import { listUnsettled, locateGuards } from "./passNotes.js";
import type { BlueprintNode, EvidenceRun } from "./schema.js";

/**
 * Milestones whose work is not part of what is checked out here, and the branch that has it. Their
 * checks can only fail here, which says nothing about them. As long as nobody knows better, a
 * finished milestone guards this branch: a guard that is gone without a word is worse than a
 * failure that is none. Open work is here as soon as any of its files is changed here.
 */
export async function findElsewhere(
  cwd: string,
  { blueprint, review }: Pick<OwnerRecords, "blueprint" | "review">,
  {
    runs,
    hasChanges,
    readCode,
    mayNote,
  }: {
    runs: EvidenceRun[];
    /** Whether git lists any of its files as changed. */
    hasChanges: (node: BlueprintNode) => boolean;
    /** Only called when nothing else tells. */
    readCode: () => Promise<CodeState | undefined>;
    mayNote: boolean;
  },
): Promise<Map<string, string>> {
  const verdicts = new Map((review?.nodeSignoffs ?? []).map((item) => [item.nodeId, item.action]));
  const unsettled = await listUnsettled(cwd);
  /** Their files are changed here, so they are here. Only what became of their pass is asked. */
  const open = new Set<string>();
  const guards = blueprint.nodes.flatMap((node) => {
    const { id, iterationId, existing, verifyCmd = "", expectedFiles: paths } = node;
    const own = runs.filter(({ nodeId }) => nodeId === id);
    const verdict = verdicts.get(id) ?? (iterationId || existing ? "accepted" : undefined);
    const isFinished = verdict === "accepted" && verifyCmd.trim() !== "";
    const isOpen = verdict === undefined && own.length > 0;
    const isUnseen = isOpen && !hasChanges(node);
    // What it passed on is often committed only afterwards. Once that is noted it stays done, and
    // breaking it is news for the owner.
    const isUnsettled = isOpen && !isUnseen && unsettled.has(guardKeyOf(id));
    if (isUnsettled) open.add(id);
    if (!isFinished && !isUnseen && !isUnsettled) return [];
    const check = asStored(cwd, verifyCmd);
    const hasPassed = own.some(({ exitCode, cmd }) => exitCode === 0 && isSameCommand(cmd, check));
    const ranAt = isUnseen ? pickResult(own, check)?.gitHead : undefined;
    return [{ id, key: guardKeyOf(id), hasPassed, ranAt, paths }];
  });
  const whereabouts = await locateGuards(cwd, guards, readCode, { mayNote });
  return new Map(
    guards.flatMap(({ id, key }): Array<[string, string]> => {
      const { isHere, branch = "" } = whereabouts.get(key) ?? {};
      return isHere === false && !open.has(id) ? [[id, branch]] : [];
    }),
  );
}
