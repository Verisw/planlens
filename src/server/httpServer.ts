import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, type FSWatcher, readFileSync, statSync, watch } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Newest records sent to the workbench; `planlens memory list --all` shows the rest. */
const JOURNAL_PAGE_SIZE = 300;

import { hasFailed } from "../engine/attribution.js";
import { emptyBaseline, readProjectBaseline } from "../engine/baseline.js";
import { withCheckTurn } from "../engine/checkTurn.js";
import { INSTALL_RECORDS, readCode, removeLeftovers } from "../engine/codeHash.js";
import {
  buildProjectContextSnapshot,
  type CompiledContextPacket,
  defaultProjectContextConfig,
  listUnreadableRules,
  loadProjectContextConfig,
  type ProjectContextConfig,
  saveProjectContextConfig,
  syncContextPackToDisk,
  validateProjectContextConfig,
  writeIterationArchive,
} from "../engine/contextManager.js";
import type { Crew } from "../engine/crews.js";
import {
  commitLocalDelivery,
  describeUnsettled,
  getDeliveryStatus,
  isDeliverable,
} from "../engine/delivery.js";
import {
  applyDemoReview,
  createDemoSnapshot,
  createDemoWork,
  getDemoDiff,
} from "../engine/demoData.js";
import { type ExampleItem, runExamples } from "../engine/exampleRunner.js";
import { FAILURES_FOLDER } from "../engine/failedApproach.js";
import { describeRework, type FeedbackLocale, formatReviewFeedback } from "../engine/feedback.js";
import { LockBusyError } from "../engine/fileStore.js";
import {
  announceService,
  askService,
  computeWorkspaceId,
  describeFleetServer,
  describeSilentServer,
  isPidAlive,
  listFleetEntries,
  pickAgentFolders,
  queryFleetStatus,
  toProblem,
  unregisterFleetServer,
  type Withdraw,
} from "../engine/fleetRegistry.js";
import { keepRecordsPrivate } from "../engine/gitExclude.js";
import {
  type ChangedFileInfo,
  getBranchMergeBase,
  getFileDiff,
  getHeadSha,
} from "../engine/gitInspector.js";
import { listHookInstalls } from "../engine/hookInstall.js";
import { appendJournalEvents, readJournal } from "../engine/journal.js";
import { maskKnownSecrets, maskKnownSecretsDeep } from "../engine/knownSecrets.js";
import { findMapGap } from "../engine/mapGap.js";
import { addProjectMemory, copyHookInstalls, findMemorySource } from "../engine/newWorktree.js";
import {
  activateOrcaWorktree,
  bootstrapLocalGitFolder,
  closeOrcaTerminal,
  createOrcaWorktree,
  getOrcaAgentModels,
  getOrcaSnapshot,
  launchOrcaAgent,
  normalizeFsPath,
  ServiceBusyError,
  spawnPlanlensWorker,
} from "../engine/orca.js";
import { type FoundWork, findWork, listNestedWorktrees, placeWork } from "../engine/otherWork.js";
import { explainFileError } from "../engine/planProblem.js";
import {
  isAnsweredByAcceptance,
  maintainProjectMemory,
  nextIterationIndex,
  settleRequests,
} from "../engine/projectMemory.js";
import {
  CHECKS_FOLDER,
  hasQueuedChecks,
  mayRunExamples,
  queueChangedFiles,
  queueChecks,
  runQueuedChecks,
} from "../engine/queuedChecks.js";
import type { ReconciledNode, WorkbenchSnapshot } from "../engine/reconciler.js";
import { findRelatedMemory, renderTaskHistory } from "../engine/relatedMemory.js";
import { buildResumeBrief } from "../engine/resume.js";
import {
  listNotStarted,
  noteFiles,
  type ReviewChanges,
  ReviewConflictError,
  ReviewNotRecordedError,
  saveReview,
} from "../engine/reviewSave.js";
import { markSeen } from "../engine/ruleStore.js";
import {
  appendRequirementNodeToBlueprint,
  buildFeedbackPrompt,
  buildMapPrompt,
  buildNodeDispatchPrompt,
  buildRequirementPrompt,
  listAvailableRunners,
  listLeftOutRunners,
  loadOwnRequests,
  loadRequests,
  patchRequest,
  type RequirementRelationType,
  type RequirementRequest,
  type ResolvedRunner,
  resolveExecutable,
  resolveRunnerById,
  spawnCliRunner,
  updateRequests,
  upsertRequest,
  validateModelId,
} from "../engine/runners.js";
import {
  atomicWriteText,
  type Blueprint,
  type BlueprintIteration,
  hashStatement,
  type NodeSignoff,
  type ReviewAction,
  type ReviewFile,
  type ReviewOverallStatus,
} from "../engine/schema.js";
import { explainScopeDriftFile } from "../engine/scopeDriftExplainer.js";
import { redactSecrets } from "../engine/secretPatterns.js";
import { isPlanlensOnPath, planlensCommand } from "../engine/selfCommand.js";
import { isAgentAtWork, listDeliveries, SESSIONS_FOLDER } from "../engine/sessionState.js";
import { isPartOfFullRun } from "../engine/standing.js";
import { findPlanInWork, HOUSEKEEPING } from "../engine/tasks.js";
import { runVerification } from "../engine/verifier.js";
import {
  loadBlueprintFromDisk,
  loadWorkspaceSnapshot,
  type ProjectSnapshot,
  updateBlueprintFile,
  WorkspaceFileError,
  withoutStarter,
} from "../engine/workspace.js";
import { changeArea } from "./areaChange.js";
import { changeExampleTable, loadExampleTable } from "./exampleTable.js";
import { showLive } from "./liveOutput.js";
import { type Answer, changeDeadEnd, changeRule, EMPTY_TABLE, loadRuleTable } from "./ruleTable.js";

const BIND_HOST = "127.0.0.1";
const DEFAULT_PORT = 4310;
const MAX_PORT_ATTEMPTS = 20;
const MAX_BODY_BYTES = 1024 * 1024;
const WATCH_DEBOUNCE_MS = 150;
/** The longest a change waits for the ones after it. More where something writes all the time. */
const WATCH_LIMIT_MS = 1_000;
const RESTLESS_LIMIT_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const MAX_ACTIVITY_ENTRIES = 30;

const ALLOWED_HOST_RE = /^(127\.0\.0\.1|localhost)(:\d+)?$/;
const ALLOWED_ORIGIN_HOSTNAMES = new Set(["127.0.0.1", "localhost"]);
/** Changes the command line makes itself. Every other one has to come from the page. */
const ORIGINLESS_PATHS = new Set(["/api/activity"]);
const VALID_REVIEW_ACTIONS = new Set<ReviewAction>(["approve", "override", "reject"]);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const MISSING_UI_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>PlanLens</title>
    <style>
      body { font-family: system-ui, sans-serif; max-width: 640px; margin: 48px auto; padding: 0 24px; line-height: 1.5; color: #1f2937; }
      code { background: #f3f4f6; padding: 2px 6px; border-radius: 4px; }
    </style>
  </head>
  <body>
    <h1>PlanLens Server Running</h1>
    <p>The UI bundle has not been built yet. Run <code>npm run build:ui</code> inside <code>planlens/</code> to build <code>dist-ui/</code>.</p>
    <p>API endpoints remain available at <code>/api/state</code>, <code>/api/diff</code>, and <code>/api/events</code>.</p>
  </body>
</html>
`;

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
  /** A check nobody asked for; `message` is its name. */
  isAuto?: true;
}

export interface ReviewSubmissionEvent {
  submissionId: string;
  submittedAt: string;
  overallStatus: ReviewOverallStatus;
  locale: FeedbackLocale;
  review: ReviewFile;
  feedbackMarkdown: string;
  feedbackPath?: string;
  deliveredToWaiters: number;
  summary: WorkbenchSnapshot["summary"];
}

export interface RequestSubmissionEvent {
  request: RequirementRequest;
  prompt: string;
  promptPath: string;
  deliveredToWaiters: number;
}

/** What happened to feedback after the verdicts in it were saved. */
interface FeedbackDispatch {
  status: "waiting_terminal" | "sent" | "inbox" | "blocked" | "failed";
  runnerLabel?: string;
  requestId?: string;
  reason?: string;
}

export { computeWorkspaceId };

export interface WorkspaceInfo {
  id: string;
  cwd: string;
  name: string;
}

export interface LiveServerState {
  terminalWaiterCount: number;
  /** An AI is writing the plan. */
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

export interface ServerOptions {
  cwd: string;
  port?: number;
  demo?: boolean;
  readonly?: boolean;
  planPath?: string;
  uiDistDir?: string;
  onReviewSubmitted?: (event: ReviewSubmissionEvent) => void;
  onActivity?: (event: ActivityEvent) => void;
  onSelfDetach?: () => void;
  disableAutoVerify?: boolean;
  /** For tests: how long the code has to stay the same before checks run by themselves. */
  autoVerifyQuietMs?: number;
  /** Whether the computer has too much to do for checks that nobody waits for. */
  isBusy?: () => boolean;
  /** For tests: how long another project may take to answer. */
  peerLimitMs?: number;
}

export interface PlanlensServer {
  url: string;
  port: number;
  /** `isWanted`: \`planlens up\` is to start it again. */
  close(options?: { isWanted?: boolean }): Promise<void>;
}

/** With a `code`, the page says it in the language of its reader; `detail` fills in what it is about. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

/** What went wrong, for whoever asked. */
function describeFailure(cwd: string, err: unknown): { status: number; body: object } {
  const error = err instanceof Error ? err.message : "Internal server error";
  if (err instanceof HttpError) {
    const { status, code, detail } = err;
    return { status, body: { error, code, detail } };
  }
  if (err instanceof WorkspaceFileError && err.code === "ENOENT") {
    return { status: 404, body: { error } };
  }
  const problem = explainFileError(cwd, err);
  if (problem) return { status: 500, body: { error, code: "FILE_UNREADABLE", ...problem } };
  return { status: 500, body: { error } };
}

function getDefaultUiDistDir(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(thisDir, "..", "..", "dist-ui");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": Buffer.byteLength(body, "utf8"),
  });
  res.end(body);
}

/** Refuse work that would go out without some of the rules; `forceDispatch` overrides. */
function sendUnreadableRules(
  res: http.ServerResponse,
  unreadable: string[],
  locale: "zh" | "en",
): void {
  const files = unreadable.join("\n");
  sendJson(res, 409, {
    code: "CONTEXT_RULES_UNREADABLE",
    error:
      locale === "zh"
        ? `有的规矩读不出来，AI 会拿不到。请先修好这些文件：\n${files}`
        : `Some rules cannot be read, so agents would miss them. Fix these files first:\n${files}`,
  });
}

function sendHtml(res: http.ServerResponse, status: number, html: string, headOnly: boolean): void {
  const buf = Buffer.from(html, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": buf.length,
  });
  res.end(headOnly ? undefined : buf);
}

/** `boundPort` is given for requests that change something. */
function validateHostAndOrigin(
  req: http.IncomingMessage,
  { pathname, locale, boundPort }: { pathname: string; locale: "zh" | "en"; boundPort?: number },
): void {
  const host = req.headers.host;
  if (typeof host !== "string" || !ALLOWED_HOST_RE.test(host)) {
    throw new HttpError(403, "Forbidden Host header");
  }

  // Browsers leave out Origin when another site merely loads an address of this server.
  if (req.headers["sec-fetch-site"] === "cross-site") {
    throw new HttpError(403, "Forbidden cross-site request");
  }

  const origin = req.headers.origin;
  const isFromPage = origin !== undefined || req.headers["sec-fetch-site"] === "same-origin";
  if (boundPort !== undefined && !ORIGINLESS_PATHS.has(pathname) && !isFromPage) {
    // Not proof, but it keeps an agent from accepting its own work with a plain `curl`.
    throw new HttpError(
      403,
      locale === "en"
        ? "This is done by the owner on the PlanLens page, not by calling the API."
        : "这一步要负责人在 PlanLens 网页上操作，不能直接调接口。",
    );
  }
  if (origin !== undefined) {
    if (typeof origin !== "string" || origin.length === 0) {
      throw new HttpError(403, "Forbidden Origin header");
    }
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new HttpError(403, "Forbidden Origin header");
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !ALLOWED_ORIGIN_HOSTNAMES.has(parsed.hostname)
    ) {
      throw new HttpError(403, "Forbidden Origin header");
    }
    if (boundPort !== undefined) {
      const originPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
      if (originPort !== String(boundPort)) {
        throw new HttpError(403, "Forbidden Origin port");
      }
    }
  }
}

function isSafeRelativeRepoPath(cwd: string, filePath: string): boolean {
  if (filePath.length === 0 || filePath.includes("\0")) {
    return false;
  }
  if (
    path.isAbsolute(filePath) ||
    path.posix.isAbsolute(filePath) ||
    path.win32.isAbsolute(filePath) ||
    /^[a-zA-Z]:/.test(filePath)
  ) {
    return false;
  }
  const segments = filePath.split(/[\\/]/);
  if (segments.some((seg) => seg === "..")) {
    return false;
  }
  const root = path.resolve(cwd);
  const resolved = path.resolve(root, filePath);
  const rel = path.relative(root, resolved);
  return !(rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        fail(new HttpError(413, "Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (text.length === 0) {
        reject(new HttpError(400, "Empty JSON request body"));
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new HttpError(400, "Invalid JSON request body"));
      }
    });

    req.on("error", (err) => {
      fail(err);
    });
  });
}

function buildAssumptionLookup(
  blueprint: Blueprint,
): Map<string, { nodeId: string; statementHash: string }> {
  const lookup = new Map<string, { nodeId: string; statementHash: string }>();
  for (const node of blueprint.nodes) {
    for (const assumption of node.assumptions ?? []) {
      lookup.set(assumption.id, {
        nodeId: node.id,
        statementHash: hashStatement(assumption.statement),
      });
    }
  }
  return lookup;
}

function expandHomePath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

async function pickLocalFolderNative(): Promise<{
  path: string | null;
  cancelled?: boolean;
  supported: boolean;
}> {
  const promptTitle = "Select a project folder for PlanLens";
  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        ["-e", `POSIX path of (choose folder with prompt "${promptTitle}")`],
        { timeout: 60_000, shell: false },
      );
      const raw = stdout.trim();
      if (!raw) return { path: null, cancelled: true, supported: true };
      const cleaned = raw.length > 1 ? raw.replace(/\/+$/, "") : raw;
      return { path: cleaned, supported: true };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/user canceled|-128/i.test(msg)) {
        return { path: null, cancelled: true, supported: true };
      }
      return { path: null, supported: false };
    }
  }

  if (process.platform === "linux") {
    const zenity = resolveExecutable("zenity");
    if (zenity) {
      try {
        const { stdout } = await execFileAsync(
          zenity,
          ["--file-selection", "--directory", `--title=${promptTitle}`],
          { timeout: 60_000, shell: false },
        );
        const cleaned = stdout.trim();
        return cleaned
          ? { path: cleaned, supported: true }
          : { path: null, cancelled: true, supported: true };
      } catch (err: unknown) {
        const code = (err as { code?: number })?.code;
        if (code === 1) return { path: null, cancelled: true, supported: true };
        return { path: null, supported: false };
      }
    }
    const kdialog = resolveExecutable("kdialog");
    if (kdialog) {
      try {
        const { stdout } = await execFileAsync(
          kdialog,
          ["--getexistingdirectory", os.homedir(), "--title", promptTitle],
          { timeout: 60_000, shell: false },
        );
        const cleaned = stdout.trim();
        return cleaned
          ? { path: cleaned, supported: true }
          : { path: null, cancelled: true, supported: true };
      } catch (err: unknown) {
        const code = (err as { code?: number })?.code;
        if (code === 1) return { path: null, cancelled: true, supported: true };
        return { path: null, supported: false };
      }
    }
    return { path: null, supported: false };
  }

  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-STA",
          "-Command",
          `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = '${promptTitle}'; if ($f.ShowDialog() -eq 'OK') { Write-Output $f.SelectedPath }`,
        ],
        { timeout: 60_000, shell: false },
      );
      const cleaned = stdout.trim();
      return cleaned
        ? { path: cleaned, supported: true }
        : { path: null, cancelled: true, supported: true };
    } catch {
      return { path: null, supported: false };
    }
  }

  return { path: null, supported: false };
}

function parseOptionalModel(raw: unknown): string | undefined {
  try {
    return validateModelId(raw);
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new HttpError(400, reason, "BAD_MODEL", String(raw));
  }
}

interface ReviewRequest extends ReviewChanges {
  submitToTerminal?: boolean;
  locale?: FeedbackLocale;
  dispatchRunnerId?: string;
  dispatchModel?: string;
}

/** When the page last loaded the review. Pages from before this check leave it out. */
function parseSeenAt(item: Record<string, unknown>, field: string): { seenAt?: string | null } {
  const { seenAt } = item;
  if (seenAt === undefined) return {};
  if (seenAt === null) return { seenAt };
  if (typeof seenAt !== "string" || Number.isNaN(Date.parse(seenAt))) {
    throw new HttpError(400, `Invalid ${field}.seenAt: expected a time or null`);
  }
  return { seenAt };
}

/** Answers a save that wrote nothing. False when the error is about something else. */
function sendUnsavedReview(res: http.ServerResponse, err: unknown): boolean {
  if (err instanceof ReviewConflictError) {
    const { message, conflicts } = err;
    sendJson(res, 409, { code: "REVIEW_CONFLICT", error: message, conflicts });
  } else if (err instanceof ReviewNotRecordedError) {
    sendJson(res, 500, { code: "REVIEW_NOT_RECORDED", error: err.message });
  } else if (err instanceof LockBusyError) {
    sendJson(res, 503, { code: "REVIEW_BUSY", error: err.message });
  } else {
    return false;
  }
  return true;
}

function parseReviewPayload(body: unknown, blueprint: Blueprint): ReviewRequest {
  if (!isRecord(body)) {
    throw new HttpError(400, "Invalid review payload: expected JSON object");
  }
  if (!Array.isArray(body.decisions)) {
    throw new HttpError(400, "Invalid review payload: expected decisions array");
  }
  if (body.generalNotes !== undefined && typeof body.generalNotes !== "string") {
    throw new HttpError(400, "Invalid review payload: generalNotes must be a string");
  }
  if (body.submitToTerminal !== undefined && typeof body.submitToTerminal !== "boolean") {
    throw new HttpError(400, "Invalid review payload: submitToTerminal must be a boolean");
  }
  if (body.locale !== undefined && body.locale !== "en" && body.locale !== "zh") {
    throw new HttpError(400, 'Invalid review payload: locale must be "en" or "zh"');
  }
  if (body.dispatchRunnerId !== undefined && typeof body.dispatchRunnerId !== "string") {
    throw new HttpError(400, "Invalid review payload: dispatchRunnerId must be a string");
  }
  const dispatchModel = parseOptionalModel(body.dispatchModel);

  const lookup = buildAssumptionLookup(blueprint);
  const decisions = body.decisions.map((item, idx) => {
    if (!isRecord(item)) {
      throw new HttpError(400, `Invalid decisions[${idx}]: expected object`);
    }
    if (typeof item.assumptionId !== "string" || item.assumptionId.trim().length === 0) {
      throw new HttpError(400, `Invalid decisions[${idx}].assumptionId: expected non-empty string`);
    }
    if (typeof item.action !== "string" || !VALID_REVIEW_ACTIONS.has(item.action as ReviewAction)) {
      throw new HttpError(
        400,
        `Invalid decisions[${idx}].action: expected "approve", "override", or "reject"`,
      );
    }
    if (item.selectedOption !== undefined && typeof item.selectedOption !== "string") {
      throw new HttpError(400, `Invalid decisions[${idx}].selectedOption: expected string`);
    }
    if (item.note !== undefined && typeof item.note !== "string") {
      throw new HttpError(400, `Invalid decisions[${idx}].note: expected string`);
    }

    const fallback = lookup.get(item.assumptionId);
    const nodeId =
      typeof item.nodeId === "string" && item.nodeId.trim().length > 0
        ? item.nodeId
        : fallback?.nodeId;
    const statementHash =
      typeof item.statementHash === "string" && item.statementHash.trim().length > 0
        ? item.statementHash
        : fallback?.statementHash;

    if (!nodeId || !statementHash) {
      throw new HttpError(
        400,
        `Unknown assumptionId "${item.assumptionId}" and missing nodeId/statementHash`,
      );
    }

    const decision: ReviewChanges["decisions"][number] = {
      assumptionId: item.assumptionId,
      nodeId,
      statementHash,
      action: item.action as ReviewAction,
      ...parseSeenAt(item, `decisions[${idx}]`),
    };
    if (item.selectedOption !== undefined) {
      decision.selectedOption = redactSecrets(item.selectedOption);
    }
    if (item.note !== undefined) {
      decision.note = redactSecrets(item.note);
    }
    return decision;
  });

  let nodeSignoffs: ReviewChanges["nodeSignoffs"];
  if (body.nodeSignoffs !== undefined) {
    if (!Array.isArray(body.nodeSignoffs)) {
      throw new HttpError(400, "Invalid review payload: nodeSignoffs must be an array");
    }
    nodeSignoffs = body.nodeSignoffs.map((item, idx) => {
      if (!isRecord(item)) {
        throw new HttpError(400, `Invalid nodeSignoffs[${idx}]: expected object`);
      }
      if (typeof item.nodeId !== "string" || !item.nodeId.trim()) {
        throw new HttpError(400, `Invalid nodeSignoffs[${idx}].nodeId: expected a milestone id`);
      }
      if (item.action !== "accepted" && item.action !== "rework") {
        throw new HttpError(
          400,
          `Invalid nodeSignoffs[${idx}].action: expected "accepted" or "rework"`,
        );
      }
      if (item.note !== undefined && typeof item.note !== "string") {
        throw new HttpError(400, `Invalid nodeSignoffs[${idx}].note: expected string`);
      }
      const { noteScope } = item;
      if (noteScope !== undefined && noteScope !== "standing" && noteScope !== "once") {
        throw new HttpError(
          400,
          `Invalid nodeSignoffs[${idx}].noteScope: expected "standing" or "once"`,
        );
      }
      const signoff: NodeSignoff & { seenAt?: string | null } = {
        ...parseSeenAt(item, `nodeSignoffs[${idx}]`),
        nodeId: item.nodeId.trim(),
        action: item.action,
        updatedAt:
          typeof item.updatedAt === "string" && item.updatedAt.trim().length > 0
            ? item.updatedAt.trim()
            : new Date().toISOString(),
      };
      if (typeof item.note === "string" && item.note.length > 0) {
        signoff.note = redactSecrets(item.note);
      }
      if (noteScope) signoff.noteScope = noteScope;
      return signoff;
    });
  }

  let clearNodeSignoffs: ReviewChanges["clearNodeSignoffs"];
  if (body.clearNodeSignoffs !== undefined) {
    if (!Array.isArray(body.clearNodeSignoffs)) {
      throw new HttpError(400, "Invalid clearNodeSignoffs: expected an array");
    }
    clearNodeSignoffs = body.clearNodeSignoffs.map((item, idx) => {
      const entry = typeof item === "string" ? { nodeId: item } : item;
      if (!isRecord(entry) || typeof entry.nodeId !== "string" || !entry.nodeId.trim()) {
        throw new HttpError(400, `Invalid clearNodeSignoffs[${idx}]: expected a milestone id`);
      }
      return { nodeId: entry.nodeId.trim(), ...parseSeenAt(entry, `clearNodeSignoffs[${idx}]`) };
    });
  }

  const result: ReviewRequest = { decisions };
  if (nodeSignoffs !== undefined) {
    result.nodeSignoffs = nodeSignoffs;
  }
  if (clearNodeSignoffs !== undefined && clearNodeSignoffs.length > 0) {
    result.clearNodeSignoffs = clearNodeSignoffs;
  }
  if (typeof body.generalNotes === "string") {
    result.generalNotes = redactSecrets(body.generalNotes);
  }
  if (typeof body.seenGeneralNotes === "string") {
    result.seenGeneralNotes = body.seenGeneralNotes;
  }
  if (typeof body.submitToTerminal === "boolean") {
    result.submitToTerminal = body.submitToTerminal;
  }
  if (body.locale === "en" || body.locale === "zh") {
    result.locale = body.locale;
  }
  if (typeof body.dispatchRunnerId === "string" && body.dispatchRunnerId.trim().length > 0) {
    result.dispatchRunnerId = body.dispatchRunnerId.trim();
  }
  if (dispatchModel) {
    result.dispatchModel = dispatchModel;
  }
  return result;
}

function shouldIgnoreWatchPath(rawRelPath: string): boolean {
  const rel = rawRelPath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  if (rel.length === 0) return true;
  // Test tools write in there at every run. Only an install is news: a check may have waited for it.
  const packages = /(?:^|\/)node_modules(?:\/(.*))?$/.exec(rel);
  if (packages) return !INSTALL_RECORDS.includes(packages[1] ?? "");
  if (
    rel === "dist" ||
    rel.startsWith("dist/") ||
    rel === "dist-ui" ||
    rel.startsWith("dist-ui/") ||
    rel === ".git/objects" ||
    rel.startsWith(".git/objects/") ||
    rel === ".git/logs" ||
    rel.startsWith(".git/logs/") ||
    rel === ".git/COMMIT_EDITMSG" ||
    rel === ".git/FETCH_HEAD" ||
    rel === ".git/ORIG_HEAD" ||
    // The folder itself changes when the first session folder appears; its files still count.
    rel === path.posix.dirname(SESSIONS_FOLDER) ||
    rel === SESSIONS_FOLDER ||
    rel.startsWith(`${SESSIONS_FOLDER}/`) ||
    rel === CHECKS_FOLDER ||
    rel.startsWith(`${CHECKS_FOLDER}/`) ||
    rel === FAILURES_FOLDER ||
    rel.startsWith(`${FAILURES_FOLDER}/`) ||
    /^\.planlens\/check-[^/]*\.json$/.test(rel) ||
    rel === ".planlens/review-feedback.md" ||
    rel === ".planlens/context-pack.md" ||
    rel === ".planlens/server.json" ||
    /^\.(?:git|planlens)\/.*\.lock$/.test(rel)
  ) {
    return true;
  }
  if (rel.includes(".tmp") || rel.endsWith(".swp") || rel.endsWith(".swo") || rel.endsWith("~")) {
    return true;
  }
  return false;
}

const ALLOWED_ARTIFACT_EXTS = new Map<string, string>([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);
/** Someone asked for this check and can watch it, so it gets longer than one that runs by itself. */
const REQUESTED_CHECK_LIMIT_MS = 30 * 60 * 1000;
/** How long the code has to stay the same before checks run by themselves. */
const AUTO_VERIFY_QUIET_MS = 60_000;
/** With more work than this for each processor, checks nobody waits for would only get in the way. */
const BUSY_LOAD = 3;
/** Checks can also write a file under another name each time, which looks like somebody's work. */
const MAX_ROUNDS_IN_A_ROW = 5;
/** How often it looks what is done in other worktrees, whose files it does not watch. */
const LOOK_ELSEWHERE_MS = 60_000;
/** How long another project may take to answer before the overview gives up on it. */
const PEER_READ_LIMIT_MS = 20_000;

function serveStatic(
  res: http.ServerResponse,
  uiDistDir: string,
  rawPathname: string,
  headOnly: boolean,
): void {
  let pathname: string;
  try {
    pathname = decodeURIComponent(rawPathname);
  } catch {
    sendJson(res, 400, { error: "Malformed request path" });
    return;
  }

  if (pathname.includes("\0")) {
    sendJson(res, 400, { error: "Invalid request path" });
    return;
  }

  const root = path.resolve(uiDistDir);
  const relativeRequest = pathname.replace(/^\/+/, "") || "index.html";
  const candidate = path.resolve(root, relativeRequest);
  const rel = path.relative(root, candidate);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  if (existsSync(candidate)) {
    try {
      const stats = statSync(candidate);
      if (stats.isFile()) {
        const ext = path.extname(candidate).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
        const content = readFileSync(candidate);
        res.writeHead(200, {
          "Content-Type": contentType,
          "X-Content-Type-Options": "nosniff",
          "Content-Length": content.length,
        });
        res.end(headOnly ? undefined : content);
        return;
      }
    } catch {
      // Fall through to SPA fallback below
    }
  }

  const indexPath = path.join(root, "index.html");
  if (existsSync(indexPath)) {
    const content = readFileSync(indexPath);
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Content-Length": content.length,
    });
    res.end(headOnly ? undefined : content);
    return;
  }

  sendHtml(res, 200, MISSING_UI_HTML, headOnly);
}

function listenWithRetry(server: http.Server, preferredPort: number | undefined): Promise<number> {
  if (preferredPort === 0) {
    return new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener("error", onError);
        const addr = server.address() as AddressInfo;
        resolve(addr.port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(0, BIND_HOST);
    });
  }

  const startPort = preferredPort ?? DEFAULT_PORT;
  return new Promise((resolve, reject) => {
    let attempt = 0;

    const tryListen = () => {
      const candidatePort = startPort + attempt;
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener("listening", onListening);
        if (err.code === "EADDRINUSE" && attempt + 1 < MAX_PORT_ATTEMPTS) {
          attempt += 1;
          tryListen();
          return;
        }
        reject(err);
      };
      const onListening = () => {
        server.removeListener("error", onError);
        const addr = server.address() as AddressInfo;
        resolve(addr.port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(candidatePort, BIND_HOST);
    };

    tryListen();
  });
}

export async function startServer(options: ServerOptions): Promise<PlanlensServer> {
  const cwd = path.resolve(options.cwd);
  const demo = options.demo ?? false;
  const readonly = options.readonly ?? false;
  const planPath = options.planPath;
  const uiDistDir = options.uiDistDir ? path.resolve(options.uiDistDir) : getDefaultUiDistDir();

  let demoSnapshot: WorkbenchSnapshot | null = demo ? createDemoSnapshot() : null;
  const sseClients = new Set<http.ServerResponse>();
  const terminalClients = new Set<http.ServerResponse>();
  const recentActivity: ActivityEvent[] = [];
  let lastSubmission: LiveServerState["lastSubmission"] = null;
  const watchers: FSWatcher[] = [];
  let debounceTimer: NodeJS.Timeout | null = null;
  let changedSince = 0;
  let watchLimitMs = WATCH_LIMIT_MS;
  let pendingWatchMeta: { reason: ActivityKind; path?: string } | null = null;
  let closed = false;
  let boundPort = 0;
  const workspaceId = computeWorkspaceId(cwd);
  const workspaceInfo: WorkspaceInfo = {
    id: demo ? "demo" : workspaceId,
    cwd,
    name: path.basename(cwd) || "Project",
  };
  let withdrawService: Withdraw = () => undefined;

  /** A plan that cannot be read does not say when its map was drawn. */
  const readPlan = (): Pick<Blueprint, "mappedAt"> => {
    try {
      return loadBlueprintFromDisk(cwd, planPath);
    } catch {
      return {};
    }
  };

  const getLiveState = (): LiveServerState => ({
    terminalWaiterCount: terminalClients.size,
    recentActivity: recentActivity.slice(0, MAX_ACTIVITY_ENTRIES),
    lastSubmission,
    ...(!demo && findPlanInWork(loadOwnRequests(cwd), readPlan) ? { isPlanning: true } : {}),
  });

  const broadcastEvent = (eventName: string, data: unknown): void => {
    if (closed) return;
    const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(payload);
      } catch {
        sseClients.delete(client);
        terminalClients.delete(client);
      }
    }
  };

  const broadcastUpdate = (meta?: { reason?: string; path?: string }): void => {
    broadcastEvent("update", {
      ts: Date.now(),
      ...(meta?.reason ? { reason: meta.reason } : {}),
      ...(meta?.path ? { path: meta.path } : {}),
    });
  };

  /** Worktrees inside of this folder, whose files are no part of the project. */
  let nested: string[] = [];
  const listOtherWork = async (): Promise<{ work: FoundWork[]; crews: Crew[] }> => {
    if (demo) return { work: [], crews: [] };
    try {
      const found = await findWork(cwd, { mayNote: !readonly, withHere: true });
      nested = found.nested;
      return found;
    } catch {
      // The page is of use without it.
      return { work: [], crews: [] };
    }
  };
  /** What every open page has heard of it. */
  let toldWork = "";
  const elsewhereTimer = setInterval(() => {
    if (closed || sseClients.size === 0) return;
    void listOtherWork().then(({ work, crews }) => {
      const now = JSON.stringify([work, crews]);
      if (now !== toldWork) broadcastUpdate({ reason: "other_work" });
      toldWork = now;
    });
  }, LOOK_ELSEWHERE_MS);
  elsewhereTimer.unref?.();

  const pushActivity = (input: Omit<ActivityEvent, "id" | "ts">): ActivityEvent => {
    const event: ActivityEvent = {
      id: `${Date.now()}-${randomBytes(3).toString("hex")}`,
      ts: new Date().toISOString(),
      ...input,
    };
    recentActivity.unshift(event);
    if (recentActivity.length > MAX_ACTIVITY_ENTRIES) {
      recentActivity.length = MAX_ACTIVITY_ENTRIES;
    }
    try {
      options.onActivity?.(event);
    } catch {
      // Do not fail server request when activity callback throws
    }
    broadcastEvent("activity", event);
    return event;
  };

  const heartbeatTimer = setInterval(() => {
    if (closed) return;
    for (const client of sseClients) {
      try {
        // An event, because a page never learns of a comment: a service that hangs sends none.
        client.write("event: heartbeat\ndata: {}\n\n");
      } catch {
        sseClients.delete(client);
        terminalClients.delete(client);
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  const scheduleBroadcast = (meta?: { reason: ActivityKind; path?: string }): void => {
    if (closed) return;
    if (meta) {
      if (
        !pendingWatchMeta ||
        meta.reason === "blueprint_updated" ||
        pendingWatchMeta.reason !== "blueprint_updated"
      ) {
        pendingWatchMeta = meta;
      }
    }
    if (debounceTimer) clearTimeout(debounceTimer);
    else changedSince = Date.now();
    const leftMs = changedSince + watchLimitMs - Date.now();
    const isRestless = leftMs < WATCH_DEBOUNCE_MS;
    const waitMs = isRestless ? Math.max(0, leftMs) : WATCH_DEBOUNCE_MS;
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      watchLimitMs = isRestless ? Math.min(watchLimitMs * 2, RESTLESS_LIMIT_MS) : WATCH_LIMIT_MS;
      const metaToEmit = pendingWatchMeta;
      pendingWatchMeta = null;
      // What PlanLens and git write for themselves is no work anybody did.
      const isOwnRecord = /^\.(?:git|planlens)\/(?!blueprint\.json$)/.test(metaToEmit?.path ?? "");
      if (metaToEmit?.path && !isOwnRecord) {
        pushActivity({
          kind: metaToEmit.reason,
          path: metaToEmit.path,
          message: metaToEmit.path,
        });
      }
      broadcastUpdate(metaToEmit ?? undefined);
    }, waitMs);
  };

  const stopping = new AbortController();
  let autoVerifyTimer: NodeJS.Timeout | null = null;
  let autoVerifyRun: Promise<void> | null = null;
  /** All code as it was when the server began to wait for it to stay the same. */
  let pendingCode = "";
  /** The code for which running a milestone's check by itself again would bring nothing new. */
  const settledCode = new Map<string, string>();
  /** Rounds of checks that followed each other while the code changed only as long as they ran. */
  let rounds: { code: string; count: number; files: Set<string>; isOver: boolean } | undefined;
  /** The code the examples last ran for by themselves. Once is enough, whatever came of it. */
  let examinedCode = "";
  /** The same code, by what git says it contains. */
  let examinedId: string | undefined;

  const isCode = ({ path: file }: ChangedFileInfo): boolean => !file.startsWith(".planlens/");
  /** The commit and everything that changed, or only the changes of one milestone. */
  const codeOf = ({ git }: WorkbenchSnapshot, files = git.files): string =>
    [git.headSha, ...files.filter(isCode).map((file) => `${file.path}:${file.mtimeMs}`)].join("\n");
  /** The files that differ between two states, and the commit under a name no file has. */
  const listDifferent = (one: WorkbenchSnapshot, other: WorkbenchSnapshot): string[] => {
    const [before, after] = [one, other].map(
      ({ git }) =>
        new Map<string, unknown>([
          ["", git.headSha],
          ...git.files.filter(isCode).map((file) => [file.path, file.mtimeMs] as const),
        ]),
    );
    const names = new Set([...before!.keys(), ...after!.keys()]);
    return [...names].filter((name) => before!.get(name) !== after!.get(name));
  };

  /** The code that decides whether another run of its check is news: any file can mend a failure. */
  const codeFor = (snapshot: WorkbenchSnapshot, node: ReconciledNode): string => {
    const files = hasFailed(node.latestEvidence) ? undefined : node.matchedFiles;
    // What it needs can be set or installed without any change of the code.
    return [codeOf(snapshot, files), ...(node.isSetUpAnew ? ["set up anew"] : [])].join("\n");
  };

  const isBusy = options.isBusy ?? (() => os.loadavg()[0]! > BUSY_LOAD * os.cpus().length);
  const isAutoVerifyOff = () => demo || readonly || options.disableAutoVerify || closed;

  /** Milestones whose check comes by itself. The marks tell the reader so; others lose them. */
  const listWanted = (snapshot: WorkbenchSnapshot): ReconciledNode[] =>
    snapshot.nodes.filter((node) => {
      const isSettled = settledCode.get(node.id) === codeFor(snapshot, node);
      if (isAutoVerifyOff() || isSettled) delete node.needsAutoReverify;
      // With confirmed examples this mark is about them, unless the milestone's own check failed last.
      const isOwn = node.checks.total === 0 || hasFailed(node.latestEvidence);
      if (isAutoVerifyOff() || (isSettled && isOwn)) delete node.checks.willRerun;
      return node.needsAutoReverify;
    });

  /**
   * Whether files were written since the examples last ran by themselves, and any of them may. That
   * is all that is asked for every page; git only reads the code once it stays the same.
   */
  const areExamplesWanted = (snapshot: WorkbenchSnapshot): boolean =>
    snapshot.examples !== undefined &&
    !isAutoVerifyOff() &&
    (codeOf(snapshot) !== examinedCode || hasArrival(snapshot)) &&
    mayRunExamples(cwd);

  /** Whether something was set or installed that an example may need. No code changes then. */
  const hasArrival = ({ examples = [] }: WorkbenchSnapshot): boolean =>
    examples.some(({ isSetUpAnew, runsByItself }) => runsByItself && isSetUpAnew);

  /** Undefined when it only looks new, because a build has written the same content again. */
  const findNewCode = async (snapshot: WorkbenchSnapshot): Promise<string | undefined> => {
    const id = (await readCode(cwd))?.id;
    if (id === undefined || id !== examinedId || hasArrival(snapshot)) return id;
    examinedCode = codeOf(snapshot);
    return undefined;
  };

  /** Returns the state to look at again after the next quiet period. */
  const autoVerify = async (): Promise<WorkbenchSnapshot> => {
    const before = await loadWorkspaceSnapshot(cwd, { planPath, readonly });
    const nodes = listWanted(before);
    const codeBefore = codeOf(before);
    // Half-finished code fails for no reason, and without an open page nobody noticed a change.
    // Any file counts: a check may depend on more than those of its own milestone.
    const isQuiet = codeBefore === pendingCode && !isAgentAtWork(cwd) && !isBusy();
    if (!isQuiet) return before;
    // Checks can change each other's files, and would go on forever. What changes while they run gets
    // one more round, and another one only when files changed that no round before has changed:
    // then somebody is working.
    const last = rounds?.code === codeBefore ? rounds : undefined;
    if (last?.isOver) {
      for (const node of nodes) settledCode.set(node.id, codeFor(before, node));
      examinedCode = codeBefore;
      return before;
    }
    const newCodeId = areExamplesWanted(before) ? await findNewCode(before) : undefined;
    if (nodes.length === 0 && newCodeId === undefined) return before;

    let hasStarted = false;
    const ended = new Set<string>();
    const titleOf = new Map(nodes.map((node) => [node.id, node.title]));
    const namesOf = (nodeIds: string[], name: string) => ({
      nodeId: nodeIds[0],
      message: nodeIds.map((id) => titleOf.get(id) ?? id).join(", ") || name,
      isAuto: true as const,
    });
    queueChecks(
      cwd,
      nodes.map((node) => node.id),
    );
    if (newCodeId !== undefined) queueChangedFiles(cwd, []);
    await runQueuedChecks({
      root: cwd,
      planPath,
      locale: "zh",
      signal: stopping.signal,
      onStart: (nodeIds, name) => {
        hasStarted = true;
        pushActivity({ kind: "verify_start", ...namesOf(nodeIds, name) });
      },
      onEnd: (nodeIds, name, run) => {
        for (const id of run ? nodeIds : []) ended.add(id);
        pushActivity({
          kind: "verify_done",
          exitCode: run?.exitCode,
          durationMs: run?.durationMs,
          ...namesOf(nodeIds, name),
        });
      },
    });
    // What is still queued was cut short, or somebody else is at it and may be cut short.
    if (newCodeId !== undefined && !hasQueuedChecks(cwd)) {
      examinedCode = codeBefore;
      examinedId = newCodeId;
    }
    if (closed || !hasStarted) return before;

    const after = await loadWorkspaceSnapshot(cwd, { planPath, readonly });
    for (const node of nodes) {
      const now = after.nodes.find((entry) => entry.id === node.id);
      if (!now || !ended.has(node.id)) continue;
      const code = codeFor(after, now);
      if (code === codeFor(before, node)) settledCode.set(node.id, code);
    }
    const different = listDifferent(before, after);
    const files = new Set([...(last?.files ?? []), ...different]);
    const count = (last?.count ?? 0) + 1;
    const isOver = files.size === last?.files.size || count === MAX_ROUNDS_IN_A_ROW;
    rounds = different.length === 0 ? undefined : { code: codeOf(after), count, files, isOver };
    broadcastUpdate({ reason: "verify_done" });
    return after;
  };

  const scheduleAutoVerify = (snapshot: WorkbenchSnapshot): void => {
    const hasDueCheck = listWanted(snapshot).length > 0;
    if (autoVerifyRun || !(hasDueCheck || areExamplesWanted(snapshot))) return;
    const code = codeOf(snapshot);
    if (autoVerifyTimer) {
      if (code === pendingCode) return;
      clearTimeout(autoVerifyTimer);
    }
    pendingCode = code;
    autoVerifyTimer = setTimeout(() => {
      autoVerifyTimer = null;
      autoVerifyRun = autoVerify()
        // Nobody asked for this check, so a failure to run it must not stop the server.
        .catch(() => undefined)
        .then((next) => {
          autoVerifyRun = null;
          if (next) scheduleAutoVerify(next);
        });
    }, options.autoVerifyQuietMs ?? AUTO_VERIFY_QUIET_MS);
    autoVerifyTimer.unref?.();
  };

  /** Runs examples the owner asked for, one check turn for all of them. */
  const runAsked = async (items: ExampleItem[], locale: "zh" | "en"): Promise<void> => {
    if (items.length === 0) return;
    await withCheckTurn(
      cwd,
      "foreground",
      (stop) =>
        runExamples(cwd, items, {
          isAsked: true,
          stop,
          onStart: ({ example, version }) => {
            const message = `${example.label} ${version.title}`;
            pushActivity({ kind: "verify_start", message });
          },
          onEnd: ({ example, version, run }) => {
            pushActivity({
              kind: "verify_done",
              message: `${example.label} ${version.title}`,
              exitCode: run?.outcome === "passed" ? 0 : 1,
              durationMs: run?.durationMs,
            });
          },
        }),
      { signal: stopping.signal, locale },
    );
    broadcastUpdate({ reason: "verify_done" });
  };

  /** Runs that nobody waits for, but the server does before it closes. */
  const behind = new Set<Promise<void>>();
  const runBehind = (items: ExampleItem[], locale: "zh" | "en"): void => {
    const run = runAsked(items, locale)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        pushActivity({ kind: "agent_note", message: `Examples did not run: ${message}` });
      })
      .finally(() => behind.delete(run));
    behind.add(run);
  };

  /** Runs a check that somebody asked for on the page, and shows its output there. */
  const verifyNode = async (
    { id: nodeId, verifyCmd: cmd = "" }: Pick<ReconciledNode, "id" | "verifyCmd">,
    blueprint: Blueprint,
    signal: AbortSignal,
  ): ReturnType<typeof runVerification> => {
    pushActivity({ kind: "verify_start", nodeId, message: cmd });
    const live = showLive(cwd, (chunk) =>
      broadcastEvent("verify-chunk", { nodeId, chunk, ts: Date.now() }),
    );
    const done = await runVerification({
      cwd,
      cmd,
      nodeIds: [nodeId],
      evidencePath: path.join(cwd, ".planlens", "evidence.json"),
      gitHead: (await getHeadSha(cwd).catch(() => "")) || undefined,
      blueprint,
      planPath,
      timeoutMs: REQUESTED_CHECK_LIMIT_MS,
      signal,
      onChunk: live.add,
    });
    live.end();
    const { exitCode, durationMs } = done.result;
    pushActivity({ kind: "verify_done", nodeId, exitCode, durationMs, message: cmd });
    return done;
  };

  /** `locale` is the language of what a state says about examples. */
  const loadRealState = async (locale: "zh" | "en" = "zh"): Promise<ProjectSnapshot> => {
    const load = () => loadWorkspaceSnapshot(cwd, { planPath, readonly, locale });
    let snap = await load();
    // A task is over once its checks pass, and nobody announces that.
    if (!readonly && settleRequests(cwd, snap) > 0) snap = await load();
    scheduleAutoVerify(snap);
    return snap;
  };

  const maintainMemory = (snap: WorkbenchSnapshot): void => {
    if (demo || readonly) return;
    for (const message of maintainProjectMemory(cwd, snap)) {
      pushActivity({ kind: "agent_note", message: `Project memory upkeep failed: ${message}` });
    }
  };

  /** The rules are saved by now, so a pack that cannot be written must not look like a failure. */
  const refreshContextPack = async (): Promise<void> => {
    try {
      const snapshot = await loadWorkspaceSnapshot(cwd, { planPath, readonly });
      const config = loadProjectContextConfig(cwd);
      const requests = loadRequests(cwd);
      syncContextPackToDisk(
        cwd,
        buildProjectContextSnapshot({ cwd, snapshot, config, requests, locale: "zh" }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      pushActivity({ kind: "agent_note", message: `Context pack not refreshed: ${message}` });
    }
  };

  const blueprintPath = path.join(cwd, ".planlens", "blueprint.json");

  /** Without a plan file, what to write as the file: a plan in Markdown, or else an empty one. */
  const derivedPlan = (): Blueprint | undefined => {
    if (existsSync(blueprintPath)) return undefined;
    const plan = loadBlueprintFromDisk(cwd, planPath);
    return { ...plan, source: "blueprint-json", sourcePath: ".planlens/blueprint.json" };
  };

  /** The owner delivers them, so they agree to them without looking at each one. */
  const acceptDelivered = async (nodes: ReconciledNode[]): Promise<void> => {
    const unseen = nodes.filter(({ humanState }) => humanState !== "human_accepted");
    if (unseen.length === 0) return;
    const plan = loadBlueprintFromDisk(cwd, planPath);
    const updatedAt = new Date().toISOString();
    const nodeSignoffs = unseen.map(({ id }) => ({
      nodeId: id,
      action: "accepted" as const,
      updatedAt,
    }));
    const changes = { decisions: [], nodeSignoffs };
    await noteFiles(cwd, plan, changes);
    saveReview(cwd, plan, changes);
  };

  const sealDoneNodesIntoIteration = async (params: {
    label?: string;
    commitSha?: string;
    advanceBaseRef?: boolean;
    locale?: "zh" | "en";
  }): Promise<BlueprintIteration | null> => {
    if (demo || readonly) return null;
    const reqLocale = params.locale ?? "zh";
    const isZh = reqLocale === "zh";
    const snap = await loadWorkspaceSnapshot(cwd, { planPath, readonly });
    const deliverable = snap.nodes.filter(isDeliverable);
    if (deliverable.length === 0) return null;
    await acceptDelivered(deliverable);

    const left = snap.nodes.filter((node) => !deliverable.includes(node));
    const keepsBase = describeUnsettled(left, reqLocale) !== undefined;
    let iteration: BlueprintIteration | null = null as BlueprintIteration | null;
    updateBlueprintFile(
      cwd,
      (current) => {
        // Another delivery may have sealed some of them while we were reading the project.
        const done = new Set(current.nodes.filter((n) => n.iterationId).map((n) => n.id));
        const sealing = deliverable.filter((n) => !done.has(n.id));
        if (sealing.length === 0) return current;
        const iterIndex = nextIterationIndex(cwd, current);
        const iterId = `iter-${iterIndex}`;
        const nodeIds = sealing.map((n) => n.id);
        const nodeIdSet = new Set(nodeIds);
        const titles = sealing
          .slice(0, 2)
          .map((n) => n.title)
          .join(" / ");
        const defaultLabel = isZh
          ? `第 ${iterIndex} 轮交付 · ${titles}`
          : `Iteration ${iterIndex} · ${titles}`;
        iteration = {
          id: iterId,
          label: params.label?.trim() || defaultLabel,
          ...(params.commitSha ? { commitSha: params.commitSha } : {}),
          deliveredAt: new Date().toISOString(),
          nodeIds,
          summary: sealing.map((n) => n.title).join(isZh ? "、" : ", "),
        };
        return {
          ...current,
          nodes: current.nodes.map((node) =>
            nodeIdSet.has(node.id) ? { ...node, iterationId: iterId } : node,
          ),
          iterations: [...(current.iterations ?? []), iteration],
          ...(params.advanceBaseRef && params.commitSha && !keepsBase
            ? { baseRef: params.commitSha }
            : {}),
        };
      },
      derivedPlan(),
    );
    if (!iteration) return null;
    try {
      const updatedSnap = await loadWorkspaceSnapshot(cwd, {
        planPath,
        readonly,
      });
      const ctxConfig = loadProjectContextConfig(cwd);
      const ctxSnap = buildProjectContextSnapshot({
        cwd,
        snapshot: updatedSnap,
        config: ctxConfig,
        requests: loadRequests(cwd),
        locale: reqLocale,
      });
      writeIterationArchive(cwd, {
        iteration,
        nodes: updatedSnap.nodes,
        lockedDecisions: ctxSnap.lockedDecisions,
        locale: reqLocale,
      });
      maintainMemory(updatedSnap);
      syncContextPackToDisk(cwd, ctxSnap);
    } catch {
      // Best-effort cold archive & context-pack refresh
    }
    return iteration;
  };

  interface ReapedTerminalInfo {
    requestId: string;
    nodeId?: string;
    handle: string;
    reason: "node_accepted" | "superseded_by_redispatch" | "manual_gc";
    ok: boolean;
    alreadyClosed?: boolean;
    detail?: string;
  }

  const reapOwnedOrcaTerminals = async (params: {
    nodeIds?: Set<string>;
    requestIds?: Set<string>;
    excludeRequestId?: string;
    reason: "node_accepted" | "superseded_by_redispatch" | "manual_gc";
  }): Promise<ReapedTerminalInfo[]> => {
    if (demo || readonly) return [];
    const requests = loadRequests(cwd);
    const candidates = requests.filter((req) => {
      if (!req.orcaTerminalHandle || req.terminalState === "closed") {
        return false;
      }
      if (params.excludeRequestId && req.id === params.excludeRequestId) {
        return false;
      }
      const matchReq = params.requestIds?.has(req.id) ?? false;
      const matchNode =
        params.nodeIds !== undefined &&
        (params.nodeIds.has(req.id) ||
          (req.targetNodeId !== undefined && params.nodeIds.has(req.targetNodeId)));
      return matchReq || matchNode;
    });
    if (candidates.length === 0) return [];

    const uniqueHandles = new Map<
      string,
      { ok: boolean; alreadyClosed?: boolean; detail?: string }
    >();
    for (const req of candidates) {
      const handle = req.orcaTerminalHandle!;
      if (!uniqueHandles.has(handle)) {
        const res = await closeOrcaTerminal(handle);
        uniqueHandles.set(handle, res);
      }
    }

    const nowIso = new Date().toISOString();
    const results: ReapedTerminalInfo[] = [];
    const byReqId = new Map<string, ReapedTerminalInfo>();
    for (const req of candidates) {
      const handle = req.orcaTerminalHandle!;
      const outcome = uniqueHandles.get(handle)!;
      const info: ReapedTerminalInfo = {
        requestId: req.id,
        ...(req.targetNodeId ? { nodeId: req.targetNodeId } : {}),
        handle,
        reason: params.reason,
        ok: outcome.ok,
        ...(outcome.alreadyClosed ? { alreadyClosed: true } : {}),
        ...(outcome.detail ? { detail: outcome.detail } : {}),
      };
      results.push(info);
      byReqId.set(req.id, info);
    }

    if (results.some((r) => r.ok)) {
      updateRequests(cwd, (current) =>
        current.map((req) =>
          byReqId.get(req.id)?.ok
            ? {
                ...req,
                terminalState: "closed" as const,
                terminalClosedAt: nowIso,
                terminalCloseReason: params.reason,
                updatedAt: nowIso,
              }
            : req,
        ),
      );
    }

    const closedCount = results.filter((r) => r.ok).length;
    if (closedCount > 0) {
      pushActivity({
        kind: "agent_note",
        message: `Auto-closed ${closedCount} Orca terminal(s) (${params.reason})`,
      });
    }
    return results;
  };

  /** Their work is over; an agent may still be busy with what was asked for after an acceptance. */
  const listAnsweredRequests = (snapshot: WorkbenchSnapshot): Set<string> =>
    new Set(
      loadRequests(cwd)
        .filter((req) => isAnsweredByAcceptance(req, snapshot))
        .map((req) => req.id),
    );

  const lookUpRunner = async (
    runnerId: string,
    locale: "zh" | "en",
  ): Promise<ResolvedRunner | undefined> => {
    const orca = await getOrcaSnapshot();
    const models = orca.available ? await getOrcaAgentModels() : undefined;
    return resolveRunnerById(cwd, runnerId, terminalClients.size, orca.available, locale, models);
  };

  const findRunner = async (runnerId: string, locale: "zh" | "en"): Promise<ResolvedRunner> => {
    const runner = await lookUpRunner(runnerId, locale);
    if (runner?.available) return runner;
    const name = runner?.label ?? runnerId;
    throw new HttpError(400, `${name} cannot be started here`, "RUNNER_UNAVAILABLE", name);
  };

  const newRequest = (
    runner: ResolvedRunner,
    model: string | undefined,
    task: Pick<RequirementRequest, "title" | "expectedOutcome"> &
      Partial<
        Pick<
          RequirementRequest,
          "targetNodeId" | "dependsOnNodeIds" | "relationType" | "relationNote"
        >
      >,
  ) => {
    const id = `req-${Date.now()}-${randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();
    return {
      id,
      dependsOnNodeIds: [],
      ...task,
      runnerId: runner.id,
      runnerLabel: runner.label,
      ...(model ? { model } : {}),
      status: runner.kind === "cli" ? "running" : runner.kind === "inbox" ? "queued" : "dispatched",
      createdAt: now,
      updatedAt: now,
      promptFile: `.planlens/request-${id}.md`,
    } satisfies RequirementRequest;
  };

  /** Builds what the AI is told about the project, and notes on the request which version it got. */
  const prepareContext = (
    request: RequirementRequest,
    params: {
      snapshot: WorkbenchSnapshot;
      config: ProjectContextConfig;
      requests: RequirementRequest[];
      targetNodeId?: string;
      locale: "zh" | "en";
    },
  ): { contextHash: string; contextPacket?: CompiledContextPacket } => {
    const context = buildProjectContextSnapshot({
      cwd,
      dependsOnNodeIds: request.dependsOnNodeIds,
      ...params,
    });
    request.contextHash = context.contextHash;
    request.contextTokenEstimate = context.compiledPacket.estimatedTokens;
    try {
      syncContextPackToDisk(cwd, context);
    } catch {
      // Non-fatal if context pack cannot be refreshed
    }
    return {
      contextHash: context.contextHash,
      ...(params.config.autoInjectOnDispatch ? { contextPacket: context.compiledPacket } : {}),
    };
  };

  /** Stores the request, starts its AI, and answers with the request as it stands after that. */
  const startRequest = async (
    entry: RequirementRequest & { promptFile: string },
    runner: ResolvedRunner,
    text: string,
  ) => {
    const { id, promptFile, targetNodeId } = entry;
    const prompt = maskKnownSecrets(cwd, text);
    atomicWriteText(path.join(cwd, promptFile), prompt);
    upsertRequest(cwd, entry);

    const model = entry.model ? { model: entry.model } : {};
    const deliveredToWaiters = runner.kind === "terminal" ? terminalClients.size : 0;
    let reaped: ReapedTerminalInfo[] = [];
    if (runner.kind === "terminal") {
      const event: RequestSubmissionEvent = {
        request: entry,
        prompt,
        promptPath: promptFile,
        deliveredToWaiters,
      };
      broadcastEvent("request-submitted", event);
    } else if (runner.kind === "orca" && runner.orcaAgent) {
      const launch = await launchOrcaAgent({ cwd, agent: runner.orcaAgent, prompt, ...model });
      patchRequest(cwd, id, {
        status: launch.ok ? "dispatched" : "failed",
        outputTail: launch.outputTail,
        ...(launch.ok && launch.handle
          ? { orcaTerminalHandle: launch.handle, terminalState: "alive" }
          : {}),
      });
      if (launch.ok && targetNodeId) {
        reaped = await reapOwnedOrcaTerminals({
          nodeIds: new Set([targetNodeId]),
          excludeRequestId: id,
          reason: "superseded_by_redispatch",
        });
      }
    } else if (runner.kind === "cli") {
      await spawnCliRunner({
        cwd,
        runner,
        prompt,
        requestId: id,
        ...model,
        onUpdate: (patch) => {
          patchRequest(cwd, id, patch);
          broadcastUpdate({ reason: "request_updated", path: id });
        },
      });
    }

    const requests = loadRequests(cwd);
    const request = requests.find((item) => item.id === id) ?? entry;
    return { request, requests, deliveredToWaiters, reaped };
  };

  /** Hands saved feedback to the AI the owner picked. */
  const dispatchFeedback = async (params: {
    snapshot: WorkbenchSnapshot;
    feedback: string;
    runnerId: string;
    model: string | undefined;
    locale: FeedbackLocale;
  }): Promise<{ dispatch: FeedbackDispatch; reaped: ReapedTerminalInfo[] }> => {
    const { snapshot, feedback, runnerId, model, locale } = params;
    const isZh = locale === "zh";
    const notStarted = (dispatch: FeedbackDispatch) => ({ dispatch, reaped: [] });

    const runner = await lookUpRunner(runnerId, locale);
    if (!runner) {
      const reason = isZh ? `找不到“${runnerId}”` : `"${runnerId}" does not exist`;
      return notStarted({ status: "failed", reason });
    }
    // Nobody is waiting, or the feedback would have gone to that terminal already.
    if (runner.kind === "terminal") return notStarted({ status: "inbox" });
    if (!runner.available) {
      const reason = isZh ? "现在用不了，可能没有安装" : "not available, it may not be installed";
      return notStarted({ status: "failed", reason, runnerLabel: runner.label });
    }
    const config = loadProjectContextConfig(cwd);
    const unreadable = listUnreadableRules(cwd, config);
    if (unreadable.length > 0) {
      return notStarted({ status: "blocked", reason: unreadable.join("\n") });
    }

    const unsettled = snapshot.nodes.filter(
      (n) => n.humanState === "needs_rework" || n.humanState === "needs_decision",
    );
    const target = unsettled.length === 1 ? { targetNodeId: unsettled[0]!.id } : {};
    const rework = snapshot.overallStatus === "changes_requested";
    const entry = newRequest(runner, model, {
      ...target,
      title: HOUSEKEEPING.feedback[locale],
      expectedOutcome: isZh
        ? rework
          ? "按人工打回/改选意见返工并重跑验证"
          : "按人工拍板结论继续推进"
        : rework
          ? "Rework per the owner's feedback and re-run verification"
          : "Continue as the owner decided",
    });
    const { contextPacket } = prepareContext(entry, {
      snapshot,
      config,
      requests: loadRequests(cwd),
      ...target,
      locale,
    });
    const { request, reaped } = await startRequest(
      entry,
      runner,
      buildFeedbackPrompt({
        projectRoot: cwd,
        feedback,
        locale,
        ...(contextPacket ? { contextPacket } : {}),
      }),
    );
    broadcastUpdate({ reason: "request_created", path: entry.promptFile });

    const started = { runnerLabel: runner.label, requestId: entry.id };
    if (request.status === "failed") {
      const reason = request.outputTail?.trim().slice(-200) ?? "";
      return { dispatch: { status: "failed", reason, ...started }, reaped };
    }
    if (request.status === "queued") {
      return { dispatch: { status: "inbox", requestId: entry.id }, reaped };
    }
    pushActivity({
      kind: "agent_note",
      message: `Review feedback dispatched -> ${runner.label}${model ? ` (${model})` : ""}`,
    });
    return { dispatch: { status: "sent", ...started }, reaped };
  };

  const answerFailure = (res: http.ServerResponse, err: unknown): void => {
    const { status, body } = describeFailure(cwd, err);
    sendJson(res, status, body);
  };
  const orcaFailed = (reason = "no reason given"): HttpError =>
    new HttpError(502, `Orca did not do it: ${reason}`, "ORCA_FAILED", reason);
  const notRunning = (id: string): HttpError =>
    new HttpError(404, `No PlanLens runs for this project: ${id}`, "PROJECT_NOT_RUNNING");
  const noAnswer = (name: string, status = 504): HttpError =>
    new HttpError(status, `The service of ${name} does not answer`, "NO_ANSWER", name);
  /** The service of another project: the one it has, or a new one. */
  const openPeer = async (params: Parameters<typeof spawnPlanlensWorker>[0]) => {
    try {
      return await spawnPlanlensWorker(params);
    } catch (err) {
      if (err instanceof ServiceBusyError) throw noAnswer(path.basename(params.targetDir));
      const reason = err instanceof Error ? err.message : String(err);
      throw new HttpError(500, `PlanLens did not start: ${reason}`, "SERVICE_NOT_STARTED", reason);
    }
  };
  /** A folder the owner named. */
  const existingFolder = (typed: string): string => {
    const folder = expandHomePath(typed);
    if (folder && statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return folder;
    throw new HttpError(400, `There is no such folder: ${folder}`, "FOLDER_MISSING", folder);
  };

  const getCurrentState = async (locale?: "zh" | "en"): Promise<WorkbenchSnapshot> => {
    if (demo && demoSnapshot) {
      return {
        ...demoSnapshot,
        mode: { demo: true, readonly },
      };
    }
    return loadRealState(locale);
  };

  const handleRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const requestUrl = new URL(req.url ?? "/", `http://${BIND_HOST}`);
    const pathname = requestUrl.pathname;

    // Another site must not show this page and steal the owner's clicks.
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    const lang = requestUrl.searchParams.get("lang") === "en" ? "en" : "zh";
    const isChange = method !== "GET" && method !== "HEAD";

    if (pathname.startsWith("/api/")) {
      const changed = isChange ? { boundPort } : {};
      validateHostAndOrigin(req, { pathname, locale: lang, ...changed });
    }
    // After a restart an address can belong to another project, while a page for the old one is open.
    const meant = requestUrl.searchParams.get("project") ?? workspaceInfo.id;
    if (meant !== workspaceInfo.id && !pathname.startsWith("/api/fleet/proxy/")) {
      const { name } = workspaceInfo;
      throw new HttpError(409, `This address belongs to ${name} now`, "OTHER_PROJECT", name);
    }

    // Asked before every note an agent sends, so it must not work anything out.
    if (method === "GET" && pathname === "/api/ping") {
      sendJson(res, 200, { workspaceId: workspaceInfo.id });
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      const [snapshot, { work, crews }] = await Promise.all([
        getCurrentState(lang),
        listOtherWork(),
      ]);
      const { nodes, blueprint, git } = snapshot;
      sendJson(res, 200, {
        ...snapshot,
        ...(demo ? createDemoWork(lang) : { otherWork: placeWork(work, nodes), crews }),
        mapGap: demo ? undefined : await findMapGap(cwd, blueprint, git.headSha),
        requests: demo ? [] : loadRequests(cwd),
        workspace: workspaceInfo,
        live: getLiveState(),
      });
      return;
    }

    if (method === "GET" && pathname === "/api/runners") {
      const langParam = requestUrl.searchParams.get("lang");
      const reqLocale: "zh" | "en" = langParam === "en" ? "en" : "zh";
      const orcaSnap = demo ? { available: false } : await getOrcaSnapshot();
      const orcaModels = !demo && orcaSnap.available ? await getOrcaAgentModels() : undefined;
      sendJson(res, 200, {
        runners: listAvailableRunners(
          cwd,
          terminalClients.size,
          orcaSnap.available,
          reqLocale,
          orcaModels,
        ),
        leftOut: listLeftOutRunners(cwd),
        terminalWaiterCount: terminalClients.size,
        orcaAvailable: orcaSnap.available,
      });
      return;
    }

    if (method === "GET" && pathname === "/api/context") {
      const langParam = requestUrl.searchParams.get("lang");
      const lang: "zh" | "en" = langParam === "en" ? "en" : "zh";
      const targetNodeIdRaw = requestUrl.searchParams.get("targetNodeId");
      const targetNodeId =
        targetNodeIdRaw && targetNodeIdRaw.trim().length > 0 ? targetNodeIdRaw.trim() : undefined;
      const snapshot = await getCurrentState(lang);
      const config = demo ? defaultProjectContextConfig() : loadProjectContextConfig(cwd);
      const ctx = buildProjectContextSnapshot({
        cwd: demo ? undefined : cwd,
        snapshot,
        config,
        requests: demo ? [] : loadRequests(cwd),
        targetNodeId,
        locale: lang,
      });
      sendJson(res, 200, ctx);
      return;
    }

    if (method === "POST" && pathname === "/api/context") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Updating context config is disabled in demo or read-only mode",
        });
        return;
      }
      const submitted = await readJsonBody(req);
      const rawBody = maskKnownSecretsDeep(cwd, submitted);
      let validated: ReturnType<typeof validateProjectContextConfig>;
      try {
        validated = validateProjectContextConfig(rawBody);
        for (const rule of validated.invariants) {
          rule.title = redactSecrets(rule.title);
          rule.rule = redactSecrets(rule.rule);
          if (rule.forbid) rule.forbid = rule.forbid.map(redactSecrets);
        }
        // Masked, the entry would quietly check for the wrong text.
        const asSent = validateProjectContextConfig(submitted).invariants;
        const hasSecret = asSent.some(
          ({ forbid }, i) =>
            JSON.stringify(forbid) !== JSON.stringify(validated.invariants[i]?.forbid),
        );
        if (hasSecret) {
          throw new Error(
            "A forbidden word is one of this project's secrets. Remove it and save again.",
          );
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(400, msg);
      }
      const { loadError, invariants } = loadProjectContextConfig(cwd);
      if (loadError) {
        throw new HttpError(409, `.planlens/context.json cannot be read, repair it: ${loadError}`);
      }
      // Settings without a word about rules say nothing about them.
      const hasRules = isRecord(submitted) && submitted.invariants !== undefined;
      const wanted = hasRules ? validated : { ...validated, invariants };
      const savedConfig = saveProjectContextConfig(cwd, wanted);
      const snapshot = await loadRealState(lang);
      const ctx = buildProjectContextSnapshot({
        cwd,
        snapshot,
        config: savedConfig,
        requests: loadRequests(cwd),
        locale: lang,
      });
      syncContextPackToDisk(cwd, ctx);
      ctx.contextPackSynced = true;
      pushActivity({
        kind: "blueprint_updated",
        path: ".planlens/context.json",
        message: `Context baseline updated (rev ${ctx.contextHash}, ${ctx.health.metrics.ruleCount} rule(s))`,
      });
      broadcastUpdate({
        reason: "blueprint_updated",
        path: ".planlens/context.json",
      });
      sendJson(res, 200, ctx);
      return;
    }

    if (method === "GET" && pathname === "/api/requests") {
      sendJson(res, 200, {
        requests: demo ? [] : loadRequests(cwd),
      });
      return;
    }

    if (method === "POST" && pathname === "/api/requests/check") {
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid request payload: expected object");
      }
      const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 4_000) : "");
      const dependsOnNodeIds = Array.isArray(rawBody.dependsOnNodeIds)
        ? rawBody.dependsOnNodeIds.filter((item): item is string => typeof item === "string")
        : [];
      const items = demo
        ? []
        : findRelatedMemory({
            cwd,
            query: {
              title: text(rawBody.title),
              body: text(rawBody.expectedOutcome),
              dependsOnNodeIds,
            },
            nodes: (await loadRealState()).nodes,
            requests: loadRequests(cwd),
            entries: readJournal(cwd).entries,
          });
      sendJson(res, 200, { items });
      return;
    }

    if (method === "GET" && pathname === "/api/baseline") {
      const found = demo
        ? { ...emptyBaseline(), uncovered: 0, newFolders: [] }
        : await readProjectBaseline(cwd, await loadRealState());
      sendJson(res, 200, found);
      return;
    }

    if (method === "GET" && pathname === "/api/journal") {
      const locale = requestUrl.searchParams.get("lang") === "en" ? "en" : "zh";
      if (demo) {
        sendJson(res, 200, { brief: null, entries: [], total: 0, delivery: [] });
        return;
      }
      const { entries } = readJournal(cwd);
      const deliveries = listDeliveries(cwd);
      const hookCommand = isPlanlensOnPath() ? "planlens" : planlensCommand();
      sendJson(res, 200, {
        brief: await buildResumeBrief(cwd, { locale, ...(planPath ? { planPath } : {}) }),
        entries: entries.slice(-JOURNAL_PAGE_SIZE).reverse(),
        total: entries.length,
        delivery: listHookInstalls(cwd).map((state) => ({
          ...state,
          installCommand: `${hookCommand} hook install --target ${state.terminal}${state.installed === "global" ? " --global" : ""}`,
          ...(deliveries[state.terminal] ? { lastDeliveredAt: deliveries[state.terminal] } : {}),
        })),
      });
      return;
    }

    if (method === "GET" && pathname === "/api/rules") {
      const locale = requestUrl.searchParams.get("lang") === "en" ? "en" : "zh";
      sendJson(res, 200, demo ? EMPTY_TABLE : loadRuleTable(cwd, { locale, planPath }));
      return;
    }

    if (method === "POST" && (pathname === "/api/rules" || pathname === "/api/deadends")) {
      if (demo || readonly) {
        sendJson(res, 403, { error: "Changing rules is disabled in demo or read-only mode" });
        return;
      }
      const locale = requestUrl.searchParams.get("lang") === "en" ? "en" : "zh";
      const change = pathname === "/api/rules" ? changeRule : changeDeadEnd;
      const { status, body }: Answer = change(cwd, await readJsonBody(req), { locale, planPath });
      if (status === 200) {
        await refreshContextPack();
        pushActivity({ kind: "blueprint_updated", message: "Project rules updated" });
        broadcastUpdate({ reason: "blueprint_updated" });
      }
      sendJson(res, status, body);
      return;
    }

    if (method === "POST" && pathname === "/api/areas") {
      if (demo || readonly) {
        sendJson(res, 403, { error: "Changing cards is disabled in demo or read-only mode" });
        return;
      }
      const body = await readJsonBody(req);
      const refusal = changeArea(cwd, (await loadRealState()).cards, body);
      if (refusal) {
        sendJson(res, refusal.status, refusal.body);
        return;
      }
      broadcastUpdate({ reason: "blueprint_updated" });
      sendJson(res, 200, { ...(await loadRealState(lang)), live: getLiveState() });
      return;
    }

    if (method === "GET" && pathname === "/api/examples") {
      const table = demoSnapshot
        ? { examples: demoSnapshot.examples ?? [], warnings: [] }
        : await loadExampleTable(cwd, { locale: lang, planPath, isReadonly: readonly });
      sendJson(res, 200, table);
      return;
    }

    if (method === "POST" && pathname === "/api/examples") {
      if (demo || readonly) {
        sendJson(res, 403, { error: "Changing examples is disabled in demo or read-only mode" });
        return;
      }
      const options = { locale: lang, planPath } as const;
      const done = await changeExampleTable(cwd, await readJsonBody(req), options);
      if (done.asked) {
        await runAsked(done.asked, lang);
        sendJson(res, 200, await loadExampleTable(cwd, options));
        return;
      }
      if (done.status === 200) broadcastUpdate({ reason: "blueprint_updated" });
      sendJson(res, done.status, done.body);
      if (done.toRun) runBehind(done.toRun, lang);
      return;
    }

    if (method === "POST" && pathname === "/api/journal/retract") {
      if (demo || readonly) {
        sendJson(res, 403, { error: "Editing the journal is disabled in demo or read-only mode" });
        return;
      }
      const rawBody = await readJsonBody(req);
      const id = isRecord(rawBody) && typeof rawBody.id === "string" ? rawBody.id : "";
      const entry = readJournal(cwd).entries.find((item) => item.event.id === id);
      if (!isRecord(rawBody) || !entry) {
        throw new HttpError(404, "Journal record not found");
      }
      if (entry.event.kind !== "attempt" && entry.event.kind !== "lesson") {
        throw new HttpError(400, "Only approaches and lessons can be withdrawn");
      }
      const restore = rawBody.restore === true;
      // Withdrawing the withdrawal brings the record back; both steps stay in the journal.
      const targetId = restore ? entry.retracted?.retractId : entry.retracted ? undefined : id;
      if (targetId) {
        const reason = typeof rawBody.reason === "string" ? rawBody.reason.trim() : "";
        appendJournalEvents(cwd, [
          { kind: "retract", source: "human", targetId, ...(reason ? { reason } : {}) },
        ]);
      }
      sendJson(res, 200, {
        entry: readJournal(cwd).entries.find((item) => item.event.id === id),
      });
      return;
    }

    if (method === "POST" && pathname === "/api/requests") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Creating requirements is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = maskKnownSecretsDeep(cwd, await readJsonBody(req));
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid request payload: expected object");
      }
      const title = typeof rawBody.title === "string" ? redactSecrets(rawBody.title.trim()) : "";
      const expectedOutcome =
        typeof rawBody.expectedOutcome === "string"
          ? redactSecrets(rawBody.expectedOutcome.trim())
          : "";
      const runnerId = typeof rawBody.runnerId === "string" ? rawBody.runnerId.trim() : "";
      const model = parseOptionalModel(rawBody.model);
      if (!title) {
        throw new HttpError(400, "title must be a non-empty string");
      }
      if (!expectedOutcome) {
        throw new HttpError(400, "expectedOutcome must be a non-empty string");
      }
      if (!runnerId) {
        throw new HttpError(400, "runnerId must be a non-empty string");
      }
      let dependsOnNodeIds: string[] = [];
      if (rawBody.dependsOnNodeIds !== undefined) {
        if (
          !Array.isArray(rawBody.dependsOnNodeIds) ||
          !rawBody.dependsOnNodeIds.every((id) => typeof id === "string")
        ) {
          throw new HttpError(400, "dependsOnNodeIds must be an array of strings");
        }
        dependsOnNodeIds = rawBody.dependsOnNodeIds
          .map((id) => id.trim())
          .filter((id) => id.length > 0);
      }

      const VALID_RELATION_TYPES = new Set<RequirementRelationType>([
        "auto",
        "extends",
        "depends",
        "fixes",
        "parallel",
      ]);
      let relationType: RequirementRelationType | undefined;
      if (rawBody.relationType !== undefined) {
        if (
          typeof rawBody.relationType !== "string" ||
          !VALID_RELATION_TYPES.has(rawBody.relationType as RequirementRelationType)
        ) {
          throw new HttpError(
            400,
            'relationType must be one of "auto", "extends", "depends", "fixes", "parallel"',
          );
        }
        relationType = rawBody.relationType as RequirementRelationType;
      }
      let relationNote: string | undefined;
      if (rawBody.relationNote !== undefined) {
        if (typeof rawBody.relationNote !== "string") {
          throw new HttpError(400, "relationNote must be a string");
        }
        // Masked before it is cut, or half a token could stay behind unrecognised.
        const trimmedNote = redactSecrets(rawBody.relationNote.trim()).slice(0, 120);
        if (trimmedNote.length > 0) relationNote = trimmedNote;
      }

      const reqLocale: "zh" | "en" = rawBody.locale === "en" ? "en" : "zh";
      const runner = await findRunner(runnerId, reqLocale);

      const blueprint = loadBlueprintFromDisk(cwd, planPath);
      const contextConfig = loadProjectContextConfig(cwd);
      const existingRequests = loadRequests(cwd);
      const forceDispatch = rawBody.forceDispatch === true;
      const unreadable = listUnreadableRules(cwd, contextConfig);
      if (unreadable.length > 0 && !forceDispatch) {
        sendUnreadableRules(res, unreadable, reqLocale);
        return;
      }
      if (contextConfig.driftPolicy === "block" && !forceDispatch) {
        const preSnapshot = await loadRealState();
        const preContext = buildProjectContextSnapshot({
          cwd,
          snapshot: preSnapshot,
          config: contextConfig,
          requests: existingRequests,
          dependsOnNodeIds,
          locale: reqLocale,
        });
        if (preContext.health.status === "drifted") {
          sendJson(res, 409, {
            error:
              reqLocale === "en"
                ? "Something serious is still open (see “Context”), so this waits, as you set it. Settle that first, or tick “I know, send it anyway”."
                : "有要紧的问题还没解决（见“上下文”），按你的设置先拦下了。先解决它，或者勾上“我知道，还是要派”。",
            code: "CONTEXT_DRIFT_BLOCKED",
            health: preContext.health,
          });
          return;
        }
      }

      const requestEntry = newRequest(runner, model, {
        title,
        expectedOutcome,
        dependsOnNodeIds,
        ...(relationType ? { relationType } : {}),
        ...(relationNote ? { relationNote } : {}),
      });

      const pinnedBase =
        blueprint.baseRef && blueprint.baseRef !== "HEAD"
          ? blueprint.baseRef
          : ((await getBranchMergeBase(cwd)) ?? ((await getHeadSha(cwd)).trim() || undefined));
      // Other dispatches may have added milestones while we were waiting on git.
      const updatedBlueprint = updateBlueprintFile(
        cwd,
        (file) => {
          const current = withoutStarter(planPath ? loadBlueprintFromDisk(cwd, planPath) : file);
          return appendRequirementNodeToBlueprint(
            {
              ...current,
              ...(pinnedBase && (!current.baseRef || current.baseRef === "HEAD")
                ? { baseRef: pinnedBase }
                : {}),
            },
            requestEntry,
            reqLocale,
          );
        },
        blueprint,
      );
      broadcastUpdate({
        reason: "blueprint_updated",
        path: ".planlens/blueprint.json",
      });

      const postBlueprintSnapshot = await loadRealState();
      const context = prepareContext(requestEntry, {
        snapshot: postBlueprintSnapshot,
        config: contextConfig,
        requests: existingRequests,
        // A new requirement is its own milestone.
        targetNodeId: requestEntry.id,
        locale: reqLocale,
      });
      const { request, requests, deliveredToWaiters } = await startRequest(
        requestEntry,
        runner,
        buildRequirementPrompt({
          projectRoot: cwd,
          blueprint: updatedBlueprint,
          request: requestEntry,
          relatedHistory: await renderTaskHistory({
            cwd,
            query: { title, body: expectedOutcome, nodeId: requestEntry.id, dependsOnNodeIds },
            snapshot: postBlueprintSnapshot,
            requests: existingRequests,
            locale: reqLocale,
          }),
          locale: reqLocale,
          ...context,
        }),
      );

      pushActivity({
        kind: "agent_note",
        message: `New requirement "${title}" -> ${runner.label}${model ? ` (${model})` : ""}`,
      });
      broadcastUpdate({ reason: "request_created", path: requestEntry.promptFile });

      sendJson(res, 201, { request, requests, deliveredToWaiters });
      return;
    }

    if (method === "POST" && pathname === "/api/blueprint/synthesize") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Mapping the project is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody) || typeof rawBody.runnerId !== "string") {
        throw new HttpError(400, "runnerId must be a non-empty string");
      }
      const runnerId = rawBody.runnerId.trim();
      const model = parseOptionalModel(rawBody.model);
      const reqLocale: "zh" | "en" = rawBody.locale === "en" ? "en" : "zh";
      const runner = await findRunner(runnerId, reqLocale);

      const { git, blueprint } = await getCurrentState();
      const requestEntry = newRequest(runner, model, {
        title: HOUSEKEEPING.plan[reqLocale],
        expectedOutcome:
          reqLocale === "en"
            ? "Read the code, the commits and the documents of the project and map in plain words what is built, what is still open and what builds on what."
            : "读代码、提交记录和文档，用白话画出已经做好的功能、还没做的，以及谁依赖谁。",
      });

      // Right before it is noted, so that of two at the same time only one goes out.
      const inWork = findPlanInWork(loadOwnRequests(cwd), readPlan);
      if (inWork) {
        throw new HttpError(409, "An AI draws the map", "PLAN_IN_WORK", inWork.runnerLabel);
      }
      const { request, requests, deliveredToWaiters } = await startRequest(
        requestEntry,
        runner,
        buildMapPrompt({
          projectRoot: cwd,
          headSha: git.headSha,
          nodes: blueprint.nodes,
          gap: await findMapGap(cwd, blueprint, git.headSha),
          locale: reqLocale,
        }),
      );

      pushActivity({
        kind: "agent_note",
        message: `Map what is built -> ${runner.label}${model ? ` (${model})` : ""}`,
      });
      broadcastUpdate({ reason: "request_created", path: requestEntry.promptFile });

      sendJson(res, 201, { request, requests, deliveredToWaiters });
      return;
    }

    if (method === "GET" && pathname === "/api/fleet") {
      const live = { terminalWaiterCount: terminalClients.size };
      if (demo && demoSnapshot) {
        const entry = { workspaceId: "demo", name: "planlens (demo)", cwd, port: boundPort };
        const state = { ...demoSnapshot, live, ...createDemoWork(lang) };
        sendJson(res, 200, { fleet: [describeFleetServer(entry, state, true, lang)] });
        return;
      }
      const own = { workspaceId, name: workspaceInfo.name, cwd, port: boundPort };
      const status = await Promise.all([getCurrentState(), listOtherWork()]).then(
        ([state, { work, crews }]) => {
          const otherWork = placeWork(work, state.nodes);
          return describeFleetServer(own, { ...state, live, otherWork, crews }, true, lang);
        },
        (err) => describeSilentServer(own, toProblem(describeFailure(cwd, err).body), true),
      );
      const fleet = await queryFleetStatus(status, lang, options.peerLimitMs);
      const orcaSnap = await getOrcaSnapshot();
      const enrichedFleet = orcaSnap.available
        ? fleet.map((item) => {
            const norm = normalizeFsPath(item.cwd);
            const wt = orcaSnap.worktrees.find((w) => normalizeFsPath(w.path) === norm);
            const matchingTerms = orcaSnap.terminals.filter(
              (t) => t.worktreePath && normalizeFsPath(t.worktreePath) === norm,
            );
            const agents = Array.from(
              new Set([
                ...(wt?.liveAgents ?? []),
                ...matchingTerms.map((t) => t.agentIdentity).filter((a): a is string => Boolean(a)),
              ]),
            );
            const termCount = wt?.liveTerminalCount ?? matchingTerms.length;
            if (!wt && termCount === 0) return item;
            return {
              ...item,
              ...(wt ? { orcaWorktreeId: wt.id } : {}),
              orcaTerminalCount: termCount,
              ...(agents.length > 0 ? { orcaAgents: agents } : {}),
            };
          })
        : fleet;
      sendJson(res, 200, { fleet: enrichedFleet });
      return;
    }

    if (method === "GET" && pathname === "/api/orca/status") {
      if (demo) {
        sendJson(res, 200, {
          available: false,
          repos: [],
          worktrees: [],
          defaultParentDir: path.dirname(cwd),
        });
        return;
      }
      const orcaSnap = await getOrcaSnapshot();
      const agentModels = orcaSnap.available ? await getOrcaAgentModels() : undefined;
      const runningEntries = listFleetEntries();
      const runningByPath = new Map<string, { workspaceId: string; port: number }>();
      for (const entry of runningEntries) {
        runningByPath.set(normalizeFsPath(entry.cwd), {
          workspaceId: entry.workspaceId,
          port: entry.port,
        });
      }
      // Also include current server in case registry hasn't been polled
      runningByPath.set(normalizeFsPath(cwd), {
        workspaceId,
        port: boundPort,
      });

      const worktrees = orcaSnap.worktrees.map((w) => {
        const match = runningByPath.get(normalizeFsPath(w.path));
        return {
          ...w,
          ...(match
            ? {
                attachedWorkspaceId: match.workspaceId,
                attachedPort: match.port,
              }
            : {}),
        };
      });
      sendJson(res, 200, {
        available: orcaSnap.available,
        ...(orcaSnap.appVersion ? { appVersion: orcaSnap.appVersion } : {}),
        repos: orcaSnap.repos,
        worktrees,
        ...(agentModels ? { agentModels } : {}),
        defaultParentDir: path.dirname(cwd),
      });
      return;
    }

    if (method === "POST" && pathname === "/api/orca/activate") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Orca actions are disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid payload: expected JSON object");
      }
      let targetPath =
        typeof rawBody.path === "string" && rawBody.path.trim().length > 0
          ? rawBody.path.trim()
          : "";
      if (!targetPath && typeof rawBody.workspaceId === "string") {
        const match = listFleetEntries().find((e) => e.workspaceId === rawBody.workspaceId);
        if (match) targetPath = match.cwd;
      }
      if (!targetPath) targetPath = cwd;
      const result = await activateOrcaWorktree(targetPath);
      if (!result.ok) throw orcaFailed(result.detail);
      sendJson(res, 200, result);
      return;
    }

    if (method === "POST" && pathname === "/api/projects/browse") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Browsing local directories is disabled in demo or read-only mode",
        });
        return;
      }
      const picked = await pickLocalFolderNative();
      sendJson(res, 200, picked);
      return;
    }

    if (method === "POST" && pathname === "/api/projects/attach") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Attaching projects is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody) || typeof rawBody.path !== "string") {
        throw new HttpError(400, "path must be a non-empty string");
      }
      const targetPath = existingFolder(rawBody.path);
      const spawned = await openPeer({ targetDir: targetPath });
      sendJson(res, 201, { ...spawned, label: path.basename(targetPath) });
      return;
    }

    if (method === "POST" && pathname === "/api/projects/detach") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Removing workspaces is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (
        !isRecord(rawBody) ||
        typeof rawBody.workspaceId !== "string" ||
        rawBody.workspaceId.trim().length === 0
      ) {
        throw new HttpError(400, "workspaceId must be a non-empty string");
      }
      const targetWorkspaceId = rawBody.workspaceId.trim();

      if (targetWorkspaceId === workspaceId) {
        const others = listFleetEntries().filter((entry) => entry.workspaceId !== workspaceId);
        const answers = await Promise.all(
          others.map((entry) => askService(entry.port, entry.workspaceId)),
        );
        const next = others.find((_, i) => answers[i] === "ours");
        const redirectUrl = next ? `http://127.0.0.1:${next.port}/` : null;
        withdrawService();
        sendJson(res, 200, {
          detached: true,
          workspaceId,
          name: path.basename(cwd),
          selfShutdown: true,
          redirectUrl,
        });
        const t = setTimeout(() => {
          if (options.onSelfDetach) {
            options.onSelfDetach();
          } else {
            void close();
          }
        }, 150);
        t.unref?.();
        return;
      }

      const target = listFleetEntries().find((entry) => entry.workspaceId === targetWorkspaceId);
      if (!target) throw notRunning(targetWorkspaceId);

      const answer = await askService(target.port, target.workspaceId);
      if (answer === "busy") throw noAnswer(target.name);
      // Only its own process ends. The files, worktrees and records of the project stay.
      unregisterFleetServer(target);
      // Whoever has that number when it does not answer for the project is somebody else.
      if (answer === "ours" && target.pid !== process.pid) {
        try {
          process.kill(target.pid, "SIGTERM");
        } catch (err: unknown) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code !== "ESRCH") {
            throw err;
          }
        }
        const deadline = Date.now() + 600;
        while (Date.now() < deadline && isPidAlive(target.pid)) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }

      sendJson(res, 200, {
        detached: true,
        workspaceId: target.workspaceId,
        name: target.name,
        selfShutdown: false,
        redirectUrl: null,
      });
      return;
    }

    if (method === "POST" && pathname === "/api/projects/create") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Creating projects is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody) || typeof rawBody.mode !== "string") {
        throw new HttpError(400, "mode is required");
      }
      const mode = rawBody.mode.trim();
      const typed = (value: unknown): string | undefined =>
        typeof value === "string"
          ? redactSecrets(maskKnownSecrets(cwd, value)).trim() || undefined
          : undefined;
      const goal = typed(rawBody.goal);

      if (mode === "orca-worktree") {
        const repoId = typeof rawBody.repoId === "string" ? rawBody.repoId.trim() : "";
        const name = typeof rawBody.name === "string" ? rawBody.name.trim() : "";
        if (!repoId || !name) {
          throw new HttpError(400, "repoId and name are required");
        }
        const baseBranch =
          typeof rawBody.baseBranch === "string" && rawBody.baseBranch.trim().length > 0
            ? rawBody.baseBranch.trim()
            : undefined;
        const agent =
          typeof rawBody.agent === "string" && rawBody.agent.trim().length > 0
            ? rawBody.agent.trim()
            : undefined;
        const model = parseOptionalModel(rawBody.model);
        const initialPrompt = typed(rawBody.initialPrompt);

        const { repos } = await getOrcaSnapshot();
        const repoPath = repos.find((repo) => repo.id === repoId)?.path;
        const memorySource = repoPath ? findMemorySource(cwd, repoPath) : null;
        const prompt =
          initialPrompt && memorySource
            ? await addProjectMemory(initialPrompt, memorySource, {
                locale: rawBody.locale === "en" ? "en" : "zh",
                ...(planPath && memorySource === cwd ? { planPath } : {}),
              })
            : initialPrompt;

        const created = await createOrcaWorktree({
          repoId,
          name,
          baseBranch,
          agent,
          ...(model ? { model } : {}),
          prompt,
        });
        if (!created.ok || !created.path) throw orcaFailed(created.error);
        if (memorySource) {
          try {
            copyHookInstalls(memorySource, created.path);
          } catch (err: unknown) {
            // The worktree works without them, and the project log shows what is missing.
            console.error(
              `[planlens] Hooks were not installed in ${created.path}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        const spawned = await openPeer({
          targetDir: created.path,
          title: name,
          goal,
        });
        sendJson(res, 201, {
          ...spawned,
          path: created.path,
          worktreeId: created.worktreeId,
          branch: created.branch,
        });
        return;
      }

      if (mode === "local-folder") {
        const name = typeof rawBody.name === "string" ? rawBody.name.trim() : "";
        const title = typed(rawBody.title) ?? name;
        if (typeof rawBody.parentDir !== "string" || !name) {
          throw new HttpError(400, "parentDir and name are required");
        }
        if (name === "." || name === ".." || !/^[a-zA-Z0-9._\-\u4e00-\u9fff]+$/.test(name)) {
          const message = "A folder name holds letters, digits, dots, - and _ only";
          throw new HttpError(400, message, "BAD_FOLDER_NAME", name);
        }
        const targetDir = path.join(existingFolder(rawBody.parentDir), name);
        if (existsSync(targetDir)) {
          throw new HttpError(409, `It exists already: ${targetDir}`, "FOLDER_EXISTS", targetDir);
        }
        await bootstrapLocalGitFolder({ targetDir, title, goal });
        const spawned = await openPeer({
          targetDir,
          title,
          goal,
        });
        sendJson(res, 201, { ...spawned, path: targetDir });
        return;
      }

      throw new HttpError(
        400,
        `Unsupported mode "${mode}"; expected "orca-worktree" or "local-folder"`,
      );
    }

    if (method === "GET" && pathname === "/api/artifact") {
      const relParam = requestUrl.searchParams.get("path");
      if (relParam === null || !isSafeRelativeRepoPath(cwd, relParam)) {
        sendJson(res, 400, { error: "Invalid artifact path" });
        return;
      }
      const ext = path.extname(relParam).toLowerCase();
      const contentType = ALLOWED_ARTIFACT_EXTS.get(ext);
      if (!contentType) {
        sendJson(res, 400, {
          error: "Unsupported artifact type; only png/jpg/jpeg/webp/gif allowed",
        });
        return;
      }
      const fullPath = path.resolve(cwd, relParam);
      if (!existsSync(fullPath)) {
        sendJson(res, 404, { error: "Artifact not found" });
        return;
      }
      const stats = statSync(fullPath);
      if (!stats.isFile()) {
        sendJson(res, 404, { error: "Artifact not found" });
        return;
      }
      const bytes = readFileSync(fullPath);
      res.writeHead(200, {
        "Content-Type": contentType,
        "X-Content-Type-Options": "nosniff",
        "Content-Length": bytes.length,
      });
      res.end(bytes);
      return;
    }

    if (method === "GET" && pathname === "/api/scope/explain") {
      const fileParam = requestUrl.searchParams.get("file");
      if (fileParam === null || !isSafeRelativeRepoPath(cwd, fileParam)) {
        sendJson(res, 400, { error: "Invalid file path" });
        return;
      }
      const langParam = requestUrl.searchParams.get("lang");
      const lang: "zh" | "en" = langParam === "en" ? "en" : "zh";
      if (demo && demoSnapshot) {
        sendJson(res, 200, {
          file: fileParam,
          status: "modified",
          additions: 0,
          deletions: 0,
          fileRole: lang === "zh" ? "演示文件" : "Demo file",
          causedBySummary:
            lang === "zh"
              ? "演示用的：一个改在计划外的文件。"
              : "For the demo: a file changed outside the plan.",
          reasonSummary:
            lang === "zh"
              ? "真实项目里，这里会说它为什么改、可能归哪个里程碑。"
              : "In a real project this says why it changed, and which milestone it may belong to.",
          changeHighlights: [],
          commits: [],
          referencedBy: [],
          relatedNodes: [],
          diff: getDemoDiff(fileParam),
        });
        return;
      }
      const snapshot = await loadRealState();
      const explanation = await explainScopeDriftFile({
        cwd,
        filePath: fileParam,
        snapshot,
        requests: loadRequests(cwd),
        locale: lang,
      });
      sendJson(res, 200, explanation);
      return;
    }

    if (method === "GET" && pathname === "/api/diff") {
      const fileParam = requestUrl.searchParams.get("file");
      if (fileParam === null || !isSafeRelativeRepoPath(cwd, fileParam)) {
        sendJson(res, 400, { error: "Invalid file path" });
        return;
      }
      if (demo) {
        sendJson(res, 200, { file: fileParam, diff: getDemoDiff(fileParam) });
        return;
      }
      const blueprint = loadBlueprintFromDisk(cwd, planPath);
      const baseRef = blueprint.baseRef ?? (await getBranchMergeBase(cwd)) ?? "HEAD";
      try {
        const diff = await getFileDiff(cwd, fileParam, baseRef);
        sendJson(res, 200, { file: fileParam, diff });
      } catch (err) {
        const errno = err as NodeJS.ErrnoException;
        if (errno.code === "ENOENT") {
          sendJson(res, 404, { error: "File not found" });
          return;
        }
        throw err;
      }
      return;
    }

    if (method === "GET" && pathname === "/api/events") {
      const isTerminalClient = requestUrl.searchParams.get("client") === "terminal";

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      });
      res.write(": connected\n\n");
      sseClients.add(res);
      if (isTerminalClient) {
        terminalClients.add(res);
        pushActivity({
          kind: "terminal_connected",
          message: `Terminal listener attached (${terminalClients.size} active)`,
        });
        broadcastEvent("waiter-status", {
          terminalWaiterCount: terminalClients.size,
          ts: Date.now(),
        });
      }
      const connectedPayload = JSON.stringify({
        ts: Date.now(),
        workspace: workspaceInfo,
        terminalWaiterCount: terminalClients.size,
        recentActivity: recentActivity.slice(0, MAX_ACTIVITY_ENTRIES),
      });
      res.write(`event: connected\ndata: ${connectedPayload}\n\n`);

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        sseClients.delete(res);
        if (isTerminalClient && terminalClients.delete(res)) {
          pushActivity({
            kind: "terminal_disconnected",
            message: `Terminal listener detached (${terminalClients.size} active)`,
          });
          broadcastEvent("waiter-status", {
            terminalWaiterCount: terminalClients.size,
            ts: Date.now(),
          });
        }
      };
      req.on("close", cleanup);
      res.on("close", cleanup);
      return;
    }

    if (method === "POST" && pathname === "/api/activity") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Activity notes are disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid activity payload: expected object");
      }
      if (typeof rawBody.message !== "string" || rawBody.message.trim().length === 0) {
        throw new HttpError(400, "message must be a non-empty string");
      }
      if (
        rawBody.nodeId !== undefined &&
        (typeof rawBody.nodeId !== "string" || rawBody.nodeId.trim().length === 0)
      ) {
        throw new HttpError(400, "nodeId must be a non-empty string");
      }
      // Checks that run after an agent stopped are not run here, but the page shows them too.
      const { check } = rawBody;
      const numberOf = (name: string): number | undefined => {
        const value = isRecord(check) ? check[name] : undefined;
        return typeof value === "number" ? value : undefined;
      };
      const event = pushActivity({
        kind: check === "starts" ? "verify_start" : check ? "verify_done" : "agent_note",
        message: redactSecrets(maskKnownSecrets(cwd, rawBody.message.trim())),
        nodeId: typeof rawBody.nodeId === "string" ? rawBody.nodeId.trim() : undefined,
        exitCode: numberOf("exitCode"),
        durationMs: numberOf("durationMs"),
        ...(check ? { isAuto: true } : {}),
      });
      sendJson(res, 200, { event });
      return;
    }

    // What an agent would be told now, for the owner to copy.
    if (method === "GET" && pathname === "/api/feedback") {
      const feedback = formatReviewFeedback(await getCurrentState(lang), lang, cwd);
      sendJson(res, 200, { feedback: maskKnownSecrets(cwd, feedback) });
      return;
    }

    if (method === "POST" && pathname === "/api/review/handled") {
      if (readonly || demo) {
        sendJson(res, 403, { error: "Server is in read-only mode" });
        return;
      }
      const body = await readJsonBody(req);
      const eventIds = isRecord(body) ? body.eventIds : undefined;
      const { now } = (await loadRealState()).attention;
      const listed = new Set(
        now.flatMap((item) =>
          item.kind === "lost" ? item.eventId : item.kind === "task" ? item.requestId : [],
        ),
      );
      if (
        !Array.isArray(eventIds) ||
        eventIds.length === 0 ||
        !eventIds.every((id): id is string => typeof id === "string" && listed.has(id))
      ) {
        const error = "eventIds must name lost verdicts or undone tasks listed in attention";
        sendJson(res, 400, { error });
        return;
      }
      markSeen(cwd, eventIds);
      broadcastUpdate({ reason: "review_saved" });
      sendJson(res, 200, { ...(await loadRealState(lang)), live: getLiveState() });
      return;
    }

    if (method === "POST" && pathname === "/api/review") {
      if (readonly) {
        sendJson(res, 403, { error: "Server is in read-only mode" });
        return;
      }

      const rawBody = await readJsonBody(req);

      const handleSubmission = (
        snapshot: WorkbenchSnapshot,
        submitToTerminal: boolean | undefined,
        locale: FeedbackLocale | undefined,
        isDemoMode: boolean,
      ) => {
        if (!submitToTerminal) {
          pushActivity({
            kind: "review_saved",
            overallStatus: snapshot.overallStatus,
            message: `Review saved (${snapshot.overallStatus})`,
          });
          broadcastUpdate({ reason: "review_saved" });
          return { ...snapshot, live: getLiveState() };
        }

        const effectiveLocale: FeedbackLocale = locale ?? "zh";
        const feedbackMarkdown = maskKnownSecrets(
          cwd,
          formatReviewFeedback(snapshot, effectiveLocale, cwd),
        );
        const submittedAt = new Date().toISOString();
        const submissionId = `${Date.now()}-${randomBytes(4).toString("hex")}`;
        let feedbackPath: string | undefined;

        if (!isDemoMode) {
          feedbackPath = ".planlens/review-feedback.md";
          atomicWriteText(path.join(cwd, ".planlens", "review-feedback.md"), feedbackMarkdown);
        }

        const deliveredToWaiters = terminalClients.size;
        const reviewFile: ReviewFile = snapshot.review ?? {
          blueprintVersion: snapshot.blueprint.version,
          reviewedAt: submittedAt,
          overallStatus: snapshot.overallStatus,
          decisions: [],
        };

        const submission: ReviewSubmissionEvent = {
          submissionId,
          submittedAt,
          overallStatus: snapshot.overallStatus,
          locale: effectiveLocale,
          review: reviewFile,
          feedbackMarkdown,
          ...(feedbackPath ? { feedbackPath } : {}),
          deliveredToWaiters,
          summary: snapshot.summary,
        };

        lastSubmission = {
          submissionId,
          submittedAt,
          overallStatus: snapshot.overallStatus,
          deliveredToWaiters,
          ...(feedbackPath ? { feedbackPath } : {}),
        };

        pushActivity({
          kind: "review_submitted",
          overallStatus: snapshot.overallStatus,
          message:
            deliveredToWaiters > 0
              ? `Sent to ${deliveredToWaiters} waiting terminal(s) (${snapshot.overallStatus})`
              : `Confirmed (${snapshot.overallStatus})${feedbackPath ? ` → ${feedbackPath}` : ""}`,
        });

        try {
          options.onReviewSubmitted?.(submission);
        } catch {
          // Do not fail HTTP response when terminal callback throws
        }

        broadcastEvent("review-submitted", submission);
        broadcastUpdate({ reason: "review_submitted" });

        const dispatch: FeedbackDispatch = {
          status: deliveredToWaiters > 0 ? "waiting_terminal" : "inbox",
        };
        return {
          ...snapshot,
          live: getLiveState(),
          delivery: {
            submissionId,
            submittedAt,
            deliveredToWaiters,
            ...(feedbackPath ? { feedbackPath } : {}),
            feedbackMarkdown,
            dispatch,
          },
        };
      };

      if (demo && demoSnapshot) {
        const parsed = parseReviewPayload(rawBody, demoSnapshot.blueprint);
        const { review } = demoSnapshot;
        const notes = parsed.generalNotes ?? review?.generalNotes ?? "";
        const takenBack = new Set(parsed.clearNodeSignoffs?.map(({ nodeId }) => nodeId));
        const nodeSignoffs = review?.nodeSignoffs?.filter(({ nodeId }) => !takenBack.has(nodeId));
        const before = { ...demoSnapshot, review: review && { ...review, nodeSignoffs } };
        demoSnapshot = applyDemoReview(before, parsed.decisions, notes, parsed.nodeSignoffs);
        demoSnapshot = {
          ...demoSnapshot,
          mode: { demo: true, readonly },
        };
        const responsePayload = handleSubmission(
          demoSnapshot,
          parsed.submitToTerminal,
          parsed.locale,
          true,
        );
        sendJson(res, 200, responsePayload);
        return;
      }

      const blueprint = loadBlueprintFromDisk(cwd, planPath);
      const parsed = maskKnownSecretsDeep(cwd, parseReviewPayload(rawBody, blueprint));
      if (parsed.nodeSignoffs?.length) {
        const early = listNotStarted(
          parsed,
          await loadWorkspaceSnapshot(cwd, { planPath, readonly }),
        );
        if (early.length > 0) {
          const text =
            parsed.locale === "en"
              ? `There is nothing to look at yet: ${early.join(", ")}. Open it and press “Undo”, then save again.`
              : `还没开工，没有东西可看：${early.join("、")}。打开它点“撤销”，再保存一次。`;
          throw new HttpError(409, text, "not-started", early.join(", "));
        }
      }
      // Before saveReview takes its lock: this asks git, which can be slow.
      await noteFiles(cwd, blueprint, parsed);
      try {
        saveReview(cwd, blueprint, parsed);
      } catch (err) {
        if (sendUnsavedReview(res, err)) return;
        throw err;
      }

      let snapshot = await loadRealState(parsed.locale);
      try {
        const ctxConfig = loadProjectContextConfig(cwd);
        const ctxSnapshot = buildProjectContextSnapshot({
          cwd,
          snapshot,
          config: ctxConfig,
          requests: loadRequests(cwd),
          locale: parsed.locale ?? "zh",
        });
        syncContextPackToDisk(cwd, ctxSnapshot);
      } catch {
        // Best-effort refresh of .planlens/context-pack.md
      }

      const reapedTerminals = await reapOwnedOrcaTerminals({
        requestIds: listAnsweredRequests(snapshot),
        reason: "node_accepted",
      });
      if (reapedTerminals.length > 0) {
        snapshot = await loadRealState(parsed.locale);
        broadcastUpdate({ reason: "terminals_reaped" });
      }

      const responsePayload = handleSubmission(
        snapshot,
        parsed.submitToTerminal,
        parsed.locale,
        false,
      );
      if (
        parsed.dispatchRunnerId &&
        "delivery" in responsePayload &&
        responsePayload.delivery.deliveredToWaiters === 0
      ) {
        const { delivery } = responsePayload;
        try {
          const { dispatch, reaped } = await dispatchFeedback({
            snapshot,
            feedback: delivery.feedbackMarkdown,
            runnerId: parsed.dispatchRunnerId,
            model: parsed.dispatchModel,
            locale: parsed.locale ?? "zh",
          });
          delivery.dispatch = dispatch;
          reapedTerminals.push(...reaped);
        } catch (err) {
          // The verdicts are saved, so the answer must not read as a failed save.
          const reason = err instanceof Error ? err.message : String(err);
          delivery.dispatch = { status: "failed", reason };
        }
      }

      sendJson(res, 200, {
        ...responsePayload,
        ...(reapedTerminals.length > 0 ? { reapedTerminals } : {}),
      });
      return;
    }

    if (method === "POST" && pathname === "/api/nodes/dispatch") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Node dispatch is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = maskKnownSecretsDeep(cwd, await readJsonBody(req));
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid dispatch payload: expected object");
      }
      const nodeId = typeof rawBody.nodeId === "string" ? rawBody.nodeId.trim() : "";
      const runnerId = typeof rawBody.runnerId === "string" ? rawBody.runnerId.trim() : "";
      const model = parseOptionalModel(rawBody.model);
      const extraInstruction =
        typeof rawBody.extraInstruction === "string"
          ? redactSecrets(rawBody.extraInstruction.trim())
          : undefined;
      if (!nodeId) {
        throw new HttpError(400, "nodeId must be a non-empty string");
      }
      if (!runnerId) {
        throw new HttpError(400, "runnerId must be a non-empty string");
      }

      const snapshot = await loadRealState();
      const targetNode = snapshot.nodes.find((n) => n.id === nodeId);
      if (!targetNode) {
        throw new HttpError(404, `Unknown nodeId: "${nodeId}"`);
      }

      const reqLocale: "zh" | "en" = rawBody.locale === "en" ? "en" : "zh";
      const runner = await findRunner(runnerId, reqLocale);

      const contextConfig = loadProjectContextConfig(cwd);
      const unreadable = listUnreadableRules(cwd, contextConfig);
      if (unreadable.length > 0 && rawBody.forceDispatch !== true) {
        sendUnreadableRules(res, unreadable, reqLocale);
        return;
      }
      const existing = loadRequests(cwd);
      const requestEntry = newRequest(runner, model, {
        targetNodeId: targetNode.id,
        title: targetNode.title,
        expectedOutcome: targetNode.summary,
      });
      const context = prepareContext(requestEntry, {
        snapshot,
        config: contextConfig,
        requests: existing,
        targetNodeId: targetNode.id,
        locale: reqLocale,
      });

      const { request, deliveredToWaiters } = await startRequest(
        requestEntry,
        runner,
        buildNodeDispatchPrompt({
          projectRoot: cwd,
          blueprint: snapshot.blueprint,
          locale: reqLocale,
          ...(model ? { model } : {}),
          node: {
            id: targetNode.id,
            title: targetNode.title,
            summary: targetNode.summary,
            expectedFiles: targetNode.expectedFiles,
            ...(targetNode.verifyCmd ? { verifyCmd: targetNode.verifyCmd } : {}),
            ...(targetNode.missing ? { missing: targetNode.missing } : {}),
            ...(targetNode.isHalfDone ? { isHalfDone: true } : {}),
            ...(targetNode.reworkReasons.length > 0
              ? { reworkReasons: describeRework(targetNode, reqLocale) }
              : {}),
            ...(targetNode.assumptionStates.length > 0
              ? {
                  assumptions: targetNode.assumptionStates.map((a) => ({
                    id: a.id,
                    statement: a.statement,
                    state: a.state,
                    ...(a.decision?.selectedOption
                      ? { selectedOption: a.decision.selectedOption }
                      : {}),
                    ...(a.decision?.note ? { note: a.decision.note } : {}),
                  })),
                }
              : {}),
            ...(targetNode.humanSignoff?.note ? { signoffNote: targetNode.humanSignoff.note } : {}),
          },
          ...(extraInstruction ? { extraInstruction } : {}),
          relatedHistory: await renderTaskHistory({
            cwd,
            query: {
              title: targetNode.title,
              body: targetNode.summary,
              nodeId: targetNode.id,
              files: targetNode.expectedFiles,
            },
            snapshot,
            requests: existing.filter((item) => item.targetNodeId !== targetNode.id),
            locale: reqLocale,
          }),
          ...context,
        }),
      );

      pushActivity({
        kind: "agent_note",
        nodeId: targetNode.id,
        message: `Node "${targetNode.title}" dispatched -> ${runner.label}${model ? ` (${model})` : ""}`,
      });
      broadcastUpdate({ reason: "request_created", path: targetNode.id });
      sendJson(res, 201, { request, deliveredToWaiters });
      return;
    }

    if (method === "POST" && pathname === "/api/terminals/gc") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Terminal GC is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req).catch(() => ({}));
      const nodeId =
        isRecord(rawBody) && typeof rawBody.nodeId === "string" ? rawBody.nodeId.trim() : "";
      const requestId =
        isRecord(rawBody) && typeof rawBody.requestId === "string" ? rawBody.requestId.trim() : "";

      let reaped: ReapedTerminalInfo[];
      if (nodeId || requestId) {
        reaped = await reapOwnedOrcaTerminals({
          ...(nodeId ? { nodeIds: new Set([nodeId]) } : {}),
          ...(requestId ? { requestIds: new Set([requestId]) } : {}),
          reason: "manual_gc",
        });
      } else {
        reaped = await reapOwnedOrcaTerminals({
          requestIds: listAnsweredRequests(await loadRealState()),
          reason: "manual_gc",
        });
      }

      if (reaped.some((r) => r.ok)) {
        broadcastUpdate({ reason: "terminals_reaped" });
      }
      const updatedSnapshot = await loadRealState(lang);
      sendJson(res, 200, {
        reaped,
        snapshot: { ...updatedSnapshot, live: getLiveState() },
      });
      return;
    }

    if (method === "POST" && pathname === "/api/verify/all") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Batch verification is disabled in demo or read-only mode",
        });
        return;
      }
      const done = new Set<string>();
      let [ranCount, failedCount] = [0, 0];
      await withCheckTurn(
        cwd,
        "foreground",
        async (signal) => {
          const blueprint = loadBlueprintFromDisk(cwd, planPath);
          const { nodes } = await loadRealState();
          for (const node of nodes) {
            const cmd = node.verifyCmd?.trim() ?? "";
            // One run answers for every milestone that has this check.
            if (!isPartOfFullRun(node) || done.has(cmd)) continue;
            done.add(cmd);
            const { result } = await verifyNode(node, blueprint, signal);
            if (signal.aborted) return;
            ranCount += 1;
            if (result.exitCode !== 0) failedCount += 1;
          }
        },
        { signal: stopping.signal, locale: lang },
      );

      broadcastUpdate({ reason: "verify_done" });
      sendJson(res, 200, { ranCount, failedCount });
      return;
    }

    if (method === "GET" && pathname === "/api/delivery/status") {
      const langParam = requestUrl.searchParams.get("lang");
      const lang: "zh" | "en" = langParam === "en" ? "en" : "zh";
      const snapshot = demo && demoSnapshot ? demoSnapshot : await loadRealState(lang);
      const status = await getDeliveryStatus(cwd, snapshot, lang);
      sendJson(res, 200, status);
      return;
    }

    if (method === "POST" && pathname === "/api/delivery/commit") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Local commit is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (
        !isRecord(rawBody) ||
        typeof rawBody.message !== "string" ||
        rawBody.message.trim().length === 0
      ) {
        throw new HttpError(400, "message must be a non-empty string");
      }
      const { files } = rawBody;
      const isList = Array.isArray(files) && files.every((file) => typeof file === "string");
      if (files !== undefined && !isList) {
        throw new HttpError(400, "files must be an array of strings");
      }
      const reqLocale: "zh" | "en" = rawBody.locale === "en" ? "en" : "zh";
      const before = await loadRealState(reqLocale);
      if (rawBody.anyway !== true) {
        const { doubts } = await getDeliveryStatus(cwd, before, reqLocale);
        if (doubts.length > 0) {
          sendJson(res, 409, { code: "DELIVERY_IN_DOUBT", error: doubts.join(" "), doubts });
          return;
        }
      }
      const commitRes = await commitLocalDelivery(cwd, rawBody.message, files);
      if (!commitRes.ok) {
        const { code } = commitRes;
        if (code === "DELIVERY_FILES_CHANGED") {
          const error = "Other files have changed by now";
          sendJson(res, 409, { code, error, files: commitRes.files });
          return;
        }
        const silence = reqLocale === "zh" ? "没有说原因。" : "no reason given.";
        const why = code === "COMMIT_FAILED" ? commitRes.detail || silence : undefined;
        throw new HttpError(400, "Nothing was committed", code, why);
      }
      const firstLine = commitRes.message.split(/\r?\n/)[0]!;
      const sealedIteration = await sealDoneNodesIntoIteration({
        label: firstLine,
        commitSha: commitRes.commitSha,
        advanceBaseRef: true,
        locale: reqLocale,
      });
      pushActivity({
        kind: "file_changed",
        message: `Local commit ${commitRes.commitSha.slice(0, 7)}: ${firstLine}`,
      });
      if (sealedIteration) {
        pushActivity({
          kind: "blueprint_updated",
          message: `Sealed iteration ${sealedIteration.id} (${sealedIteration.nodeIds.length} nodes)`,
        });
      }
      broadcastUpdate({ reason: "delivery_committed" });
      const snapshot = await loadRealState(reqLocale);
      const delivery = await getDeliveryStatus(cwd, snapshot, reqLocale);
      const left = before.nodes.filter((node) => !isDeliverable(node));
      const keptBase = describeUnsettled(left, reqLocale);
      sendJson(res, 200, {
        commitSha: commitRes.commitSha,
        message: commitRes.message,
        sealedIteration,
        ...(keptBase ? { keptBase } : {}),
        snapshot: { ...snapshot, live: getLiveState() },
        delivery,
      });
      return;
    }

    if (method === "POST" && pathname === "/api/iterations/archive") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Archiving iterations is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = maskKnownSecretsDeep(cwd, await readJsonBody(req).catch(() => ({})));
      const label =
        isRecord(rawBody) && typeof rawBody.label === "string" && rawBody.label.trim().length > 0
          ? redactSecrets(rawBody.label.trim())
          : undefined;
      const advanceBaseRef = isRecord(rawBody) && rawBody.advanceBaseRef === true;
      let headSha: string | undefined;
      try {
        const sha = (await getHeadSha(cwd)).trim();
        if (sha.length > 0) headSha = sha;
      } catch {
        headSha = undefined;
      }
      const reqLocale: "zh" | "en" = isRecord(rawBody) && rawBody.locale === "en" ? "en" : "zh";
      const iteration = await sealDoneNodesIntoIteration({
        label,
        commitSha: headSha,
        advanceBaseRef,
        locale: reqLocale,
      });
      if (!iteration) {
        throw new HttpError(400, "No finished milestone waits to be sealed", "NOTHING_TO_SEAL");
      }
      pushActivity({
        kind: "blueprint_updated",
        message: `Sealed iteration "${iteration.label}" (${iteration.nodeIds.length} nodes)`,
      });
      broadcastUpdate({ reason: "blueprint_updated" });
      const snapshot = await loadRealState(reqLocale);
      sendJson(res, 200, {
        iteration,
        snapshot: { ...snapshot, live: getLiveState() },
      });
      return;
    }

    if (method === "POST" && pathname === "/api/verify") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Verification is disabled in demo or read-only mode",
        });
        return;
      }

      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid verify payload: expected object");
      }
      if ("cmd" in rawBody) {
        throw new HttpError(400, "Arbitrary cmd is not allowed; send only { nodeId }");
      }
      const unexpectedKeys = Object.keys(rawBody).filter((key) => key !== "nodeId");
      if (unexpectedKeys.length > 0) {
        throw new HttpError(
          400,
          `Unexpected field(s) in verify payload: ${unexpectedKeys.join(", ")}`,
        );
      }
      if (typeof rawBody.nodeId !== "string" || rawBody.nodeId.trim().length === 0) {
        throw new HttpError(400, "nodeId must be a non-empty string");
      }
      const nodeId = rawBody.nodeId.trim();

      let blueprint: Blueprint;
      try {
        blueprint = loadBlueprintFromDisk(cwd, planPath);
      } catch (err: unknown) {
        if (err instanceof WorkspaceFileError && err.code === "ENOENT") {
          throw new HttpError(400, err.message);
        }
        throw err;
      }
      const node = blueprint.nodes.find((entry) => entry.id === nodeId);
      if (!node) {
        throw new HttpError(400, `Unknown nodeId: "${nodeId}"`);
      }
      if (typeof node.verifyCmd !== "string" || node.verifyCmd.trim().length === 0) {
        throw new HttpError(400, `Node "${nodeId}" has no declared verifyCmd`);
      }

      const done = await withCheckTurn(
        cwd,
        "foreground",
        (signal) => verifyNode(node, blueprint, signal),
        {
          signal: stopping.signal,
          locale: requestUrl.searchParams.get("lang") === "en" ? "en" : "zh",
        },
      );
      if (!done) throw new HttpError(503, "The server is closing");
      const { runs, result } = done;
      const firstRun = runs[0];
      broadcastUpdate({ reason: "verify_done", path: node.id });
      if (!firstRun) {
        const minutes = Math.round(result.durationMs / 60_000);
        const message = `Stopped after ${minutes} min without a result`;
        throw new HttpError(504, message, "CHECK_TOO_SLOW", String(minutes));
      }
      sendJson(res, 200, { nodeId: node.id, run: firstRun, runs });
      return;
    }

    if (method === "POST" && pathname === "/api/scope/accept") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Scope actions are disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid scope payload: expected JSON object");
      }
      const file = typeof rawBody.file === "string" ? rawBody.file.trim() : "";
      if (!isSafeRelativeRepoPath(cwd, file)) {
        throw new HttpError(400, "Invalid file path");
      }
      const fallback = derivedPlan();
      if (fallback && !fallback.baseRef) {
        const pinnedBase = await getBranchMergeBase(cwd);
        if (pinnedBase) fallback.baseRef = pinnedBase;
      }
      const requestedNodeId =
        typeof rawBody.nodeId === "string" && rawBody.nodeId.trim().length > 0
          ? rawBody.nodeId.trim()
          : undefined;
      const normalizedFile = file.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
      let targetId = "";
      const takeOver = (current: Blueprint): Blueprint => {
        const { nodes } = withoutStarter(current);
        const targetNode = requestedNodeId ? nodes.find((n) => n.id === requestedNodeId) : nodes[0];
        if (!targetNode) {
          throw new HttpError(
            400,
            requestedNodeId
              ? `Unknown nodeId: "${requestedNodeId}"`
              : "Blueprint has no nodes to accept this file into",
          );
        }
        targetId = targetNode.id;
        if (!targetNode.expectedFiles.includes(normalizedFile)) {
          targetNode.expectedFiles = [...targetNode.expectedFiles, normalizedFile];
        }
        return current;
      };
      updateBlueprintFile(cwd, takeOver, fallback);
      pushActivity({
        kind: "blueprint_updated",
        nodeId: targetId,
        path: normalizedFile,
        message: `Added ${normalizedFile} → ${targetId}`,
      });
      broadcastUpdate({ reason: "blueprint_updated", path: normalizedFile });
      const snapshot = await loadRealState(lang);
      sendJson(res, 200, { ...snapshot, live: getLiveState() });
      return;
    }

    if (method === "POST" && pathname === "/api/scope/rebase") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Scope actions are disabled in demo or read-only mode",
        });
        return;
      }
      const headSha = (await getHeadSha(cwd)).trim();
      if (!headSha) {
        throw new HttpError(400, "Could not resolve HEAD commit SHA");
      }
      const unsettled = describeUnsettled((await loadRealState(lang)).nodes, lang);
      if (unsettled) throw new HttpError(409, unsettled, "BASE_STILL_NEEDED");
      updateBlueprintFile(cwd, (current) => ({ ...current, baseRef: headSha }), derivedPlan());
      pushActivity({
        kind: "blueprint_updated",
        message: `Rebased blueprint baseRef → ${headSha.slice(0, 7)}`,
      });
      broadcastUpdate({ reason: "blueprint_updated" });
      const snapshot = await loadRealState(lang);
      sendJson(res, 200, { ...snapshot, live: getLiveState() });
      return;
    }

    // Localhost-only single-tab Fleet Proxy: /api/fleet/proxy/:workspaceId/api/...
    if (pathname.startsWith("/api/fleet/proxy/")) {
      const ALLOWED_PROXY_PATHS = new Set([
        "/api/state",
        "/api/baseline",
        "/api/events",
        "/api/review",
        "/api/review/handled",
        "/api/feedback",
        "/api/verify",
        "/api/examples",
        "/api/areas",
        "/api/diff",
        "/api/artifact",
        "/api/scope/explain",
        "/api/scope/accept",
        "/api/scope/rebase",
        "/api/terminals/gc",
        "/api/iterations/archive",
        "/api/runners",
        "/api/requests",
        "/api/requests/check",
        "/api/journal",
        "/api/journal/retract",
        "/api/rules",
        "/api/deadends",
        "/api/context",
        "/api/blueprint/synthesize",
        "/api/nodes/dispatch",
        "/api/verify/all",
        "/api/delivery/status",
        "/api/delivery/commit",
      ]);
      if ((readonly || demo) && isChange) {
        sendJson(res, 403, { error: "Server is in read-only or demo mode" });
        return;
      }
      const rest = pathname.slice("/api/fleet/proxy/".length);
      const slashIdx = rest.indexOf("/");
      const isRead = method === "GET" || method === "HEAD";
      if (slashIdx <= 0) {
        sendJson(res, 404, { error: "Unsupported proxy path" });
        return;
      }
      const targetWorkspaceId = decodeURIComponent(rest.slice(0, slashIdx));
      const subPath = rest.slice(slashIdx);
      if (!ALLOWED_PROXY_PATHS.has(subPath)) {
        sendJson(res, 404, { error: "Unsupported proxy path" });
        return;
      }
      const entry = listFleetEntries().find((item) => item.workspaceId === targetWorkspaceId);
      if (!entry) throw notRunning(targetWorkspaceId);
      if (entry.port === boundPort) {
        sendJson(res, 400, { error: "Cannot proxy to self" });
        return;
      }

      const proxyHeaders: Record<string, string> = {
        Host: `${BIND_HOST}:${entry.port}`,
        Origin: `http://${BIND_HOST}:${entry.port}`,
      };
      if (typeof req.headers["content-type"] === "string") {
        proxyHeaders["Content-Type"] = req.headers["content-type"];
      }
      if (typeof req.headers.accept === "string") {
        proxyHeaders.Accept = req.headers.accept;
      }

      await new Promise<void>((resolve) => {
        const upstreamReq = http.request(
          {
            hostname: BIND_HOST,
            port: entry.port,
            path: `${subPath}${requestUrl.search}`,
            method,
            headers: proxyHeaders,
          },
          (upstreamRes) => {
            res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
            upstreamRes.pipe(res);
            upstreamRes.on("end", () => resolve());
            upstreamRes.on("error", () => {
              if (!res.writableEnded) res.end();
              resolve();
            });
          },
        );
        // What changes something may take as long as a check does.
        const limit =
          isRead && subPath !== "/api/events"
            ? setTimeout(() => {
                if (!res.headersSent) answerFailure(res, noAnswer(entry.name));
                upstreamReq.destroy();
              }, options.peerLimitMs ?? PEER_READ_LIMIT_MS)
            : undefined;
        upstreamReq.on("close", () => clearTimeout(limit));
        upstreamReq.on("error", () => {
          if (!res.headersSent) {
            answerFailure(res, noAnswer(entry.name, 502));
          } else if (!res.writableEnded) {
            res.end();
          }
          resolve();
        });
        res.on("close", () => {
          if (!res.writableEnded && !upstreamReq.destroyed) {
            upstreamReq.destroy();
          }
          resolve();
        });
        if (isRead) {
          upstreamReq.end();
        } else {
          req.pipe(upstreamReq);
        }
      });
      return;
    }

    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    if (method === "GET" || method === "HEAD") {
      serveStatic(res, uiDistDir, pathname, method === "HEAD");
      return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
  };

  const server = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (res.headersSent) res.end();
      else answerFailure(res, err);
    });
  });

  boundPort = await listenWithRetry(server, options.port);
  const port = boundPort;

  if (!demo) {
    keepRecordsPrivate(cwd);
    void removeLeftovers();
    withdrawService = await announceService({
      workspaceId,
      name: workspaceInfo.name,
      cwd,
      port,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      env: pickAgentFolders(),
      ...(planPath ? { plan: planPath } : {}),
    });
  }

  if (!demo) {
    nested = await listNestedWorktrees(cwd);
    const onWatchEvent = (prefix: string, filename: string | Buffer | null) => {
      const rawName =
        typeof filename === "string" ? filename : filename ? filename.toString("utf8") : "";
      const relPath = (prefix ? path.posix.join(prefix, rawName) : rawName)
        .replace(/\\/g, "/")
        .replace(/^(?:\.\/)+/, "");
      if (shouldIgnoreWatchPath(relPath)) return;
      if (nested.some((folder) => `${relPath}/`.startsWith(`${folder}/`))) return;
      const reason: ActivityKind =
        relPath === ".planlens/blueprint.json" ? "blueprint_updated" : "file_changed";
      scheduleBroadcast({ reason, path: relPath });
    };

    let recursiveAttached = false;
    try {
      const rootWatcher = watch(cwd, { recursive: true }, (_event, filename) => {
        onWatchEvent("", filename);
      });
      rootWatcher.on("error", () => {
        // Ignore transient watcher errors (e.g., directory removed during teardown)
      });
      watchers.push(rootWatcher);
      recursiveAttached = true;
    } catch {
      recursiveAttached = false;
    }

    if (!recursiveAttached) {
      const watchTargets = [".planlens", ".git", "src", "ui", "test", "docs"];
      for (const relTarget of watchTargets) {
        const fullTarget = path.join(cwd, relTarget);
        if (!existsSync(fullTarget)) continue;
        try {
          const watcher = watch(fullTarget, (_event, filename) => {
            onWatchEvent(relTarget, filename);
          });
          watcher.on("error", () => {
            // Ignore transient watcher errors
          });
          watchers.push(watcher);
        } catch {
          // Ignore non-watchable targets
        }
      }
    }
  }

  const close = ({ isWanted = false } = {}): Promise<void> => {
    if (closed) return Promise.resolve();
    closed = true;

    clearInterval(heartbeatTimer);
    clearInterval(elsewhereTimer);

    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    if (autoVerifyTimer) clearTimeout(autoVerifyTimer);
    stopping.abort();

    while (watchers.length > 0) {
      const watcher = watchers.pop()!;
      try {
        watcher.close();
      } catch {
        // ignore watcher close errors
      }
    }

    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore SSE close errors
      }
    }
    sseClients.clear();
    terminalClients.clear();

    withdrawService({ isWanted: isWanted && !readonly });

    const closing = new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
    return Promise.all([closing, autoVerifyRun, ...behind]).then(() => undefined);
  };

  if (!demo && !readonly) {
    try {
      maintainMemory(await loadRealState());
    } catch {
      // An unreadable workspace is reported by /api/state; upkeep can wait.
    }
  }

  return {
    url: `http://${BIND_HOST}:${port}`,
    port,
    close,
  };
}
