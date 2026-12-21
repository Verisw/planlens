export type RiskLevel = "low" | "medium" | "high";

export type ReviewAction = "approve" | "override" | "reject";

export type ReviewOverallStatus = "pending_review" | "approved" | "changes_requested";

export type NodeStatus =
  | "not_started"
  | "in_progress"
  | "implemented_unverified"
  | "verified"
  | "drift_or_failed";

export type AssumptionReviewState = "pending" | "approved" | "overridden" | "rejected";

export type ChangedFileStatus = "modified" | "added" | "deleted" | "untracked";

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

export interface WorkspaceInfo {
  id: string;
  cwd: string;
  name: string;
}

export type NodeSignoffAction = "accepted" | "rework";

export interface NodeSignoff {
  nodeId: string;
  action: NodeSignoffAction;
  note?: string;
  updatedAt: string;
}

export interface OptionImpact {
  option: string;
  summary: string;
  behaviorBefore?: string;
  behaviorAfter: string;
  affectedNodeIds?: string[];
  pros?: string[];
  cons?: string[];
  extraFiles?: string[];
}

export interface TryItPreset {
  label: string;
  input: string;
  expectedHint?: string;
}

export interface TryItSpec {
  label: string;
  description?: string;
  cmd: string;
  presets?: TryItPreset[];
  inputPlaceholder?: string;
}

export interface TryItResponse {
  nodeId: string;
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  executedAt: string;
}

export interface FleetAttentionItem {
  nodeId: string;
  title: string;
  summary: string;
  humanState: string;
  hasImplementation: boolean;
  hasTryIt: boolean;
}

export interface FleetServerStatus {
  workspaceId: string;
  name: string;
  blueprintTitle: string;
  branch: string;
  cwd: string;
  port: number;
  url: string;
  isCurrent: boolean;
  overallStatus: string;
  totalNodes: number;
  acceptedCount: number;
  inProgressCount: number;
  needsDecisionCount: number;
  needsReworkCount: number;
  readyForReviewCount: number;
  scopeDriftCount: number;
  warningsCount: number;
  attentionCount: number;
  terminalWaiterCount: number;
  attentionItems: FleetAttentionItem[];
  orcaWorktreeId?: string;
  orcaTerminalCount?: number;
  orcaAgents?: string[];
}

export interface OrcaRepo {
  id: string;
  displayName: string;
  path: string;
}

export interface OrcaWorktreeItem {
  id: string;
  repoId: string;
  path: string;
  branch: string;
  displayName: string;
  workspaceStatus?: string;
  liveTerminalCount: number;
  liveAgents: string[];
  attachedWorkspaceId?: string;
  attachedPort?: number;
}

export interface OrcaStatusResponse {
  available: boolean;
  appVersion?: string;
  repos: OrcaRepo[];
  worktrees: OrcaWorktreeItem[];
  agentModels?: Record<string, RunnerModelOption[]>;
  defaultParentDir?: string;
}

export interface BehaviorProof {
  label: string;
  kind: "io" | "command" | "config" | "preview";
  before?: string;
  after: string;
  source?: string;
  evidenceRunId?: string;
}

export interface ScenarioStep {
  nodeId: string;
  title: string;
  input: string;
  rule: string;
  output: string;
  outcome?: "ok" | "warn" | "error";
}

export interface BlueprintScenario {
  id: string;
  title: string;
  kind?: "happy" | "edge" | "failure";
  description: string;
  steps: ScenarioStep[];
}

export interface ConcreteExample {
  input: string;
  output: string;
}

export interface BlueprintEdge {
  from: string;
  to: string;
  label?: string;
  rationale?: string;
}

export type NodeOriginKind = "goal" | "decision" | "requirement" | "dependency";

export interface NodeOrigin {
  kind: NodeOriginKind;
  reason: string;
  createdAt?: string;
  sourceRef?: string;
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

export interface ReapedTerminalInfo {
  requestId: string;
  nodeId?: string;
  handle: string;
  reason: "node_accepted" | "superseded_by_redispatch" | "manual_gc";
  ok: boolean;
  alreadyClosed?: boolean;
  detail?: string;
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

export interface DeliveryFileChange {
  path: string;
  status: string;
}

export interface DeliveryStatus {
  branch: string;
  headSha: string;
  baseRef: string;
  totalNodes: number;
  acceptedCount: number;
  verifiedCount: number;
  verifiableCount: number;
  pendingDecisionCount: number;
  reworkCount: number;
  scopeDriftCount: number;
  warningsCount: number;
  uncommittedFiles: DeliveryFileChange[];
  aheadCommitCount: number;
  readyToDeliver: boolean;
  blockers: string[];
  suggestedCommitMessage: string;
  deliverySummaryMarkdown: string;
}

const PREFERRED_RUNNER_KEY = "planlens.preferredRunnerId";
const PREFERRED_MODEL_BY_RUNNER_KEY = "planlens.preferredModelByRunner";

export function loadPreferredRunnerId(): string | null {
  try {
    const val = window.localStorage.getItem(PREFERRED_RUNNER_KEY);
    return val && val.trim().length > 0 ? val.trim() : null;
  } catch {
    return null;
  }
}

export function savePreferredRunnerId(runnerId: string): void {
  try {
    if (runnerId.trim().length > 0) {
      window.localStorage.setItem(PREFERRED_RUNNER_KEY, runnerId.trim());
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadPreferredRunnerModel(runnerId: string): string {
  const key = runnerId.trim();
  if (!key) return "";
  try {
    const raw = window.localStorage.getItem(PREFERRED_MODEL_BY_RUNNER_KEY);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "";
    const val = (parsed as Record<string, unknown>)[key];
    return typeof val === "string" ? val.trim() : "";
  } catch {
    return "";
  }
}

export function savePreferredRunnerModel(runnerId: string, model: string): void {
  const key = runnerId.trim();
  if (!key) return;
  try {
    const raw = window.localStorage.getItem(PREFERRED_MODEL_BY_RUNNER_KEY);
    let map: Record<string, string> = {};
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        map = { ...(parsed as Record<string, string>) };
      }
    }
    const trimmed = model.trim();
    if (trimmed.length > 0) {
      map[key] = trimmed;
    } else {
      delete map[key];
    }
    window.localStorage.setItem(PREFERRED_MODEL_BY_RUNNER_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors
  }
}

export interface BlueprintIteration {
  id: string;
  label: string;
  commitSha?: string;
  deliveredAt: string;
  nodeIds: string[];
  summary?: string;
}

export interface Blueprint {
  version: string;
  title: string;
  goal?: string;
  baseRef?: string;
  createdAt?: string;
  source?: "blueprint-json" | "markdown-fallback" | "git-auto";
  sourcePath?: string;
  edges: BlueprintEdge[];
  iterations?: BlueprintIteration[];
}

export interface ReviewDecision {
  assumptionId: string;
  nodeId: string;
  statementHash: string;
  action: ReviewAction;
  selectedOption?: string;
  note?: string;
}

export interface ReviewFile {
  blueprintVersion: string;
  reviewedAt: string;
  overallStatus: ReviewOverallStatus;
  decisions: ReviewDecision[];
  nodeSignoffs?: NodeSignoff[];
  generalNotes?: string;
}

export interface ChangedFileInfo {
  path: string;
  status: ChangedFileStatus;
  additions: number;
  deletions: number;
  mtimeMs: number;
}

export interface GitSnapshot {
  isGitRepo: boolean;
  branch: string;
  headSha: string;
  baseRef: string;
  baseRefIsLiteralHead: boolean;
  files: ChangedFileInfo[];
  warning?: string;
}

export interface HonestyFinding {
  path: string;
  line: number;
  marker: string;
  snippet: string;
}

export interface EvidenceRun {
  id: string;
  nodeId?: string;
  cmd: string;
  exitCode: number;
  durationMs: number;
  finishedAt: string;
  gitHead?: string;
  outputTail: string;
}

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

export interface ReconciledNode {
  id: string;
  title: string;
  summary: string;
  iterationId?: string;
  origin?: NodeOrigin;
  timeline?: NodeTimelineEvent[];
  activeExecution?: NodeExecutionInfo;
  sharedFileUpdates?: SharedFileUpdate[];
  concreteExample?: ConcreteExample;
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

export type ActivityKind =
  | "file_changed"
  | "blueprint_updated"
  | "review_saved"
  | "review_submitted"
  | "verify_start"
  | "verify_done"
  | "terminal_connected"
  | "terminal_disconnected"
  | "agent_note";

export interface ActivityEvent {
  id: string;
  ts: string;
  kind: ActivityKind;
  message: string;
  nodeId?: string;
  path?: string;
  exitCode?: number;
  durationMs?: number;
  overallStatus?: ReviewOverallStatus;
}

export interface LiveServerState {
  terminalWaiterCount: number;
  recentActivity: ActivityEvent[];
  lastSubmission: {
    submissionId: string;
    submittedAt: string;
    overallStatus: ReviewOverallStatus;
    deliveredToWaiters: number;
    feedbackPath?: string;
  } | null;
}

export interface ReviewDeliveryInfo {
  submissionId: string;
  submittedAt: string;
  deliveredToWaiters: number;
  feedbackPath?: string;
  feedbackMarkdown: string;
  dispatchedRunnerLabel?: string;
  dispatchedRequestId?: string;
}

export type RequirementStatus = "queued" | "dispatched" | "running" | "done" | "failed";

export type RequirementRelationType = "auto" | "extends" | "depends" | "fixes" | "parallel";

export interface RequirementRequest {
  id: string;
  targetNodeId?: string;
  title: string;
  expectedOutcome: string;
  dependsOnNodeIds: string[];
  relationType?: RequirementRelationType;
  relationNote?: string;
  runnerId: string;
  runnerLabel: string;
  model?: string;
  status: RequirementStatus;
  createdAt: string;
  updatedAt: string;
  promptFile?: string;
  contextHash?: string;
  contextTokenEstimate?: number;
  pid?: number;
  exitCode?: number;
  outputTail?: string;
}

export type ProjectInvariantCategory = "architecture" | "product" | "ui" | "quality" | "boundary";

export type ContextDriftPolicy = "warn" | "block";

export interface ProjectInvariant {
  id: string;
  title: string;
  rule: string;
  category: ProjectInvariantCategory;
  paths?: string[];
  promotedFromDecisionId?: string;
  supersededBy?: string;
  enabled: boolean;
  createdAt: string;
}

export interface ProjectContextConfig {
  version: "1";
  autoInjectOnDispatch: boolean;
  tokenBudget: number;
  driftPolicy: ContextDriftPolicy;
  invariants: ProjectInvariant[];
  updatedAt?: string;
}

export interface ContextLockedDecision {
  nodeId: string;
  nodeTitle: string;
  assumptionId: string;
  statement: string;
  action: "approve" | "override" | "reject";
  selectedOption?: string;
  note?: string;
  iterationId?: string;
  settled?: boolean;
  promoted?: boolean;
}

export interface ContextNodeContract {
  nodeId: string;
  title: string;
  summary: string;
  expectedFiles: string[];
  verifyCmd?: string;
  status: NodeStatus;
  humanState: HumanNodeState;
  fresh: boolean;
}

export interface ContextActiveWorkItem {
  nodeId: string;
  title: string;
  humanState: HumanNodeState;
  status: NodeStatus;
  unfilled: boolean;
  requestId?: string;
  requestStatus?: string;
  runnerLabel?: string;
  contextHash?: string;
  contextOutdated: boolean;
}

export type ContextSyncIssueCategory =
  | "stale_accepted"
  | "outdated_dispatch"
  | "rework_active"
  | "unfilled_node"
  | "file_overlap"
  | "scope_drift"
  | "missing_verify"
  | "no_invariants"
  | "budget_compacted"
  | "tier1_bloat";

export interface ContextSyncIssue {
  id: string;
  category: ContextSyncIssueCategory;
  severity: "high" | "medium" | "low";
  title: string;
  detail: string;
  nodeIds: string[];
  remediation: string;
}

export interface ContextHealthReport {
  score: number;
  status: "synced" | "attention" | "drifted";
  issues: ContextSyncIssue[];
  metrics: {
    invariantCount: number;
    enabledInvariantCount: number;
    lockedDecisionCount: number;
    acceptedContractCount: number;
    staleAcceptedCount: number;
    activeWorkCount: number;
    unfilledNodeCount: number;
    outdatedDispatchCount: number;
    fileOverlapCount: number;
    scopeDriftCount: number;
    globalInvariantCount?: number;
    scopedInvariantCount?: number;
    settledDecisionCount?: number;
  };
}

export interface CompiledContextPacket {
  markdown: string;
  estimatedTokens: number;
  budgetTokens: number;
  truncated: boolean;
  compactedNodeCount: number;
  omittedNodeCount: number;
  includedSections: string[];
  tier1Tokens?: number;
  tier1TokenRatio?: number;
  tier1TrimmedCount?: number;
  skippedScopedInvariantsCount?: number;
  settledDecisionCount?: number;
  foldedIterationCount?: number;
}

export interface ProjectContextSnapshot {
  config: ProjectContextConfig;
  contextHash: string;
  contextPackPath: string;
  contextPackSynced: boolean;
  targetNodeId?: string;
  lockedDecisions: ContextLockedDecision[];
  acceptedContracts: ContextNodeContract[];
  activeWork: ContextActiveWorkItem[];
  health: ContextHealthReport;
  compiledPacket: CompiledContextPacket;
}

export interface RunnerModelOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
}

export interface RunnerInfo {
  id: string;
  label: string;
  kind: "terminal" | "orca" | "cli" | "inbox";
  available: boolean;
  bin?: string;
  resolvedPath?: string;
  description: string;
  supportsModelSelection?: boolean;
  models?: RunnerModelOption[];
}

export interface WorkbenchSnapshot {
  blueprint: Blueprint;
  review: ReviewFile | null;
  overallStatus: ReviewOverallStatus;
  staleReviewCount: number;
  nodes: ReconciledNode[];
  edges: BlueprintEdge[];
  scenarios?: BlueprintScenario[];
  requests?: RequirementRequest[];
  scopeDriftFiles: ChangedFileInfo[];
  projectEvidence: EvidenceRun[];
  git: GitSnapshot;
  mode: { demo: boolean; readonly: boolean };
  summary: WorkbenchSummary;
  workspace?: WorkspaceInfo;
  live?: LiveServerState;
  delivery?: ReviewDeliveryInfo;
  reapedTerminals?: ReapedTerminalInfo[];
}

export interface DiffResponse {
  file: string;
  diff: string;
}

export interface ScopeDriftCommitCause {
  sha: string;
  shortSha: string;
  subject: string;
  date: string;
  matchedReasonLine?: string;
  coChangedNodeIds: string[];
}

export interface ScopeDriftReference {
  fromFile: string;
  nodeId?: string;
  nodeTitle?: string;
}

export interface ScopeDriftExplanation {
  file: string;
  status: string;
  additions: number;
  deletions: number;
  fileRole: string;
  causedBySummary: string;
  reasonSummary: string;
  changeHighlights: string[];
  commits: ScopeDriftCommitCause[];
  referencedBy: ScopeDriftReference[];
  relatedNodes: Array<{
    nodeId: string;
    title: string;
    relation: string;
  }>;
  relatedRequest?: {
    id: string;
    title: string;
    runnerLabel: string;
    status: string;
  };
  suggestedNodeId?: string;
  suggestedNodeTitle?: string;
  suggestedReason?: string;
  diff: string;
}

export interface VerifyResponse {
  nodeId: string;
  run?: EvidenceRun;
  runs: EvidenceRun[];
}

export interface StatusMeta {
  label: string;
  dotColor: string;
  badgeBg: string;
  badgeBorder: string;
  badgeText: string;
}

export const NODE_STATUS_META: Record<NodeStatus, StatusMeta> = {
  verified: {
    label: "Verified",
    dotColor: "var(--pl-badge-success-dot)",
    badgeBg: "var(--pl-badge-success-bg)",
    badgeBorder: "var(--pl-badge-success-border)",
    badgeText: "var(--pl-badge-success-text)",
  },
  implemented_unverified: {
    label: "Unverified",
    dotColor: "var(--pl-badge-warn-dot)",
    badgeBg: "var(--pl-badge-warn-bg)",
    badgeBorder: "var(--pl-badge-warn-border)",
    badgeText: "var(--pl-badge-warn-text)",
  },
  in_progress: {
    label: "In Progress",
    dotColor: "var(--pl-badge-info-dot)",
    badgeBg: "var(--pl-badge-info-bg)",
    badgeBorder: "var(--pl-badge-info-border)",
    badgeText: "var(--pl-badge-info-text)",
  },
  not_started: {
    label: "Not Started",
    dotColor: "var(--pl-badge-neutral-dot)",
    badgeBg: "var(--pl-badge-neutral-bg)",
    badgeBorder: "var(--pl-badge-neutral-border)",
    badgeText: "var(--pl-badge-neutral-text)",
  },
  drift_or_failed: {
    label: "Failed",
    dotColor: "var(--pl-badge-danger-dot)",
    badgeBg: "var(--pl-badge-danger-bg)",
    badgeBorder: "var(--pl-badge-danger-border)",
    badgeText: "var(--pl-badge-danger-text)",
  },
};

export const HUMAN_STATE_META: Record<HumanNodeState, StatusMeta> = {
  needs_decision: {
    label: "Needs Decision",
    dotColor: "var(--pl-badge-info-dot)",
    badgeBg: "var(--pl-badge-info-bg)",
    badgeBorder: "var(--pl-badge-info-border)",
    badgeText: "var(--pl-badge-info-text)",
  },
  needs_rework: {
    label: "Needs Rework",
    dotColor: "var(--pl-badge-danger-dot)",
    badgeBg: "var(--pl-badge-danger-bg)",
    badgeBorder: "var(--pl-badge-danger-border)",
    badgeText: "var(--pl-badge-danger-text)",
  },
  blocked_upstream: {
    label: "Blocked Upstream",
    dotColor: "var(--pl-badge-amber-dot)",
    badgeBg: "var(--pl-badge-amber-bg)",
    badgeBorder: "var(--pl-badge-amber-border)",
    badgeText: "var(--pl-badge-amber-text)",
  },
  in_progress: {
    label: "In Progress",
    dotColor: "var(--pl-badge-sky-dot)",
    badgeBg: "var(--pl-badge-sky-bg)",
    badgeBorder: "var(--pl-badge-sky-border)",
    badgeText: "var(--pl-badge-sky-text)",
  },
  ready_for_review: {
    label: "Ready for Review",
    dotColor: "var(--pl-badge-warn-dot)",
    badgeBg: "var(--pl-badge-warn-bg)",
    badgeBorder: "var(--pl-badge-warn-border)",
    badgeText: "var(--pl-badge-warn-text)",
  },
  human_accepted: {
    label: "Accepted",
    dotColor: "var(--pl-badge-success-dot)",
    badgeBg: "var(--pl-badge-success-bg)",
    badgeBorder: "var(--pl-badge-success-border)",
    badgeText: "var(--pl-badge-success-text)",
  },
  waiting: {
    label: "Waiting",
    dotColor: "var(--pl-badge-neutral-dot)",
    badgeBg: "var(--pl-badge-neutral-bg)",
    badgeBorder: "var(--pl-badge-neutral-border)",
    badgeText: "var(--pl-badge-neutral-text)",
  },
};

export function isSignoffEqual(a: NodeSignoff | undefined, b: NodeSignoff | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.nodeId === b.nodeId && a.action === b.action && (a.note ?? "") === (b.note ?? "");
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatTimestamp(iso: string, locale: "en" | "zh" = "en"): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function isDecisionEqual(
  a: ReviewDecision | undefined,
  b: ReviewDecision | undefined,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.assumptionId === b.assumptionId &&
    a.nodeId === b.nodeId &&
    a.statementHash === b.statementHash &&
    a.action === b.action &&
    (a.selectedOption ?? "") === (b.selectedOption ?? "") &&
    (a.note ?? "") === (b.note ?? "")
  );
}
