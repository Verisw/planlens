import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { guardKeyOf, hasFailed } from "./attribution.js";
import { CHECKS_FOLDER, checksFile, createChecksFolder, withCheckTurn } from "./checkTurn.js";
import { type CodeState, hashCovered, readCode } from "./codeHash.js";
import {
  countsHere,
  type ExampleRecord,
  isAboutCode,
  isDue,
  isSetUpAnew,
  loadResults,
  locateExamples,
  mayRunByItself,
  readSetup,
  resultKey,
} from "./exampleResults.js";
import { type ExampleItem, runExamples } from "./exampleRunner.js";
import { loadExamples } from "./exampleStore.js";
import type { Example } from "./examples.js";
import { appendLines } from "./fileStore.js";
import { getHeadSha } from "./gitInspector.js";
import { matchGlob } from "./glob.js";
import { followUpCheck } from "./hooks.js";
import { currentBranch, type ExampleEvent, recordsOfBranch } from "./journal.js";
import { UNATTENDED_LIMIT_MS } from "./knownCommands.js";
import { readMisses } from "./passNotes.js";
import type { ReconciledNode, WorkbenchSnapshot } from "./reconciler.js";
import type { BlueprintNode, EvidenceRun } from "./schema.js";
import { runVerification } from "./verifier.js";
import { loadBlueprintFromDisk, loadEvidenceFromDisk, loadWorkspaceSnapshot } from "./workspace.js";

export { CHECKS_FOLDER };

const QUEUE_FILE = "queue";
/** After that no example starts any more in this round, and the milestones get their turn. */
const EXAMPLES_LIMIT_MS = 5 * 60 * 1000;

/** Milestones whose own check has no result for the code as it is now and may run by itself. */
export function listDueChecks(snapshot: WorkbenchSnapshot): ReconciledNode[] {
  return snapshot.nodes.filter((node) => node.needsAutoReverify);
}

/** A command that several milestones share runs once for all of them. */
export function groupByCommand(
  nodes: Array<Pick<BlueprintNode, "id" | "verifyCmd">>,
): Array<{ cmd: string; nodeIds: string[] }> {
  const byCommand = new Map<string, string[]>();
  for (const { id, verifyCmd } of nodes) {
    const cmd = verifyCmd?.trim();
    if (cmd) byCommand.set(cmd, [...(byCommand.get(cmd) ?? []), id]);
  }
  return Array.from(byCommand, ([cmd, nodeIds]) => ({ cmd, nodeIds }));
}

/** What an example says now, and after that the new wording that waits for the owner. */
export function listWordings(example: Example): ExampleItem[] {
  const { current, proposal } = example;
  const isOther = proposal && proposal.contentId !== current.contentId;
  return [current, ...(isOther ? [proposal] : [])].map((version) => ({ example, version }));
}

/** An example can be named twice, or by its label and by its milestone. */
export const withoutRepeats = (items: ExampleItem[]): ExampleItem[] =>
  Array.from(new Map(items.map((item) => [resultKey(item.version), item])).values());

/** Nobody agreed to a new wording yet, so it is treated like an example of its own. */
function mayRun(
  root: string,
  { example, version }: ExampleItem,
  record: ExampleRecord | undefined,
): boolean {
  const { current } = example;
  if (version === current) return mayRunByItself(root, example, record);
  // Whether it only runs when asked is the owner's setting for all wordings.
  const asProposed = { ...version, manualOnly: current.manualOnly };
  return mayRunByItself(root, { ...example, current: asProposed, isConfirmed: false }, record);
}

/** Whether there is any example that may run by itself. Finding out does not ask git. */
export function mayRunExamples(root: string): boolean {
  const results = loadResults(root);
  return loadExamples(root)
    .examples.flatMap(listWordings)
    .some((item) => mayRun(root, item, results.get(resultKey(item.version))));
}

/**
 * The examples that may run by themselves and have no result for `code`, in the order to run them:
 * what the owner agreed to before the rest, and first of all where the files it is about changed.
 * Without `code` nothing can be compared, so all of them are behind.
 */
export async function listDueExamples(
  root: string,
  code: CodeState | undefined,
  /** Whoever asks for a run may have cleared away what was in the way of the last one. */
  { isAsked }: { isAsked: boolean },
): Promise<ExampleItem[]> {
  const { examples, events } = loadExamples(root);
  const branch = currentBranch(root);
  const results = loadResults(root);
  const recordOf = (version: ExampleEvent) => results.get(resultKey(version));
  const whereabouts = await locateExamples(root, examples, { code, results }, { mayNote: true });
  const made = recordsOfBranch(root, events, branch);
  const setupId = readSetup(results, code);
  const isBehind = (version: ExampleEvent, counts: boolean) => {
    const record = recordOf(version);
    if (!code || isSetUpAnew(record, setupId)) return true;
    if (isAsked) return record?.last?.codeId !== code.id;
    // That it did not pass on this code was nothing against it, as long as it did not count.
    const known = counts && record ? { ...record, tried: undefined } : record;
    return isDue(known, code);
  };
  const isOther = (ownId: string | undefined, { paths }: ExampleEvent) =>
    !code || ownId !== hashCovered(code, paths);
  const hasOwnChange = (version: ExampleEvent) => isOther(recordOf(version)?.last?.ownId, version);
  /** The code it is about may be on another branch, and then it fails every time. */
  const mayPass = (version: ExampleEvent) => {
    const { last, tried } = recordOf(version) ?? {};
    return isOther((tried ?? last)?.ownId, version) || (!tried && last?.outcome === "passed");
  };

  return examples
    .map((example) => {
      const { current, isConfirmed } = example;
      const record = recordOf(current);
      const counts = countsHere(example, whereabouts, made);
      const items = listWordings(example)
        .filter(
          (item) =>
            isBehind(item.version, counts) &&
            mayRun(root, item, recordOf(item.version)) &&
            (counts || mayPass(item.version)),
        )
        .map((item): ExampleItem => (counts ? item : { ...item, isTrial: true }));
      const rank = !counts ? 3 : !isConfirmed ? 2 : hasOwnChange(current) ? 0 : 1;
      const tries = [record?.last?.at, record?.blocked?.at].map((at) => Date.parse(at ?? "") || 0);
      return { items, rank, triedAt: Math.max(...tries) };
    })
    .sort((a, b) => a.rank - b.rank || a.triedAt - b.triedAt)
    .flatMap(({ items }) => items);
}

/** A milestone, or a file that changed. Without its name, nobody can tell which one it was. */
type QueueEntry = string | { file?: string };

function addToQueue(root: string, entries: QueueEntry[]): void {
  if (entries.length === 0) return;
  createChecksFolder(root);
  appendLines(
    checksFile(root, QUEUE_FILE),
    entries.map((entry) => JSON.stringify(entry)),
  );
}

export function queueChecks(root: string, nodeIds: string[]): void {
  addToQueue(root, nodeIds);
}

/**
 * Whether the check of any milestone has ever run here. Any change can mend it, and whether its
 * work is part of what is checked out can only be told by looking.
 */
function hasRunChecks(root: string, planPath?: string): boolean {
  if (Object.keys(readMisses(root)).length > 0) return true;
  try {
    const ran = new Set(loadEvidenceFromDisk(root).runs.map(({ nodeId }) => nodeId));
    const { nodes } = loadBlueprintFromDisk(root, planPath);
    return nodes.some(({ id, verifyCmd }) => verifyCmd?.trim() && ran.has(id));
  } catch {
    return false;
  }
}

/**
 * For a caller that cannot wait: finding out which milestones the files belong to takes seconds in
 * a large project, so that is left to whoever runs the checks. Without a file, as from an agent
 * that edits with shell commands, there are still the examples to look at, and what failed.
 */
export function queueChangedFiles(root: string, files: string[]): void {
  const entries = files.map((file) => ({ file }));
  const isAnyDue = entries.length === 0 && (mayRunExamples(root) || hasRunChecks(root));
  addToQueue(root, isAnyDue ? [{}] : entries);
}

/** The waiting list, and lists that were taken but not finished: interrupted, or killed. */
function listQueueFiles(root: string): string[] {
  try {
    return readdirSync(path.join(root, CHECKS_FOLDER))
      .filter((name) => name === QUEUE_FILE || name.startsWith(`${QUEUE_FILE}-`))
      .map((name) => checksFile(root, name));
  } catch {
    return [];
  }
}

export function hasQueuedChecks(root: string): boolean {
  return listQueueFiles(root).length > 0;
}

/** The files stay until their checks are done, so that nothing is lost when this process ends. */
function takeQueue(root: string): {
  lists: string[];
  nodeIds: Set<string>;
  changedFiles: Set<string>;
} {
  try {
    // Requests from now on start a new list.
    renameSync(checksFile(root, QUEUE_FILE), checksFile(root, `${QUEUE_FILE}-${randomUUID()}`));
  } catch {
    // Only unfinished lists are left.
  }
  const lists = listQueueFiles(root).filter((file) => path.basename(file) !== QUEUE_FILE);
  const nodeIds = new Set<string>();
  const changedFiles = new Set<string>();
  for (const line of lists.flatMap((file) => readFileSync(file, "utf8").split("\n"))) {
    try {
      const entry = JSON.parse(line) as QueueEntry;
      if (typeof entry === "string") nodeIds.add(entry);
      else if (entry.file) changedFiles.add(entry.file);
    } catch {
      // An empty line, or one that was cut off.
    }
  }
  return { lists, nodeIds, changedFiles };
}

interface QueuedCheckParams {
  root: string;
  planPath?: string;
  locale: "zh" | "en";
  signal?: AbortSignal;
  /** `name` is the command. An example has no milestones here, and its name is label and title. */
  onStart?: (nodeIds: string[], name: string) => void;
  /**
   * Without a run there is no result: it was interrupted, and is still queued, it was too slow, or
   * something else was in the way.
   */
  onEnd?: (
    nodeIds: string[],
    name: string,
    run: Pick<EvidenceRun, "exitCode" | "durationMs"> | undefined,
  ) => Promise<void> | void;
}

type RoundParams = QueuedCheckParams & { signal: AbortSignal };

/**
 * Runs what is queued, one command at a time, and before that the examples that have no result for
 * the code yet. Only one background run per project does so; any other returns at once, because the
 * one that is running picks up what was added meanwhile.
 */
export async function runQueuedChecks(params: QueuedCheckParams): Promise<void> {
  const { root, signal, locale } = params;
  while (!signal?.aborted && hasQueuedChecks(root)) {
    const isDone = await withCheckTurn(
      root,
      "background",
      async (stop) => {
        await runTaken({ ...params, signal: stop });
        return !stop.aborted;
      },
      { signal, locale },
    );
    if (!isDone) return;
  }
}

async function runTaken(params: RoundParams): Promise<void> {
  const queue = takeQueue(params.root);
  await runDueExamples(params);
  const { root, planPath } = params;
  if (queue.nodeIds.size + queue.changedFiles.size > 0 || hasRunChecks(root, planPath)) {
    await runMilestoneChecks(params, queue);
  }
  if (params.signal.aborted) return;
  for (const list of queue.lists) rmSync(list, { force: true });
}

async function runDueExamples({ root, signal, onStart, onEnd }: RoundParams): Promise<void> {
  const code = mayRunExamples(root) ? await readCode(root) : undefined;
  if (!code) return;
  const nameOf = ({ example, version }: ExampleItem) => `${example.label} ${version.title}`;
  await runExamples(root, await listDueExamples(root, code, { isAsked: false }), {
    isAsked: false,
    stop: signal,
    budgetMs: EXAMPLES_LIMIT_MS,
    onStart: (item) => onStart?.([], nameOf(item)),
    onEnd: async (result) => {
      const { run } = result;
      const exitCode = run?.outcome === "passed" ? 0 : 1;
      const isResult = run !== undefined && isAboutCode(run);
      const { durationMs = 0 } = run ?? {};
      await onEnd?.([], nameOf(result), isResult ? { exitCode, durationMs } : undefined);
    },
  });
}

async function runMilestoneChecks(
  params: RoundParams,
  queue: { nodeIds: Set<string>; changedFiles: Set<string> },
): Promise<void> {
  const { root, planPath, locale, signal } = params;
  if (signal.aborted) return;
  const snapshot = await loadWorkspaceSnapshot(root, { planPath });
  // Not `matchedFiles`: a file that was restored or committed is no longer listed as changed.
  const hasQueuedFile = (node: ReconciledNode) =>
    [...queue.changedFiles].some((file) =>
      node.expectedFiles.some((pattern) => matchGlob(pattern, file)),
    );
  const misses = readMisses(root);
  const isElsewhere = ({ checks }: ReconciledNode) => checks.level === "elsewhere";
  const wanted = listDueChecks(snapshot).filter(
    (node) =>
      queue.nodeIds.has(node.id) ||
      hasQueuedFile(node) ||
      isElsewhere(node) ||
      misses[guardKeyOf(node.id)] !== undefined ||
      // What failed can have been mended in any file.
      hasFailed(node.latestEvidence),
  );
  const trialIds = wanted.filter(isElsewhere).map(({ id }) => id);
  const blueprint = loadBlueprintFromDisk(root, planPath);
  const gitHead = (await getHeadSha(root).catch(() => "")) || undefined;
  for (const { cmd, nodeIds } of groupByCommand(wanted)) {
    if (signal.aborted) return;
    params.onStart?.(nodeIds, cmd);
    const { runs } = await runVerification({
      cwd: root,
      cmd,
      nodeIds,
      trialIds: trialIds.filter((id) => nodeIds.includes(id)),
      evidencePath: path.join(root, ".planlens", "evidence.json"),
      gitHead,
      blueprint,
      planPath,
      timeoutMs: UNATTENDED_LIMIT_MS,
      signal,
      confirmFailure: true,
    });
    const run = runs[0];
    for (const nodeId of run ? nodeIds : []) {
      const { exitCode, outputTail: output } = run!;
      await followUpCheck({ root, cmd, exitCode, output, nodeId, planPath, locale });
    }
    await params.onEnd?.(nodeIds, cmd, run);
  }
}
