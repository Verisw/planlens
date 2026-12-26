import type { Standing } from "../../src/engine/standing.js";
import type { ServerError } from "./serverErrors";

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
  /** Only the owner can tell whether it is right. */
  | "ready_for_review"
  /** Done, and its checks show it: nobody has to look. */
  | "checked"
  | "human_accepted"
  /** It was in use before the plan began. */
  | "existing"
  /** Some of it was there when the map was drawn, but nobody can use it yet: see `missing`. */
  | "unfinished"
  | "waiting";

/** Done, whoever says so: the owner, its checks, or the project that had it before the plan. */
export const isFinished = (state: string): boolean =>
  state === "human_accepted" || state === "checked" || state === "existing";

export interface ReworkDetail {
  kind: "signoff" | "override" | "reject" | "upstream";
  sourceNodeId: string;
  sourceNodeTitle: string;
  note?: string;
  assumptionId?: string;
  selectedOption?: string;
}

export interface WorkspaceInfo {
  id: string;
  cwd: string;
  name: string;
}

export type NodeSignoffAction = "accepted" | "rework";

/** Whether a sign-off note holds from now on ("standing") or only for this time. */
export type NoteScope = "standing" | "once";

export interface NodeSignoff {
  nodeId: string;
  action: NodeSignoffAction;
  note?: string;
  noteScope?: NoteScope;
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

export interface FleetAttentionItem {
  /** Missing for a project that an older version serves. */
  kind?: AttentionItem["kind"];
  /** Only when it is about a milestone. */
  nodeId?: string;
  /** How many more milestones it is about. */
  others?: number;
  /** For a confirmed example that does not do its job. */
  advice?: ExampleView["advice"];
  title: string;
  summary: string;
  /** Of the milestone, or what comes closest. Accepted work is only listed because it fails now. */
  humanState: string;
  hasImplementation: boolean;
}

/** As much of the answer as the page reads. */
export interface FleetServerStatus {
  workspaceId: string;
  name: string;
  blueprintTitle: string;
  branch: string;
  port: number;
  isCurrent: boolean;
  totalNodes: number;
  doneCount: number;
  scopeDriftCount: number;
  attentionCount: number;
  terminalWaiterCount: number;
  /** The sentence at the top of its home page. Missing for one that an older version serves. */
  standing?: Standing;
  attentionItems: FleetAttentionItem[];
  /** Why nothing is known about it right now. With it, the numbers above say nothing. */
  problem?: ServerError;
  orcaWorktreeId?: string;
  orcaTerminalCount?: number;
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
  /** decision: the owner took none of the answers, and `summary` is the question. */
  isRejected?: true;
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
  doneCount: number;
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
  /** Confirmed examples without a result for the code as it is now. */
  examplesToRun?: string[];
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

/** An added line that contains something a project rule forbids. */
export interface RuleViolation {
  ruleId: string;
  title: string;
  path: string;
  line: number;
  forbidden: string;
  snippet: string;
  /** The pattern was too slow to finish on this file. */
  unchecked?: true;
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
  files?: Record<string, string>;
  treeHash?: string;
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
  ruleViolations?: RuleViolation[];
  tryIt?: TryItSpec;
  /** What the owner does to see what no command can tell, and what should come out. */
  look?: string[];
  /** What is still missing of a part nobody can use yet, or what it waits for. */
  missing?: string;
  expectedFiles: string[];
  verifyCmd?: string;
  verifyCmdWarning?: string;
  status: NodeStatus;
  humanState: HumanNodeState;
  /** `humanState` without a verdict, an open question or trouble upstream. */
  workState?:
    | "waiting"
    | "in_progress"
    | "ready_for_review"
    | "checked"
    | "existing"
    | "unfinished";
  /** Missing when the server is older than this page; see `checksOf`. */
  checks?: CheckLine;
  humanSignoff?: NodeSignoff;
  /** Only the repository says so, so that it waits for the owner to say the same here. */
  broughtVerdict?: Pick<NodeSignoff, "action" | "note">;
  /** Its own files differ from what the owner accepted, or from when the plan began. */
  changedSinceAccepted?: true;
  /** Accepted, and something upstream is sent back. */
  upstreamSentBack?: true;
  /**
   * What an agent still has to do: planned files nobody has changed, what fails, a check without a
   * result for this code, or work that nothing checks and nobody can look at.
   */
  openBecause?:
    | { files: string[] }
    | { failing: string[] }
    | { unchecked: true }
    | { noCheck: true };
  /** Changed since the owner asked for it, without any check or example that could show it. */
  isUnproven?: true;
  needsAutoReverify?: boolean;
  ownLatestMtimeMs?: number;
  previousReworkNote?: string;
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
  /** A check nobody asked for. */
  isAuto?: true;
}

export interface LiveServerState {
  terminalWaiterCount: number;
  /** An AI is reading the project to map what it already does. */
  isPlanning?: true;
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
  dispatch?: DispatchOutcome;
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
  forbid?: string[];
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
  /** The rules file exists but cannot be read; `invariants` is a default, not the project's. */
  loadError?: string;
}

/** Something about the project that the owner should look after, in the words of the page. */
export interface ContextSyncIssue {
  id: string;
  severity: "high" | "medium" | "low";
  title: string;
  /** What helps. */
  remediation: string;
  nodeIds: string[];
}

export interface ContextHealthReport {
  status: "synced" | "attention" | "drifted";
  issues: ContextSyncIssue[];
  metrics: {
    ruleCount: number;
    lockedDecisionCount: number;
    acceptedContractCount: number;
  };
}

export interface CompiledContextPacket {
  markdown: string;
  estimatedTokens: number;
  budgetTokens: number;
  truncated: boolean;
}

/** As much of the answer as the page reads. */
export interface ProjectContextSnapshot {
  config: ProjectContextConfig;
  /** Files that hold rules and cannot be read. */
  unreadableRules: string[];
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
  /** What it runs, for one that came with the repository. */
  repoCommand?: string;
  description: string;
  supportsModelSelection?: boolean;
  models?: RunnerModelOption[];
}

export interface RunnersResponse {
  runners?: RunnerInfo[];
  /** Names of those in the repository that would pass for another one. */
  leftOut?: string[];
}

/** What happened to the work after the owner saved a review. */
export type DispatchOutcome =
  | { status: "waiting_terminal" }
  | { status: "sent"; runnerLabel: string; requestId: string }
  | { status: "inbox" }
  | { status: "blocked"; reason: string }
  | { status: "failed"; reason: string; runnerLabel?: string; requestId?: string };

/** A send-back or rejection whose milestone is no longer in the plan. */
export interface LostVerdict {
  eventId: string;
  kind: "rework" | "reject";
  nodeId: string;
  title: string;
  note?: string;
  at: string;
}

export interface ReviewConflict {
  kind: "signoff" | "decision" | "notes";
  id?: string;
  title?: string;
  changedAt?: string;
}

/** Something that is being done, mostly on another branch (mirrors src/engine/otherWork.ts). */
export interface OtherWork {
  /** The branch, or the folder where none is checked out. Empty when an agent has none so far. */
  name: string;
  /** What the agent that sent somebody out for it calls it. Only known where hooks are installed. */
  task?: string;
  /** What the owner asked for last in the session that does it. */
  asked?: string;
  /** The terminal of the agent that leads it: `lead` of one of the crews. */
  crew?: string;
  /** An agent is at it right now. */
  isRunning?: true;
  /** Written in the folder of the project itself. All the rest is not here yet. */
  isHere?: true;
  /** What its last commit says. Missing when nothing is committed yet. */
  title?: string;
  /** What the commits before that say, the latest first. */
  earlier?: string[];
  at: string;
  /** How many files are written and not committed. */
  openFiles?: number;
  /** What it changes. It belongs to the first. */
  nodeIds: string[];
}

/** An agent that leads others, and what it has sent out (mirrors src/engine/crews.ts). */
export interface Crew {
  lead: string;
  name: string;
  /** What the owner said to it last. */
  asked?: string;
  tasks: Array<{
    title: string;
    state: "waiting" | "running" | "done" | "failed" | "stopped";
    at: string;
    result?: string;
  }>;
}

/** Where the map is behind the code (mirrors src/engine/mapGap.ts). The last two are ids of parts. */
export interface MapGap {
  files: string[];
  gone: string[];
  changed: string[];
}

export interface WorkbenchSnapshot {
  lostVerdicts?: LostVerdict[];
  /** These two are missing when the server is older than this page; see `attentionOf`. */
  attention?: Attention;
  cards?: CardsView;
  blueprint: Blueprint;
  review: ReviewFile | null;
  overallStatus: ReviewOverallStatus;
  staleReviewCount: number;
  nodes: ReconciledNode[];
  /** Missing when there are none. */
  examples?: ExampleView[];
  /** What of the code git cannot read: all of it, for that reason, or these files and folders. */
  codeGap?: { reason?: string; files: string[] };
  /** Missing when the server is older than this page. */
  otherWork?: OtherWork[];
  /** Missing when the service is older than this page. */
  crews?: Crew[];
  /** Missing when the map shows everything, and without one. */
  mapGap?: MapGap;
  edges: BlueprintEdge[];
  requests?: RequirementRequest[];
  ruleViolations?: RuleViolation[];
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
  checked: {
    label: "Done",
    dotColor: "var(--pl-badge-success-dot)",
    badgeBg: "var(--pl-badge-success-bg)",
    badgeBorder: "var(--pl-badge-success-border)",
    badgeText: "var(--pl-badge-success-text)",
  },
  existing: {
    label: "Was There Before",
    dotColor: "var(--pl-badge-neutral-dot)",
    badgeBg: "var(--pl-badge-neutral-bg)",
    badgeBorder: "var(--pl-badge-neutral-border)",
    badgeText: "var(--pl-badge-neutral-text)",
  },
  human_accepted: {
    label: "Accepted",
    dotColor: "var(--pl-badge-success-dot)",
    badgeBg: "var(--pl-badge-success-bg)",
    badgeBorder: "var(--pl-badge-success-border)",
    badgeText: "var(--pl-badge-success-text)",
  },
  unfinished: {
    label: "Half Finished",
    dotColor: "var(--pl-badge-amber-dot)",
    badgeBg: "var(--pl-badge-amber-bg)",
    badgeBorder: "var(--pl-badge-amber-border)",
    badgeText: "var(--pl-badge-amber-text)",
  },
  waiting: {
    label: "Waiting",
    dotColor: "var(--pl-badge-neutral-dot)",
    badgeBg: "var(--pl-badge-neutral-bg)",
    badgeBorder: "var(--pl-badge-neutral-border)",
    badgeText: "var(--pl-badge-neutral-text)",
  },
};

function isSignoffEqual(a: NodeSignoff | undefined, b: NodeSignoff | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const scope = (s: NodeSignoff) => (s.note ? (s.noteScope ?? "") : "");
  return (
    a.nodeId === b.nodeId &&
    a.action === b.action &&
    (a.note ?? "") === (b.note ?? "") &&
    scope(a) === scope(b)
  );
}

/** What the "only this time" box shows. */
export function isNoteOnce(active: NodeSignoff, saved?: NodeSignoff): boolean {
  if (active.noteScope) return active.noteScope === "once";
  // An older send-back note without the field was only ever about that rework.
  return active.action === "rework" && Boolean(active.note) && active.note === saved?.note;
}

/** The scope to store after the note was typed in. A saved note left as it was keeps its own. */
export function noteScopeAfterEdit(
  note: string,
  active: NodeSignoff | undefined,
  saved: NodeSignoff | undefined,
): NoteScope | undefined {
  if (!note) return active?.noteScope;
  if (note === saved?.note && active?.noteScope !== "once") return saved.noteScope;
  return active?.noteScope ?? "standing";
}

/** The saved rework was fixed: the server stopped listing it as a reason. */
export function isReworkSettled(node: ReconciledNode): boolean {
  return (
    node.humanSignoff?.action === "rework" &&
    !(node.reworkDetails ?? []).some((d) => d.kind === "signoff" && d.sourceNodeId === node.id)
  );
}

/** Accepted before, but a later change of answer means it is waiting for the owner again. */
function isAcceptanceLapsed(node: ReconciledNode): boolean {
  return (
    node.humanSignoff?.action === "accepted" &&
    (node.humanState === "needs_rework" ||
      node.humanState === "blocked_upstream" ||
      node.humanState === "ready_for_review")
  );
}

/** Repeating a saved verdict still counts once its work changed, or it lapsed or was fixed. */
export function isNewVerdict(draft: NodeSignoff, node: ReconciledNode): boolean {
  return (
    Boolean(node.changedSinceAccepted) ||
    isReworkSettled(node) ||
    (draft.action === "accepted" && isAcceptanceLapsed(node)) ||
    !isSignoffEqual(draft, node.humanSignoff)
  );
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

// Long-term memory (mirrors src/engine/journal.ts, resume.ts and relatedMemory.ts).

interface JournalEventBase {
  id: string;
  at: string;
  source: "human" | "agent" | "system";
  branch?: string;
  worktree?: string;
}

export interface JournalDecisionValue {
  action: "approve" | "override" | "reject";
  selectedOption?: string;
  note?: string;
}

export type JournalEvent =
  | (JournalEventBase &
      JournalDecisionValue & {
        kind: "decision";
        change: "baseline" | "made" | "changed" | "invalidated";
        assumptionId: string;
        nodeId: string;
        statement: string;
        previous?: JournalDecisionValue;
        reason?: "statement_changed" | "node_removed";
      })
  | (JournalEventBase & {
      kind: "attempt";
      result: "failed" | "partial" | "worked";
      text: string;
      reason?: string;
      files: string[];
      nodeId?: string;
      /** Recorded by the program and not yet confirmed. */
      unconfirmed?: true;
    })
  | (JournalEventBase & { kind: "lesson"; text: string; files: string[]; nodeId?: string })
  | (JournalEventBase & {
      kind: "milestone";
      iterationId: string;
      label: string;
      nodeIds: string[];
      commitSha?: string;
    })
  | (JournalEventBase & {
      kind: "signoff";
      action: "accepted" | "rework";
      nodeId: string;
      title: string;
      note?: string;
      noteScope?: NoteScope;
    });

export interface JournalEntry {
  event: JournalEvent;
  retracted?: { retractId: string; at: string; reason?: string };
  resolvedBy?: string;
}

export interface ResumeBrief {
  branch?: string;
  progress: { accepted: number; done: number; total: number };
  nextStep: { nodeId?: string; text: string };
  pendingDecisions: Array<{ id: string; nodeId: string; statement: string }>;
  repeatedFailures: Array<{ cmd: string; count: number }>;
  warnings: string[];
}

export interface MemoryDelivery {
  terminal: string;
  label: string;
  installed: "project" | "global" | null;
  outdated: boolean;
  installCommand: string;
  /** Only known for the last seven days. */
  lastDeliveredAt?: string;
}

export interface JournalResponse {
  /** Missing when the server is older than this page. */
  delivery?: MemoryDelivery[];
  brief: ResumeBrief | null;
  /** Newest first; may be fewer than `total`. */
  entries: JournalEntry[];
  total: number;
}

export interface RelatedMemoryItem {
  kind: "delivered" | "in_progress" | "rework" | "failed_attempt" | "lesson";
  id: string;
  origin: "node" | "request" | "journal";
  title: string;
  detail?: string;
  at?: string;
  nodeId?: string;
  score: number;
  resolved?: boolean;
  maybeOutdated?: boolean;
}

// Standing rules (mirrors src/server/ruleTable.ts).

export interface RuleVersion {
  id: string;
  at: string;
  source: "human" | "agent" | "system";
  status: "active" | "retired" | "suggested";
  title: string;
  text: string;
  /** Empty means the whole project. */
  paths: string[];
  notFor?: string;
  quote?: string;
  forbid?: string[];
  reason?: string;
}

export interface RuleView {
  ruleId: string;
  /** The number people see, such as REQ-004. */
  label: string;
  /** Sent back with a change, so that nothing newer is overwritten. */
  base: string;
  current: RuleVersion;
  replacedBy?: string;
  isInForce: boolean;
  isUnsorted: boolean;
  /** Whoever wrote the repository made it, not the owner. */
  cameWithRepository?: true;
  conflicts: RuleVersion[];
}

export interface RecentChange {
  ruleId: string;
  label: string;
  base: string;
  before?: RuleVersion;
  after: RuleVersion;
  merged: { label: string; text: string }[];
  versionIds: string[];
  hasLeftPlan?: true;
}

export interface DeadEnd {
  id: string;
  at: string;
  text: string;
  reason?: string;
  files: string[];
  unconfirmed?: true;
}

export interface OldLesson {
  id: string;
  at: string;
  text: string;
  files: string[];
}

export interface RuleTable {
  rules: RuleView[];
  recent: RecentChange[];
  forgotten: { label: string; text: string; at: string }[];
  deadEnds: DeadEnd[];
  oldLessons: OldLesson[];
  maxChars: number;
  warnings: string[];
}

// Examples (mirrors src/engine/exampleCheck.ts, exampleViews.ts and milestoneChecks.ts).

export interface Expectation {
  exitCode?: number;
  status?: number;
  /** The whole output. "" means: prints nothing. */
  equals?: string;
  contains?: string[];
  excludes?: string[];
  json?: unknown;
  stderr?: string[];
}

export interface CommandCheck {
  run: string;
  prepare?: string;
  input?: string;
  timeoutSec?: number;
  expect: Expectation;
}

export interface HttpCheck {
  serve: string;
  prepare?: string;
  port?: number;
  request: { method: string; path: string; headers?: Record<string, string>; body?: unknown };
  timeoutSec?: number;
  expect: Expectation;
}

export type ExampleCheck = CommandCheck | HttpCheck;

export interface ExampleVersionView {
  title: string;
  check: ExampleCheck;
  contentId: string;
  /** Without it, passing only means that it ran. */
  showsResult: boolean;
  state: "passed" | "failed" | "cannot-run" | "changed" | "not-run";
  /** Other code changed since it passed. */
  isEarlier?: true;
  lastFailed?: true;
  isUnstable?: true;
  /** Nobody can tell whether the code changed since. */
  isUnchecked?: true;
  result?: {
    at: string;
    outcome: "passed" | "failed" | "cannot-run";
    output: string;
    /** The end of the error output of a run that passed. */
    errors?: string;
    explanation?: string;
  };
  /** What it looked like before it was fixed. */
  caught?: { at: string; output: string; explanation?: string };
  /** The last attempt that said nothing about the code. */
  blocked?: { at: string; explanation: string };
}

export interface ExampleView extends ExampleVersionView {
  exampleId: string;
  label: string;
  /** Sent back with a change, so that nothing newer is overwritten. */
  base: string;
  kind: "command" | "http";
  isConfirmed: boolean;
  isRetired: boolean;
  paths: string[];
  about?: { nodeId: string; title: string };
  /** Guards this worktree; otherwise `madeIn` says where it comes from. */
  counts: boolean;
  madeIn?: string;
  /** Another wording of a confirmed example that waits for the owner. */
  proposal?: ExampleVersionView & { quote?: string };
  rules: Array<{ label: string; hasChanged: boolean }>;
  runsByItself: boolean;
  whyNot?:
    | "unconfirmed"
    | "manual"
    | "touches"
    | "writes"
    | "not-repeatable"
    | "holds-secret"
    | "never-asked"
    | "no-git";
  files?: string[];
  /** Holds generated files, and nothing in the example makes new ones. */
  buildFolder?: string;
  isBroken: boolean;
  advice?:
    | "fix"
    | "wording-waits"
    | "sent-back"
    | "rule-changed"
    | "unconfirmed"
    | "cannot-run"
    | "unchecked";
  /** sent-back: what the owner asked for after confirming it. */
  said?: string;
}

/** What the checks of a milestone say. */
export interface CheckLine {
  level:
    | "failed"
    | "cannot-run"
    | "changed"
    | "not-run"
    | "examples"
    | "self"
    | "unconfirmed"
    | "none"
    | "not-started"
    | "elsewhere";
  passed: number;
  total: number;
  /** elsewhere: the branch it was made on. */
  madeIn?: string;
  lastFailed?: true;
  willRerun?: true;
  isEarlier?: true;
  /** What failed or cannot run. */
  culprits?: string[];
  /** cannot-run: what this worktree lacks, when nothing else is in the way. */
  lacks?: string[];
}

// What needs the owner, and the cards (mirrors src/engine/attention.ts, cards.ts and baseline.ts).

export type AttentionItem =
  /** Finished work that fails now. What fails for the same reason is one item. */
  | {
      kind: "failing";
      nodeId: string;
      title: string;
      culprits: string[];
      /** More milestones that fail for it. */
      others: Array<{ nodeId: string; title: string }>;
    }
  /** Any other confirmed example that does not do its job. */
  | {
      kind: "broken";
      exampleId: string;
      label: string;
      title: string;
      advice?: ExampleView["advice"];
    }
  /** An AI was sent out and did not do it, and nothing newer says otherwise. */
  | {
      kind: "task";
      requestId: string;
      /** Missing for one about the project as a whole. */
      nodeId?: string;
      title: string;
      /** More milestones it went out for. */
      others: Array<{ nodeId: string; title: string }>;
      /** It was to write the plan. */
      isPlan?: true;
      runner: string;
      /** The last thing it printed. */
      reason: string;
    }
  | { kind: "decide"; nodeId: string; title: string; questions: number }
  | { kind: "conflict"; ruleId: string; label: string; title: string }
  | { kind: "lost"; eventId: string; title: string }
  | {
      kind: "review";
      nodeId: string;
      title: string;
      /** It was sent back and is done again. */
      isRecheck: boolean;
      examples: string[];
    }
  /** Another wording for what the owner confirmed. */
  | { kind: "example"; exampleId: string };

export interface Attention {
  now: AttentionItem[];
  later: {
    ruleChanges: string[];
    forgotten: string[];
    deadEnds: string[];
    /** They guard the project without the owner having confirmed them. */
    examples: string[];
  };
}

/** What hangs on a card, by id. */
export interface Attached {
  rules: string[];
  deadEnds: string[];
  examples: string[];
}

/** A part of the project that no milestone covers. */
export interface AreaCard {
  id: string;
  name: string;
  paths: string[];
  /** The owner named it or put it together. */
  isNamed: boolean;
  /** Sent back with a change, so that nothing newer is overwritten. */
  base: string;
  attached: Attached;
  checks: CheckLine;
  changedFiles: string[];
}

export interface CardsView {
  milestones: Record<string, Attached>;
  project: Attached & { checks: CheckLine };
  areas: AreaCard[];
}

export interface Baseline {
  packages: Array<{ path: string; name: string; manifest: string }>;
  hotFiles: Array<{ path: string; commits: number }>;
  commands: Array<{
    command: string;
    /** What it executes, as the project defines it. */
    runs: string;
    from: string;
    changesFiles: boolean;
  }>;
  /** Files with rules that each AI tool reads by itself. */
  ruleFiles: string[];
  fileCount: number;
  /** Number of files that are on no card. This and the next are missing on an older server. */
  uncovered?: number;
  /** Folders that hold only new files and touch no card. */
  newFolders?: string[];
  /** A plan in Markdown to go on with. Only there while the project has no other. */
  plan?: { path: string; tasks: number; command: string };
}
