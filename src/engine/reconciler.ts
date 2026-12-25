import { hasFailed, isSameCommand, pickResult } from "./attribution.js";
import type { CodeGap, ExampleView } from "./exampleViews.js";
import type { ChangedFileInfo, GitSnapshot } from "./gitInspector.js";
import { matcherOf, matchGlob } from "./glob.js";
import { type HonestyFinding, isTestFile } from "./honestyScanner.js";
import {
  type CheckLine,
  checkLineOf,
  failsOwnCheck,
  hasShownResult,
  listMadeFor,
} from "./milestoneChecks.js";
import type { LostVerdict, OpenAnswer } from "./ownerVerdicts.js";
import type { RuleViolation } from "./ruleScan.js";
import {
  type BehaviorProof,
  type Blueprint,
  type BlueprintEdge,
  type BlueprintNode,
  type CodeMoment,
  type EvidenceFile,
  type EvidenceRun,
  hashStatement,
  type NodeOrigin,
  type NodeSignoff,
  type OptionImpact,
  type ReviewDecision,
  type ReviewFile,
  type ReviewOverallStatus,
  type RiskLevel,
  reconcileReviewDecisions,
  type TryItSpec,
} from "./schema.js";

export type HumanNodeState =
  | "needs_decision"
  | "needs_rework"
  | "blocked_upstream"
  | "in_progress"
  /** Only the owner can tell whether it is right. */
  | "ready_for_review"
  /** Done, and its checks show it, or did before it was committed: nobody has to look. */
  | "checked"
  | "human_accepted"
  /** It was in use before the plan began. */
  | "existing"
  /** Some of it was there when the map was drawn, but nobody can use it yet: see `missing`. */
  | "unfinished"
  | "waiting";

/** Done, whoever says so: the owner, its checks, or the project that had it before the plan. */
export const isFinished = ({ humanState }: { humanState?: string }): boolean =>
  humanState === "human_accepted" || humanState === "checked" || humanState === "existing";

/**
 * What new work builds on and does not repeat. A check that passes counts as well, although the
 * owner may still have to look, but not for what is known to lack something.
 */
export const isBuilt = (node: {
  humanState?: string;
  status?: string;
  missing?: string;
}): boolean => isFinished(node) || (node.status === "verified" && node.missing === undefined);

export interface ReworkDetail {
  kind: "signoff" | "override" | "reject" | "upstream";
  sourceNodeId: string;
  sourceNodeTitle: string;
  note?: string;
  assumptionId?: string;
  selectedOption?: string;
}

const VERIFY_FILTER_FLAG_RE = /(?:-k\s+["']?not\b|--skip\b|--exclude(?:-test)?\b)/i;

export type NodeStatus =
  | "not_started"
  | "in_progress"
  | "implemented_unverified"
  | "verified"
  | "drift_or_failed";

export type AssumptionReviewState = "pending" | "approved" | "overridden" | "rejected";

export interface AssumptionState {
  id: string;
  statement: string;
  risk: RiskLevel;
  options?: string[];
  recommended?: string;
  optionDetails?: OptionImpact[];
  statementHash: string;
  decision?: ReviewDecision;
  state: AssumptionReviewState;
}

export interface SharedFileUpdate {
  nodeId: string;
  title: string;
  files: string[];
}

export interface NodeExecutionInfo {
  requestId: string;
  runnerId: string;
  runnerLabel: string;
  model?: string;
  status: "queued" | "dispatched" | "running" | "done" | "failed";
  updatedAt: string;
  outputTail?: string;
  orcaTerminalHandle?: string;
  terminalState?: "alive" | "closed";
  terminalCloseReason?: string;
}

export interface NodeTimelineEvent {
  kind:
    | "origin"
    | "dispatch"
    | "decision"
    | "code"
    | "verify_pass"
    | "verify_fail"
    | "rework"
    | "accepted";
  at?: string;
  summary: string;
  detail?: string;
  /** decision: the owner took none of the answers, and `summary` is the question. */
  isRejected?: true;
}

export interface ReconciledNode {
  id: string;
  title: string;
  summary: string;
  iterationId?: string;
  origin?: NodeOrigin;
  timeline?: NodeTimelineEvent[];
  activeExecution?: NodeExecutionInfo;
  sharedFileUpdates?: SharedFileUpdate[];
  concreteExample?: BlueprintNode["concreteExample"];
  behaviorDeltas?: string[];
  behaviorProofs?: BehaviorProof[];
  /** Added lines in this milestone's files that a project rule forbids. */
  ruleViolations?: RuleViolation[];
  tryIt?: TryItSpec;
  /** See `BlueprintNode`. */
  look?: string[];
  /** The same, as long as it holds. When somebody takes the part up, its checks tell how far it is. */
  missing?: string;
  /** It had code when the map was drawn, and only a new map can say that nothing is missing any more. */
  isHalfDone?: true;
  expectedFiles: string[];
  verifyCmd?: string;
  verifyCmdWarning?: string;
  /** What its own check found out. Finished work also counts as failed when `checks` does. */
  status: NodeStatus;
  humanState: HumanNodeState;
  /** What `humanState` is without a verdict, an open question or trouble upstream. */
  workState: "waiting" | "in_progress" | "ready_for_review" | "checked" | "existing" | "unfinished";
  checks: CheckLine;
  humanSignoff?: NodeSignoff;
  /** Only the repository says so, so that it waits for the owner to say the same here. */
  broughtVerdict?: Pick<NodeSignoff, "action" | "note">;
  /**
   * Its own files differ from what the owner accepted, or from what was there when the plan began.
   * It counts as finished all the same.
   */
  changedSinceAccepted?: true;
  /** Accepted, and something upstream is sent back. */
  upstreamSentBack?: true;
  /**
   * What an agent still has to do: planned files nobody has changed, what fails, a check that has
   * no result for this code, or work that nothing checks and nobody can look at.
   */
  openBecause?:
    | { files: string[] }
    | { failing: string[] }
    | { unchecked: true }
    | { noCheck: true };
  /** Changed since the owner asked for it, without any check or example that could show it. */
  isUnproven?: true;
  /** Work has begun, but the check has no result for the code as it is now. It will run by itself. */
  needsAutoReverify?: boolean;
  /** The same, but its command does not run by itself: somebody has to name the milestone. */
  waitsToBeRun?: true;
  /** What this worktree lacks, so that its own check cannot run here although it did elsewhere. */
  lacks?: string[];
  /** Its check never passed here, and something was set or installed since: it runs once more. */
  isSetUpAnew?: boolean;
  ownLatestMtimeMs?: number;
  previousReworkNote?: string;
  reworkReasons: string[];
  reworkDetails?: ReworkDetail[];
  downstreamNodeIds: string[];
  /** Changed files it lists; none as long as those only tell that somebody builds another one. */
  matchedFiles: ChangedFileInfo[];
  findings: HonestyFinding[];
  latestEvidence: EvidenceRun | null;
  evidenceStale: boolean;
  unmatchedExpectedGlobs: string[];
  assumptionStates: AssumptionState[];
}

export interface WorkbenchSummary {
  totalNodes: number;
  verifiedCount: number;
  failedOrDriftCount: number;
  inProgressCount: number;
  unverifiedCount: number;
  notStartedCount: number;
  pendingAssumptionsCount: number;
  warningsCount: number;
  scopeDriftCount: number;
  needsReworkCount?: number;
  blockedUpstreamCount?: number;
  inProgressHumanCount?: number;
  readyForReviewCount?: number;
  checkedCount?: number;
  humanAcceptedCount?: number;
  existingCount?: number;
}

export interface WorkbenchSnapshot {
  /** Every rule violation, including those in files no milestone claims. */
  ruleViolations?: RuleViolation[];
  blueprint: Blueprint;
  review: ReviewFile | null;
  overallStatus: ReviewOverallStatus;
  staleReviewCount: number;
  nodes: ReconciledNode[];
  /** Absent when there are none. */
  examples?: ExampleView[];
  /** Set when there are examples and git cannot read some or all of the code. */
  codeGap?: CodeGap;
  edges: BlueprintEdge[];
  scopeDriftFiles: ChangedFileInfo[];
  projectEvidence: EvidenceRun[];
  /** Changes the owner asked for in milestones that are no longer in the plan. */
  lostVerdicts?: LostVerdict[];
  git: GitSnapshot;
  mode: { demo: boolean; readonly: boolean };
  summary: WorkbenchSummary;
}

function isPlanlensInternalPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  return normalized === ".planlens" || normalized.startsWith(".planlens/");
}

/** Content of a project file as recorded in `files` of a result or acceptance; empty when gone. */
export type FileHasher = (path: string) => string;

/**
 * Whether the code changed after a result or an acceptance, given at `givenAt` over the
 * content `recorded`. `gone` lists files it covers that no longer show up as changed.
 * Records from older versions hold no file content, so they are judged by file times.
 */
function isStale(
  givenAt: string,
  recorded: Record<string, string> | undefined,
  files: ChangedFileInfo[],
  gone: string[],
  hashFile?: FileHasher,
): boolean {
  const givenMs = Date.parse(givenAt);
  const changedLater = (file: ChangedFileInfo) =>
    !Number.isFinite(givenMs) || givenMs < Math.floor(file.mtimeMs);
  if (!recorded || !hashFile) return files.some(changedLater);
  return (
    files.some((file) =>
      file.path in recorded
        ? hashFile(file.path) !== recorded[file.path]
        : file.status === "deleted" || changedLater(file),
    ) || gone.some((file) => hashFile(file) !== recorded[file])
  );
}

/** The code as it is now. `ownId` and `codeId` are the same as in `EvidenceRun`. */
interface CodeNow {
  hashFile?: FileHasher;
  ownId?: () => string;
  codeId?: string;
}

function isEvidenceStale(
  run: EvidenceRun | null,
  files: ChangedFileInfo[],
  gone: string[],
  git: GitSnapshot,
  now: CodeNow,
): boolean {
  // Without git nobody can tell what changed, so the last result stands.
  if (run === null || !git.isGitRepo) return false;
  // Any file can be the reason why it failed, so any change can have mended it.
  if (hasFailed(run) && run.codeId !== undefined && now.codeId !== undefined) {
    return run.codeId !== now.codeId;
  }
  if (run.ownId !== undefined && now.ownId) return run.ownId !== now.ownId();
  // Older versions stored nothing that could be compared once the work is part of the base.
  if (files.length === 0 && Object.keys(run.files ?? {}).length === 0) {
    return (run.gitHead ?? "") !== git.headSha;
  }
  return isStale(run.finishedAt, run.files, files, gone, now.hashFile);
}

/**
 * Recorded files that are not among the changed files any more: committed (same
 * content), or reverted or removed (different content).
 */
function listGoneFiles(
  patterns: string[],
  recorded: Record<string, string> | undefined,
  git: GitSnapshot,
): string[] {
  if (!recorded) return [];
  const changed = new Set(git.files.map((file) => file.path));
  return Object.keys(recorded).filter(
    (file) => !changed.has(file) && patterns.some((pattern) => matchGlob(pattern, file)),
  );
}

function computeNodeStatus(params: {
  matchedFiles: ChangedFileInfo[];
  latestEvidence: EvidenceRun | null;
  evidenceStale: boolean;
  unmatchedExpectedGlobs: string[];
}): NodeStatus {
  const { matchedFiles, latestEvidence, evidenceStale, unmatchedExpectedGlobs } = params;

  // 1. drift_or_failed: the code as it is now failed; a failure of older code says nothing about it
  if (latestEvidence !== null && latestEvidence.exitCode !== 0 && !evidenceStale) {
    return "drift_or_failed";
  }

  // 2. not_started: no matched changed/added files and no associated evidence
  if (matchedFiles.length === 0 && latestEvidence === null) {
    return "not_started";
  }

  // 3. verified: latest passing evidence, fresh relative to matched files
  if (latestEvidence !== null && !evidenceStale) {
    return "verified";
  }

  // 4. in_progress: matched files exist, no evidence yet, some expected globs unmatched
  if (matchedFiles.length > 0 && latestEvidence === null && unmatchedExpectedGlobs.length > 0) {
    return "in_progress";
  }

  // 5. implemented_unverified: all other changed/unverified cases
  return "implemented_unverified";
}

/** Done and not sent back since, but a check fails for the code as it is now. */
export function isFinishedButFailing(node: {
  humanState?: string;
  status?: string;
  /** A server that is older than this one does not send it. */
  checks?: Pick<CheckLine, "level">;
}): boolean {
  const { humanState, status, checks } = node;
  const isFailing = checks ? checks.level === "failed" : status === "drift_or_failed";
  return isFinished({ humanState }) && isFailing;
}

interface Pass {
  at: number;
  /** When the example that passed was written down. */
  writtenAt?: number;
}

/**
 * When its own check and the examples made for it passed, as far as that holds for the code as it
 * is now. None as long as one of them fails, whether or not the owner confirmed it, or its own
 * check failed last.
 */
function listPasses(node: ReconciledNode, examples: ExampleView[]): Pass[] {
  const made = listMadeFor(node, examples);
  const { latestEvidence: run, evidenceStale } = node;
  if (hasFailed(run) || made.some(({ state }) => state === "failed")) return [];
  return [
    ...(run?.exitCode === 0 && !evidenceStale ? [{ at: Date.parse(run.finishedAt) }] : []),
    ...made.flatMap(({ state, result, writtenAt }) =>
      state === "passed" && result
        ? [{ at: Date.parse(result.at), writtenAt: Date.parse(writtenAt ?? "") }]
        : [],
    ),
  ];
}

/** Why begun work is not done yet, as far as that can be told without the owner. */
function findMissing(
  node: ReconciledNode,
  examples: ExampleView[],
  /** Its files were there before anything was counted as changed. */
  hadCode: boolean,
): ReconciledNode["openBecause"] | undefined {
  const { latestEvidence: run, unmatchedExpectedGlobs, verifyCmd, look = [] } = node;
  const made = listMadeFor(node, examples);
  const failing = made
    .filter(({ state, lastFailed }) => state === "failed" || lastFailed)
    .map(({ label }) => label);
  // Also on older code: until it passes, nobody knows that it was mended.
  if (run && hasFailed(run)) failing.push(run.cmd);
  if (failing.length > 0) return { failing };
  const isBegun =
    hadCode || run !== null || hasShownResult(node.checks) || node.broughtVerdict !== undefined;
  if (!isBegun && unmatchedExpectedGlobs.length > 0) return { files: unmatchedExpectedGlobs };
  if (verifyCmd?.trim() || made.length > 0 || run) {
    return isShown(node, examples) ? undefined : { unchecked: true };
  }
  return look.length > 0 ? undefined : { noCheck: true };
}

/** It says nothing against the work, only that nothing shows it yet. */
const isUnknown = (missing: NonNullable<ReconciledNode["openBecause"]>): boolean =>
  "unchecked" in missing || "noCheck" in missing;

/** Its checks passed on the code as it is now, and none of them says otherwise. */
const isShown = (node: ReconciledNode, examples: ExampleView[]): boolean =>
  (node.checks.level === "examples" || node.checks.level === "self") &&
  listPasses(node, examples).length > 0;

function decisionState(decision?: ReviewDecision): AssumptionReviewState {
  if (!decision) return "pending";
  switch (decision.action) {
    case "approve":
      return "approved";
    case "override":
      return "overridden";
    case "reject":
      return "rejected";
  }
}

export function reconcileState(params: {
  blueprint: Blueprint;
  review: ReviewFile | null;
  evidence: EvidenceFile;
  git: GitSnapshot;
  findings: HonestyFinding[];
  requests?: Array<{
    id: string;
    targetNodeId?: string;
    runnerId: string;
    runnerLabel: string;
    model?: string;
    status: "queued" | "dispatched" | "running" | "done" | "failed";
    createdAt: string;
    updatedAt: string;
    outputTail?: string;
    orcaTerminalHandle?: string;
    terminalState?: "alive" | "closed";
    terminalCloseReason?: string;
  }>;
  mode?: { demo: boolean; readonly: boolean };
  examples?: ExampleView[];
  /** Without it, every check may run while nobody watches. */
  mayRunByItself?: (cmd: string) => boolean;
  /** Without it, results are judged by file times. */
  hashFile?: FileHasher;
  /** Identifies the content of all files these patterns cover, listed as changed or not. */
  hashCovered?: (patterns: string[]) => string;
  /** `CodeState.id` of the code as it is now. */
  codeId?: string;
  /** The files that are not what they were then. Without it, their times have to tell. */
  changedSince?: (then: CodeMoment) => string[] | undefined;
  /** How results hold a command, with secrets masked. */
  asStored?: (cmd: string) => string;
  openAnswers?: OpenAnswer[];
  lostVerdicts?: LostVerdict[];
  /** Verdicts that came with the repository, see `Brought`. */
  brought?: NodeSignoff[];
  /** Whether the commit the map was drawn from holds any of its files. Without it, the plan is believed. */
  wasThere?: (node: BlueprintNode) => boolean;
  /** Whether that commit holds code of its own for a part the map calls open. */
  hadCode?: (node: BlueprintNode) => boolean;
  /** The files that changed since the map was drawn, where the plan began earlier than that. */
  sinceMap?: ReadonlySet<string>;
  /** Whether its own check has passed on work that was committed. */
  isKept?: (node: BlueprintNode) => boolean;
  /** From `findElsewhere`. */
  elsewhere?: ReadonlyMap<string, string>;
  /** What is known about a check that failed here, maybe through no fault of the code. */
  missOf?: (node: BlueprintNode) => {
    /** See `ReconciledNode`. */
    lacks?: string[];
    isSetUpAnew?: boolean;
    /** Its work seems to be elsewhere, and its files are still the same as when it was tried. */
    isTried?: boolean;
  };
}): WorkbenchSnapshot {
  const { blueprint, review, evidence, git, findings, hashFile, hashCovered } = params;
  const { examples = [], mayRunByItself = () => true, asStored = (cmd) => cmd } = params;
  const { wasThere = () => true, sinceMap } = params;
  const mode = params.mode ?? { demo: false, readonly: false };
  const requests = params.requests ?? [];
  const openAnswers = params.openAnswers ?? [];
  const lostVerdicts = params.lostVerdicts ?? [];

  // Map newest request matching each node (by targetNodeId or request id)
  const latestRequestByNode = new Map<string, NodeExecutionInfo>();
  const sortedRequests = [...requests].sort((a, b) => {
    const tA = Date.parse(a.updatedAt || a.createdAt);
    const tB = Date.parse(b.updatedAt || b.createdAt);
    if (Number.isFinite(tA) && Number.isFinite(tB) && tA !== tB) return tB - tA;
    return 0;
  });
  for (const req of sortedRequests) {
    const keys = new Set<string>([req.id]);
    if (req.targetNodeId) keys.add(req.targetNodeId);
    for (const nodeKey of keys) {
      if (!latestRequestByNode.has(nodeKey)) {
        latestRequestByNode.set(nodeKey, {
          requestId: req.id,
          runnerId: req.runnerId,
          runnerLabel: req.runnerLabel,
          ...(req.model ? { model: req.model } : {}),
          status: req.status,
          updatedAt: req.updatedAt || req.createdAt,
          ...(req.outputTail ? { outputTail: req.outputTail } : {}),
          ...(req.orcaTerminalHandle ? { orcaTerminalHandle: req.orcaTerminalHandle } : {}),
          ...(req.terminalState ? { terminalState: req.terminalState } : {}),
          ...(req.terminalCloseReason ? { terminalCloseReason: req.terminalCloseReason } : {}),
        });
      }
    }
  }

  const reviewResult = reconcileReviewDecisions(blueprint, review);
  const decisionByAssumptionId = new Map<string, ReviewDecision>(
    reviewResult.decisions.map((decision) => [decision.assumptionId, decision]),
  );

  const nonTestFindings = findings.filter(
    (finding) => !isTestFile(finding.path) || finding.marker === "skipped-test",
  );

  const nodeRunsMap = new Map<string, EvidenceRun[]>();
  const projectEvidence: EvidenceRun[] = [];

  for (const run of evidence.runs) {
    if (run.nodeId === undefined || run.nodeId === null) {
      projectEvidence.push(run);
      continue;
    }
    const list = nodeRunsMap.get(run.nodeId);
    if (list) {
      list.push(run);
    } else {
      nodeRunsMap.set(run.nodeId, [run]);
    }
  }

  const signoffByNodeId = new Map<string, NodeSignoff>();
  for (const s of review?.nodeSignoffs ?? []) {
    signoffByNodeId.set(s.nodeId, s);
  }
  const broughtByNodeId = new Map((params.brought ?? []).map((item) => [item.nodeId, item]));
  const deliveredIterationsById = new Map((blueprint.iterations ?? []).map((it) => [it.id, it]));
  const batchOf = ({ iterationId }: Pick<BlueprintNode, "iterationId">) =>
    iterationId ? deliveredIterationsById.get(iterationId) : undefined;
  /** What was there before the plan began, or came with the repository as accepted. */
  const existing = new Set(
    blueprint.nodes
      .filter((node) => {
        const cameAccepted =
          broughtByNodeId.get(node.id)?.action === "accepted" &&
          !signoffByNodeId.has(node.id) &&
          !batchOf(node);
        return cameAccepted || (node.existing && wasThere(node));
      })
      .map(({ id }) => id),
  );
  const isExisting = ({ id }: Pick<BlueprintNode, "id">) => existing.has(id);
  /** Open parts of a map that somebody had begun when it was drawn. */
  const hadCode = new Set(
    blueprint.nodes.filter((node) => params.hadCode?.(node)).map(({ id }) => id),
  );
  /** What was missing on that day. */
  const missingIn = new Map(blueprint.nodes.map(({ id, missing }) => [id, missing]));
  const isHalfDone = ({ id }: Pick<BlueprintNode, "id">) =>
    hadCode.has(id) && missingIn.get(id) !== undefined;

  const covers = ({ expectedFiles }: Pick<BlueprintNode, "expectedFiles">, file: string) =>
    expectedFiles.some((pattern) => matchGlob(pattern, file));
  const changedFilesOf = new Map(
    blueprint.nodes.map((node) => {
      const isNews = (file: string) => !node.existing || !sinceMap || sinceMap.has(file);
      return [node.id, git.files.filter(({ path }) => covers(node, path) && isNews(path))];
    }),
  );
  /** How many milestones that are or were built with the plan list a changed file. */
  const claims = new Map<string, number>();
  for (const node of blueprint.nodes) {
    if (isExisting(node)) continue;
    for (const { path } of changedFilesOf.get(node.id)!) {
      claims.set(path, (claims.get(path) ?? 0) + 1);
    }
  }
  const isInUse = matcherOf(
    blueprint.nodes.filter(isExisting).flatMap(({ expectedFiles }) => expectedFiles),
  );
  /** Those that somebody works on or has built, whatever the owner said about them. */
  const inWork = new Set<string>();

  // Build adjacency map for transitive downstream rework propagation
  const outgoing = new Map<string, string[]>();
  const validNodeIds = new Set(blueprint.nodes.map((n) => n.id));
  for (const node of blueprint.nodes) {
    outgoing.set(node.id, []);
  }
  for (const edge of blueprint.edges) {
    if (validNodeIds.has(edge.from) && validNodeIds.has(edge.to) && edge.from !== edge.to) {
      outgoing.get(edge.from)!.push(edge.to);
    }
  }
  const collectDownstream = (startId: string): string[] => {
    const visited = new Set<string>();
    const queue = [...(outgoing.get(startId) ?? [])];
    while (queue.length > 0) {
      const next = queue.shift()!;
      if (visited.has(next) || next === startId) continue;
      visited.add(next);
      for (const child of outgoing.get(next) ?? []) {
        if (!visited.has(child)) queue.push(child);
      }
    }
    return Array.from(visited);
  };

  const nodes: ReconciledNode[] = blueprint.nodes.map((node) => {
    const changedFiles = changedFilesOf.get(node.id)!;
    const unmatchedExpectedGlobs = node.expectedFiles.filter(
      (pattern) => !changedFiles.some((file) => matchGlob(pattern, file.path)),
    );
    const latestEvidence = pickResult(
      nodeRunsMap.get(node.id) ?? [],
      node.verifyCmd && asStored(node.verifyCmd),
    );
    const humanSignoff = signoffByNodeId.get(node.id);

    // Building one milestone often changes files that others list as well. Those have only begun
    // once a file of their own has changed, or all they list.
    // Nobody asked for what a map calls open: there, a change to a part in use is only that.
    const ownChanges =
      node.existing === false ? changedFiles.filter(({ path }) => !isInUse(path)) : changedFiles;
    const isAllTouched = ownChanges.length > 0 && unmatchedExpectedGlobs.length === 0;
    const hasOwnChange = ownChanges.some(({ path }) => claims.get(path) === 1);
    // A check that passes says nothing about what is missing. Once nothing is, it decides.
    const hasSign = node.missing === undefined && (latestEvidence || hadCode.has(node.id));
    const isJudged = humanSignoff !== undefined || batchOf(node) !== undefined;
    const brought = isJudged ? undefined : broughtByNodeId.get(node.id);
    if (hasSign || isAllTouched || hasOwnChange || brought) inWork.add(node.id);
    const isCounted = isJudged || isExisting(node) || inWork.has(node.id);
    const matchedFiles = isCounted ? changedFiles : [];

    const ownPaths = new Set(matchedFiles.map(({ path }) => path));
    const nodeFindings = nonTestFindings.filter(({ path }) => ownPaths.has(path));
    const goneFiles = listGoneFiles(node.expectedFiles, latestEvidence?.files, git);
    const evidenceStale = isEvidenceStale(latestEvidence, matchedFiles, goneFiles, git, {
      hashFile,
      ownId: hashCovered && (() => hashCovered(node.expectedFiles)),
      codeId: params.codeId,
    });

    const status = computeNodeStatus({
      matchedFiles,
      latestEvidence,
      evidenceStale,
      unmatchedExpectedGlobs,
    });

    const assumptionStates: AssumptionState[] = (node.assumptions ?? []).map((assumption) => {
      const decision = decisionByAssumptionId.get(assumption.id);
      const state: AssumptionState = {
        id: assumption.id,
        statement: assumption.statement,
        risk: assumption.risk,
        statementHash: hashStatement(assumption.statement),
        state: decisionState(decision),
      };
      if (assumption.options !== undefined) {
        state.options = assumption.options;
      }
      if (assumption.recommended !== undefined) {
        state.recommended = assumption.recommended;
      }
      if (assumption.optionDetails !== undefined) {
        state.optionDetails = assumption.optionDetails;
      }
      if (decision !== undefined) {
        state.decision = decision;
      }
      return state;
    });

    const downstreamNodeIds = collectDownstream(node.id);

    const reconciled: ReconciledNode = {
      id: node.id,
      title: node.title,
      summary: node.summary,
      expectedFiles: node.expectedFiles,
      status,
      humanState: "waiting",
      workState: "waiting",
      checks: { level: "none", passed: 0, total: 0 },
      reworkReasons: [],
      downstreamNodeIds,
      matchedFiles,
      findings: nodeFindings,
      latestEvidence,
      evidenceStale,
      unmatchedExpectedGlobs,
      assumptionStates,
    };
    if (node.iterationId !== undefined) {
      reconciled.iterationId = node.iterationId;
    }
    if (node.origin !== undefined) {
      reconciled.origin = node.origin;
    }
    if (node.concreteExample !== undefined) {
      reconciled.concreteExample = node.concreteExample;
    }
    if (node.behaviorDeltas !== undefined) {
      reconciled.behaviorDeltas = node.behaviorDeltas;
    }
    if (node.behaviorProofs !== undefined) {
      reconciled.behaviorProofs = node.behaviorProofs;
    }
    if (node.tryIt !== undefined) {
      reconciled.tryIt = node.tryIt;
    }
    if (node.look !== undefined) {
      reconciled.look = node.look;
    }
    if (node.verifyCmd !== undefined) {
      reconciled.verifyCmd = node.verifyCmd;
      if (VERIFY_FILTER_FLAG_RE.test(node.verifyCmd)) {
        reconciled.verifyCmdWarning = "verifyCmd excludes tests via filter flag";
      }
    }
    if (humanSignoff !== undefined) {
      reconciled.humanSignoff = humanSignoff;
    }
    if (brought) {
      const { action, note } = brought;
      reconciled.broughtVerdict = { action, ...(note ? { note } : {}) };
    }
    const { lacks, isSetUpAnew } = params.missOf?.(node) ?? {};
    if (lacks) reconciled.lacks = lacks;
    if (isSetUpAnew) reconciled.isSetUpAnew = isSetUpAnew;
    return reconciled;
  });

  // Compute direct rework triggers and propagate downstream via BFS
  const reworkReasonsByNode = new Map<string, string[]>();
  const reworkDetailsByNode = new Map<string, ReworkDetail[]>();
  const addReworkEntry = (nodeId: string, reason: string, detail: ReworkDetail) => {
    const list = reworkReasonsByNode.get(nodeId);
    if (list) {
      if (!list.includes(reason)) list.push(reason);
    } else {
      reworkReasonsByNode.set(nodeId, [reason]);
    }
    const dList = reworkDetailsByNode.get(nodeId);
    const dup = dList?.some(
      (d) =>
        d.kind === detail.kind &&
        d.sourceNodeId === detail.sourceNodeId &&
        d.assumptionId === detail.assumptionId &&
        d.note === detail.note,
    );
    if (!dup) {
      if (dList) dList.push(detail);
      else reworkDetailsByNode.set(nodeId, [detail]);
    }
  };

  // The owner has to look again: checks cannot tell whether a request was met.
  const awaitingRecheck = new Set<string>();
  /** Those where nothing can show that it was done. */
  const unproven = new Set<string>();
  /**
   * Whether anybody has begun with it: everybody who asks goes by the `status` that follows from
   * this. What the owner judged may be part of the base by now, and then no longer shows up as
   * changed. Where the history does not hold an acceptance, what was stored with it tells that there
   * was something, or its confirmed examples.
   */
  const hasStarted = (node: ReconciledNode): boolean =>
    isExisting(node) ||
    hadCode.has(node.id) ||
    batchOf(node) !== undefined ||
    node.broughtVerdict !== undefined ||
    node.matchedFiles.length > 0 ||
    node.latestEvidence !== null ||
    node.humanSignoff?.action === "rework" ||
    (node.humanSignoff?.action === "accepted" &&
      (node.humanSignoff.isRecorded === true ||
        Object.keys(node.humanSignoff.files ?? {}).length > 0 ||
        checkLineOf(node, examples).total > 0));
  const wasFinished = (node: ReconciledNode): boolean =>
    isExisting(node) || batchOf(node) !== undefined || node.humanSignoff?.action === "accepted";
  /** Answers that ask for a change, as long as no later acceptance or delivery settled them. */
  const listChanges = (node: ReconciledNode) => {
    const { id, humanSignoff, assumptionStates } = node;
    const deliveredMs = Date.parse(batchOf(node)?.deliveredAt ?? "");
    const acceptedMs =
      humanSignoff?.action === "accepted" ? Date.parse(humanSignoff.updatedAt) : NaN;
    return [
      ...assumptionStates.flatMap(({ decision }) =>
        decision ? [{ ...decision, isGone: false }] : [],
      ),
      ...openAnswers
        .filter(({ nodeId }) => nodeId === id)
        .map((answer) => ({ ...answer, decidedAt: answer.at })),
    ].filter(({ action, decidedAt }) => {
      const isReject = action === "reject";
      // Files from older versions hold no time: a rejection then stands until it is answered anew.
      const givenMs = decidedAt ? Date.parse(decidedAt) : isReject ? Infinity : 0;
      const isSettled = acceptedMs > givenMs || (!isReject && deliveredMs > givenMs);
      return action !== "approve" && !isSettled;
    });
  };
  const isOpen = (node: ReconciledNode): boolean =>
    !wasFinished(node) || node.humanSignoff?.action === "rework" || listChanges(node).length > 0;

  for (const node of nodes) {
    const isStarted = hasStarted(node);
    const passes = listPasses(node, examples);
    /** Something of its own that tells whether it works. */
    const hasCheck =
      Boolean(node.verifyCmd?.trim()) ||
      listMadeFor(node, examples).length > 0 ||
      hasFailed(node.latestEvidence);
    /**
     * Whether a change was made that the owner asked for when the code was like that. What passed
     * before passes again on the same code, which is no news. An example written since is.
     */
    const isDone = (
      askedAt: string,
      { files, code }: Pick<NodeSignoff, "files" | "code">,
    ): boolean => {
      const askedMs = Date.parse(askedAt);
      const since = passes.filter(({ at }) => at > askedMs);
      // Older versions did not store what was there.
      if (!files || !hashFile) return since.length > 0;
      const isChanged = Object.entries(files).some(([file, hash]) => hashFile(file) !== hash);
      const others = nodes.filter((other) => other !== node && isOpen(other));
      const isOthers = (file: string) => others.some((other) => covers(other, file));
      const changed = code && params.changedSince?.(code);
      const later = changed
        ? changed.filter((file) => covers(node, file) || !isOthers(file))
        : git.files
            .filter(({ mtimeMs }) => mtimeMs > askedMs)
            .map(({ path }) => path)
            .filter((file) => !(file in files || isPlanlensInternalPath(file) || isOthers(file)));
      const isWorkedOn = isChanged || later.length > 0;
      if (since.some(({ writtenAt = 0 }) => isWorkedOn || writtenAt > askedMs)) return true;
      const isOwnChanged = isChanged || later.some((file) => covers(node, file));
      if (hasCheck || !isStarted || !isOwnChanged) return false;
      unproven.add(node.id);
      return true;
    };
    const askToRecheck = (request: string | undefined) => {
      awaitingRecheck.add(node.id);
      if (request?.trim()) node.previousReworkNote ??= request.trim();
    };

    const directEntries: Array<{ reason: string; detail: ReworkDetail }> = [];
    if (node.humanSignoff?.action === "rework") {
      if (isDone(node.humanSignoff.updatedAt, node.humanSignoff)) {
        askToRecheck(node.humanSignoff.note);
      } else {
        const noteText = node.humanSignoff.note?.trim();
        directEntries.push({
          reason: noteText ? `Sign-off rework: ${noteText}` : "Marked for rework by human sign-off",
          detail: {
            kind: "signoff",
            sourceNodeId: node.id,
            sourceNodeTitle: node.title,
            ...(noteText ? { note: noteText } : {}),
          },
        });
      }
    }

    for (const answer of listChanges(node)) {
      const isReject = answer.action === "reject";
      if (!isStarted && (!isReject || answer.isGone)) continue;
      const noteText = answer.note?.trim();
      if (answer.isGone) {
        if (isReject || wasFinished(node)) askToRecheck(noteText || answer.selectedOption);
        continue;
      }
      // Older versions stored nothing with a rejection that could tell.
      const isUnknown = isReject && !answer.files;
      if (!isUnknown && isDone(answer.decidedAt ?? review?.reviewedAt ?? "", answer)) {
        // What the owner has not seen yet waits for a first look, not for another one.
        if (isReject || wasFinished(node)) askToRecheck(noteText || answer.selectedOption);
        else if (unproven.has(node.id)) awaitingRecheck.add(node.id);
        continue;
      }
      directEntries.push({
        reason: isReject
          ? `Assumption "${answer.assumptionId}" rejected`
          : `Assumption "${answer.assumptionId}" overridden${answer.selectedOption ? ` -> ${answer.selectedOption}` : ""}`,
        detail: {
          kind: isReject ? "reject" : "override",
          sourceNodeId: node.id,
          sourceNodeTitle: node.title,
          assumptionId: answer.assumptionId,
          ...(!isReject && answer.selectedOption ? { selectedOption: answer.selectedOption } : {}),
          ...(noteText ? { note: noteText } : {}),
        },
      });
    }

    if (directEntries.length > 0) {
      for (const entry of directEntries) {
        addReworkEntry(node.id, entry.reason, entry.detail);
      }
      const primaryNote = directEntries.find((e) => e.detail.note)?.detail.note;
      for (const downstreamId of node.downstreamNodeIds) {
        addReworkEntry(
          downstreamId,
          primaryNote
            ? `Upstream node "${node.title}" (${node.id}) requires rework: ${primaryNote}`
            : `Upstream node "${node.title}" (${node.id}) requires rework`,
          {
            kind: "upstream",
            sourceNodeId: node.id,
            sourceNodeTitle: node.title,
            ...(primaryNote ? { note: primaryNote } : {}),
          },
        );
      }
    }
  }

  const nodeOrderById = new Map<string, number>(nodes.map((n, idx) => [n.id, idx]));
  const matchedPathsByNode = new Map<string, Set<string>>(
    nodes.map((n) => [n.id, new Set(n.matchedFiles.map((f) => f.path))]),
  );

  for (const node of nodes) {
    const reasons = reworkReasonsByNode.get(node.id) ?? [];
    const details = reworkDetailsByNode.get(node.id) ?? [];

    const hasPendingAssumption = node.assumptionStates.some((a) => a.state === "pending");
    const allDeleted =
      node.matchedFiles.length > 0 && node.matchedFiles.every((f) => f.status === "deleted");
    const latestFileMtimeMs = node.matchedFiles.reduce((max, f) => Math.max(max, f.mtimeMs), 0);

    const acceptance = node.humanSignoff?.action === "accepted" ? node.humanSignoff : undefined;
    const signoffMs = acceptance ? Date.parse(acceptance.updatedAt) : Number.NaN;
    const changedSinceAccepted = (files: ChangedFileInfo[], gone: string[]) =>
      acceptance
        ? Number.isFinite(signoffMs) &&
          isStale(acceptance.updatedAt, acceptance.files, files, gone, hashFile)
        : isExisting(node) && files.length > 0;
    const ownOrder = nodeOrderById.get(node.id) ?? 0;

    // Partition matched files: if a newer/downstream node also claims a file,
    // edits to that shared file belong to the newer node and are no change of
    // what the owner accepted here.
    const ownFiles: ChangedFileInfo[] = [];
    const claimedBy = new Map<string, SharedFileUpdate>();
    const isNewer = (other: ReconciledNode) =>
      other.id !== node.id &&
      !isExisting(other) &&
      (isExisting(node) ||
        node.downstreamNodeIds.includes(other.id) ||
        (nodeOrderById.get(other.id) ?? 0) > ownOrder);
    for (const file of node.matchedFiles) {
      const claimants = nodes.filter(
        (other) => isNewer(other) && matchedPathsByNode.get(other.id)?.has(file.path),
      );
      if (claimants.length === 0) {
        ownFiles.push(file);
        continue;
      }
      if (changedSinceAccepted([file], [])) {
        for (const claimant of claimants) {
          let entry = claimedBy.get(claimant.id);
          if (!entry) {
            entry = {
              nodeId: claimant.id,
              title: claimant.title,
              files: [],
            };
            claimedBy.set(claimant.id, entry);
          }
          if (!entry.files.includes(file.path)) {
            entry.files.push(file.path);
          }
        }
      }
    }

    const ownLatestMtimeMs = ownFiles.reduce((max, f) => Math.max(max, f.mtimeMs), 0);
    if (ownLatestMtimeMs > 0) {
      node.ownLatestMtimeMs = ownLatestMtimeMs;
    }
    const ownGoneFiles = listGoneFiles(node.expectedFiles, acceptance?.files, git).filter(
      (file) =>
        !nodes.some(
          (other) =>
            isNewer(other) && other.expectedFiles.some((pattern) => matchGlob(pattern, file)),
        ),
    );
    const madeIn = params.elsewhere?.get(node.id);
    const isElsewhere = madeIn !== undefined;
    if (!isElsewhere && changedSinceAccepted(ownFiles, ownGoneFiles)) {
      node.changedSinceAccepted = true;
    }

    const isDelivered = batchOf(node) !== undefined;
    const isStarted = hasStarted(node);
    if (isStarted && node.status === "not_started") {
      node.status = isDelivered ? "verified" : "implemented_unverified";
    }
    // Of what was there, only some files changing does not mean that the others are missing.
    if (isExisting(node) && node.status === "in_progress") node.status = "implemented_unverified";

    const isAwaitingRecheck = awaitingRecheck.has(node.id);
    const isAccepted =
      !isAwaitingRecheck && (isDelivered || (acceptance !== undefined && isStarted));
    const countsAsExisting = !isAwaitingRecheck && isExisting(node);

    const ownCheck = node.verifyCmd ?? "";
    const hasCurrentResult =
      node.latestEvidence !== null &&
      !node.evidenceStale &&
      isSameCommand(node.latestEvidence.cmd, asStored(ownCheck));
    // Where its work seems to be elsewhere it is tried once: when it passes, the work was here.
    const isUnclear = isElsewhere
      ? !params.missOf?.(node).isTried && !failsOwnCheck(node)
      : !hasCurrentResult || node.isSetUpAnew;
    // Promise a new check only where one will come. Without git, nobody would know when.
    const isDue = git.isGitRepo && isStarted && isUnclear && !node.lacks;
    if (ownCheck.trim() && isDue) {
      if (mayRunByItself(ownCheck)) node.needsAutoReverify = true;
      else node.waitsToBeRun = true;
    }

    if ((isAccepted || countsAsExisting) && claimedBy.size > 0) {
      node.sharedFileUpdates = Array.from(claimedBy.values());
    }

    const matchedExec = latestRequestByNode.get(node.id);
    if (matchedExec) {
      node.activeExecution = matchedExec;
    }

    if (isElsewhere) {
      node.status = "implemented_unverified";
      node.checks = { level: "elsewhere", passed: 0, total: 0, ...(madeIn ? { madeIn } : {}) };
    } else {
      node.checks = checkLineOf(node, examples);
    }
    // What was delivered counts as verified, whether or not there is a result.
    const passesNow =
      listPasses(node, examples).length > 0 ||
      (node.status === "verified" && node.checks.level !== "failed");

    const missing = findMissing(node, examples, hadCode.has(node.id));
    const isStrangers = node.broughtVerdict !== undefined;
    const isRunning =
      matchedExec?.terminalState !== "closed" &&
      (matchedExec?.status === "running" || matchedExec?.status === "dispatched");
    node.workState = ((): ReconciledNode["workState"] => {
      if (isExisting(node)) return "existing";
      if (isHalfDone(node)) return isRunning ? "in_progress" : "unfinished";
      const isUntouched = missingIn.get(node.id) !== undefined && !inWork.has(node.id);
      if (isUntouched) return isRunning ? "in_progress" : "waiting";
      // Nobody has to click for that. When it breaks from now on, that is news.
      const isKept = !isElsewhere && !isStrangers && !node.look && params.isKept?.(node);
      if (isKept) return "checked";
      if (!inWork.has(node.id) || isElsewhere) return isRunning ? "in_progress" : "waiting";
      // Whether the request of a stranger is met, no check tells.
      const isEnough = !missing || (isStrangers && isUnknown(missing));
      if (allDeleted || !isEnough) return "in_progress";
      return isStrangers || node.look ? "ready_for_review" : "checked";
    })();
    // The owner asked for a change: that its checks pass does not tell whether it is what they meant.
    const hasNews = passesNow || unproven.has(node.id) || !missing || isUnknown(missing);
    const state = !isAwaitingRecheck
      ? node.workState
      : hasNews
        ? "ready_for_review"
        : "in_progress";

    const isLeftOpen = node.workState === "unfinished" || node.workState === "waiting";
    const lack = isLeftOpen ? missingIn.get(node.id) : undefined;
    if (lack && !isAccepted) node.missing = lack;
    if (isHalfDone(node)) node.isHalfDone = true;
    const hasOwnReason = details.some(({ kind }) => kind !== "upstream");
    const isSentBack = hasOwnReason || (reasons.length > 0 && !isAccepted && !countsAsExisting);
    if (isSentBack) {
      node.reworkReasons = reasons;
      node.reworkDetails = details;
      const isInHand = isStarted && node.missing === undefined;
      node.humanState = hasOwnReason || isInHand ? "needs_rework" : "blocked_upstream";
    } else if (hasPendingAssumption) {
      node.humanState = "needs_decision";
    } else {
      node.humanState = isAccepted ? "human_accepted" : state;
      if (reasons.length > 0) node.upstreamSentBack = true;
    }
    // Work that was sent back already has a reason to be open, except for what fails.
    const isOpenBecause =
      node.humanState === "in_progress" || (isSentBack && missing && "failing" in missing);
    if (missing && isOpenBecause) node.openBecause = missing;
    if (unproven.has(node.id) && node.humanState === "ready_for_review") node.isUnproven = true;

    if (isFinishedButFailing(node)) node.status = "drift_or_failed";

    // Build chronological node lifecycle timeline (origin first, then sorted events)
    const originEvent: NodeTimelineEvent | null = node.origin
      ? {
          kind: "origin",
          ...((node.origin.createdAt ?? blueprint.createdAt)
            ? { at: node.origin.createdAt ?? blueprint.createdAt }
            : {}),
          summary: node.origin.reason,
          ...(node.origin.sourceRef ? { detail: node.origin.sourceRef } : {}),
        }
      : null;

    const stagedEvents: Array<{ event: NodeTimelineEvent; order: number }> = [];
    let orderIdx = 0;
    const pushStaged = (event: NodeTimelineEvent) => {
      stagedEvents.push({ event, order: orderIdx });
      orderIdx += 1;
    };

    if (matchedExec) {
      pushStaged({
        kind: "dispatch",
        at: matchedExec.updatedAt,
        summary: `${matchedExec.runnerLabel} (${matchedExec.status})`,
        ...(matchedExec.outputTail ? { detail: matchedExec.outputTail.slice(0, 180) } : {}),
      });
    }

    for (const a of node.assumptionStates) {
      if (!a.decision) continue;
      const decidedAt = a.decision.decidedAt ?? review?.reviewedAt;
      const isRejected = a.decision.action === "reject";
      const answer = a.decision.selectedOption ?? a.recommended ?? a.statement;
      pushStaged({
        kind: "decision",
        ...(decidedAt ? { at: decidedAt } : {}),
        summary: isRejected ? a.statement : answer,
        ...(isRejected ? { isRejected } : {}),
        ...(a.decision.note ? { detail: a.decision.note } : {}),
      });
    }

    if (node.matchedFiles.length > 0) {
      const codeSummary =
        node.matchedFiles
          .slice(0, 2)
          .map((f) => f.path)
          .join(", ") + (node.matchedFiles.length > 2 ? ` (+${node.matchedFiles.length - 2})` : "");
      pushStaged({
        kind: "code",
        ...(latestFileMtimeMs > 0 ? { at: new Date(latestFileMtimeMs).toISOString() } : {}),
        summary: codeSummary,
      });
    }

    const matchedRuns = nodeRunsMap.get(node.id) ?? [];
    const candidateRuns =
      matchedRuns.length > 0 ? matchedRuns : node.latestEvidence ? [node.latestEvidence] : [];
    const recentRuns = [...candidateRuns]
      .sort((a, b) => Date.parse(a.finishedAt) - Date.parse(b.finishedAt))
      .slice(-2);
    for (const run of recentRuns) {
      pushStaged({
        kind: run.exitCode === 0 ? "verify_pass" : "verify_fail",
        at: run.finishedAt,
        summary: `exit ${run.exitCode} (${run.durationMs}ms)`,
      });
    }

    for (const answer of openAnswers) {
      if (answer.nodeId !== node.id || !answer.isGone) continue;
      pushStaged({
        kind: "rework",
        at: answer.at,
        summary: answer.note ?? answer.selectedOption ?? "",
      });
    }

    if (node.humanSignoff?.action === "rework") {
      pushStaged({
        kind: "rework",
        at: node.humanSignoff.updatedAt,
        summary: node.humanSignoff.note ?? "",
      });
    }

    if (node.humanSignoff?.action === "accepted") {
      pushStaged({
        kind: "accepted",
        at: node.humanSignoff.updatedAt,
        summary: node.humanSignoff.note ?? "",
      });
    }

    stagedEvents.sort((a, b) => {
      const ta = a.event.at ? Date.parse(a.event.at) : NaN;
      const tb = b.event.at ? Date.parse(b.event.at) : NaN;
      if (Number.isFinite(ta) && Number.isFinite(tb)) {
        if (ta !== tb) return ta - tb;
      }
      return a.order - b.order;
    });

    const timeline: NodeTimelineEvent[] = [];
    if (originEvent) timeline.push(originEvent);
    for (const item of stagedEvents) timeline.push(item.event);
    if (timeline.length > 0) {
      node.timeline = timeline;
    }
  }

  // Where nothing planned is left to build, no change can be outside of the plan. A project that is
  // older than its plan also changes without one, except while somebody builds a milestone.
  const isInWork = (node: ReconciledNode) =>
    !isFinished(node) &&
    node.missing === undefined &&
    (node.status !== "not_started" || node.workState !== "waiting");
  const hasOpenPlan = nodes.some(
    (node) => !isExisting(node) && !batchOf(node) && (existing.size === 0 || isInWork(node)),
  );
  const isListed = (file: string) => blueprint.nodes.some((node) => covers(node, file));
  const scopeDriftFiles = hasOpenPlan
    ? git.files.filter(({ path }) => !isPlanlensInternalPath(path) && !isListed(path))
    : [];

  let verifiedCount = 0;
  let failedOrDriftCount = 0;
  let inProgressCount = 0;
  let unverifiedCount = 0;
  let notStartedCount = 0;
  let pendingAssumptionsCount = 0;

  for (const node of nodes) {
    switch (node.status) {
      case "verified":
        verifiedCount += 1;
        break;
      case "drift_or_failed":
        failedOrDriftCount += 1;
        break;
      case "in_progress":
        inProgressCount += 1;
        break;
      case "implemented_unverified":
        unverifiedCount += 1;
        break;
      case "not_started":
        notStartedCount += 1;
        break;
    }
    for (const assumption of node.assumptionStates) {
      if (assumption.state === "pending") {
        pendingAssumptionsCount += 1;
      }
    }
  }

  const countIn = (state: HumanNodeState) =>
    nodes.filter(({ humanState }) => humanState === state).length;
  const needsReworkCount = countIn("needs_rework");
  const blockedUpstreamCount = countIn("blocked_upstream");
  const summary: WorkbenchSummary = {
    totalNodes: nodes.length,
    verifiedCount,
    failedOrDriftCount,
    inProgressCount,
    unverifiedCount,
    notStartedCount,
    pendingAssumptionsCount,
    warningsCount: nonTestFindings.length,
    scopeDriftCount: scopeDriftFiles.length,
    needsReworkCount,
    blockedUpstreamCount,
    inProgressHumanCount: countIn("in_progress"),
    readyForReviewCount: countIn("ready_for_review"),
    checkedCount: countIn("checked"),
    humanAcceptedCount: countIn("human_accepted"),
    existingCount: countIn("existing"),
  };

  let overallStatus: ReviewOverallStatus = reviewResult.overallStatus;
  if (needsReworkCount > 0 || failedOrDriftCount > 0 || lostVerdicts.length > 0) {
    overallStatus = "changes_requested";
  } else if (awaitingRecheck.size > 0 || nodes.some((n) => n.humanState === "needs_decision")) {
    overallStatus = "pending_review";
  } else if (
    review !== null &&
    overallStatus === "changes_requested" &&
    needsReworkCount === 0 &&
    blockedUpstreamCount === 0 &&
    nodes.every((n) => n.humanState !== "needs_decision")
  ) {
    // The AI still has to hear about changed answers for work it has not started.
    const hasUnheardOverride = nodes.some(
      (n) => n.status === "not_started" && n.assumptionStates.some((a) => a.state === "overridden"),
    );
    if (!hasUnheardOverride) overallStatus = "approved";
  }

  const snapshot: WorkbenchSnapshot = {
    blueprint,
    review,
    overallStatus,
    staleReviewCount: reviewResult.staleCount,
    nodes,
    ...(examples.length > 0 ? { examples } : {}),
    edges: blueprint.edges,
    scopeDriftFiles,
    projectEvidence,
    ...(lostVerdicts.length > 0 ? { lostVerdicts } : {}),
    git,
    mode,
    summary,
  };
  return snapshot;
}
