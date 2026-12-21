import type { ChangedFileInfo, GitSnapshot } from "./gitInspector.js";
import { matchGlob } from "./glob.js";
import { type HonestyFinding, isTestFile } from "./honestyScanner.js";
import {
  type BehaviorProof,
  type Blueprint,
  type BlueprintEdge,
  type BlueprintNode,
  type BlueprintScenario,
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
  | "ready_for_review"
  | "human_accepted"
  | "waiting";

export interface ReworkDetail {
  kind: "signoff" | "override" | "reject" | "upstream";
  sourceNodeId: string;
  sourceNodeTitle: string;
  note?: string;
  assumptionId?: string;
  selectedOption?: string;
}

export interface ProofVerification {
  status: "verified_evidence" | "source_exists" | "unverified_claim";
  resolvedSource?: string;
  matchedEvidenceId?: string;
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
  proofVerifications?: ProofVerification[];
  tryIt?: TryItSpec;
  expectedFiles: string[];
  verifyCmd?: string;
  verifyCmdWarning?: string;
  status: NodeStatus;
  humanState: HumanNodeState;
  humanSignoff?: NodeSignoff;
  signoffStale?: boolean;
  autoReverifiedAt?: string;
  needsAutoReverify?: boolean;
  ownLatestMtimeMs?: number;
  previousReworkNote?: string;
  reworkReasons: string[];
  reworkDetails?: ReworkDetail[];
  downstreamNodeIds: string[];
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
  humanAcceptedCount?: number;
}

export interface WorkbenchSnapshot {
  blueprint: Blueprint;
  review: ReviewFile | null;
  overallStatus: ReviewOverallStatus;
  staleReviewCount: number;
  nodes: ReconciledNode[];
  edges: BlueprintEdge[];
  scenarios?: BlueprintScenario[];
  scopeDriftFiles: ChangedFileInfo[];
  projectEvidence: EvidenceRun[];
  git: GitSnapshot;
  mode: { demo: boolean; readonly: boolean };
  summary: WorkbenchSummary;
}

function isPlanlensInternalPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  return normalized === ".planlens" || normalized.startsWith(".planlens/");
}

function getLatestEvidence(runs: EvidenceRun[]): EvidenceRun | null {
  if (runs.length === 0) return null;
  let latest = runs[0];
  let latestTs = Date.parse(latest.finishedAt);

  for (let i = 1; i < runs.length; i += 1) {
    const candidate = runs[i];
    const candidateTs = Date.parse(candidate.finishedAt);
    const latestValid = Number.isFinite(latestTs);
    const candidateValid = Number.isFinite(candidateTs);

    if (candidateValid && (!latestValid || candidateTs >= latestTs)) {
      latest = candidate;
      latestTs = candidateTs;
    } else if (!candidateValid && !latestValid) {
      // Fall back to array order when timestamps cannot be parsed.
      latest = candidate;
    }
  }

  return latest;
}

function isEvidenceStale(
  latestEvidence: EvidenceRun | null,
  matchedFiles: ChangedFileInfo[],
): boolean {
  if (!latestEvidence || matchedFiles.length === 0) {
    return false;
  }
  const finishedMs = Date.parse(latestEvidence.finishedAt);
  if (!Number.isFinite(finishedMs)) {
    return true;
  }
  const maxMtimeMs = matchedFiles.reduce((max, file) => Math.max(max, file.mtimeMs), 0);
  return finishedMs < Math.floor(maxMtimeMs);
}

function computeNodeStatus(params: {
  matchedFiles: ChangedFileInfo[];
  latestEvidence: EvidenceRun | null;
  evidenceStale: boolean;
  unmatchedExpectedGlobs: string[];
  findingsCount: number;
}): NodeStatus {
  const { matchedFiles, latestEvidence, evidenceStale, unmatchedExpectedGlobs, findingsCount } =
    params;

  // 1. drift_or_failed: latest associated evidence exitCode !== 0
  if (latestEvidence !== null && latestEvidence.exitCode !== 0) {
    return "drift_or_failed";
  }

  // 2. not_started: no matched changed/added files and no associated evidence
  if (matchedFiles.length === 0 && latestEvidence === null) {
    return "not_started";
  }

  // 3. verified: latest passing evidence, fresh relative to matched files, 0 honesty warnings
  if (
    latestEvidence !== null &&
    latestEvidence.exitCode === 0 &&
    !evidenceStale &&
    findingsCount === 0
  ) {
    return "verified";
  }

  // 4. in_progress: matched files exist, no evidence yet, some expected globs unmatched, 0 honesty warnings
  if (
    matchedFiles.length > 0 &&
    latestEvidence === null &&
    unmatchedExpectedGlobs.length > 0 &&
    findingsCount === 0
  ) {
    return "in_progress";
  }

  // 5. implemented_unverified: all other changed/unverified cases
  return "implemented_unverified";
}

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
}): WorkbenchSnapshot {
  const { blueprint, review, evidence, git, findings } = params;
  const mode = params.mode ?? { demo: false, readonly: false };
  const requests = params.requests ?? [];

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

  const matchedAnyNodePaths = new Set<string>();
  const signoffByNodeId = new Map<string, NodeSignoff>();
  for (const s of review?.nodeSignoffs ?? []) {
    signoffByNodeId.set(s.nodeId, s);
  }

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
    const matchedFiles = git.files.filter((file) =>
      node.expectedFiles.some((pattern) => matchGlob(pattern, file.path)),
    );
    for (const file of matchedFiles) {
      matchedAnyNodePaths.add(file.path);
    }

    const unmatchedExpectedGlobs = node.expectedFiles.filter(
      (pattern) => !git.files.some((file) => matchGlob(pattern, file.path)),
    );

    const nodeFindings = nonTestFindings.filter((finding) =>
      node.expectedFiles.some((pattern) => matchGlob(pattern, finding.path)),
    );

    const latestEvidence = getLatestEvidence(nodeRunsMap.get(node.id) ?? []);
    const evidenceStale = isEvidenceStale(latestEvidence, matchedFiles);

    const status = computeNodeStatus({
      matchedFiles,
      latestEvidence,
      evidenceStale,
      unmatchedExpectedGlobs,
      findingsCount: nodeFindings.length,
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

    const humanSignoff = signoffByNodeId.get(node.id);
    const downstreamNodeIds = collectDownstream(node.id);

    const reconciled: ReconciledNode = {
      id: node.id,
      title: node.title,
      summary: node.summary,
      expectedFiles: node.expectedFiles,
      status,
      humanState: "waiting",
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
    if (node.verifyCmd !== undefined) {
      reconciled.verifyCmd = node.verifyCmd;
      if (VERIFY_FILTER_FLAG_RE.test(node.verifyCmd)) {
        reconciled.verifyCmdWarning = "verifyCmd excludes tests via filter flag";
      }
    }
    if (humanSignoff !== undefined) {
      reconciled.humanSignoff = humanSignoff;
    }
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

  const reviewedAtMs = review?.reviewedAt ? Date.parse(review.reviewedAt) : NaN;

  for (const node of nodes) {
    const latestFileMtimeMs = node.matchedFiles.reduce((max, f) => Math.max(max, f.mtimeMs), 0);
    const latestPassMs =
      node.latestEvidence !== null &&
      node.latestEvidence.exitCode === 0 &&
      !node.evidenceStale &&
      Number.isFinite(Date.parse(node.latestEvidence.finishedAt))
        ? Date.parse(node.latestEvidence.finishedAt)
        : null;
    const hasImplementation = node.matchedFiles.length > 0 || node.latestEvidence !== null;

    const directEntries: Array<{ reason: string; detail: ReworkDetail }> = [];
    if (node.humanSignoff?.action === "rework") {
      const signoffMs = Date.parse(node.humanSignoff.updatedAt);
      const healed =
        latestPassMs !== null &&
        Number.isFinite(signoffMs) &&
        latestPassMs > signoffMs &&
        node.findings.length === 0;
      if (healed) {
        if (node.humanSignoff.note?.trim()) {
          node.previousReworkNote = node.humanSignoff.note.trim();
        }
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

    for (const a of node.assumptionStates) {
      if (a.state === "overridden") {
        // Pre-implementation overrides don't mark unstarted nodes as red rework
        if (!hasImplementation) continue;
        // Implemented overrides heal once verified after review
        const healedOverride =
          latestPassMs !== null &&
          Number.isFinite(reviewedAtMs) &&
          latestPassMs > reviewedAtMs &&
          node.findings.length === 0;
        if (healedOverride) continue;
        const noteText = a.decision?.note?.trim();
        directEntries.push({
          reason: `Assumption "${a.id}" overridden${a.decision?.selectedOption ? ` -> ${a.decision.selectedOption}` : ""}`,
          detail: {
            kind: "override",
            sourceNodeId: node.id,
            sourceNodeTitle: node.title,
            assumptionId: a.id,
            ...(a.decision?.selectedOption ? { selectedOption: a.decision.selectedOption } : {}),
            ...(noteText ? { note: noteText } : {}),
          },
        });
      } else if (a.state === "rejected") {
        const noteText = a.decision?.note?.trim();
        directEntries.push({
          reason: `Assumption "${a.id}" rejected`,
          detail: {
            kind: "reject",
            sourceNodeId: node.id,
            sourceNodeTitle: node.title,
            assumptionId: a.id,
            ...(noteText ? { note: noteText } : {}),
          },
        });
      }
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
    void latestFileMtimeMs;
  }

  const nodeOrderById = new Map<string, number>(nodes.map((n, idx) => [n.id, idx]));
  const matchedPathsByNode = new Map<string, Set<string>>(
    nodes.map((n) => [n.id, new Set(n.matchedFiles.map((f) => f.path))]),
  );

  const deliveredIterationsById = new Map((blueprint.iterations ?? []).map((it) => [it.id, it]));

  for (const node of nodes) {
    const reasons = reworkReasonsByNode.get(node.id) ?? [];
    const details = reworkDetailsByNode.get(node.id) ?? [];
    node.reworkReasons = reasons;
    if (details.length > 0) {
      node.reworkDetails = details;
    }

    const hasPendingAssumption = node.assumptionStates.some((a) => a.state === "pending");
    const hasImplementation = node.matchedFiles.length > 0 || node.latestEvidence !== null;
    const allDeleted =
      node.matchedFiles.length > 0 && node.matchedFiles.every((f) => f.status === "deleted");
    const latestFileMtimeMs = node.matchedFiles.reduce((max, f) => Math.max(max, f.mtimeMs), 0);

    const signoffMs =
      node.humanSignoff?.action === "accepted"
        ? Date.parse(node.humanSignoff.updatedAt)
        : Number.NaN;
    const ownOrder = nodeOrderById.get(node.id) ?? 0;

    // Partition matched files: if a newer/downstream node also claims a file,
    // edits to that shared file belong to the newer node and shouldn't force
    // re-verification of an already-accepted older node (unless its own tests
    // fail or honesty findings appear).
    const ownFiles: ChangedFileInfo[] = [];
    const claimedBy = new Map<string, SharedFileUpdate>();
    for (const file of node.matchedFiles) {
      const claimants = nodes.filter((other) => {
        if (other.id === node.id) return false;
        if (!matchedPathsByNode.get(other.id)?.has(file.path)) return false;
        const otherOrder = nodeOrderById.get(other.id) ?? 0;
        return node.downstreamNodeIds.includes(other.id) || otherOrder > ownOrder;
      });
      if (claimants.length === 0) {
        ownFiles.push(file);
        continue;
      }
      if (
        node.humanSignoff?.action === "accepted" &&
        Number.isFinite(signoffMs) &&
        signoffMs < Math.floor(file.mtimeMs)
      ) {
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
    const ownEvidenceStale =
      node.latestEvidence !== null &&
      ownLatestMtimeMs > 0 &&
      (!Number.isFinite(Date.parse(node.latestEvidence.finishedAt)) ||
        Date.parse(node.latestEvidence.finishedAt) < Math.floor(ownLatestMtimeMs));
    const ownSignoffStale =
      ownLatestMtimeMs > 0 &&
      Number.isFinite(signoffMs) &&
      signoffMs < Math.floor(ownLatestMtimeMs);

    const hasFreshPassingEvidence =
      node.latestEvidence !== null &&
      node.latestEvidence.exitCode === 0 &&
      !ownEvidenceStale &&
      node.findings.length === 0;

    const isDeliveredIterationNode = Boolean(
      node.iterationId && deliveredIterationsById.has(node.iterationId),
    );

    if (
      isDeliveredIterationNode &&
      node.matchedFiles.length === 0 &&
      node.status === "not_started"
    ) {
      node.status = "verified";
    }

    const acceptedFresh = (() => {
      if (node.status === "drift_or_failed") return false;
      if (node.findings.length > 0) return false;
      if (ownEvidenceStale) return false;
      if (isDeliveredIterationNode) {
        if (ownSignoffStale && !hasFreshPassingEvidence) return false;
        return true;
      }
      if (node.humanSignoff?.action !== "accepted") return false;
      if (!hasImplementation) return false;
      // If verification passed AFTER the latest exclusive code edit, auto-heal
      // without forcing a redundant manual re-approval click.
      if (ownSignoffStale && !hasFreshPassingEvidence) return false;
      return true;
    })();

    if (acceptedFresh && ownSignoffStale && hasFreshPassingEvidence && node.latestEvidence) {
      node.autoReverifiedAt = node.latestEvidence.finishedAt;
    }

    const needsAutoReverify = Boolean(
      (node.humanSignoff?.action === "accepted" || isDeliveredIterationNode) &&
        node.verifyCmd &&
        node.verifyCmd.trim().length > 0 &&
        node.status !== "drift_or_failed" &&
        node.findings.length === 0 &&
        ownLatestMtimeMs > 0 &&
        (ownEvidenceStale || (node.latestEvidence === null && ownSignoffStale)),
    );
    if (needsAutoReverify) {
      node.needsAutoReverify = true;
    }

    if (acceptedFresh && claimedBy.size > 0) {
      node.sharedFileUpdates = Array.from(claimedBy.values());
    }

    if (
      (node.humanSignoff?.action === "accepted" || isDeliveredIterationNode) &&
      !acceptedFresh &&
      hasImplementation
    ) {
      node.signoffStale = true;
    }

    const matchedExec = latestRequestByNode.get(node.id);
    if (matchedExec) {
      node.activeExecution = matchedExec;
    }

    if (reasons.length > 0) {
      node.humanState = hasImplementation ? "needs_rework" : "blocked_upstream";
    } else if (hasPendingAssumption) {
      node.humanState = "needs_decision";
    } else if (acceptedFresh) {
      node.humanState = "human_accepted";
    } else if (!hasImplementation) {
      if (
        matchedExec &&
        matchedExec.terminalState !== "closed" &&
        (matchedExec.status === "running" || matchedExec.status === "dispatched")
      ) {
        node.humanState = "in_progress";
      } else {
        node.humanState = "waiting";
      }
    } else if (node.previousReworkNote !== undefined && node.status === "verified") {
      node.humanState = "ready_for_review";
    } else if (
      (node.unmatchedExpectedGlobs.length > 0 && node.latestEvidence === null) ||
      node.findings.length > 0 ||
      node.status === "drift_or_failed" ||
      allDeleted
    ) {
      node.humanState = "in_progress";
    } else {
      node.humanState = "ready_for_review";
    }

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
      pushStaged({
        kind: "decision",
        ...(review?.reviewedAt ? { at: review.reviewedAt } : {}),
        summary: a.decision.selectedOption ?? a.recommended ?? a.statement,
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

    if (node.previousReworkNote !== undefined) {
      pushStaged({
        kind: "rework",
        ...((node.humanSignoff?.updatedAt ?? review?.reviewedAt)
          ? { at: node.humanSignoff?.updatedAt ?? review?.reviewedAt }
          : {}),
        summary: node.previousReworkNote,
      });
    } else if (node.humanSignoff?.action === "rework") {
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

  const scopeDriftFiles = git.files.filter(
    (file) => !isPlanlensInternalPath(file.path) && !matchedAnyNodePaths.has(file.path),
  );

  let verifiedCount = 0;
  let failedOrDriftCount = 0;
  let inProgressCount = 0;
  let unverifiedCount = 0;
  let notStartedCount = 0;
  let pendingAssumptionsCount = 0;
  let needsReworkCount = 0;
  let blockedUpstreamCount = 0;
  let inProgressHumanCount = 0;
  let readyForReviewCount = 0;
  let humanAcceptedCount = 0;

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
    if (node.humanState === "needs_rework") needsReworkCount += 1;
    if (node.humanState === "blocked_upstream") blockedUpstreamCount += 1;
    if (node.humanState === "in_progress") inProgressHumanCount += 1;
    if (node.humanState === "ready_for_review") readyForReviewCount += 1;
    if (node.humanState === "human_accepted") humanAcceptedCount += 1;
    for (const assumption of node.assumptionStates) {
      if (assumption.state === "pending") {
        pendingAssumptionsCount += 1;
      }
    }
  }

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
    inProgressHumanCount,
    readyForReviewCount,
    humanAcceptedCount,
  };

  let overallStatus: ReviewOverallStatus = reviewResult.overallStatus;
  if (needsReworkCount > 0 || failedOrDriftCount > 0) {
    overallStatus = "changes_requested";
  } else if (nodes.some((n) => n.humanState === "needs_decision" || n.signoffStale)) {
    overallStatus = "pending_review";
  } else if (
    review !== null &&
    overallStatus === "changes_requested" &&
    needsReworkCount === 0 &&
    blockedUpstreamCount === 0 &&
    nodes.every((n) => n.humanState !== "needs_decision")
  ) {
    const hasUnresolvedReject = nodes.some((n) =>
      n.assumptionStates.some((a) => a.state === "rejected"),
    );
    const hasUnhealedPreImplOverride = nodes.some((n) => {
      const hasImpl = n.matchedFiles.length > 0 || n.latestEvidence !== null;
      return !hasImpl && n.assumptionStates.some((a) => a.state === "overridden");
    });
    if (!hasUnresolvedReject && !hasUnhealedPreImplOverride) {
      overallStatus = "approved";
    }
  }

  const snapshot: WorkbenchSnapshot = {
    blueprint,
    review,
    overallStatus,
    staleReviewCount: reviewResult.staleCount,
    nodes,
    edges: blueprint.edges,
    scopeDriftFiles,
    projectEvidence,
    git,
    mode,
    summary,
  };
  if (blueprint.scenarios !== undefined) {
    snapshot.scenarios = blueprint.scenarios;
  }
  return snapshot;
}
