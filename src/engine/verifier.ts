import path from "node:path";
import { isSameCommand } from "./attribution.js";
import { checkEnv } from "./checkTurn.js";
import { computeTreeHash, type JudgedCode, readCode, readJudgedCode } from "./codeHash.js";
import { appendEvidenceRuns } from "./evidenceStore.js";
import { matchGlob } from "./glob.js";
import { noteCommand } from "./knownCommands.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import type { Blueprint, BlueprintNode, EvidenceRun } from "./schema.js";
import { redactSecrets } from "./secretPatterns.js";
import { isAgentAtWork } from "./sessionState.js";
import { runShell, type ShellResult } from "./shellCommand.js";
import { bareCommand } from "./testCommand.js";
import { loadWorkspaceSnapshot } from "./workspace.js";

const MAX_BUFFERED_OUTPUT = 32 * 1024;

export function resolveTargetNodeIds(
  blueprint: Blueprint,
  cmd: string,
  nodeId?: string,
  allChangedNodeIds?: string[],
): Array<string | null> {
  if (nodeId !== undefined && nodeId.trim().length > 0) {
    return [nodeId.trim()];
  }

  if (allChangedNodeIds !== undefined && allChangedNodeIds.length > 0) {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const id of allChangedNodeIds) {
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }
    return deduped;
  }

  const bareCmd = bareCommand(cmd);
  if (bareCmd.length === 0) {
    return [null];
  }
  const matched = blueprint.nodes
    .filter((node) => node.verifyCmd !== undefined && bareCommand(node.verifyCmd) === bareCmd)
    .map((node) => node.id);

  if (matched.length > 0) {
    return matched;
  }

  return [null];
}

/** A check that several milestones share says nothing about those that nobody has begun. */
export async function leaveOutNotStarted(
  root: string,
  nodeIds: Array<string | null>,
  planPath?: string,
): Promise<Array<string | null>> {
  if (nodeIds.length < 2) return nodeIds;
  const { nodes } = await loadWorkspaceSnapshot(root, { planPath });
  const begun = nodes.filter(({ id, status }) => nodeIds.includes(id) && status !== "not_started");
  return begun.length > 0 ? begun.map(({ id }) => id) : [null];
}

/** Those with changes of their own; the project as a whole when there are none. */
export async function listChanged(root: string, planPath?: string): Promise<Array<string | null>> {
  const { nodes } = await loadWorkspaceSnapshot(root, { planPath });
  const changed = nodes.filter(({ matchedFiles }) => matchedFiles.length > 0);
  return changed.length > 0 ? changed.map(({ id }) => id) : [null];
}

/**
 * One run of a command answers for every milestone whose check it is. Only where nobody has begun,
 * or on a branch without the work, a result would say something that is not true.
 */
export async function addSharing(
  root: string,
  blueprint: Blueprint,
  cmd: string,
  nodeIds: Array<string | null>,
  planPath?: string,
): Promise<Array<string | null>> {
  const isSharing = ({ id, verifyCmd }: Pick<BlueprintNode, "id" | "verifyCmd">) =>
    verifyCmd !== undefined && isSameCommand(verifyCmd, cmd) && !nodeIds.includes(id);
  if (!blueprint.nodes.some(isSharing)) return nodeIds;
  const { nodes } = await loadWorkspaceSnapshot(root, { planPath });
  const others = nodes.filter(
    (node) => isSharing(node) && node.status !== "not_started" && node.checks.level !== "elsewhere",
  );
  return [...nodeIds, ...others.map(({ id }) => id)];
}

/** Stands for the content of a file that was edited while its check ran: the check may have missed it. */
const EDITED_MEANWHILE = "edited while it ran";

/** The code a command is about to judge; ask the returned function once the command is done. */
export async function watchCode(
  root: string,
  blueprint: Blueprint,
  /** The milestones it is about, as far as that is known by now. */
  nodeIds: Array<string | null> = blueprint.nodes.map((node) => node.id),
): Promise<() => Promise<JudgedCode & { treeHash?: string }>> {
  const code = await readCode(root);
  const judged = await readJudgedCode(root, blueprint, nodeIds, { code });
  return async () => {
    const { treeHash } = code ?? {};
    const after = await readCode(root);
    if (treeHash !== undefined && after?.treeHash === treeHash) return { ...judged, treeHash };
    // What the check made itself was not there before, and is no edit.
    const edited = [...(code?.files ?? [])].filter(([file, id]) => after?.files.get(file) !== id);
    for (const { id, expectedFiles } of after ? blueprint.nodes : []) {
      const files = judged.filesByNode.get(id);
      for (const [file] of files ? edited : []) {
        if (file in files! || !expectedFiles.some((pattern) => matchGlob(pattern, file))) continue;
        files![file] = EDITED_MEANWHILE;
      }
    }
    // Code that changed meanwhile was judged only in part. Unless an agent was at it, the command
    // changed it. It does so every time, and no failure would ever count for the code there is.
    return { ...judged, ...(after && !isAgentAtWork(root) ? { codeId: after.id } : {}) };
  };
}

/** Installed tools, services and the date can change a result too, and nothing here notices. */
const MAX_REUSE_AGE_MS = 24 * 60 * 60 * 1000;

/** The passed results that already answer `cmd` for exactly the code there is now, if all exist. */
export async function findReusableRuns(params: {
  root: string;
  cmd: string;
  nodeIds: Array<string | null>;
  runs: EvidenceRun[];
}): Promise<EvidenceRun[] | null> {
  const { root, cmd, nodeIds, runs } = params;
  // Results are stored with secrets masked, so a masked command could stand for several.
  if (redactSecrets(maskKnownSecrets(root, cmd)) !== cmd) return null;
  const newestFirst = [...runs].reverse();
  const latest = nodeIds.map((nodeId) =>
    newestFirst.find((run) => run.cmd === cmd && (run.nodeId ?? null) === nodeId),
  );
  const passed = latest.filter(
    (run): run is EvidenceRun =>
      run?.exitCode === 0 &&
      Boolean(run.treeHash) &&
      Date.now() - Date.parse(run.finishedAt) < MAX_REUSE_AGE_MS,
  );
  if (passed.length === 0 || passed.length < nodeIds.length) return null;
  const treeHash = await computeTreeHash(root);
  return passed.every((run) => run.treeHash === treeHash) ? passed : null;
}

/** Runs a check and stores the result. One that was cut short says nothing, so it stores nothing. */
export async function runVerification(params: {
  cwd: string;
  cmd: string;
  nodeIds: Array<string | null>;
  /** See `appendEvidenceRuns`. */
  trialIds?: string[];
  evidencePath: string;
  gitHead?: string;
  /** Without it, the result only goes to `nodeIds`. */
  blueprint?: Blueprint;
  planPath?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Nobody is watching: a failure counts only when it happens again right away. */
  confirmFailure?: boolean;
  onChunk?: (chunk: string) => void;
}): Promise<{ runs: EvidenceRun[]; result: ShellResult }> {
  const { cwd, cmd, evidencePath, gitHead, blueprint, planPath, timeoutMs, signal } = params;
  const root = path.dirname(path.dirname(evidencePath));
  const nodeIds = blueprint
    ? await addSharing(root, blueprint, cmd, params.nodeIds, planPath)
    : params.nodeIds;
  let output = "";
  const collect = (text: string) => {
    output = (output + text).slice(-MAX_BUFFERED_OUTPUT);
    try {
      params.onChunk?.(text);
    } catch {
      // Whoever watches the output must not disturb the check.
    }
  };
  const run = () => {
    output = "";
    const onOutput = { onStdout: collect, onStderr: collect };
    return runShell(cmd, { cwd, env: checkEnv(root), timeoutMs, signal, ...onOutput });
  };
  const readJudged = blueprint ? await watchCode(root, blueprint, nodeIds) : undefined;
  let result = await run();
  const isRepeated = Boolean(params.confirmFailure) && result.exitCode !== 0 && !result.stopped;
  if (isRepeated) result = await run();
  if (result.stopped === "aborted") return { runs: [], result };
  noteCommand(root, cmd, result.durationMs);
  if (result.stopped) return { runs: [], result };
  const runs = await appendEvidenceRuns({
    root,
    planPath,
    nodeIds,
    trialIds: params.trialIds,
    cmd,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    output,
    gitHead,
    unstable: isRepeated && result.exitCode === 0,
    ...(await readJudged?.()),
  });
  return { runs, result };
}
