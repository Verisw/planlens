import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type { ReviewSubmissionEvent } from "../server/httpServer.js";
import { getHeadSha, inspectGit } from "./gitInspector.js";
import { matchGlob } from "./glob.js";
import { atomicWriteJson, type EvidenceFile, type EvidenceRun } from "./schema.js";
import { resolveTargetNodeIds } from "./verifier.js";
import { loadBlueprintFromDisk, loadEvidenceFromDisk } from "./workspace.js";

const MAX_OUTPUT_TAIL = 4096;

export type TerminalName = "claude" | "cursor" | "codex" | "gemini";
export type HookTarget = "auto" | TerminalName | "all";
export type GateFormat = "auto" | "claude" | "cursor" | "gemini";

const VERIFY_CMD_RE =
  /(?:^|[;&|]\s*)(?:npm\s+(?:test|run\s+(?:test|build|smoke|lint|typecheck|check|verify))|npx\s+(?:vitest|jest|tsc|eslint|playwright)|yarn\s+(?:test|build|lint|typecheck)|pnpm\s+(?:test|build|lint|typecheck)|vitest\b|jest\b|pytest\b|go\s+test\b|cargo\s+test\b|mocha\b|tsc\b|bash\s+[^\n]*smoke_test\.sh|node\s+--test\b)/i;

const NON_VERIFY_PREFIX_RE =
  /^\s*(?:ls|cat|head|tail|pwd|echo|git\s+(?:status|log|diff|branch|rev-parse|show)|mkdir|rm|cp|mv|cd|curl|grep|rg|find)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function capOutputTail(text: string): string {
  let tail = text.length > MAX_OUTPUT_TAIL ? text.slice(text.length - MAX_OUTPUT_TAIL) : text;
  while (Buffer.byteLength(tail, "utf8") > MAX_OUTPUT_TAIL) {
    tail = tail.slice(1);
  }
  return tail;
}

export function isVerificationCommand(cmd: string): boolean {
  const trimmed = cmd.trim();
  if (trimmed.length === 0) return false;
  if (VERIFY_CMD_RE.test(trimmed)) return true;
  if (NON_VERIFY_PREFIX_RE.test(trimmed)) return false;
  return false;
}

export function parseHookPayload(rawStdin: string): Record<string, unknown> | null {
  const trimmed = rawStdin.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export type ExtractedToolActivity =
  | { kind: "edit"; filePath: string }
  | {
      kind: "verify";
      cmd: string;
      exitCode: number;
      outputTail: string;
    }
  | { kind: "shell"; cmd: string }
  | { kind: "notify"; message: string };

function normalizeRelative(filePath: string, cwd: string): string {
  const rel = path.isAbsolute(filePath) ? path.relative(cwd, filePath) : filePath;
  return rel.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

const FAILURE_OUTPUT_RE =
  /(?:^|\n)\s*FAIL(?:ED)?\b|\b[1-9]\d*\s+failed\b|AssertionError|ERR_ASSERTION|Command exited with code [1-9]/i;

function extractExitCode(resp: unknown): number | null {
  if (!isRecord(resp)) return null;
  if (typeof resp.exit_code === "number") return resp.exit_code;
  if (typeof resp.exitCode === "number") return resp.exitCode;
  if (resp.interrupted === true) return 130;
  if (resp.is_error === true) return 1;
  const outputText = extractOutputText(resp);
  if (outputText.length > 0 && FAILURE_OUTPUT_RE.test(outputText)) {
    return 1;
  }
  return null;
}

function extractOutputText(resp: unknown): string {
  if (typeof resp === "string") return capOutputTail(resp);
  if (!isRecord(resp)) return "";
  const parts: string[] = [];
  if (typeof resp.stdout === "string" && resp.stdout.length > 0) {
    parts.push(resp.stdout);
  }
  if (typeof resp.stderr === "string" && resp.stderr.length > 0) {
    parts.push(resp.stderr);
  }
  if (parts.length > 0) return capOutputTail(parts.join("\n"));
  if (typeof resp.output === "string") return capOutputTail(resp.output);
  if (typeof resp.content === "string") return capOutputTail(resp.content);
  return "";
}

export function extractToolActivity(
  payload: Record<string, unknown>,
  cwd: string,
): ExtractedToolActivity | null {
  // 1. Codex CLI notify event
  if (payload.type === "agent-turn-complete") {
    const rawMsg =
      typeof payload["last-assistant-message"] === "string"
        ? payload["last-assistant-message"].replace(/\s+/g, " ").trim()
        : "";
    const message =
      rawMsg.length > 0
        ? rawMsg.length > 140
          ? `${rawMsg.slice(0, 139)}…`
          : rawMsg
        : "Codex turn complete";
    return { kind: "notify", message };
  }

  // 2. Cursor hook events
  const eventName = typeof payload.hook_event_name === "string" ? payload.hook_event_name : "";
  if (eventName === "afterFileEdit") {
    const rawPath = typeof payload.file_path === "string" ? payload.file_path : "";
    if (rawPath.length === 0) return null;
    return { kind: "edit", filePath: normalizeRelative(rawPath, cwd) };
  }
  if (eventName === "afterShellExecution") {
    const cmd = typeof payload.command === "string" ? payload.command.trim() : "";
    if (cmd.length === 0) return null;
    if (isVerificationCommand(cmd)) {
      const exitCode = extractExitCode(payload);
      if (exitCode !== null) {
        return {
          kind: "verify",
          cmd,
          exitCode,
          outputTail: extractOutputText(payload),
        };
      }
    }
    return { kind: "shell", cmd };
  }

  // 3. Claude Code & Gemini CLI / Antigravity tool events
  const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
  const toolInput = isRecord(payload.tool_input) ? payload.tool_input : {};
  const toolResponse = payload.tool_response;

  if (
    toolName === "Edit" ||
    toolName === "Write" ||
    toolName === "MultiEdit" ||
    toolName === "edit_file" ||
    toolName === "write_file"
  ) {
    const rawPath =
      typeof toolInput.file_path === "string"
        ? toolInput.file_path
        : typeof toolInput.path === "string"
          ? toolInput.path
          : typeof toolInput.Path === "string"
            ? toolInput.Path
            : "";
    if (rawPath.length === 0) return null;
    return { kind: "edit", filePath: normalizeRelative(rawPath, cwd) };
  }

  if (toolName === "Bash" || toolName === "run_shell_command" || toolName === "run_command") {
    const cmd =
      typeof toolInput.command === "string"
        ? toolInput.command.trim()
        : typeof toolInput.CommandLine === "string"
          ? toolInput.CommandLine.trim()
          : "";
    if (cmd.length === 0) return null;
    if (isVerificationCommand(cmd)) {
      const exitCode = extractExitCode(toolResponse);
      if (exitCode !== null) {
        return {
          kind: "verify",
          cmd,
          exitCode,
          outputTail: extractOutputText(toolResponse),
        };
      }
    }
    return { kind: "shell", cmd };
  }

  return null;
}

export async function appendEvidenceRecord(params: {
  cwd: string;
  cmd: string;
  exitCode: number;
  durationMs: number;
  outputTail: string;
  nodeId?: string;
  allChanged?: boolean;
  planPath?: string;
}): Promise<EvidenceRun[]> {
  const { cwd, cmd, exitCode, durationMs, outputTail } = params;
  const blueprint = loadBlueprintFromDisk(cwd, params.planPath);

  let targetNodeIds: Array<string | null>;
  if (params.allChanged && (!params.nodeId || params.nodeId.trim().length === 0)) {
    const git = await inspectGit(cwd, blueprint.baseRef);
    const matched = blueprint.nodes
      .filter((node) =>
        git.files.some((file) =>
          node.expectedFiles.some((pattern) => matchGlob(pattern, file.path)),
        ),
      )
      .map((node) => node.id);
    targetNodeIds = matched.length === 0 ? [null] : matched;
  } else {
    targetNodeIds = resolveTargetNodeIds(blueprint, cmd, params.nodeId);
  }

  let gitHead: string | undefined;
  try {
    const sha = await getHeadSha(cwd);
    if (sha.length > 0) gitHead = sha;
  } catch {
    gitHead = undefined;
  }

  const finishedAt = new Date().toISOString();
  const baseId = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const capped = capOutputTail(outputTail);

  const newRuns: EvidenceRun[] = targetNodeIds.map((targetId, idx) => {
    const run: EvidenceRun = {
      id: targetNodeIds.length === 1 ? baseId : `${baseId}-${idx}`,
      cmd,
      exitCode,
      durationMs: Math.max(0, Math.round(durationMs)),
      finishedAt,
      outputTail: capped,
    };
    if (targetId !== null && targetId !== undefined) {
      run.nodeId = targetId;
    }
    if (gitHead) {
      run.gitHead = gitHead;
    }
    return run;
  });

  const existing: EvidenceFile = loadEvidenceFromDisk(cwd);
  const evidencePath = path.join(cwd, ".planlens", "evidence.json");
  atomicWriteJson(evidencePath, {
    runs: [...existing.runs, ...newRuns],
  });

  return newRuns;
}

export function resolveGateFormat(
  format: GateFormat,
  stdinPayload?: Record<string, unknown> | null,
): "claude" | "cursor" | "gemini" {
  if (format !== "auto") return format;
  if (stdinPayload) {
    if (
      typeof stdinPayload.cursor_version === "string" ||
      typeof stdinPayload.conversation_id === "string"
    ) {
      return "cursor";
    }
    if (
      typeof stdinPayload.hook_event_name === "string" &&
      /^(?:Before|After)/.test(stdinPayload.hook_event_name)
    ) {
      return "gemini";
    }
  }
  return "claude";
}

export type GatePhase = "approved" | "pre_impl" | "post_impl_rework";

export function resolveGatePhase(submission: ReviewSubmissionEvent): GatePhase {
  if (submission.overallStatus === "approved") {
    return "approved";
  }
  const hasReworkSignoff =
    submission.review.nodeSignoffs?.some((s) => s.action === "rework") ?? false;
  if (hasReworkSignoff || (submission.summary.needsReworkCount ?? 0) > 0) {
    return "post_impl_rework";
  }
  return "pre_impl";
}

export function formatGateHookOutput(
  submission: ReviewSubmissionEvent,
  format: GateFormat = "claude",
  stdinPayload?: Record<string, unknown> | null,
):
  | { continue: true; systemMessage: string; phase: GatePhase }
  | { decision: "block"; reason: string; phase: GatePhase }
  | { permission: "allow"; phase: GatePhase }
  | { permission: "deny"; userMessage: string; agentMessage: string; phase: GatePhase }
  | { decision: "allow"; phase: GatePhase }
  | { decision: "deny"; reason: string; phase: GatePhase } {
  const resolved = resolveGateFormat(format, stdinPayload);
  const approved = submission.overallStatus === "approved";
  const phase = resolveGatePhase(submission);
  const text = submission.feedbackMarkdown.trim() || "PlanLens review approved.";

  if (resolved === "cursor") {
    if (approved) {
      return { permission: "allow", phase };
    }
    return {
      permission: "deny",
      userMessage:
        phase === "post_impl_rework"
          ? "PlanLens requested rework"
          : "PlanLens review requested changes",
      agentMessage: text,
      phase,
    };
  }

  if (resolved === "gemini") {
    if (approved) {
      return { decision: "allow", phase };
    }
    return { decision: "deny", reason: text, phase };
  }

  if (approved) {
    return { continue: true, systemMessage: text, phase };
  }
  return { decision: "block", reason: text, phase };
}

export function generateClaudeHooksConfig(commandPrefix = "npx planlens"): {
  hooks: {
    PostToolUse: Array<{
      matcher: string;
      hooks: Array<{ type: "command"; command: string }>;
    }>;
    PreToolUse: Array<{
      matcher: string;
      hooks: Array<{ type: "command"; command: string }>;
    }>;
  };
} {
  return {
    hooks: {
      PostToolUse: [
        {
          matcher: "Edit|Write|MultiEdit|Bash",
          hooks: [
            {
              type: "command",
              command: `${commandPrefix} hook post-tool`,
            },
          ],
        },
      ],
      PreToolUse: [
        {
          matcher: "ExitPlanMode",
          hooks: [
            {
              type: "command",
              command: `${commandPrefix} hook gate`,
            },
          ],
        },
      ],
    },
  };
}

function hasCommand(entries: unknown[], cmd: string): boolean {
  for (const entry of entries) {
    if (!isRecord(entry)) continue;
    if (entry.command === cmd) return true;
    if (Array.isArray(entry.hooks)) {
      for (const h of entry.hooks) {
        if (isRecord(h) && h.command === cmd) {
          return true;
        }
      }
    }
  }
  return false;
}

export function mergeClaudeHooksConfig(
  existing: Record<string, unknown>,
  generated: ReturnType<typeof generateClaudeHooksConfig>,
): Record<string, unknown> {
  const existingHooks = isRecord(existing.hooks) ? { ...existing.hooks } : {};

  for (const eventName of ["PostToolUse", "PreToolUse"] as const) {
    const currentList = Array.isArray(existingHooks[eventName])
      ? [...(existingHooks[eventName] as unknown[])]
      : [];
    for (const genEntry of generated.hooks[eventName]) {
      const cmd = genEntry.hooks[0]?.command ?? "";
      if (cmd && !hasCommand(currentList, cmd)) {
        currentList.push(genEntry);
      }
    }
    existingHooks[eventName] = currentList;
  }

  return {
    ...existing,
    hooks: existingHooks,
  };
}

export function generateCursorHooksConfig(commandPrefix = "npx planlens"): {
  version: 1;
  hooks: {
    afterFileEdit: Array<{ command: string }>;
    afterShellExecution: Array<{ command: string }>;
  };
} {
  return {
    version: 1,
    hooks: {
      afterFileEdit: [{ command: `${commandPrefix} hook post-tool` }],
      afterShellExecution: [{ command: `${commandPrefix} hook post-tool` }],
    },
  };
}

export function mergeCursorHooksConfig(
  existing: Record<string, unknown>,
  generated: ReturnType<typeof generateCursorHooksConfig>,
): Record<string, unknown> {
  const existingHooks = isRecord(existing.hooks) ? { ...existing.hooks } : {};

  for (const eventName of ["afterFileEdit", "afterShellExecution"] as const) {
    const currentList = Array.isArray(existingHooks[eventName])
      ? [...(existingHooks[eventName] as unknown[])]
      : [];
    for (const genEntry of generated.hooks[eventName]) {
      if (!hasCommand(currentList, genEntry.command)) {
        currentList.push(genEntry);
      }
    }
    existingHooks[eventName] = currentList;
  }

  return {
    ...existing,
    version: typeof existing.version === "number" ? existing.version : 1,
    hooks: existingHooks,
  };
}

export function generateGeminiHooksConfig(commandPrefix = "npx planlens"): {
  hooks: {
    AfterTool: Array<{
      matcher: string;
      hooks: Array<{ type: "command"; command: string }>;
    }>;
    BeforeTool: Array<{
      matcher: string;
      hooks: Array<{ type: "command"; command: string }>;
    }>;
  };
} {
  return {
    hooks: {
      AfterTool: [
        {
          matcher: "edit_file|write_file|run_shell_command|run_command",
          hooks: [
            {
              type: "command",
              command: `${commandPrefix} hook post-tool`,
            },
          ],
        },
      ],
      BeforeTool: [
        {
          matcher: "exit_plan_mode",
          hooks: [
            {
              type: "command",
              command: `${commandPrefix} hook gate --format gemini`,
            },
          ],
        },
      ],
    },
  };
}

export function mergeGeminiHooksConfig(
  existing: Record<string, unknown>,
  generated: ReturnType<typeof generateGeminiHooksConfig>,
): Record<string, unknown> {
  const existingHooks = isRecord(existing.hooks) ? { ...existing.hooks } : {};

  for (const eventName of ["AfterTool", "BeforeTool"] as const) {
    const currentList = Array.isArray(existingHooks[eventName])
      ? [...(existingHooks[eventName] as unknown[])]
      : [];
    for (const genEntry of generated.hooks[eventName]) {
      const cmd = genEntry.hooks[0]?.command ?? "";
      if (cmd && !hasCommand(currentList, cmd)) {
        currentList.push(genEntry);
      }
    }
    existingHooks[eventName] = currentList;
  }

  return {
    ...existing,
    hooks: existingHooks,
  };
}

const PLANLENS_BLOCK_START = "<!-- planlens:start -->";
const PLANLENS_BLOCK_END = "<!-- planlens:end -->";

export function generateCodexAgentsBlock(commandPrefix = "npx planlens"): string {
  return [
    PLANLENS_BLOCK_START,
    "## PlanLens Local Review & Verification Workbench",
    "",
    "- When pausing for human plan approval, run `" +
      commandPrefix +
      " wait` (receives browser confirmation directly on stdout, zero copy-paste).",
    "- Wrap test/build commands with `" +
      commandPrefix +
      " run --all-changed -- <cmd>` to stream output live and record objective evidence in `.planlens/evidence.json`.",
    "- Optional: write a concise `.planlens/blueprint.json` (1-sentence summary, concrete Before/After example, genuine unspoken assumptions only).",
    PLANLENS_BLOCK_END,
  ].join("\n");
}

export function mergeAgentsMd(existingText: string, block: string): string {
  const startIdx = existingText.indexOf(PLANLENS_BLOCK_START);
  const endIdx = existingText.indexOf(PLANLENS_BLOCK_END);
  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingText.slice(0, startIdx).trimEnd();
    const after = existingText.slice(endIdx + PLANLENS_BLOCK_END.length).trimStart();
    const parts = [before, block, after].filter((p) => p.length > 0);
    return `${parts.join("\n\n")}\n`;
  }
  const trimmed = existingText.trimEnd();
  if (trimmed.length === 0) {
    return `${block}\n`;
  }
  return `${trimmed}\n\n${block}\n`;
}

export function generateCodexConfigTomlSnippet(commandPrefix = "npx planlens"): string {
  const parts = commandPrefix.trim().split(/\s+/).filter(Boolean);
  const notifyArray = [...parts, "hook", "notify"];
  return `notify = ${JSON.stringify(notifyArray)}`;
}

function binaryInPath(binName: string): boolean {
  const pathEnv = process.env.PATH ?? "";
  if (pathEnv.length === 0) return false;
  const dirs = pathEnv.split(path.delimiter);
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      try {
        if (existsSync(path.join(dir, `${binName}${ext}`))) {
          return true;
        }
      } catch {
        // Ignore inaccessible PATH entry
      }
    }
  }
  return false;
}

export function detectInstalledTerminals(cwd: string): TerminalName[] {
  const checks: Array<{ name: TerminalName; dir: string; bin: string }> = [
    { name: "claude", dir: ".claude", bin: "claude" },
    { name: "cursor", dir: ".cursor", bin: "cursor" },
    { name: "codex", dir: ".codex", bin: "codex" },
    { name: "gemini", dir: ".gemini", bin: "gemini" },
  ];
  const detected: TerminalName[] = [];
  for (const item of checks) {
    if (existsSync(path.join(cwd, item.dir)) || binaryInPath(item.bin)) {
      detected.push(item.name);
    }
  }
  return detected;
}
