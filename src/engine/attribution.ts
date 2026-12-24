import { matchGlob } from "./glob.js";
import type { BlueprintNode, EvidenceRun } from "./schema.js";
import { bareCommand } from "./testCommand.js";

export const isSameCommand = (a: string, b: string): boolean => bareCommand(a) === bareCommand(b);

function latestOf(runs: EvidenceRun[]): EvidenceRun | null {
  let latest: EvidenceRun | null = null;
  let latestMs = Number.NaN;
  for (const run of runs) {
    const ms = Date.parse(run.finishedAt);
    // The order of the list decides where no time can be read.
    if (latest && !(ms >= latestMs) && !Number.isNaN(latestMs)) continue;
    latest = run;
    latestMs = ms;
  }
  return latest;
}

/**
 * The result that speaks for a milestone: the latest one of its own check. Another test can pass
 * while that fails, so it only counts as long as the check never ran. `check` is written the way
 * results hold it, with secrets masked.
 */
export function pickResult(runs: EvidenceRun[], check = ""): EvidenceRun | null {
  const own = check.trim() ? runs.filter(({ cmd }) => isSameCommand(cmd, check)) : [];
  return latestOf(own.length > 0 ? own : runs);
}

export const hasFailed = (run: EvidenceRun | null): boolean => run !== null && run.exitCode !== 0;

/** The name its check has among the guards, see `passNotes.ts`. */
export const guardKeyOf = (nodeId: string): string => `milestone:${encodeURIComponent(nodeId)}`;

type OwnerCandidate = Pick<BlueprintNode, "id" | "expectedFiles" | "verifyCmd">;

/**
 * The one milestone a test result is about. Several milestones may list the same shared file, so
 * one that also changed a file of its own comes first; among equals the latest in the plan wins.
 */
export function pickOwner(
  nodes: OwnerCandidate[],
  run: { cmd: string; nodeId?: string; dispatchedNodeId?: string; changedFiles: string[] },
): string | undefined {
  for (const id of [run.nodeId, run.dispatchedNodeId]) {
    if (id && nodes.some((node) => node.id === id)) return id;
  }
  const named = nodes.filter(({ verifyCmd }) => verifyCmd && isSameCommand(verifyCmd, run.cmd));
  if (named.length === 1) return named[0]!.id;

  const pool = named.length > 0 ? named : nodes;
  const claims = run.changedFiles.map((file) =>
    pool.filter((node) => node.expectedFiles.some((pattern) => matchGlob(pattern, file))),
  );
  const alone = new Set(claims.filter((nodesOfFile) => nodesOfFile.length === 1).flat());
  const candidates = alone.size > 0 ? alone : new Set(claims.flat());
  return pool.filter((node) => candidates.has(node)).at(-1)?.id;
}
