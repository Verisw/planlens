#!/usr/bin/env node
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  buildProjectContextSnapshot,
  loadProjectContextConfig,
  syncContextPackToDisk,
} from "./engine/contextManager.js";
import { formatTerminalBanner } from "./engine/feedback.js";
import { getHeadSha, inspectGit } from "./engine/gitInspector.js";
import { matchGlob } from "./engine/glob.js";
import {
  appendEvidenceRecord,
  detectInstalledTerminals,
  extractToolActivity,
  formatGateHookOutput,
  type GateFormat,
  generateClaudeHooksConfig,
  generateCodexAgentsBlock,
  generateCodexConfigTomlSnippet,
  generateCursorHooksConfig,
  generateGeminiHooksConfig,
  type HookTarget,
  mergeAgentsMd,
  mergeClaudeHooksConfig,
  mergeCursorHooksConfig,
  mergeGeminiHooksConfig,
  parseHookPayload,
  type TerminalName,
} from "./engine/hooks.js";
import type { HumanNodeState, NodeStatus, WorkbenchSnapshot } from "./engine/reconciler.js";
import { loadRequests } from "./engine/runners.js";
import { atomicWriteJson, atomicWriteText, type Blueprint } from "./engine/schema.js";
import { resolveTargetNodeIds, runVerification } from "./engine/verifier.js";
import {
  loadEffectiveBlueprint,
  loadStrictBlueprint,
  loadWorkspaceSnapshot,
} from "./engine/workspace.js";
import {
  type ActivityEvent,
  computeWorkspaceId,
  type PlanlensServer,
  type RequestSubmissionEvent,
  type ReviewSubmissionEvent,
  startServer,
} from "./server/httpServer.js";

const DEFAULT_PORT = 4310;

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELP_TEXT = `planlens — Local-only blueprint visualizer & objective verifier for AI coding agents

Usage:
  planlens [open] [--port 4310] [--plan plan.md] [--no-open] [--readonly]
  planlens --demo [--port 4310] [--no-open]
  planlens init [--skill [dir]] [--from-plan]
  planlens wait [--port 4310] [--plan plan.md] [--no-open] [--json] [--timeout <sec>]
  planlens note "<message>" [--node <id>] [--port 4310]
  planlens run [--node <id>] [--all-changed] [--port 4310] [--plan plan.md] -- <cmd...>
  planlens hook <post-tool|notify|gate|install> [--target <auto|claude|cursor|codex|gemini|all>] [--format <auto|claude|cursor|gemini>] [--print] [--cmd "<prefix>"] [--port 4310]
  planlens verify --cmd "<cmd>" [--node <id>] [--all-changed]
  planlens context [--sync] [--node <id>] [--json] [--plan plan.md]
  planlens status [--json] [--plan plan.md]

Commands:
  open      Start local workbench server on 127.0.0.1 and open browser (default)
  init      Create .planlens/blueprint.json with baseRef pinned to HEAD SHA
            Pass --from-plan to materialize auto-discovered plan/spec or git-auto snapshot
            Pass --skill [dir] to copy templates/SKILL.md (default: .planlens/SKILL.md)
  wait      Block until the human confirms a review in the browser, then print feedback to stdout
            Attaches to an already-running server on --port or starts one automatically
  note      Push a live progress note to the running workbench activity stream
  run       Transparently wrap any terminal command, stream stdout/stderr live, and record evidence
  hook      Multi-terminal native integration (Claude Code, Cursor, Codex, Gemini/Antigravity)
            post-tool: read hook JSON from stdin and passively record edits/test runs
            notify: record Codex CLI turn-complete notifications from argv or stdin
            gate: wait for browser approval and emit native host JSON (--format auto|claude|cursor|gemini)
            install: merge hooks into detected/selected terminal configs (--target auto|claude|cursor|codex|gemini|all)
  verify    Run a verification command and append objective evidence to .planlens/evidence.json
  context   Audit project context consistency, compile tiered context packet, and optionally sync .planlens/context-pack.md
            Exits 2 if context health status is "drifted"; else 0
  status    Print reconciled node statuses, human sign-off states, honesty warnings, and scope drift
            Exits 2 if any node is drift_or_failed, needs_rework, or scopeDriftFiles is non-empty; else 0

Options:
  --demo          Start interactive demo mode (no Git repo required, zero disk writes)
  --port <n>      Port to bind on 127.0.0.1 (default: 4310; 0 picks an ephemeral port)
  --plan <file>   Explicit blueprint JSON or Markdown plan path
  --no-open       Do not automatically open the browser
  --readonly      Disable write actions (review saving & verify runs) in the UI
  --skill [dir]   Copy Agent SKILL.md into <dir>/SKILL.md (default: .planlens/SKILL.md)
  --timeout <sec> Optional timeout in seconds for "wait" (0 = wait indefinitely)
  --cmd <cmd>     Verification shell command to execute (required for verify)
  --node <id>     Attach verification evidence or progress note to a blueprint node ID
  --all-changed   Attach verification evidence to all nodes with changed files
                  (or record a project-level run if 0 nodes have changed files)
  --target <t>    Terminal target for hook install: auto|claude|cursor|codex|gemini|all
  --format <f>    Output protocol for hook gate: auto|claude|cursor|gemini
  --print         Print generated hook config JSON without writing disk (hook install)
  --sync          Write compiled context pack to .planlens/context-pack.md (context)
  --json          Print raw JSON output (status / wait / context)
  -v, --version   Print version and exit
  -h, --help      Print this help message and exit
`;

const HUMAN_BADGES: Record<HumanNodeState, string> = {
  needs_rework: "[REWORK]",
  needs_decision: "[DECIDE]",
  blocked_upstream: "[BLOCK]",
  in_progress: "[WIP]",
  ready_for_review: "[REVIEW]",
  human_accepted: "[ACCEPT]",
  waiting: "[WAIT]",
};

function readPackageVersion(): string {
  const pkgPath = path.join(PACKAGE_ROOT, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
  return pkg.version ?? "0.0.0";
}

const VALUE_FLAGS = new Set([
  "--port",
  "--plan",
  "--cmd",
  "--node",
  "--timeout",
  "--target",
  "--format",
]);
const BOOL_FLAGS = new Set([
  "--demo",
  "--no-open",
  "--readonly",
  "--all-changed",
  "--from-plan",
  "--print",
  "--sync",
  "--json",
  "--help",
  "-h",
  "--version",
  "-v",
]);

function hasSkillFlag(rawArgs: string[]): boolean {
  for (const token of rawArgs) {
    if (token === "--") break;
    if (token === "--skill" || token.startsWith("--skill=")) {
      return true;
    }
  }
  return false;
}

function findFirstPositionalBeforeSkill(rawArgs: string[]): string | undefined {
  for (let i = 0; i < rawArgs.length; i += 1) {
    const token = rawArgs[i];
    if (token === "--") return undefined;
    if (token === "--skill" || token.startsWith("--skill=")) {
      return undefined;
    }
    if (VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (
      BOOL_FLAGS.has(token) ||
      token.startsWith("--port=") ||
      token.startsWith("--plan=") ||
      token.startsWith("--cmd=") ||
      token.startsWith("--node=") ||
      token.startsWith("--timeout=") ||
      token.startsWith("--target=") ||
      token.startsWith("--format=")
    ) {
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    return token;
  }
  return undefined;
}

function extractOptionalSkillFlag(rawArgs: string[]): {
  args: string[];
  skillRequested: boolean;
  skillDir?: string;
} {
  if (!hasSkillFlag(rawArgs)) {
    return { args: rawArgs, skillRequested: false };
  }

  const firstPositional = findFirstPositionalBeforeSkill(rawArgs);
  if (firstPositional !== "init") {
    throw new Error('--skill is only valid with the "init" command.');
  }

  const args: string[] = [];
  let skillRequested = false;
  let skillDir: string | undefined;

  for (let i = 0; i < rawArgs.length; i += 1) {
    const token = rawArgs[i];
    if (token === "--") {
      args.push(...rawArgs.slice(i));
      break;
    }
    if (token === "--skill") {
      skillRequested = true;
      const next = rawArgs[i + 1];
      if (next !== undefined) {
        if (next.trim().length === 0) {
          throw new Error("Invalid --skill value: directory path cannot be empty.");
        }
        if (!next.startsWith("-")) {
          skillDir = next;
          i += 1;
        }
      }
      continue;
    }
    if (token.startsWith("--skill=")) {
      skillRequested = true;
      const value = token.slice("--skill=".length).trim();
      if (value.length === 0) {
        throw new Error("Invalid --skill value: directory path cannot be empty.");
      }
      skillDir = value;
      continue;
    }
    args.push(token);
  }

  return { args, skillRequested, skillDir };
}

function parsePort(raw?: string): number {
  if (raw === undefined) return DEFAULT_PORT;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --port value: "${raw}". Expected integer 0-65535.`);
  }
  const port = Number.parseInt(raw, 10);
  if (port < 0 || port > 65535) {
    throw new Error(`Invalid --port value: ${port}. Expected integer 0-65535.`);
  }
  return port;
}

function openBrowser(url: string): void {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "linux" ? "xdg-open" : null;
  if (!command) return;

  try {
    const child = spawn(command, [url], {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {
      // Ignore missing opener binary (e.g. headless Linux)
    });
    child.unref();
  } catch {
    // Ignore browser launch errors
  }
}

const STATUS_BADGES: Record<NodeStatus, string> = {
  verified: "[PASS]",
  drift_or_failed: "[FAIL]",
  in_progress: "[PROG]",
  implemented_unverified: "[UNVR]",
  not_started: "[TODO]", // planlens-ignore
};

function readWorkspaceServerPort(cwd: string): number | null {
  const serverInfoPath = path.join(cwd, ".planlens", "server.json");
  if (!existsSync(serverInfoPath)) return null;
  try {
    const info = JSON.parse(readFileSync(serverInfoPath, "utf8")) as {
      pid?: number;
      port?: number;
      workspaceId?: string;
    };
    const expectedId = computeWorkspaceId(cwd);
    if (typeof info.port !== "number" || info.port <= 0 || info.workspaceId !== expectedId) {
      return null;
    }
    if (typeof info.pid === "number" && info.pid > 0) {
      try {
        process.kill(info.pid, 0);
      } catch {
        return null;
      }
    }
    return info.port;
  } catch {
    return null;
  }
}

function resolveTargetPort(cwd: string, explicitPort?: number): number {
  if (explicitPort !== undefined) return explicitPort;
  return readWorkspaceServerPort(cwd) ?? DEFAULT_PORT;
}

function formatStatusReport(snapshot: WorkbenchSnapshot): string {
  const lines: string[] = [];
  lines.push(`PlanLens Status: ${snapshot.blueprint.title}`);
  if (snapshot.git.isGitRepo) {
    const shortHead = snapshot.git.headSha ? snapshot.git.headSha.slice(0, 7) : "unborn";
    lines.push(
      `Git: branch=${snapshot.git.branch || "(detached)"} baseRef=${snapshot.git.baseRef} head=${shortHead}`,
    );
  } else {
    lines.push("Git: not a git repository");
  }
  if (snapshot.git.warning) {
    lines.push(`Warning: ${snapshot.git.warning}`);
  }
  lines.push("");

  if (snapshot.nodes.length === 0) {
    lines.push("No blueprint nodes defined.");
  } else {
    lines.push(
      `${"STATE".padEnd(7)} ${"HUMAN".padEnd(9)} ${"NODE".padEnd(26)} ${"FILES".padEnd(7)} ${"WARN".padEnd(6)} ${"OPEN"}`,
    );
    lines.push("-".repeat(66));
    for (const node of snapshot.nodes) {
      const badge = STATUS_BADGES[node.status];
      const hBadge = HUMAN_BADGES[node.humanState];
      const label = `${node.id} (${node.title})`.slice(0, 25);
      const pending = node.assumptionStates.filter((a) => a.state === "pending").length;
      const filesCell =
        node.expectedFiles.length > 0
          ? `${node.matchedFiles.length}/${node.expectedFiles.length}`
          : String(node.matchedFiles.length);
      lines.push(
        `${badge.padEnd(7)} ${hBadge.padEnd(9)} ${label.padEnd(26)} ${filesCell.padEnd(7)} ${String(node.findings.length).padEnd(6)} ${pending}`,
      );
      if (node.humanState === "needs_rework" || node.humanState === "blocked_upstream") {
        for (const r of node.reworkReasons) {
          lines.push(`        < ${r}`);
        }
      }
      if (node.signoffStale) {
        lines.push("        ~ human sign-off is stale (files changed after acceptance)");
      }
      if (node.findings.length > 0) {
        for (const f of node.findings) {
          lines.push(`        ! ${f.path}:${f.line} [${f.marker}] ${f.snippet}`);
        }
      }
      if (node.evidenceStale && node.latestEvidence?.exitCode === 0) {
        lines.push("        ~ evidence is stale (matched files modified after last run)");
      }
    }
  }

  if (snapshot.scopeDriftFiles.length > 0) {
    lines.push("");
    lines.push(`Scope Drift (${snapshot.scopeDriftFiles.length}):`);
    for (const file of snapshot.scopeDriftFiles) {
      lines.push(`  - ${file.path} (${file.status})`);
    }
  }

  const s = snapshot.summary;
  lines.push("");
  lines.push(
    `Summary: ${s.verifiedCount}/${s.totalNodes} verified | ${s.needsReworkCount ?? 0} rework | ${s.failedOrDriftCount} failed | ${s.warningsCount} warnings | ${s.pendingAssumptionsCount} pending assumptions | ${s.scopeDriftCount} scope drift`,
  );
  return lines.join("\n");
}

function formatActivityLogLine(event: ActivityEvent): string | null {
  const time = new Date(event.ts).toLocaleTimeString("en-GB", {
    hour12: false,
  });
  switch (event.kind) {
    case "file_changed":
      return `[${time}] file changed: ${event.path ?? event.message}`;
    case "blueprint_updated":
      return `[${time}] blueprint updated: ${event.path ?? event.message}`;
    case "verify_start":
      return `[${time}] verify start [${event.nodeId ?? "project"}]: ${event.message}`;
    case "verify_done":
      return `[${time}] verify done [${event.nodeId ?? "project"}]: exit=${event.exitCode ?? "?"} (${event.durationMs ?? 0}ms)`;
    case "terminal_connected":
      return `[${time}] ${event.message}`;
    case "terminal_disconnected":
      return `[${time}] ${event.message}`;
    case "agent_note":
      return `[${time}] note${event.nodeId ? ` [${event.nodeId}]` : ""}: ${event.message}`;
    default:
      return null;
  }
}

function parseTimeoutSeconds(raw?: string): number {
  if (raw === undefined) return 0;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --timeout value: "${raw}". Expected non-negative integer seconds.`);
  }
  return Number.parseInt(raw, 10);
}

async function probeRunningServer(
  port: number,
  expectedWorkspaceId?: string,
): Promise<"match" | "mismatch" | "none"> {
  if (port === 0) return "none";
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/state",
        headers: { Host: `127.0.0.1:${port}` },
        timeout: 1000,
      },
      (res) => {
        if ((res.statusCode ?? 0) !== 200) {
          res.resume();
          resolve("none");
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          if (!expectedWorkspaceId) {
            resolve("match");
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              workspace?: { id?: string };
            };
            if (parsed.workspace?.id === expectedWorkspaceId) {
              resolve("match");
            } else {
              resolve("mismatch");
            }
          } catch {
            resolve("mismatch");
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve("none");
    });
    req.on("error", () => {
      resolve("none");
    });
  });
}

async function runOpen(params: {
  cwd: string;
  port: number;
  demo: boolean;
  readonly: boolean;
  noOpen: boolean;
  planPath?: string;
}): Promise<number> {
  const ignoreBrokenPipe = (err: NodeJS.ErrnoException) => {
    if (err?.code === "EPIPE") return;
  };
  process.stdout.on("error", ignoreBrokenPipe);
  process.stderr.on("error", ignoreBrokenPipe);
  const safeLog = (msg: string) => {
    try {
      console.log(msg);
    } catch {
      // Ignore broken stdout pipe in detached/background runs
    }
  };

  let shutdownHandler: (() => void) | null = null;
  const server = await startServer({
    cwd: params.cwd,
    port: params.port,
    demo: params.demo,
    readonly: params.readonly,
    planPath: params.planPath,
    onReviewSubmitted: (event) => {
      safeLog(`\n${formatTerminalBanner(event)}\n`);
    },
    onActivity: (event) => {
      const line = formatActivityLogLine(event);
      if (line) {
        safeLog(line);
      }
    },
    onSelfDetach: () => {
      shutdownHandler?.();
    },
  });

  const url = `${server.url}/`;
  const tags: string[] = [];
  if (params.demo) tags.push("demo");
  if (params.readonly) tags.push("readonly");
  const suffix = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
  safeLog(`planlens running at ${url}${suffix}`);

  if (!params.noOpen) {
    openBrowser(url);
  }

  await new Promise<void>((resolve) => {
    let shuttingDown = false;
    const shutdown = () => {
      if (shuttingDown) return;
      shuttingDown = true;
      void server.close().finally(() => resolve());
    };
    shutdownHandler = shutdown;
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });

  return 0;
}

function formatRequestBanner(payload: RequestSubmissionEvent): string {
  const { request, promptPath, prompt } = payload;
  const lines = [
    "==================== PLANLENS NEW REQUIREMENT ====================",
    `Request: ${request.id} | Runner: ${request.runnerLabel} (${request.runnerId})${request.model ? ` | Model: ${request.model}` : ""} | At: ${request.createdAt}`,
    `Saved file: ${promptPath}`,
    "",
    prompt.trimEnd(),
    "==================================================================",
  ];
  return lines.join("\n");
}

async function runWait(params: {
  cwd: string;
  port: number;
  planPath?: string;
  noOpen: boolean;
  json: boolean;
  timeoutSec: number;
}): Promise<number> {
  const result = await waitForSubmission({
    cwd: params.cwd,
    port: params.port,
    planPath: params.planPath,
    noOpen: params.noOpen,
    timeoutSec: params.timeoutSec,
    acceptRequests: true,
  });
  if (result.kind === "exit") {
    return result.code;
  }
  if (params.json) {
    process.stdout.write(`${JSON.stringify(result.payload, null, 2)}\n`);
  } else if (result.kind === "request") {
    process.stdout.write(`${formatRequestBanner(result.payload)}\n`);
  } else {
    process.stdout.write(`${formatTerminalBanner(result.payload)}\n`);
  }
  return 0;
}

async function runNote(params: {
  cwd: string;
  message?: string;
  nodeId?: string;
  port: number;
}): Promise<number> {
  const message = params.message?.trim() ?? "";
  if (message.length === 0) {
    throw new Error(
      'Missing note message. Usage: planlens note "<message>" [--node <id>] [--port 4310]',
    );
  }

  const expectedId = computeWorkspaceId(params.cwd);
  const probe = await probeRunningServer(params.port, expectedId);
  if (probe === "mismatch") {
    throw new Error(
      `Port ${params.port} belongs to a different PlanLens workspace. Pass --port <port> or start a server in this directory.`,
    );
  }
  if (probe === "none") {
    throw new Error(`No PlanLens server running for this workspace on port ${params.port}.`);
  }

  const body: { message: string; nodeId?: string } = { message };
  if (params.nodeId && params.nodeId.trim().length > 0) {
    body.nodeId = params.nodeId.trim();
  }

  const res = await fetch(`http://127.0.0.1:${params.port}/api/activity`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(errBody?.error ?? `Failed to post note (HTTP ${res.status})`);
  }

  console.log(`Sent note${body.nodeId ? ` [${body.nodeId}]` : ""}: ${body.message}`);
  return 0;
}

async function runInit(params: {
  cwd: string;
  skillRequested: boolean;
  skillDir?: string;
  fromPlan?: boolean;
  planPath?: string;
}): Promise<number> {
  const planlensDir = path.join(params.cwd, ".planlens");
  const blueprintPath = path.join(planlensDir, "blueprint.json");

  if (existsSync(blueprintPath)) {
    console.log(".planlens/blueprint.json already exists; leaving it untouched.");
  } else {
    let baseRef = "HEAD";
    let needsCommitNote = false;
    try {
      const sha = await getHeadSha(params.cwd);
      if (sha.length > 0) {
        baseRef = sha;
      } else {
        needsCommitNote = true;
      }
    } catch {
      needsCommitNote = true;
    }

    let blueprintToWrite: Blueprint;
    if (params.fromPlan) {
      const effective = await loadEffectiveBlueprint(params.cwd, params.planPath);
      if (effective.nodes.length > 0) {
        blueprintToWrite = {
          ...effective,
          source: "blueprint-json",
          baseRef: effective.baseRef ?? baseRef,
          createdAt: new Date().toISOString(),
        };
      } else {
        blueprintToWrite = {
          version: "1",
          title: path.basename(params.cwd) || "Project Blueprint",
          goal: "Describe the outcome this plan delivers",
          baseRef,
          createdAt: new Date().toISOString(),
          nodes: [],
          edges: [],
        };
      }
    } else {
      blueprintToWrite = {
        version: "1",
        title: path.basename(params.cwd) || "Project Blueprint",
        goal: "Describe the outcome this plan delivers",
        baseRef,
        createdAt: new Date().toISOString(),
        nodes: [
          {
            id: "initial-task",
            title: "Initial Task",
            summary: "Replace this starter node with your real implementation steps",
            expectedFiles: ["src/**"],
            assumptions: [
              {
                id: "a-scope",
                statement: "Keep changes strictly within expectedFiles listed above",
                risk: "medium",
                options: ["Keep strict scope boundary", "Allow related refactors if needed"],
                recommended: "Keep strict scope boundary",
              },
            ],
          },
        ],
        edges: [],
      };
    }

    atomicWriteJson(blueprintPath, blueprintToWrite);
    console.log(
      `Created .planlens/blueprint.json (nodes: ${blueprintToWrite.nodes.length}, baseRef: ${blueprintToWrite.baseRef && blueprintToWrite.baseRef !== "HEAD" ? blueprintToWrite.baseRef.slice(0, 7) : "HEAD"})`,
    );
    if (needsCommitNote) {
      console.log(
        'Note: No Git commit found yet; baseRef is set to "HEAD". Update baseRef to your commit SHA (git rev-parse HEAD) after your first commit so committed changes remain visible in diffs.',
      );
    }
  }

  if (params.skillRequested) {
    const srcSkill = path.join(PACKAGE_ROOT, "templates", "SKILL.md");
    if (!existsSync(srcSkill)) {
      throw new Error(`Template SKILL.md not found at ${srcSkill}`);
    }
    const targetDir =
      params.skillDir !== undefined ? path.resolve(params.cwd, params.skillDir) : planlensDir;
    mkdirSync(targetDir, { recursive: true });
    const targetSkill = path.join(targetDir, "SKILL.md");
    copyFileSync(srcSkill, targetSkill);
    const displayPath = path.relative(params.cwd, targetSkill) || targetSkill;
    console.log(`Copied SKILL.md to ${displayPath}`);
  }

  return 0;
}

async function runVerify(params: {
  cwd: string;
  cmd?: string;
  nodeId?: string;
  allChanged: boolean;
}): Promise<number> {
  const cmd = params.cmd?.trim() ?? "";
  if (cmd.length === 0) {
    throw new Error('Missing required --cmd "<command>" option for verify.');
  }

  const blueprint = loadStrictBlueprint(params.cwd);

  let targetNodeIds: Array<string | null>;
  if (params.allChanged && (!params.nodeId || params.nodeId.trim().length === 0)) {
    const git = await inspectGit(params.cwd, blueprint.baseRef);
    const allChangedIds = blueprint.nodes
      .filter((node) =>
        git.files.some((file) =>
          node.expectedFiles.some((pattern) => matchGlob(pattern, file.path)),
        ),
      )
      .map((node) => node.id);

    // Explicitly record a project-level run when 0 nodes have changed files
    // instead of falling through to exact verifyCmd matching.
    targetNodeIds = allChangedIds.length === 0 ? [null] : allChangedIds;
  } else {
    targetNodeIds = resolveTargetNodeIds(blueprint, cmd, params.nodeId);
  }

  let gitHead: string | undefined;
  try {
    const sha = await getHeadSha(params.cwd);
    if (sha.length > 0) gitHead = sha;
  } catch {
    gitHead = undefined;
  }

  const evidencePath = path.join(params.cwd, ".planlens", "evidence.json");
  const runs = await runVerification({
    cwd: params.cwd,
    cmd,
    nodeIds: targetNodeIds,
    evidencePath,
    gitHead,
  });

  const first = runs[0];
  const targetsLabel = runs.map((r) => r.nodeId ?? "project").join(", ");
  const verdict = first.exitCode === 0 ? "PASS" : "FAIL";
  console.log(
    `[${verdict}] exit=${first.exitCode} duration=${first.durationMs}ms targets=[${targetsLabel}]`,
  );
  if (first.exitCode !== 0 && first.outputTail.trim().length > 0) {
    console.error(first.outputTail.trim());
  }
  return first.exitCode;
}

async function runStatus(params: {
  cwd: string;
  json: boolean;
  planPath?: string;
}): Promise<number> {
  const snapshot = await loadWorkspaceSnapshot(params.cwd, {
    planPath: params.planPath,
  });

  if (params.json) {
    console.log(JSON.stringify(snapshot, null, 2));
  } else {
    console.log(formatStatusReport(snapshot));
  }

  const hasFailure = snapshot.nodes.some(
    (node) => node.status === "drift_or_failed" || node.humanState === "needs_rework",
  );
  const hasScopeDrift = snapshot.scopeDriftFiles.length > 0;
  return hasFailure || hasScopeDrift ? 2 : 0;
}

async function postActivityBestEffort(params: {
  cwd?: string;
  port: number;
  message: string;
  nodeId?: string;
  timeoutMs?: number;
}): Promise<void> {
  if (params.port === 0) return;
  if (params.cwd) {
    const probe = await probeRunningServer(params.port, computeWorkspaceId(params.cwd));
    if (probe !== "match") return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 400);
  timer.unref?.();
  try {
    await fetch(`http://127.0.0.1:${params.port}/api/activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: params.message,
        ...(params.nodeId ? { nodeId: params.nodeId } : {}),
      }),
      signal: controller.signal,
    });
  } catch {
    // Non-fatal: workbench may not be running
  } finally {
    clearTimeout(timer);
  }
}

async function readStdinText(timeoutMs = 2000): Promise<string> {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(done, timeoutMs);
    timer.unref?.();
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", done);
    process.stdin.on("error", done);
  });
}

async function waitForSubmission(params: {
  cwd: string;
  port: number;
  planPath?: string;
  noOpen: boolean;
  timeoutSec: number;
  acceptRequests?: boolean;
}): Promise<
  | { kind: "received"; payload: ReviewSubmissionEvent }
  | { kind: "request"; payload: RequestSubmissionEvent }
  | { kind: "exit"; code: number }
> {
  let ownedServer: PlanlensServer | null = null;
  let targetPort = params.port;

  const expectedId = computeWorkspaceId(params.cwd);
  const probe = await probeRunningServer(targetPort, expectedId);
  if (probe === "match") {
    process.stderr.write(
      `[planlens] Attached to http://127.0.0.1:${targetPort}/ — waiting for human review confirmation...\n`,
    );
  } else {
    const bindPort = probe === "mismatch" ? 0 : params.port;
    ownedServer = await startServer({
      cwd: params.cwd,
      port: bindPort,
      planPath: params.planPath,
    });
    targetPort = ownedServer.port;
    const url = `${ownedServer.url}/`;
    process.stderr.write(
      probe === "mismatch"
        ? `[planlens] Port ${params.port} belongs to another workspace; started workbench at ${url} — waiting for human review confirmation...\n`
        : `[planlens] Started workbench at ${url} — waiting for human review confirmation...\n`,
    );
    if (!params.noOpen) {
      openBrowser(url);
    }
  }

  try {
    return await new Promise((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      let req: http.ClientRequest | null = null;

      const finish = (
        result:
          | { kind: "received"; payload: ReviewSubmissionEvent }
          | { kind: "request"; payload: RequestSubmissionEvent }
          | { kind: "exit"; code: number },
      ) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        req?.destroy();
        resolve(result);
      };

      const onSignal = () => {
        process.stderr.write("\n[planlens] Wait interrupted.\n");
        finish({ kind: "exit", code: 130 });
      };

      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);

      if (params.timeoutSec > 0) {
        timer = setTimeout(() => {
          process.stderr.write(
            `[planlens] Timed out after ${params.timeoutSec}s waiting for review confirmation.\n`,
          );
          finish({ kind: "exit", code: 124 });
        }, params.timeoutSec * 1000);
      }

      req = http.get(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          path: "/api/events?client=terminal",
          headers: {
            Host: `127.0.0.1:${targetPort}`,
            Accept: "text/event-stream",
          },
        },
        (res) => {
          if ((res.statusCode ?? 0) !== 200) {
            process.stderr.write(
              `[planlens] Failed to connect to SSE stream: HTTP ${res.statusCode ?? 0}\n`,
            );
            res.resume();
            finish({ kind: "exit", code: 1 });
            return;
          }

          let buffer = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            buffer += chunk;
            while (true) {
              const splitIdx = buffer.indexOf("\n\n");
              if (splitIdx === -1) break;
              const rawFrame = buffer.slice(0, splitIdx);
              buffer = buffer.slice(splitIdx + 2);

              let eventName = "message";
              const dataLines: string[] = [];
              for (const line of rawFrame.split(/\r?\n/)) {
                if (line.startsWith(":") || line.length === 0) continue;
                if (line.startsWith("event:")) {
                  eventName = line.slice("event:".length).trim();
                } else if (line.startsWith("data:")) {
                  dataLines.push(line.slice("data:".length).trimStart());
                }
              }

              if (eventName === "review-submitted" && dataLines.length > 0) {
                try {
                  const payload = JSON.parse(dataLines.join("\n")) as ReviewSubmissionEvent;
                  finish({ kind: "received", payload });
                  return;
                } catch (err: unknown) {
                  const msg = err instanceof Error ? err.message : String(err);
                  process.stderr.write(`[planlens] Failed to parse review payload: ${msg}\n`);
                  finish({ kind: "exit", code: 1 });
                  return;
                }
              }

              if (
                params.acceptRequests &&
                eventName === "request-submitted" &&
                dataLines.length > 0
              ) {
                try {
                  const payload = JSON.parse(dataLines.join("\n")) as RequestSubmissionEvent;
                  finish({ kind: "request", payload });
                  return;
                } catch (err: unknown) {
                  const msg = err instanceof Error ? err.message : String(err);
                  process.stderr.write(`[planlens] Failed to parse request payload: ${msg}\n`);
                  finish({ kind: "exit", code: 1 });
                  return;
                }
              }
            }
          });

          res.on("end", () => {
            if (!settled) {
              process.stderr.write(
                "[planlens] SSE stream closed before review confirmation arrived.\n",
              );
              finish({ kind: "exit", code: 1 });
            }
          });
        },
      );

      req.on("error", (err) => {
        if (!settled) {
          process.stderr.write(`[planlens] Connection error: ${err.message}\n`);
          finish({ kind: "exit", code: 1 });
        }
      });
    });
  } finally {
    if (ownedServer) {
      await ownedServer.close();
    }
  }
}

async function runRunWrapper(params: {
  cwd: string;
  commandParts: string[];
  nodeId?: string;
  allChanged: boolean;
  port: number;
  planPath?: string;
}): Promise<number> {
  if (params.commandParts.length === 0) {
    throw new Error(
      'Missing command after "--". Usage: planlens run [--node <id>] [--all-changed] -- <cmd...>',
    );
  }
  const cmdString = params.commandParts.join(" ");
  await postActivityBestEffort({
    cwd: params.cwd,
    port: params.port,
    nodeId: params.nodeId,
    message: `run start: ${cmdString}`,
  });

  const startMs = Date.now();
  let outputTail = "";
  const appendTail = (chunk: Buffer) => {
    outputTail += chunk.toString("utf8");
    if (outputTail.length > 8192) {
      outputTail = outputTail.slice(outputTail.length - 8192);
    }
  };

  const exitCode = await new Promise<number>((resolve) => {
    const child =
      params.commandParts.length === 1
        ? spawn(params.commandParts[0]!, {
            cwd: params.cwd,
            shell: true,
            stdio: ["inherit", "pipe", "pipe"],
          })
        : spawn(params.commandParts[0]!, params.commandParts.slice(1), {
            cwd: params.cwd,
            shell: false,
            stdio: ["inherit", "pipe", "pipe"],
          });
    child.stdout?.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      appendTail(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      appendTail(chunk);
    });
    child.on("error", (err) => {
      process.stderr.write(`${err.message}\n`);
      resolve(1);
    });
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });

  const durationMs = Math.max(0, Date.now() - startMs);
  const runs = await appendEvidenceRecord({
    cwd: params.cwd,
    cmd: cmdString,
    exitCode,
    durationMs,
    outputTail,
    nodeId: params.nodeId,
    allChanged: params.allChanged,
    planPath: params.planPath,
  });
  const targetLabel = runs.map((r) => r.nodeId ?? "project").join(", ");
  await postActivityBestEffort({
    cwd: params.cwd,
    port: params.port,
    nodeId: runs.length === 1 ? runs[0]?.nodeId : undefined,
    message: `run exit=${exitCode} (${durationMs}ms) [${targetLabel}]: ${cmdString}`,
  });
  return exitCode;
}

function parseHookTarget(raw?: string): HookTarget {
  const val = (raw ?? "auto").trim().toLowerCase();
  if (
    val === "auto" ||
    val === "claude" ||
    val === "cursor" ||
    val === "codex" ||
    val === "gemini" ||
    val === "all"
  ) {
    return val;
  }
  throw new Error(
    `Invalid --target value: "${raw}". Expected auto|claude|cursor|codex|gemini|all.`,
  );
}

function parseGateFormat(raw?: string): GateFormat {
  const val = (raw ?? "auto").trim().toLowerCase();
  if (val === "auto" || val === "claude" || val === "cursor" || val === "gemini") {
    return val;
  }
  throw new Error(`Invalid --format value: "${raw}". Expected auto|claude|cursor|gemini.`);
}

function readJsonObjectIfPresent(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch (err: unknown) {
    throw new Error(
      `Failed to parse existing ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

async function runHook(params: {
  cwd: string;
  subcommand?: string;
  extraArgs: string[];
  port: number;
  planPath?: string;
  noOpen: boolean;
  timeoutSec: number;
  printOnly: boolean;
  commandPrefix?: string;
  target: HookTarget;
  format: GateFormat;
}): Promise<number> {
  switch (params.subcommand) {
    case "post-tool": {
      const raw = await readStdinText();
      const payload = parseHookPayload(raw);
      if (!payload) return 0;
      const activity = extractToolActivity(payload, params.cwd);
      if (!activity) return 0;

      try {
        if (activity.kind === "verify") {
          await appendEvidenceRecord({
            cwd: params.cwd,
            cmd: activity.cmd,
            exitCode: activity.exitCode,
            durationMs: 0,
            outputTail: activity.outputTail,
            allChanged: true,
            planPath: params.planPath,
          });
          await postActivityBestEffort({
            cwd: params.cwd,
            port: params.port,
            message: `verify (hook) exit=${activity.exitCode}: ${activity.cmd}`,
          });
        } else if (activity.kind === "edit") {
          await postActivityBestEffort({
            cwd: params.cwd,
            port: params.port,
            message: `edit: ${activity.filePath}`,
          });
        } else if (activity.kind === "notify") {
          await postActivityBestEffort({
            cwd: params.cwd,
            port: params.port,
            message: activity.message,
          });
        }
      } catch {
        // PostToolUse hook must never break the host agent loop
      }
      return 0;
    }
    case "notify": {
      const rawArg = params.extraArgs[params.extraArgs.length - 1] ?? "";
      const raw = rawArg.trim().length > 0 ? rawArg : await readStdinText(300);
      const payload = parseHookPayload(raw);
      const activity = payload ? extractToolActivity(payload, params.cwd) : null;
      const message =
        activity && activity.kind === "notify"
          ? activity.message
          : raw.trim().length > 0
            ? raw.trim().slice(0, 140)
            : "Agent turn complete";
      await postActivityBestEffort({
        cwd: params.cwd,
        port: params.port,
        message,
      });
      return 0;
    }
    case "gate": {
      const rawStdin = await readStdinText(120);
      const stdinPayload = parseHookPayload(rawStdin);
      const result = await waitForSubmission({
        cwd: params.cwd,
        port: params.port,
        planPath: params.planPath,
        noOpen: params.noOpen,
        timeoutSec: params.timeoutSec,
      });
      if (result.kind === "exit") {
        return result.code;
      }
      if (result.kind !== "received") {
        return 1;
      }
      const gateOutput = formatGateHookOutput(result.payload, params.format, stdinPayload);
      process.stdout.write(`${JSON.stringify(gateOutput)}\n`);
      return 0;
    }
    case "install": {
      const prefix =
        params.commandPrefix && params.commandPrefix.trim().length > 0
          ? params.commandPrefix.trim()
          : "npx planlens";

      const resolvedTargets: TerminalName[] =
        params.target === "all"
          ? ["claude", "cursor", "codex", "gemini"]
          : params.target === "auto"
            ? (() => {
                const detected = detectInstalledTerminals(params.cwd);
                return detected.length > 0 ? detected : ["claude"];
              })()
            : [params.target];

      const outputs: Record<string, unknown> = {};
      const written: string[] = [];
      let codexNotifyHint: string | undefined;

      for (const name of resolvedTargets) {
        if (name === "claude") {
          const targetPath = path.join(params.cwd, ".claude", "settings.local.json");
          const merged = mergeClaudeHooksConfig(
            readJsonObjectIfPresent(targetPath),
            generateClaudeHooksConfig(prefix),
          );
          const rel = ".claude/settings.local.json";
          outputs[rel] = merged;
          if (!params.printOnly) {
            atomicWriteJson(targetPath, merged);
            written.push(`claude → ${rel}`);
          }
        } else if (name === "cursor") {
          const targetPath = path.join(params.cwd, ".cursor", "hooks.json");
          const merged = mergeCursorHooksConfig(
            readJsonObjectIfPresent(targetPath),
            generateCursorHooksConfig(prefix),
          );
          const rel = ".cursor/hooks.json";
          outputs[rel] = merged;
          if (!params.printOnly) {
            atomicWriteJson(targetPath, merged);
            written.push(`cursor → ${rel}`);
          }
        } else if (name === "gemini") {
          const targetPath = path.join(params.cwd, ".gemini", "settings.json");
          const merged = mergeGeminiHooksConfig(
            readJsonObjectIfPresent(targetPath),
            generateGeminiHooksConfig(prefix),
          );
          const rel = ".gemini/settings.json";
          outputs[rel] = merged;
          if (!params.printOnly) {
            atomicWriteJson(targetPath, merged);
            written.push(`gemini → ${rel}`);
          }
        } else if (name === "codex") {
          const targetPath = path.join(params.cwd, "AGENTS.md");
          const existingText = existsSync(targetPath) ? readFileSync(targetPath, "utf8") : "";
          const mergedText = mergeAgentsMd(existingText, generateCodexAgentsBlock(prefix));
          codexNotifyHint = generateCodexConfigTomlSnippet(prefix);
          outputs["AGENTS.md"] = mergedText;
          outputs[".codex/config.toml (snippet)"] = codexNotifyHint;
          if (!params.printOnly) {
            atomicWriteText(targetPath, mergedText);
            written.push("codex → AGENTS.md");
          }
        }
      }

      if (params.printOnly) {
        if (resolvedTargets.length === 1 && resolvedTargets[0] === "claude") {
          process.stdout.write(
            `${JSON.stringify(outputs[".claude/settings.local.json"], null, 2)}\n`,
          );
        } else {
          process.stdout.write(`${JSON.stringify(outputs, null, 2)}\n`);
        }
        return 0;
      }

      console.log(`Installed planlens hooks: ${written.join(", ")}`);
      if (codexNotifyHint) {
        console.log(
          `Optional Codex notify snippet for ~/.codex/config.toml:\n  ${codexNotifyHint}`,
        );
      }
      return 0;
    }
    default:
      throw new Error(
        `Unknown hook subcommand: "${params.subcommand ?? ""}". Expected "post-tool", "notify", "gate", or "install".`,
      );
  }
}

async function runContext(params: {
  cwd: string;
  sync: boolean;
  nodeId?: string;
  json: boolean;
  planPath?: string;
}): Promise<number> {
  const snapshot = await loadWorkspaceSnapshot(params.cwd, {
    planPath: params.planPath,
  });
  const config = loadProjectContextConfig(params.cwd);
  const requests = loadRequests(params.cwd);
  const ctx = buildProjectContextSnapshot({
    cwd: params.cwd,
    snapshot,
    config,
    requests,
    targetNodeId: params.nodeId,
    locale: "zh",
  });
  if (params.sync) {
    syncContextPackToDisk(params.cwd, ctx);
    ctx.contextPackSynced = true;
  }
  if (params.json) {
    console.log(JSON.stringify(ctx, null, 2));
  } else {
    const h = ctx.health;
    const lines = [
      `PlanLens Context: ${snapshot.blueprint.title}`,
      `Status: ${h.status.toUpperCase()} (${h.score}/100) | Context-Rev: ${ctx.contextHash}`,
      `Invariants: ${h.metrics.enabledInvariantCount}/${h.metrics.invariantCount} enabled | Locked Decisions: ${h.metrics.lockedDecisionCount} | Accepted Baselines: ${h.metrics.acceptedContractCount}`,
      `Packet: ~${ctx.compiledPacket.estimatedTokens}/${ctx.compiledPacket.budgetTokens} tokens${ctx.compiledPacket.truncated ? ` (compacted ${ctx.compiledPacket.compactedNodeCount}, omitted ${ctx.compiledPacket.omittedNodeCount})` : ""}`,
      `Context Pack: ${ctx.contextPackPath} (${ctx.contextPackSynced ? "synced" : "out of sync"})`,
    ];
    if (h.issues.length > 0) {
      lines.push("", `Issues (${h.issues.length}):`);
      for (const issue of h.issues) {
        lines.push(`  [${issue.severity.toUpperCase()}] ${issue.title} — ${issue.detail}`);
      }
    } else {
      lines.push("", "Issues: none (context is fully synchronized).");
    }
    console.log(lines.join("\n"));
  }
  return ctx.health.status === "drifted" ? 2 : 0;
}

async function main(): Promise<number> {
  const rawArgv = process.argv.slice(2);
  const doubleDashIdx = rawArgv.indexOf("--");
  const headArgv = doubleDashIdx === -1 ? rawArgv : rawArgv.slice(0, doubleDashIdx);
  const tailArgv = doubleDashIdx === -1 ? [] : rawArgv.slice(doubleDashIdx + 1);

  const { args, skillRequested, skillDir } = extractOptionalSkillFlag(headArgv);

  const parsed = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      demo: { type: "boolean", default: false },
      port: { type: "string" },
      plan: { type: "string" },
      "no-open": { type: "boolean", default: false },
      readonly: { type: "boolean", default: false },
      cmd: { type: "string" },
      node: { type: "string" },
      "all-changed": { type: "boolean", default: false },
      target: { type: "string" },
      format: { type: "string" },
      "from-plan": { type: "boolean", default: false },
      print: { type: "boolean", default: false },
      sync: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });

  if (parsed.values.help) {
    console.log(HELP_TEXT);
    return 0;
  }

  if (parsed.values.version) {
    console.log(readPackageVersion());
    return 0;
  }

  const cwd = process.cwd();
  const command = parsed.positionals[0] ?? "open";

  switch (command) {
    case "open": {
      const port = parsePort(parsed.values.port);
      return runOpen({
        cwd,
        port,
        demo: parsed.values.demo,
        readonly: parsed.values.readonly,
        noOpen: parsed.values["no-open"],
        planPath: parsed.values.plan,
      });
    }
    case "init":
      return runInit({
        cwd,
        skillRequested,
        skillDir,
        fromPlan: parsed.values["from-plan"],
        planPath: parsed.values.plan,
      });
    case "wait": {
      const explicitPort =
        parsed.values.port !== undefined ? parsePort(parsed.values.port) : undefined;
      const port = resolveTargetPort(cwd, explicitPort);
      const timeoutSec = parseTimeoutSeconds(parsed.values.timeout);
      return runWait({
        cwd,
        port,
        planPath: parsed.values.plan,
        noOpen: parsed.values["no-open"],
        json: parsed.values.json,
        timeoutSec,
      });
    }
    case "note": {
      const explicitPort =
        parsed.values.port !== undefined ? parsePort(parsed.values.port) : undefined;
      const port = resolveTargetPort(cwd, explicitPort);
      const noteMessage = parsed.positionals.slice(1).join(" ");
      return runNote({
        cwd,
        message: noteMessage,
        nodeId: parsed.values.node,
        port,
      });
    }
    case "run": {
      const explicitPort =
        parsed.values.port !== undefined ? parsePort(parsed.values.port) : undefined;
      const port = resolveTargetPort(cwd, explicitPort);
      const commandParts = tailArgv.length > 0 ? tailArgv : parsed.positionals.slice(1);
      return runRunWrapper({
        cwd,
        commandParts,
        nodeId: parsed.values.node,
        allChanged: parsed.values["all-changed"],
        port,
        planPath: parsed.values.plan,
      });
    }
    case "hook": {
      const explicitPort =
        parsed.values.port !== undefined ? parsePort(parsed.values.port) : undefined;
      const port = resolveTargetPort(cwd, explicitPort);
      const timeoutSec = parseTimeoutSeconds(parsed.values.timeout);
      const target = parseHookTarget(parsed.values.target);
      const format = parseGateFormat(parsed.values.format);
      return runHook({
        cwd,
        subcommand: parsed.positionals[1],
        extraArgs: parsed.positionals.slice(2),
        port,
        planPath: parsed.values.plan,
        noOpen: parsed.values["no-open"],
        timeoutSec,
        printOnly: parsed.values.print,
        commandPrefix: parsed.values.cmd,
        target,
        format,
      });
    }
    case "verify":
      return runVerify({
        cwd,
        cmd: parsed.values.cmd,
        nodeId: parsed.values.node,
        allChanged: parsed.values["all-changed"],
      });
    case "context":
      return runContext({
        cwd,
        sync: parsed.values.sync,
        nodeId: parsed.values.node,
        json: parsed.values.json,
        planPath: parsed.values.plan,
      });
    case "status":
      return runStatus({
        cwd,
        json: parsed.values.json,
        planPath: parsed.values.plan,
      });
    default:
      throw new Error(`Unknown command: "${command}". Run "planlens --help" for usage.`);
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`planlens: ${message}`);
    process.exitCode = 1;
  });
