import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  type FSWatcher,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  watch,
} from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import {
  buildProjectContextSnapshot,
  defaultProjectContextConfig,
  loadProjectContextConfig,
  saveProjectContextConfig,
  syncContextPackToDisk,
  validateProjectContextConfig,
  writeIterationArchive,
} from "../engine/contextManager.js";
import { commitLocalDelivery, getDeliveryStatus } from "../engine/delivery.js";
import { applyDemoReview, createDemoSnapshot, getDemoDiff } from "../engine/demoData.js";
import { type FeedbackLocale, formatReviewFeedback } from "../engine/feedback.js";
import {
  isPidAlive,
  listFleetEntries,
  queryFleetStatus,
  registerFleetServer,
  unregisterFleetServer,
} from "../engine/fleetRegistry.js";
import { getBranchMergeBase, getFileDiff, getHeadSha, inspectGit } from "../engine/gitInspector.js";
import {
  activateOrcaWorktree,
  bootstrapLocalGitFolder,
  closeOrcaTerminal,
  createOrcaWorktree,
  getOrcaAgentModels,
  getOrcaSnapshot,
  launchOrcaAgent,
  normalizeFsPath,
  spawnPlanlensWorker,
} from "../engine/orca.js";
import type { WorkbenchSnapshot } from "../engine/reconciler.js";
import {
  appendRequirementNodeToBlueprint,
  buildNodeDispatchPrompt,
  buildRequirementPrompt,
  buildSynthesizeBlueprintPrompt,
  listAvailableRunners,
  loadRequests,
  type RequirementRelationType,
  type RequirementRequest,
  resolveExecutable,
  resolveRunnerById,
  saveRequests,
  spawnCliRunner,
  validateModelId,
} from "../engine/runners.js";
import {
  atomicWriteJson,
  atomicWriteText,
  type Blueprint,
  type BlueprintIteration,
  hashStatement,
  type NodeSignoff,
  type ReviewAction,
  type ReviewDecision,
  type ReviewFile,
  type ReviewOverallStatus,
  reconcileReviewDecisions,
  validateReview,
} from "../engine/schema.js";
import { explainScopeDriftFile } from "../engine/scopeDriftExplainer.js";
import { runVerification } from "../engine/verifier.js";
import {
  loadBlueprintFromDisk,
  loadEffectiveBlueprint,
  loadReviewFromDisk,
  loadStrictBlueprint,
  loadWorkspaceSnapshot,
  WorkspaceFileError,
} from "../engine/workspace.js";

const BIND_HOST = "127.0.0.1";
const DEFAULT_PORT = 4310;
const MAX_PORT_ATTEMPTS = 20;
const MAX_BODY_BYTES = 1024 * 1024;
const WATCH_DEBOUNCE_MS = 150;
const HEARTBEAT_INTERVAL_MS = 20_000;
const MAX_ACTIVITY_ENTRIES = 30;

const ALLOWED_HOST_RE = /^(127\.0\.0\.1|localhost)(:\d+)?$/;
const ALLOWED_ORIGIN_HOSTNAMES = new Set(["127.0.0.1", "localhost"]);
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

export function computeWorkspaceId(cwd: string): string {
  let normalized: string;
  try {
    normalized = realpathSync(cwd);
  } catch {
    normalized = path.resolve(cwd);
  }
  return createHash("sha256").update(normalized).digest("hex").slice(0, 12);
}

export interface WorkspaceInfo {
  id: string;
  cwd: string;
  name: string;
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
}

export interface PlanlensServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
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

function sendHtml(res: http.ServerResponse, status: number, html: string, headOnly: boolean): void {
  const buf = Buffer.from(html, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Content-Length": buf.length,
  });
  res.end(headOnly ? undefined : buf);
}

function validateHostAndOrigin(req: http.IncomingMessage, expectedPort?: number): void {
  const host = req.headers.host;
  if (typeof host !== "string" || !ALLOWED_HOST_RE.test(host)) {
    throw new HttpError(403, "Forbidden Host header");
  }

  const origin = req.headers.origin;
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
    if (expectedPort !== undefined) {
      const originPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
      if (originPort !== String(expectedPort)) {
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
  return !(rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel));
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
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
}

function parseReviewPayload(
  body: unknown,
  blueprint: Blueprint,
): {
  decisions: ReviewDecision[];
  nodeSignoffs?: NodeSignoff[];
  clearNodeSignoffs?: string[];
  generalNotes?: string;
  submitToTerminal?: boolean;
  locale?: FeedbackLocale;
  dispatchRunnerId?: string;
  dispatchModel?: string;
} {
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
  const decisions: ReviewDecision[] = body.decisions.map((item, idx) => {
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

    const decision: ReviewDecision = {
      assumptionId: item.assumptionId,
      nodeId,
      statementHash,
      action: item.action as ReviewAction,
    };
    if (item.selectedOption !== undefined) {
      decision.selectedOption = item.selectedOption;
    }
    if (item.note !== undefined) {
      decision.note = item.note;
    }
    return decision;
  });

  let nodeSignoffs: NodeSignoff[] | undefined;
  if (body.nodeSignoffs !== undefined) {
    if (!Array.isArray(body.nodeSignoffs)) {
      throw new HttpError(400, "Invalid review payload: nodeSignoffs must be an array");
    }
    const validNodeIds = new Set(blueprint.nodes.map((n) => n.id));
    nodeSignoffs = body.nodeSignoffs.map((item, idx) => {
      if (!isRecord(item)) {
        throw new HttpError(400, `Invalid nodeSignoffs[${idx}]: expected object`);
      }
      if (typeof item.nodeId !== "string" || !validNodeIds.has(item.nodeId.trim())) {
        throw new HttpError(400, `Invalid nodeSignoffs[${idx}].nodeId: unknown node`);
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
      const signoff: NodeSignoff = {
        nodeId: item.nodeId.trim(),
        action: item.action,
        updatedAt:
          typeof item.updatedAt === "string" && item.updatedAt.trim().length > 0
            ? item.updatedAt.trim()
            : new Date().toISOString(),
      };
      if (typeof item.note === "string" && item.note.length > 0) {
        signoff.note = item.note;
      }
      return signoff;
    });
  }

  let clearNodeSignoffs: string[] | undefined;
  if (body.clearNodeSignoffs !== undefined) {
    if (!Array.isArray(body.clearNodeSignoffs)) {
      throw new HttpError(400, "Invalid clearNodeSignoffs: expected string array");
    }
    clearNodeSignoffs = body.clearNodeSignoffs
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .map((id) => id.trim());
  }

  const result: {
    decisions: ReviewDecision[];
    nodeSignoffs?: NodeSignoff[];
    clearNodeSignoffs?: string[];
    generalNotes?: string;
    submitToTerminal?: boolean;
    locale?: FeedbackLocale;
    dispatchRunnerId?: string;
    dispatchModel?: string;
  } = {
    decisions,
  };
  if (nodeSignoffs !== undefined) {
    result.nodeSignoffs = nodeSignoffs;
  }
  if (clearNodeSignoffs !== undefined && clearNodeSignoffs.length > 0) {
    result.clearNodeSignoffs = clearNodeSignoffs;
  }
  if (typeof body.generalNotes === "string") {
    result.generalNotes = body.generalNotes;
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
  if (
    rel === "node_modules" ||
    rel.startsWith("node_modules/") ||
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
    rel === ".planlens/review-feedback.md" ||
    rel === ".planlens/context-pack.md" ||
    rel === ".planlens/server.json"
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
const TRY_IT_TIMEOUT_MS = 15_000;
const TRY_IT_MAX_BYTES = 8192;

function capTryItOutput(text: string): string {
  if (Buffer.byteLength(text, "utf8") <= TRY_IT_MAX_BYTES) return text;
  let out = text.slice(0, TRY_IT_MAX_BYTES);
  while (Buffer.byteLength(out, "utf8") > TRY_IT_MAX_BYTES) {
    out = out.slice(0, -1);
  }
  return `${out}\n…(truncated)`;
}

function executeTryIt(
  cwd: string,
  cmd: string,
  input: string,
): Promise<{
  exitCode: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}> {
  return new Promise((resolve) => {
    const startMs = Date.now();
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const child = spawn(cmd, {
      cwd,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PLANLENS_TRY_INPUT: input,
      },
    });

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearTimeout(termTimer);
      resolve({
        exitCode,
        durationMs: Math.max(0, Date.now() - startMs),
        stdout: capTryItOutput(stdout),
        stderr: capTryItOutput(stderr),
        timedOut,
      });
    };

    let killTimer: NodeJS.Timeout | undefined;
    const termTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish(124);
      }, 1500);
      killTimer.unref?.();
    }, TRY_IT_TIMEOUT_MS);
    termTimer.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < TRY_IT_MAX_BYTES * 2) {
        stdout += chunk.toString("utf8");
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < TRY_IT_MAX_BYTES * 2) {
        stderr += chunk.toString("utf8");
      }
    });
    child.on("error", (err) => {
      stderr += err.message;
      finish(1);
    });
    child.on("close", (code) => {
      finish(timedOut ? 124 : (code ?? 1));
    });

    try {
      child.stdin?.write(input);
      child.stdin?.end();
    } catch {
      // ignore closed stdin errors
    }
  });
}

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
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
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
  let pendingWatchMeta: { reason: ActivityKind; path?: string } | null = null;
  let closed = false;
  let boundPort = 0;
  const workspaceId = computeWorkspaceId(cwd);
  const workspaceInfo: WorkspaceInfo = {
    id: demo ? "demo" : workspaceId,
    cwd,
    name: path.basename(cwd) || "Project",
  };
  const serverInfoPath = path.join(cwd, ".planlens", "server.json");

  const getLiveState = (): LiveServerState => ({
    terminalWaiterCount: terminalClients.size,
    recentActivity: recentActivity.slice(0, MAX_ACTIVITY_ENTRIES),
    lastSubmission,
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
        client.write(": ping\n\n");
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
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      const metaToEmit = pendingWatchMeta;
      pendingWatchMeta = null;
      if (metaToEmit?.path) {
        pushActivity({
          kind: metaToEmit.reason,
          path: metaToEmit.path,
          message: metaToEmit.path,
        });
      }
      broadcastUpdate(metaToEmit ?? undefined);
    }, WATCH_DEBOUNCE_MS);
  };

  const lastAutoVerifyMtimeByNode = new Map<string, number>();
  const runningAutoVerifyNodes = new Set<string>();
  const autoVerifyTimers = new Set<NodeJS.Timeout>();

  const scheduleAutoReverifyIfNeeded = (snapshot: WorkbenchSnapshot): void => {
    if (demo || readonly || options.disableAutoVerify || closed) return;
    for (const node of snapshot.nodes) {
      if (!node.needsAutoReverify || !node.verifyCmd) continue;
      const mtimeKey = Math.floor(node.ownLatestMtimeMs ?? 1);
      if ((lastAutoVerifyMtimeByNode.get(node.id) ?? 0) >= mtimeKey) continue;
      if (runningAutoVerifyNodes.has(node.id)) continue;

      lastAutoVerifyMtimeByNode.set(node.id, mtimeKey);
      runningAutoVerifyNodes.add(node.id);
      const cmd = node.verifyCmd;
      const targetNodeId = node.id;
      const targetTitle = node.title;
      const timer = setTimeout(() => {
        autoVerifyTimers.delete(timer);
        if (closed) {
          runningAutoVerifyNodes.delete(targetNodeId);
          return;
        }
        void (async () => {
          try {
            pushActivity({
              kind: "verify_start",
              nodeId: targetNodeId,
              message: `Auto re-verifying "${targetTitle}" after code update`,
            });
            let gitHead: string | undefined;
            try {
              const sha = await getHeadSha(cwd);
              if (sha.length > 0) gitHead = sha;
            } catch {
              gitHead = undefined;
            }
            const evidencePath = path.join(cwd, ".planlens", "evidence.json");
            const runs = await runVerification({
              cwd,
              cmd,
              nodeIds: [targetNodeId],
              evidencePath,
              gitHead,
            });
            const first = runs[0];
            pushActivity({
              kind: "verify_done",
              nodeId: targetNodeId,
              message: `Auto re-verify "${targetTitle}" exit=${first?.exitCode ?? 1}`,
            });
            broadcastUpdate({ reason: "verify_done", path: targetNodeId });
          } catch {
            // Best-effort auto re-verify; never crash server
          } finally {
            runningAutoVerifyNodes.delete(targetNodeId);
          }
        })();
      }, 400);
      timer.unref?.();
      autoVerifyTimers.add(timer);
    }
  };

  const loadRealState = async (): Promise<WorkbenchSnapshot> => {
    const snap = await loadWorkspaceSnapshot(cwd, { planPath, readonly });
    scheduleAutoReverifyIfNeeded(snap);
    return snap;
  };

  const sealAcceptedNodesIntoIteration = async (params: {
    label?: string;
    commitSha?: string;
    advanceBaseRef?: boolean;
    locale?: "zh" | "en";
  }): Promise<BlueprintIteration | null> => {
    if (demo || readonly) return null;
    const reqLocale = params.locale ?? "zh";
    const isZh = reqLocale === "zh";
    const snap = await loadWorkspaceSnapshot(cwd, { planPath, readonly });
    const unarchivedAccepted = snap.nodes.filter(
      (n) => n.humanState === "human_accepted" && !n.iterationId,
    );
    if (unarchivedAccepted.length === 0) return null;

    let blueprint: Blueprint;
    try {
      blueprint = loadStrictBlueprint(cwd);
    } catch (err: unknown) {
      if (err instanceof WorkspaceFileError && err.code === "ENOENT") {
        const effective = await loadEffectiveBlueprint(cwd, planPath);
        if (effective.nodes.length === 0) return null;
        blueprint = {
          ...effective,
          source: "blueprint-json",
          sourcePath: ".planlens/blueprint.json",
        };
      } else {
        throw err;
      }
    }

    const existingIterations = blueprint.iterations ?? [];
    const iterIndex = existingIterations.length + 1;
    const iterId = `iter-${iterIndex}`;
    const nodeIds = unarchivedAccepted.map((n) => n.id);
    const nodeIdSet = new Set(nodeIds);
    const defaultLabel = isZh
      ? `第 ${iterIndex} 轮交付 · ${unarchivedAccepted
          .slice(0, 2)
          .map((n) => n.title)
          .join(" / ")}`
      : `Iteration ${iterIndex} · ${unarchivedAccepted
          .slice(0, 2)
          .map((n) => n.title)
          .join(" / ")}`;
    const iteration: BlueprintIteration = {
      id: iterId,
      label: params.label?.trim() || defaultLabel,
      ...(params.commitSha ? { commitSha: params.commitSha } : {}),
      deliveredAt: new Date().toISOString(),
      nodeIds,
      summary: unarchivedAccepted.map((n) => n.title).join(isZh ? "、" : ", "),
    };

    blueprint.nodes = blueprint.nodes.map((node) =>
      nodeIdSet.has(node.id) ? { ...node, iterationId: iterId } : node,
    );
    blueprint.iterations = [...existingIterations, iteration];
    if (params.advanceBaseRef && params.commitSha) {
      blueprint.baseRef = params.commitSha;
    }

    atomicWriteJson(path.join(cwd, ".planlens", "blueprint.json"), blueprint);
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

    const latestRequests = loadRequests(cwd);
    let dirty = false;
    const updatedRequests = latestRequests.map((req) => {
      const info = byReqId.get(req.id);
      if (!info?.ok) return req;
      dirty = true;
      return {
        ...req,
        terminalState: "closed" as const,
        terminalClosedAt: nowIso,
        terminalCloseReason: params.reason,
        ...(params.reason === "node_accepted" && req.status === "dispatched"
          ? { status: "done" as const }
          : {}),
        updatedAt: nowIso,
      };
    });
    if (dirty) {
      saveRequests(cwd, updatedRequests);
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

  const getCurrentState = async (): Promise<WorkbenchSnapshot> => {
    if (demo && demoSnapshot) {
      return {
        ...demoSnapshot,
        mode: { demo: true, readonly },
      };
    }
    return loadRealState();
  };

  const handleRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const requestUrl = new URL(req.url ?? "/", `http://${BIND_HOST}`);
    const pathname = requestUrl.pathname;

    if (pathname.startsWith("/api/")) {
      validateHostAndOrigin(req, method === "POST" ? boundPort : undefined);
    }

    if (method === "GET" && pathname === "/api/state") {
      const snapshot = await getCurrentState();
      sendJson(res, 200, {
        ...snapshot,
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
      const snapshot = await getCurrentState();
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
      const rawBody = await readJsonBody(req);
      let validated: ReturnType<typeof validateProjectContextConfig>;
      try {
        validated = validateProjectContextConfig(rawBody);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpError(400, msg);
      }
      const savedConfig = saveProjectContextConfig(cwd, validated);
      const snapshot = await loadRealState();
      const ctx = buildProjectContextSnapshot({
        cwd,
        snapshot,
        config: savedConfig,
        requests: loadRequests(cwd),
        locale: "zh",
      });
      syncContextPackToDisk(cwd, ctx);
      ctx.contextPackSynced = true;
      pushActivity({
        kind: "blueprint_updated",
        path: ".planlens/context.json",
        message: `Context baseline updated (rev ${ctx.contextHash}, ${ctx.health.metrics.enabledInvariantCount} invariant(s))`,
      });
      broadcastUpdate({
        reason: "blueprint_updated",
        path: ".planlens/context.json",
      });
      sendJson(res, 200, ctx);
      return;
    }

    if (method === "POST" && pathname === "/api/context/sync") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Syncing context pack is disabled in demo or read-only mode",
        });
        return;
      }
      const snapshot = await loadRealState();
      const config = loadProjectContextConfig(cwd);
      const ctx = buildProjectContextSnapshot({
        cwd,
        snapshot,
        config,
        requests: loadRequests(cwd),
        locale: "zh",
      });
      syncContextPackToDisk(cwd, ctx);
      ctx.contextPackSynced = true;
      pushActivity({
        kind: "blueprint_updated",
        path: ".planlens/context-pack.md",
        message: `Context pack synced (rev ${ctx.contextHash})`,
      });
      broadcastUpdate({
        reason: "blueprint_updated",
        path: ".planlens/context-pack.md",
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

    if (method === "POST" && pathname === "/api/requests") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Creating requirements is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid request payload: expected object");
      }
      const title = typeof rawBody.title === "string" ? rawBody.title.trim() : "";
      const expectedOutcome =
        typeof rawBody.expectedOutcome === "string" ? rawBody.expectedOutcome.trim() : "";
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
        const trimmedNote = rawBody.relationNote.trim().slice(0, 120);
        if (trimmedNote.length > 0) relationNote = trimmedNote;
      }

      const reqLocale: "zh" | "en" = rawBody.locale === "en" ? "en" : "zh";
      const orcaSnap = await getOrcaSnapshot();
      const orcaModels = orcaSnap.available ? await getOrcaAgentModels() : undefined;
      const runner = resolveRunnerById(
        cwd,
        runnerId,
        terminalClients.size,
        orcaSnap.available,
        reqLocale,
        orcaModels,
      );
      if (!runner) {
        throw new HttpError(400, `Unknown runnerId: "${runnerId}"`);
      }
      if (!runner.available) {
        throw new HttpError(
          400,
          `Runner "${runner.label}" (${runnerId}) is not available right now`,
        );
      }

      const blueprint = await loadEffectiveBlueprint(cwd, planPath);
      const contextConfig = loadProjectContextConfig(cwd);
      const existingRequests = loadRequests(cwd);
      const forceDispatch = rawBody.forceDispatch === true;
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
                ? "Dispatch blocked due to high-severity context drift. Resolve blockers or check Force Dispatch."
                : "当前项目存在高风险上下文漂移，已按策略拦截派发；请先处理卡点或勾选强制派发。",
            code: "CONTEXT_DRIFT_BLOCKED",
            health: preContext.health,
          });
          return;
        }
      }

      const id = `req-${Date.now()}-${randomBytes(3).toString("hex")}`;
      const nowIso = new Date().toISOString();
      const promptFile = `.planlens/request-${id}.md`;
      const initialStatus =
        runner.kind === "terminal" || runner.kind === "orca"
          ? "dispatched"
          : runner.kind === "cli"
            ? "running"
            : "queued";

      const requestEntry: RequirementRequest = {
        id,
        title,
        expectedOutcome,
        dependsOnNodeIds,
        ...(relationType ? { relationType } : {}),
        ...(relationNote ? { relationNote } : {}),
        runnerId: runner.id,
        runnerLabel: runner.label,
        ...(model ? { model } : {}),
        status: initialStatus,
        createdAt: nowIso,
        updatedAt: nowIso,
        promptFile,
      };

      const pinnedBase =
        blueprint.baseRef && blueprint.baseRef !== "HEAD"
          ? blueprint.baseRef
          : ((await getBranchMergeBase(cwd)) ?? ((await getHeadSha(cwd)).trim() || undefined));
      const baseBlueprint: Blueprint = {
        ...blueprint,
        ...(pinnedBase ? { baseRef: pinnedBase } : {}),
      };
      const updatedBlueprint = appendRequirementNodeToBlueprint(
        baseBlueprint,
        requestEntry,
        reqLocale,
      );
      atomicWriteJson(path.join(cwd, ".planlens", "blueprint.json"), updatedBlueprint);
      broadcastUpdate({
        reason: "blueprint_updated",
        path: ".planlens/blueprint.json",
      });

      const postBlueprintSnapshot = await loadRealState();
      const dispatchContext = buildProjectContextSnapshot({
        cwd,
        snapshot: postBlueprintSnapshot,
        config: contextConfig,
        requests: existingRequests,
        targetNodeId: id,
        dependsOnNodeIds,
        locale: reqLocale,
      });
      requestEntry.contextHash = dispatchContext.contextHash;
      requestEntry.contextTokenEstimate = dispatchContext.compiledPacket.estimatedTokens;
      try {
        syncContextPackToDisk(cwd, dispatchContext);
      } catch {
        // Non-fatal if context pack cannot be refreshed
      }

      const prompt = buildRequirementPrompt({
        blueprint: updatedBlueprint,
        request: requestEntry,
        contextHash: dispatchContext.contextHash,
        locale: reqLocale,
        ...(contextConfig.autoInjectOnDispatch
          ? { contextPacket: dispatchContext.compiledPacket }
          : {}),
      });
      atomicWriteText(path.join(cwd, promptFile), prompt);

      const nextRequests = [requestEntry, ...existingRequests].slice(0, 50);
      saveRequests(cwd, nextRequests);

      const deliveredToWaiters = runner.kind === "terminal" ? terminalClients.size : 0;

      if (runner.kind === "terminal") {
        const eventPayload: RequestSubmissionEvent = {
          request: requestEntry,
          prompt,
          promptPath: promptFile,
          deliveredToWaiters,
        };
        broadcastEvent("request-submitted", eventPayload);
      } else if (runner.kind === "orca" && runner.orcaAgent) {
        const launchRes = await launchOrcaAgent({
          cwd,
          agent: runner.orcaAgent,
          prompt,
          ...(model ? { model } : {}),
        });
        requestEntry.status = launchRes.ok ? "dispatched" : "failed";
        requestEntry.outputTail = launchRes.outputTail;
        if (launchRes.ok && launchRes.handle) {
          requestEntry.orcaTerminalHandle = launchRes.handle;
          requestEntry.terminalState = "alive";
        }
        requestEntry.updatedAt = new Date().toISOString();
        const updatedList = nextRequests.map((item) => (item.id === id ? requestEntry : item));
        saveRequests(cwd, updatedList);
        nextRequests.splice(0, nextRequests.length, ...updatedList);
      } else if (runner.kind === "cli") {
        spawnCliRunner({
          cwd,
          runner,
          prompt,
          requestId: id,
          ...(model ? { model } : {}),
          onUpdate: (patch) => {
            const current = loadRequests(cwd);
            const updated = current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    ...patch,
                    updatedAt: new Date().toISOString(),
                  }
                : item,
            );
            saveRequests(cwd, updated);
            broadcastUpdate({ reason: "request_updated", path: id });
          },
        });
      }

      pushActivity({
        kind: "agent_note",
        message: `New requirement "${title}" -> ${runner.label}${model ? ` (${model})` : ""}`,
      });
      broadcastUpdate({ reason: "request_created", path: promptFile });

      sendJson(res, 201, {
        request: requestEntry,
        requests: nextRequests,
        deliveredToWaiters,
      });
      return;
    }

    if (method === "POST" && pathname === "/api/blueprint/synthesize") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Blueprint synthesis is disabled in demo or read-only mode",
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
      const orcaSnap = await getOrcaSnapshot();
      const orcaModels = orcaSnap.available ? await getOrcaAgentModels() : undefined;
      const runner = resolveRunnerById(
        cwd,
        runnerId,
        terminalClients.size,
        orcaSnap.available,
        reqLocale,
        orcaModels,
      );
      if (!runner) {
        throw new HttpError(400, `Unknown runnerId: "${runnerId}"`);
      }
      if (!runner.available) {
        throw new HttpError(
          400,
          `Runner "${runner.label}" (${runnerId}) is not available right now`,
        );
      }

      const currentSnapshot = await getCurrentState();
      const id = `req-${Date.now()}-${randomBytes(3).toString("hex")}`;
      const nowIso = new Date().toISOString();
      const promptFile = `.planlens/request-${id}.md`;
      const initialStatus =
        runner.kind === "terminal" || runner.kind === "orca"
          ? "dispatched"
          : runner.kind === "cli"
            ? "running"
            : "queued";

      const requestEntry: RequirementRequest = {
        id,
        title: reqLocale === "en" ? "AI Blueprint Synthesis" : "AI 整理白话蓝图",
        expectedOutcome:
          reqLocale === "en"
            ? "Read repository docs and diffs, then synthesize a clear plain-language .planlens/blueprint.json with real dependencies, origins, and optional live Try-It specs."
            : "通读仓库文档与改动，将当前粗解析预览整理成清晰中文白话蓝图（.planlens/blueprint.json），含真实依赖、节点由来与试跑台。",
        dependsOnNodeIds: [],
        runnerId: runner.id,
        runnerLabel: runner.label,
        ...(model ? { model } : {}),
        status: initialStatus,
        createdAt: nowIso,
        updatedAt: nowIso,
        promptFile,
      };

      const mergeBase = await getBranchMergeBase(cwd);
      const bpBase = currentSnapshot.blueprint.baseRef?.trim();
      const headSha = currentSnapshot.git.headSha;
      const suggestedBaseRef =
        bpBase && bpBase !== "HEAD" && bpBase !== headSha
          ? bpBase
          : mergeBase && mergeBase !== headSha
            ? mergeBase
            : currentSnapshot.git.baseRef && currentSnapshot.git.baseRef !== "HEAD"
              ? currentSnapshot.git.baseRef
              : headSha || "HEAD";
      let synthChangedFiles = currentSnapshot.git.files.map((f) => f.path);
      if (suggestedBaseRef && suggestedBaseRef !== currentSnapshot.git.baseRef) {
        const fullGit = await inspectGit(cwd, suggestedBaseRef);
        synthChangedFiles = fullGit.files.map((f) => f.path);
      }

      const prompt = buildSynthesizeBlueprintPrompt({
        cwd,
        blueprint: currentSnapshot.blueprint,
        changedFiles: synthChangedFiles,
        headSha,
        baseRef: suggestedBaseRef,
        locale: reqLocale,
      });
      atomicWriteText(path.join(cwd, promptFile), prompt);

      const existing = loadRequests(cwd);
      const nextRequests = [requestEntry, ...existing].slice(0, 50);
      saveRequests(cwd, nextRequests);

      const deliveredToWaiters = runner.kind === "terminal" ? terminalClients.size : 0;

      if (runner.kind === "terminal") {
        broadcastEvent("request-submitted", {
          request: requestEntry,
          prompt,
          promptPath: promptFile,
          deliveredToWaiters,
        });
      } else if (runner.kind === "orca" && runner.orcaAgent) {
        const launchRes = await launchOrcaAgent({
          cwd,
          agent: runner.orcaAgent,
          prompt,
          ...(model ? { model } : {}),
        });
        requestEntry.status = launchRes.ok ? "dispatched" : "failed";
        requestEntry.outputTail = launchRes.outputTail;
        if (launchRes.ok && launchRes.handle) {
          requestEntry.orcaTerminalHandle = launchRes.handle;
          requestEntry.terminalState = "alive";
        }
        requestEntry.updatedAt = new Date().toISOString();
        const updatedList = nextRequests.map((item) => (item.id === id ? requestEntry : item));
        saveRequests(cwd, updatedList);
        nextRequests.splice(0, nextRequests.length, ...updatedList);
      } else if (runner.kind === "cli") {
        spawnCliRunner({
          cwd,
          runner,
          prompt,
          requestId: id,
          ...(model ? { model } : {}),
          onUpdate: (patch) => {
            const current = loadRequests(cwd);
            const updated = current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    ...patch,
                    updatedAt: new Date().toISOString(),
                  }
                : item,
            );
            saveRequests(cwd, updated);
            broadcastUpdate({ reason: "request_updated", path: id });
          },
        });
      }

      pushActivity({
        kind: "agent_note",
        message: `Synthesize plain-language blueprint -> ${runner.label}${model ? ` (${model})` : ""}`,
      });
      broadcastUpdate({ reason: "request_created", path: promptFile });

      sendJson(res, 201, {
        request: requestEntry,
        requests: nextRequests,
        deliveredToWaiters,
      });
      return;
    }

    if (method === "GET" && pathname === "/api/fleet") {
      if (demo && demoSnapshot) {
        const nodes = demoSnapshot.nodes;
        const acceptedCount = nodes.filter((n) => n.humanState === "human_accepted").length;
        const inProgressCount = nodes.filter((n) => n.humanState === "in_progress").length;
        const needsDecisionCount = nodes.filter((n) => n.humanState === "needs_decision").length;
        const needsReworkCount = demoSnapshot.summary.needsReworkCount ?? 0;
        const readyForReviewCount = demoSnapshot.summary.readyForReviewCount ?? 0;
        const attentionItems = nodes
          .filter(
            (n) =>
              n.humanState === "needs_rework" ||
              n.humanState === "needs_decision" ||
              n.humanState === "ready_for_review",
          )
          .map((n) => ({
            nodeId: n.id,
            title: n.title,
            summary: n.summary,
            humanState: n.humanState,
            hasImplementation: n.matchedFiles.length > 0 || Boolean(n.latestEvidence),
            hasTryIt: Boolean(n.tryIt),
          }));
        sendJson(res, 200, {
          fleet: [
            {
              workspaceId: "demo",
              name: "planlens (demo)",
              blueprintTitle: demoSnapshot.blueprint.title,
              branch: demoSnapshot.git.branch,
              cwd,
              port: boundPort,
              url: `http://${BIND_HOST}:${boundPort}/`,
              isCurrent: true,
              overallStatus: demoSnapshot.overallStatus,
              totalNodes: nodes.length,
              acceptedCount,
              inProgressCount,
              needsDecisionCount,
              needsReworkCount,
              readyForReviewCount,
              scopeDriftCount: demoSnapshot.summary.scopeDriftCount,
              warningsCount: demoSnapshot.summary.warningsCount,
              attentionCount: needsDecisionCount + needsReworkCount + readyForReviewCount,
              terminalWaiterCount: terminalClients.size,
              attentionItems,
            },
          ],
        });
        return;
      }
      const currentSnapshot = await getCurrentState();
      const fleet = await queryFleetStatus(
        workspaceId,
        boundPort,
        {
          overallStatus: currentSnapshot.overallStatus,
          blueprint: { title: currentSnapshot.blueprint.title },
          git: { branch: currentSnapshot.git.branch },
          nodes: currentSnapshot.nodes.map((n) => ({
            id: n.id,
            title: n.title,
            summary: n.summary,
            humanState: n.humanState,
            matchedFiles: n.matchedFiles,
            latestEvidence: n.latestEvidence,
            tryIt: n.tryIt,
          })),
          summary: {
            pendingAssumptionsCount: currentSnapshot.summary.pendingAssumptionsCount,
            needsReworkCount: currentSnapshot.summary.needsReworkCount,
            readyForReviewCount: currentSnapshot.summary.readyForReviewCount,
            scopeDriftCount: currentSnapshot.summary.scopeDriftCount,
            warningsCount: currentSnapshot.summary.warningsCount,
          },
          live: { terminalWaiterCount: terminalClients.size },
        },
        cwd,
      );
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
      if (!result.ok) {
        sendJson(res, 502, { error: result.detail ?? "Orca activate failed" });
        return;
      }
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
      const targetPath = expandHomePath(rawBody.path);
      if (!targetPath || !existsSync(targetPath) || !statSync(targetPath).isDirectory()) {
        throw new HttpError(400, `Directory does not exist: ${targetPath}`);
      }
      const spawned = await spawnPlanlensWorker({ targetDir: targetPath });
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
        const others = listFleetEntries().filter(
          (entry) => entry.workspaceId !== workspaceId && entry.port !== port,
        );
        const redirectUrl = others.length > 0 ? `http://127.0.0.1:${others[0]!.port}/` : null;
        unregisterFleetServer(workspaceId, process.pid);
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
      if (!target) {
        sendJson(res, 404, {
          error: `Workspace not found in active fleet: ${targetWorkspaceId}`,
        });
        return;
      }

      // Remove from registry first and stop only the local PlanLens process.
      // Never delete any project files, git worktrees, or .planlens/ data.
      unregisterFleetServer(target.workspaceId, target.pid);
      if (target.pid !== process.pid) {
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
        unregisterFleetServer(target.workspaceId, target.pid);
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
      const goal =
        typeof rawBody.goal === "string" && rawBody.goal.trim().length > 0
          ? rawBody.goal.trim()
          : undefined;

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
        const initialPrompt =
          typeof rawBody.initialPrompt === "string" && rawBody.initialPrompt.trim().length > 0
            ? rawBody.initialPrompt.trim()
            : undefined;

        const created = await createOrcaWorktree({
          repoId,
          name,
          baseBranch,
          agent,
          ...(model ? { model } : {}),
          prompt: initialPrompt,
        });
        if (!created.ok || !created.path) {
          sendJson(res, 502, {
            error: created.error ?? "Failed to create Orca worktree",
          });
          return;
        }
        const spawned = await spawnPlanlensWorker({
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
        const parentDir =
          typeof rawBody.parentDir === "string" ? expandHomePath(rawBody.parentDir) : "";
        const name = typeof rawBody.name === "string" ? rawBody.name.trim() : "";
        const title =
          typeof rawBody.title === "string" && rawBody.title.trim().length > 0
            ? rawBody.title.trim()
            : name;
        if (!parentDir || !name) {
          throw new HttpError(400, "parentDir and name are required");
        }
        if (name === "." || name === ".." || !/^[a-zA-Z0-9._\-\u4e00-\u9fff]+$/.test(name)) {
          throw new HttpError(400, "Invalid folder name: avoid slashes or special characters");
        }
        if (!existsSync(parentDir) || !statSync(parentDir).isDirectory()) {
          throw new HttpError(400, `Parent directory does not exist: ${parentDir}`);
        }
        const targetDir = path.join(parentDir, name);
        if (existsSync(targetDir)) {
          sendJson(res, 409, {
            error: `Directory already exists: ${targetDir}`,
          });
          return;
        }
        await bootstrapLocalGitFolder({ targetDir, title, goal });
        const spawned = await spawnPlanlensWorker({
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

    if (method === "POST" && pathname === "/api/try-it") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Try-It execution is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid try-it payload: expected object");
      }
      if ("cmd" in rawBody) {
        throw new HttpError(400, "Arbitrary cmd is not allowed; send only { nodeId, input }");
      }
      const unexpectedKeys = Object.keys(rawBody).filter(
        (key) => key !== "nodeId" && key !== "input",
      );
      if (unexpectedKeys.length > 0) {
        throw new HttpError(
          400,
          `Unexpected field(s) in try-it payload: ${unexpectedKeys.join(", ")}`,
        );
      }
      if (typeof rawBody.nodeId !== "string" || rawBody.nodeId.trim().length === 0) {
        throw new HttpError(400, "nodeId must be a non-empty string");
      }
      const input =
        rawBody.input === undefined
          ? ""
          : typeof rawBody.input === "string"
            ? rawBody.input
            : (() => {
                throw new HttpError(400, "input must be a string");
              })();
      const nodeId = rawBody.nodeId.trim();
      const blueprint = await loadEffectiveBlueprint(cwd, planPath);
      const node = blueprint.nodes.find((entry) => entry.id === nodeId);
      if (!node) {
        throw new HttpError(400, `Unknown nodeId: "${nodeId}"`);
      }
      if (!node.tryIt || typeof node.tryIt.cmd !== "string" || node.tryIt.cmd.trim().length === 0) {
        throw new HttpError(400, `Node "${nodeId}" has no declared tryIt command`);
      }
      const result = await executeTryIt(cwd, node.tryIt.cmd, input);
      sendJson(res, 200, {
        nodeId: node.id,
        ...result,
        executedAt: new Date().toISOString(),
      });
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
              ? "演示模式下的模拟范围漂移文件。"
              : "Simulated scope drift file in demo mode.",
          reasonSummary:
            lang === "zh"
              ? "用于展示计划外改动溯源与归属建议。"
              : "Shown to demonstrate scope drift explanation and triage.",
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
      const event = pushActivity({
        kind: "agent_note",
        message: rawBody.message.trim(),
        ...(typeof rawBody.nodeId === "string" ? { nodeId: rawBody.nodeId.trim() } : {}),
      });
      sendJson(res, 200, { event });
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
        const feedbackMarkdown = formatReviewFeedback(snapshot, effectiveLocale);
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

        return {
          ...snapshot,
          live: getLiveState(),
          delivery: {
            submissionId,
            submittedAt,
            deliveredToWaiters,
            ...(feedbackPath ? { feedbackPath } : {}),
            feedbackMarkdown,
          },
        };
      };

      if (demo && demoSnapshot) {
        const parsed = parseReviewPayload(rawBody, demoSnapshot.blueprint);
        const notes = parsed.generalNotes ?? demoSnapshot.review?.generalNotes ?? "";
        demoSnapshot = applyDemoReview(demoSnapshot, parsed.decisions, notes, parsed.nodeSignoffs);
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

      const blueprint = await loadEffectiveBlueprint(cwd, planPath);
      const parsed = parseReviewPayload(rawBody, blueprint);
      const prior = loadReviewFromDisk(cwd);

      const mergedById = new Map<string, ReviewDecision>();
      for (const decision of prior?.decisions ?? []) {
        mergedById.set(decision.assumptionId, decision);
      }
      for (const decision of parsed.decisions) {
        mergedById.set(decision.assumptionId, { ...decision });
      }

      const mergedSignoffs = new Map<string, NodeSignoff>();
      for (const signoff of prior?.nodeSignoffs ?? []) {
        mergedSignoffs.set(signoff.nodeId, signoff);
      }
      for (const clearedId of parsed.clearNodeSignoffs ?? []) {
        mergedSignoffs.delete(clearedId);
      }
      for (const signoff of parsed.nodeSignoffs ?? []) {
        mergedSignoffs.set(signoff.nodeId, { ...signoff });
      }
      const nodeSignoffs = Array.from(mergedSignoffs.values());

      const generalNotes =
        parsed.generalNotes !== undefined ? parsed.generalNotes : prior?.generalNotes;

      const candidateReview: ReviewFile = {
        blueprintVersion: blueprint.version,
        reviewedAt: new Date().toISOString(),
        overallStatus: "pending_review",
        decisions: Array.from(mergedById.values()),
      };
      if (nodeSignoffs.length > 0) {
        candidateReview.nodeSignoffs = nodeSignoffs;
      }
      if (generalNotes !== undefined) {
        candidateReview.generalNotes = generalNotes;
      }

      const reconciled = reconcileReviewDecisions(blueprint, candidateReview);
      const nextReview: ReviewFile = {
        blueprintVersion: blueprint.version,
        reviewedAt: candidateReview.reviewedAt,
        overallStatus: reconciled.overallStatus,
        decisions: reconciled.decisions,
      };
      if (nodeSignoffs.length > 0) {
        nextReview.nodeSignoffs = nodeSignoffs;
      }
      if (generalNotes !== undefined) {
        nextReview.generalNotes = generalNotes;
      }

      const validatedReview = validateReview(nextReview);
      const reviewPath = path.join(cwd, ".planlens", "review.json");
      atomicWriteJson(reviewPath, validatedReview);

      let snapshot = await loadRealState();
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

      const acceptedNodeIds = new Set(
        snapshot.nodes.filter((n) => n.humanState === "human_accepted").map((n) => n.id),
      );
      let reapedTerminals: ReapedTerminalInfo[] = [];
      if (!demo && !readonly && acceptedNodeIds.size > 0) {
        reapedTerminals = await reapOwnedOrcaTerminals({
          nodeIds: acceptedNodeIds,
          reason: "node_accepted",
        });
        if (reapedTerminals.length > 0) {
          snapshot = await loadRealState();
          broadcastUpdate({ reason: "terminals_reaped" });
        }
      }

      const responsePayload = handleSubmission(
        snapshot,
        parsed.submitToTerminal,
        parsed.locale,
        false,
      );
      if (reapedTerminals.length > 0) {
        (responsePayload as Record<string, unknown>).reapedTerminals = reapedTerminals;
      }

      // Optional direct AI dispatch when no terminal waiter is attached
      if (
        parsed.submitToTerminal &&
        parsed.dispatchRunnerId &&
        "delivery" in responsePayload &&
        responsePayload.delivery &&
        responsePayload.delivery.deliveredToWaiters === 0
      ) {
        const orcaSnap = await getOrcaSnapshot();
        const orcaModels = orcaSnap.available ? await getOrcaAgentModels() : undefined;
        const runner = resolveRunnerById(
          cwd,
          parsed.dispatchRunnerId,
          terminalClients.size,
          orcaSnap.available,
          parsed.locale ?? "zh",
          orcaModels,
        );
        if (runner?.available && runner.kind !== "terminal") {
          const affectedNodes = snapshot.nodes.filter(
            (n) => n.humanState === "needs_rework" || n.humanState === "needs_decision",
          );
          const targetNodeId = affectedNodes.length === 1 ? affectedNodes[0]!.id : undefined;
          const id = `req-${Date.now()}-${randomBytes(3).toString("hex")}`;
          const nowIso = new Date().toISOString();
          const promptFile = `.planlens/request-${id}.md`;
          const promptText = responsePayload.delivery.feedbackMarkdown;
          atomicWriteText(path.join(cwd, promptFile), promptText);
          const requestEntry: RequirementRequest = {
            id,
            ...(targetNodeId ? { targetNodeId } : {}),
            title: parsed.locale === "en" ? "Review feedback dispatch" : "评审反馈派发",
            expectedOutcome:
              snapshot.overallStatus === "changes_requested"
                ? "按人工打回/改选意见返工并重跑验证"
                : "按人工拍板结论继续推进",
            dependsOnNodeIds: [],
            runnerId: runner.id,
            runnerLabel: runner.label,
            ...(parsed.dispatchModel ? { model: parsed.dispatchModel } : {}),
            status:
              runner.kind === "orca" ? "dispatched" : runner.kind === "cli" ? "running" : "queued",
            createdAt: nowIso,
            updatedAt: nowIso,
            promptFile,
          };
          const existing = loadRequests(cwd);
          const nextRequests = [requestEntry, ...existing].slice(0, 50);
          saveRequests(cwd, nextRequests);

          if (runner.kind === "orca" && runner.orcaAgent) {
            const launchRes = await launchOrcaAgent({
              cwd,
              agent: runner.orcaAgent,
              prompt: promptText,
              ...(parsed.dispatchModel ? { model: parsed.dispatchModel } : {}),
            });
            requestEntry.status = launchRes.ok ? "dispatched" : "failed";
            requestEntry.outputTail = launchRes.outputTail;
            if (launchRes.ok && launchRes.handle) {
              requestEntry.orcaTerminalHandle = launchRes.handle;
              requestEntry.terminalState = "alive";
            }
            requestEntry.updatedAt = new Date().toISOString();
            saveRequests(
              cwd,
              nextRequests.map((item) => (item.id === id ? requestEntry : item)),
            );
            if (launchRes.ok && targetNodeId) {
              const superseded = await reapOwnedOrcaTerminals({
                nodeIds: new Set([targetNodeId]),
                excludeRequestId: id,
                reason: "superseded_by_redispatch",
              });
              if (superseded.length > 0) {
                reapedTerminals = [...reapedTerminals, ...superseded];
                (responsePayload as Record<string, unknown>).reapedTerminals = reapedTerminals;
              }
            }
          } else if (runner.kind === "cli") {
            spawnCliRunner({
              cwd,
              runner,
              prompt: promptText,
              requestId: id,
              ...(parsed.dispatchModel ? { model: parsed.dispatchModel } : {}),
              onUpdate: (patch) => {
                const current = loadRequests(cwd);
                const updated = current.map((item) =>
                  item.id === id
                    ? { ...item, ...patch, updatedAt: new Date().toISOString() }
                    : item,
                );
                saveRequests(cwd, updated);
                broadcastUpdate({ reason: "request_updated", path: id });
              },
            });
          }

          (responsePayload.delivery as Record<string, unknown>).dispatchedRunnerLabel =
            runner.label;
          (responsePayload.delivery as Record<string, unknown>).dispatchedRequestId = id;
          pushActivity({
            kind: "agent_note",
            message: `Review feedback dispatched -> ${runner.label}`,
          });
          broadcastUpdate({ reason: "request_created", path: promptFile });
        }
      }

      sendJson(res, 200, responsePayload);
      return;
    }

    if (method === "POST" && pathname === "/api/nodes/dispatch") {
      if (demo || readonly) {
        sendJson(res, 403, {
          error: "Node dispatch is disabled in demo or read-only mode",
        });
        return;
      }
      const rawBody = await readJsonBody(req);
      if (!isRecord(rawBody)) {
        throw new HttpError(400, "Invalid dispatch payload: expected object");
      }
      const nodeId = typeof rawBody.nodeId === "string" ? rawBody.nodeId.trim() : "";
      const runnerId = typeof rawBody.runnerId === "string" ? rawBody.runnerId.trim() : "";
      const model = parseOptionalModel(rawBody.model);
      const extraInstruction =
        typeof rawBody.extraInstruction === "string" ? rawBody.extraInstruction.trim() : undefined;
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
      const orcaSnap = await getOrcaSnapshot();
      const orcaModels = orcaSnap.available ? await getOrcaAgentModels() : undefined;
      const runner = resolveRunnerById(
        cwd,
        runnerId,
        terminalClients.size,
        orcaSnap.available,
        reqLocale,
        orcaModels,
      );
      if (!runner) {
        throw new HttpError(400, `Unknown runnerId: "${runnerId}"`);
      }
      if (!runner.available) {
        throw new HttpError(
          400,
          `Runner "${runner.label}" (${runnerId}) is not available right now`,
        );
      }

      const id = `req-${Date.now()}-${randomBytes(3).toString("hex")}`;
      const nowIso = new Date().toISOString();
      const promptFile = `.planlens/request-${id}.md`;
      const initialStatus =
        runner.kind === "terminal" || runner.kind === "orca"
          ? "dispatched"
          : runner.kind === "cli"
            ? "running"
            : "queued";

      const requestEntry: RequirementRequest = {
        id,
        targetNodeId: targetNode.id,
        title: targetNode.title,
        expectedOutcome: targetNode.summary,
        dependsOnNodeIds: [],
        runnerId: runner.id,
        runnerLabel: runner.label,
        ...(model ? { model } : {}),
        status: initialStatus,
        createdAt: nowIso,
        updatedAt: nowIso,
        promptFile,
      };

      const contextConfig = loadProjectContextConfig(cwd);
      const existing = loadRequests(cwd);
      const dispatchContext = buildProjectContextSnapshot({
        cwd,
        snapshot,
        config: contextConfig,
        requests: existing,
        targetNodeId: targetNode.id,
        locale: reqLocale,
      });
      requestEntry.contextHash = dispatchContext.contextHash;
      requestEntry.contextTokenEstimate = dispatchContext.compiledPacket.estimatedTokens;
      try {
        syncContextPackToDisk(cwd, dispatchContext);
      } catch {
        // Non-fatal if context pack cannot be refreshed
      }

      const prompt = buildNodeDispatchPrompt({
        blueprint: snapshot.blueprint,
        locale: reqLocale,
        ...(model ? { model } : {}),
        node: {
          id: targetNode.id,
          title: targetNode.title,
          summary: targetNode.summary,
          expectedFiles: targetNode.expectedFiles,
          ...(targetNode.verifyCmd ? { verifyCmd: targetNode.verifyCmd } : {}),
          ...(targetNode.reworkReasons.length > 0
            ? { reworkReasons: targetNode.reworkReasons }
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
        contextHash: dispatchContext.contextHash,
        ...(contextConfig.autoInjectOnDispatch
          ? { contextPacket: dispatchContext.compiledPacket }
          : {}),
      });
      atomicWriteText(path.join(cwd, promptFile), prompt);

      const nextRequests = [requestEntry, ...existing].slice(0, 50);
      saveRequests(cwd, nextRequests);

      const deliveredToWaiters = runner.kind === "terminal" ? terminalClients.size : 0;

      if (runner.kind === "terminal") {
        const eventPayload: RequestSubmissionEvent = {
          request: requestEntry,
          prompt,
          promptPath: promptFile,
          deliveredToWaiters,
        };
        broadcastEvent("request-submitted", eventPayload);
      } else if (runner.kind === "orca" && runner.orcaAgent) {
        const launchRes = await launchOrcaAgent({
          cwd,
          agent: runner.orcaAgent,
          prompt,
          ...(model ? { model } : {}),
        });
        requestEntry.status = launchRes.ok ? "dispatched" : "failed";
        requestEntry.outputTail = launchRes.outputTail;
        if (launchRes.ok && launchRes.handle) {
          requestEntry.orcaTerminalHandle = launchRes.handle;
          requestEntry.terminalState = "alive";
        }
        requestEntry.updatedAt = new Date().toISOString();
        const updatedList = nextRequests.map((item) => (item.id === id ? requestEntry : item));
        saveRequests(cwd, updatedList);
        if (launchRes.ok) {
          await reapOwnedOrcaTerminals({
            nodeIds: new Set([targetNode.id]),
            excludeRequestId: id,
            reason: "superseded_by_redispatch",
          });
        }
      } else if (runner.kind === "cli") {
        spawnCliRunner({
          cwd,
          runner,
          prompt,
          requestId: id,
          ...(model ? { model } : {}),
          onUpdate: (patch) => {
            const current = loadRequests(cwd);
            const updated = current.map((item) =>
              item.id === id ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item,
            );
            saveRequests(cwd, updated);
            broadcastUpdate({ reason: "request_updated", path: id });
          },
        });
      }

      pushActivity({
        kind: "agent_note",
        nodeId: targetNode.id,
        message: `Node "${targetNode.title}" dispatched -> ${runner.label}${model ? ` (${model})` : ""}`,
      });
      broadcastUpdate({ reason: "request_created", path: targetNode.id });
      sendJson(res, 201, { request: requestEntry, deliveredToWaiters });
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
        const currentSnapshot = await loadRealState();
        const acceptedNodeIds = new Set(
          currentSnapshot.nodes.filter((n) => n.humanState === "human_accepted").map((n) => n.id),
        );
        reaped = await reapOwnedOrcaTerminals({
          nodeIds: acceptedNodeIds,
          reason: "manual_gc",
        });
      }

      if (reaped.some((r) => r.ok)) {
        broadcastUpdate({ reason: "terminals_reaped" });
      }
      const updatedSnapshot = await loadRealState();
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
      const rawBody = await readJsonBody(req).catch(() => ({}));
      const onlyUnverified = isRecord(rawBody) && rawBody.onlyUnverified === true;

      const currentSnapshot = await loadRealState();
      const targets = currentSnapshot.nodes.filter(
        (n) => Boolean(n.verifyCmd?.trim()) && (!onlyUnverified || n.status !== "verified"),
      );

      let gitHead: string | undefined;
      try {
        gitHead = await getHeadSha(cwd);
      } catch {
        gitHead = undefined;
      }
      const evidencePath = path.join(cwd, ".planlens", "evidence.json");
      const results: Array<{
        nodeId: string;
        title: string;
        exitCode: number;
        durationMs: number;
      }> = [];
      let passedCount = 0;
      let failedCount = 0;

      for (const node of targets) {
        pushActivity({
          kind: "verify_start",
          nodeId: node.id,
          message: node.verifyCmd!,
        });
        const runs = await runVerification({
          cwd,
          cmd: node.verifyCmd!,
          nodeIds: [node.id],
          evidencePath,
          gitHead,
          onChunk: (chunk) => {
            broadcastEvent("verify-chunk", {
              nodeId: node.id,
              chunk,
              ts: Date.now(),
            });
          },
        });
        const firstRun = runs[0];
        const exitCode = firstRun?.exitCode ?? 1;
        const durationMs = firstRun?.durationMs ?? 0;
        if (exitCode === 0) passedCount += 1;
        else failedCount += 1;
        results.push({
          nodeId: node.id,
          title: node.title,
          exitCode,
          durationMs,
        });
        pushActivity({
          kind: "verify_done",
          nodeId: node.id,
          exitCode,
          durationMs,
          message: node.verifyCmd!,
        });
      }

      broadcastUpdate({ reason: "verify_done" });
      const snapshot = await loadRealState();
      sendJson(res, 200, {
        ranCount: targets.length,
        passedCount,
        failedCount,
        results,
        snapshot: { ...snapshot, live: getLiveState() },
      });
      return;
    }

    if (method === "GET" && pathname === "/api/delivery/status") {
      const langParam = requestUrl.searchParams.get("lang");
      const lang: "zh" | "en" = langParam === "en" ? "en" : "zh";
      const snapshot = demo && demoSnapshot ? demoSnapshot : await loadRealState();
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
      const reqLocale: "zh" | "en" = rawBody.locale === "en" ? "en" : "zh";
      const commitRes = await commitLocalDelivery(cwd, rawBody.message);
      if (!commitRes.ok) {
        sendJson(res, 400, { error: commitRes.error ?? "Commit failed" });
        return;
      }
      const firstLine = commitRes.message!.split(/\r?\n/)[0]!;
      const sealedIteration = await sealAcceptedNodesIntoIteration({
        label: firstLine,
        commitSha: commitRes.commitSha,
        advanceBaseRef: true,
        locale: reqLocale,
      });
      pushActivity({
        kind: "file_changed",
        message: `Local commit ${commitRes.commitSha!.slice(0, 7)}: ${firstLine}`,
      });
      if (sealedIteration) {
        pushActivity({
          kind: "blueprint_updated",
          message: `Sealed iteration ${sealedIteration.id} (${sealedIteration.nodeIds.length} nodes)`,
        });
      }
      broadcastUpdate({ reason: "delivery_committed" });
      const snapshot = await loadRealState();
      const delivery = await getDeliveryStatus(cwd, snapshot, reqLocale);
      sendJson(res, 200, {
        commitSha: commitRes.commitSha,
        message: commitRes.message,
        sealedIteration,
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
      const rawBody = await readJsonBody(req).catch(() => ({}));
      const label =
        isRecord(rawBody) && typeof rawBody.label === "string" && rawBody.label.trim().length > 0
          ? rawBody.label.trim()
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
      const iteration = await sealAcceptedNodesIntoIteration({
        label,
        commitSha: headSha,
        advanceBaseRef,
        locale: reqLocale,
      });
      if (!iteration) {
        sendJson(res, 400, {
          error: "No unarchived accepted nodes to seal",
        });
        return;
      }
      pushActivity({
        kind: "blueprint_updated",
        message: `Sealed iteration "${iteration.label}" (${iteration.nodeIds.length} nodes)`,
      });
      broadcastUpdate({ reason: "blueprint_updated" });
      const snapshot = await loadRealState();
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
        blueprint = await loadEffectiveBlueprint(cwd, planPath);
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

      let gitHead: string | undefined;
      try {
        gitHead = await getHeadSha(cwd);
      } catch {
        gitHead = undefined;
      }

      const evidencePath = path.join(cwd, ".planlens", "evidence.json");
      pushActivity({
        kind: "verify_start",
        nodeId: node.id,
        message: node.verifyCmd,
      });

      const runs = await runVerification({
        cwd,
        cmd: node.verifyCmd,
        nodeIds: [node.id],
        evidencePath,
        gitHead,
        onChunk: (chunk) => {
          broadcastEvent("verify-chunk", {
            nodeId: node.id,
            chunk,
            ts: Date.now(),
          });
        },
      });

      const firstRun = runs[0];
      pushActivity({
        kind: "verify_done",
        nodeId: node.id,
        exitCode: firstRun?.exitCode,
        durationMs: firstRun?.durationMs,
        message: node.verifyCmd,
      });

      broadcastUpdate({ reason: "verify_done", path: node.id });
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
      let blueprint: Blueprint;
      try {
        blueprint = loadStrictBlueprint(cwd);
      } catch (err: unknown) {
        if (err instanceof WorkspaceFileError && err.code === "ENOENT") {
          const effective = await loadEffectiveBlueprint(cwd, planPath);
          if (effective.nodes.length === 0) {
            throw new HttpError(400, err.message);
          }
          const pinnedBase = effective.baseRef ?? (await getBranchMergeBase(cwd)) ?? undefined;
          blueprint = {
            ...effective,
            source: "blueprint-json",
            sourcePath: ".planlens/blueprint.json",
            ...(pinnedBase ? { baseRef: pinnedBase } : {}),
          };
        } else {
          throw err;
        }
      }
      const requestedNodeId =
        typeof rawBody.nodeId === "string" && rawBody.nodeId.trim().length > 0
          ? rawBody.nodeId.trim()
          : undefined;
      const targetNode = requestedNodeId
        ? blueprint.nodes.find((n) => n.id === requestedNodeId)
        : blueprint.nodes[0];
      if (!targetNode) {
        throw new HttpError(
          400,
          requestedNodeId
            ? `Unknown nodeId: "${requestedNodeId}"`
            : "Blueprint has no nodes to accept this file into",
        );
      }
      const normalizedFile = file.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
      if (!targetNode.expectedFiles.includes(normalizedFile)) {
        targetNode.expectedFiles = [...targetNode.expectedFiles, normalizedFile];
      }
      const blueprintPath = path.join(cwd, ".planlens", "blueprint.json");
      atomicWriteJson(blueprintPath, blueprint);
      pushActivity({
        kind: "blueprint_updated",
        nodeId: targetNode.id,
        path: normalizedFile,
        message: `Added ${normalizedFile} → ${targetNode.id}`,
      });
      broadcastUpdate({ reason: "blueprint_updated", path: normalizedFile });
      const snapshot = await loadRealState();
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
      let blueprint: Blueprint;
      try {
        blueprint = loadStrictBlueprint(cwd);
      } catch (err: unknown) {
        if (err instanceof WorkspaceFileError && err.code === "ENOENT") {
          const effective = await loadEffectiveBlueprint(cwd, planPath);
          if (effective.nodes.length === 0) {
            throw new HttpError(400, err.message);
          }
          const pinnedBase = effective.baseRef ?? (await getBranchMergeBase(cwd)) ?? undefined;
          blueprint = {
            ...effective,
            source: "blueprint-json",
            sourcePath: ".planlens/blueprint.json",
            ...(pinnedBase ? { baseRef: pinnedBase } : {}),
          };
        } else {
          throw err;
        }
      }
      const headSha = (await getHeadSha(cwd)).trim();
      if (!headSha) {
        throw new HttpError(400, "Could not resolve HEAD commit SHA");
      }
      blueprint.baseRef = headSha;
      const blueprintPath = path.join(cwd, ".planlens", "blueprint.json");
      atomicWriteJson(blueprintPath, blueprint);
      pushActivity({
        kind: "blueprint_updated",
        message: `Rebased blueprint baseRef → ${headSha.slice(0, 7)}`,
      });
      broadcastUpdate({ reason: "blueprint_updated" });
      const snapshot = await loadRealState();
      sendJson(res, 200, { ...snapshot, live: getLiveState() });
      return;
    }

    // Localhost-only single-tab Fleet Proxy: /api/fleet/proxy/:workspaceId/api/...
    if (pathname.startsWith("/api/fleet/proxy/")) {
      const ALLOWED_PROXY_PATHS = new Set([
        "/api/state",
        "/api/events",
        "/api/review",
        "/api/verify",
        "/api/try-it",
        "/api/diff",
        "/api/artifact",
        "/api/scope/explain",
        "/api/scope/accept",
        "/api/scope/rebase",
        "/api/terminals/gc",
        "/api/iterations/archive",
        "/api/runners",
        "/api/requests",
        "/api/context",
        "/api/context/sync",
        "/api/blueprint/synthesize",
        "/api/nodes/dispatch",
        "/api/verify/all",
        "/api/delivery/status",
        "/api/delivery/commit",
      ]);
      const rest = pathname.slice("/api/fleet/proxy/".length);
      const slashIdx = rest.indexOf("/");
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
      if (!entry) {
        sendJson(res, 404, { error: "Target workspace not running" });
        return;
      }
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
        upstreamReq.on("error", () => {
          if (!res.headersSent) {
            sendJson(res, 502, { error: "Failed to reach target workspace" });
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
        if (subPath === "/api/events" || method === "GET" || method === "HEAD") {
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
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      if (err instanceof WorkspaceFileError && err.code === "ENOENT") {
        sendJson(res, 404, { error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : "Internal server error";
      sendJson(res, 500, { error: message });
    });
  });

  boundPort = await listenWithRetry(server, options.port);
  const port = boundPort;

  if (!demo) {
    const startedAt = new Date().toISOString();
    try {
      atomicWriteJson(serverInfoPath, {
        pid: process.pid,
        port,
        workspaceId,
        cwd,
        startedAt,
      });
    } catch {
      // Non-fatal if server.json cannot be written
    }
    registerFleetServer({
      workspaceId,
      name: path.basename(cwd) || "Project",
      cwd,
      port,
      pid: process.pid,
      startedAt,
    });
  }

  if (!demo) {
    const onWatchEvent = (prefix: string, filename: string | Buffer | null) => {
      const rawName =
        typeof filename === "string" ? filename : filename ? filename.toString("utf8") : "";
      const relPath = (prefix ? path.posix.join(prefix, rawName) : rawName)
        .replace(/\\/g, "/")
        .replace(/^(?:\.\/)+/, "");
      if (shouldIgnoreWatchPath(relPath)) return;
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

  const close = (): Promise<void> => {
    if (closed) return Promise.resolve();
    closed = true;

    clearInterval(heartbeatTimer);

    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    for (const timer of autoVerifyTimers) {
      clearTimeout(timer);
    }
    autoVerifyTimers.clear();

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

    if (!demo) {
      unregisterFleetServer(workspaceId, process.pid);
      try {
        if (existsSync(serverInfoPath)) {
          const current = JSON.parse(readFileSync(serverInfoPath, "utf8")) as {
            pid?: number;
          };
          if (current.pid === process.pid) {
            unlinkSync(serverInfoPath);
          }
        }
      } catch {
        // ignore cleanup errors
      }
    }

    return new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  };

  return {
    url: `http://${BIND_HOST}:${port}`,
    port,
    close,
  };
}
