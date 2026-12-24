import { randomBytes } from "node:crypto";
import path from "node:path";
import { guardKeyOf, isSameCommand, pickResult } from "./attribution.js";
import { identifySetup, type JudgedCode, readCode } from "./codeHash.js";
import { withFileLock } from "./fileStore.js";
import { noteCommand } from "./knownCommands.js";
import { maskKnownSecrets, maskOutputTail } from "./knownSecrets.js";
import { hasPassedHere, listMissing, noteMiss, notePass } from "./passNotes.js";
import { atomicWriteJson, type Blueprint, type BlueprintNode, type EvidenceRun } from "./schema.js";
import { redactSecrets } from "./secretPatterns.js";
import { loadBlueprintFromDisk, loadEvidenceFromDisk } from "./workspace.js";

const MAX_OUTPUT_BYTES = 4096;
const MAX_RUNS_PER_NODE = 20;
const MAX_RUNS = 500;

/** The way results hold a command: with secrets masked. */
export const asStored = (root: string, cmd: string): string =>
  redactSecrets(maskKnownSecrets(root, cmd));

/** Null when it cannot be read. */
function readPlan(root: string, planPath?: string): Blueprint | null {
  try {
    return loadBlueprintFromDisk(root, planPath);
  } catch {
    return null;
  }
}

function changeRuns(root: string, change: (runs: EvidenceRun[]) => EvidenceRun[]): void {
  const file = path.join(root, ".planlens", "evidence.json");
  withFileLock(file, () => {
    const { runs, foreign } = loadEvidenceFromDisk(root);
    atomicWriteJson(file, { runs: [...foreign, ...change(runs)] });
  });
}

/** Drops the oldest results, but never one that speaks for a milestone or is cited as proof. */
function trimRuns(root: string, runs: EvidenceRun[], { nodes }: Blueprint): EvidenceRun[] {
  const cited = new Set(
    nodes.flatMap((node) =>
      (node.behaviorProofs ?? []).flatMap((proof) => proof.evidenceRunId ?? []),
    ),
  );
  const pick = ({ id, verifyCmd }: BlueprintNode) =>
    pickResult(
      runs.filter(({ nodeId }) => nodeId === id),
      verifyCmd && asStored(root, verifyCmd),
    );
  /** Only these are ever compared with the code. */
  const compared = new Set(nodes.map((node) => pick(node)));
  const newestFirst = runs
    .map((run, index) => ({ run, index }))
    .sort(
      (a, b) => Date.parse(b.run.finishedAt) - Date.parse(a.run.finishedAt) || b.index - a.index,
    );
  const perNode = new Map<string, number>();
  const kept = new Set<EvidenceRun>();
  for (const { run } of newestFirst) {
    const newer = perNode.get(run.nodeId ?? "") ?? 0;
    perNode.set(run.nodeId ?? "", newer + 1);
    if (newer === 0) compared.add(run);
    const fits = newer < MAX_RUNS_PER_NODE && kept.size < MAX_RUNS;
    if (fits || compared.has(run) || cited.has(run.id)) kept.add(run);
  }
  return runs
    .filter((run) => kept.has(run))
    .map((run) => {
      if (compared.has(run)) return run;
      const { files: _files, ownId: _ownId, codeId: _codeId, ...rest } = run;
      return rest;
    });
}

interface NewRun extends Partial<JudgedCode> {
  root: string;
  planPath?: string;
  nodeIds: Array<string | null>;
  /** Those whose work seems to be somewhere else, so that only a pass says something. */
  trialIds?: string[];
  cmd: string;
  exitCode: number;
  durationMs: number;
  output: string;
  gitHead?: string;
  treeHash?: string;
  unstable?: boolean;
}

/**
 * Notes when to try a check that failed again on the same code. Tells which of these milestones
 * the failure says nothing about: their work seems to be somewhere else, or this worktree, where
 * they never passed, lacks something that is there wherever they did.
 */
async function noteMisses(
  nodeIds: string[],
  { root, cmd, output, codeId, ownIdByNode, trialIds = [] }: NewRun,
): Promise<Set<string>> {
  const { runs } = loadEvidenceFromDisk(root);
  const hasPassed = (nodeId: string) =>
    hasPassedHere(root, guardKeyOf(nodeId)) ||
    runs.some((run) => run.nodeId === nodeId && run.exitCode === 0 && isSameCommand(run.cmd, cmd));
  const isNew = (nodeId: string) => !trialIds.includes(nodeId) && !hasPassed(nodeId);
  const code = nodeIds.some(isNew) ? await readCode(root) : undefined;
  const setupId = code && identifySetup(code);
  const at = new Date().toISOString();
  const excused = new Set<string>();
  for (const nodeId of nodeIds) {
    const key = guardKeyOf(nodeId);
    if (trialIds.includes(nodeId)) {
      excused.add(nodeId);
      noteMiss(root, key, { at, ownId: ownIdByNode?.get(nodeId) ?? "" });
    } else if (isNew(nodeId)) {
      const names = listMissing(root, key, `${cmd}\n${output}`);
      if (names.length > 0) excused.add(nodeId);
      noteMiss(root, key, { at, codeId, setupId, ...(names.length > 0 ? { names } : {}) });
    } else noteMiss(root, key, undefined);
  }
  return excused;
}

export async function appendEvidenceRuns(params: NewRun): Promise<EvidenceRun[]> {
  const { root, exitCode, gitHead, ownIdByNode, code } = params;
  const cmd = asStored(root, params.cmd);
  const plan = readPlan(root, params.planPath);
  const own = (plan?.nodes ?? [])
    .filter(({ id, verifyCmd = "" }) => {
      return params.nodeIds.includes(id) && isSameCommand(verifyCmd, params.cmd);
    })
    .map(({ id }) => id);
  const excused = exitCode === 0 ? new Set() : await noteMisses(own, { ...params, cmd });
  const about = params.nodeIds.filter((id) => !excused.has(id));
  if (about.length === 0 && params.trialIds?.length) return [];
  const nodeIds = about.length > 0 ? about : [null];
  const baseId = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const shared = {
    cmd,
    exitCode,
    durationMs: Math.max(0, Math.round(params.durationMs)),
    finishedAt: new Date().toISOString(),
    outputTail: maskOutputTail(root, params.output, MAX_OUTPUT_BYTES),
    ...(gitHead ? { gitHead } : {}),
    ...(params.treeHash ? { treeHash: params.treeHash } : {}),
    ...(params.unstable ? { unstable: true as const } : {}),
    ...(exitCode !== 0 && params.codeId ? { codeId: params.codeId } : {}),
  };
  const added = nodeIds.map((nodeId, index): EvidenceRun => {
    const files = params.filesByNode?.get(nodeId ?? "");
    const isUnlisted = Object.keys(files ?? {}).length === 0;
    const ownId = isUnlisted ? ownIdByNode?.get(nodeId ?? "") : undefined;
    return {
      id: nodeIds.length === 1 ? baseId : `${baseId}-${index}`,
      ...shared,
      ...(nodeId === null ? {} : { nodeId }),
      ...(files ? { files } : {}),
      ...(ownId ? { ownId } : {}),
    };
  });
  // Where git tracks the file, this is what tells the result from one that came along with it.
  noteCommand(root, shared.cmd);
  changeRuns(root, (runs) => {
    const all = [...runs, ...added];
    return plan ? trimRuns(root, all, plan) : all;
  });
  if (exitCode === 0 && code) await notePass(root, own.map(guardKeyOf), code);
  return added;
}
