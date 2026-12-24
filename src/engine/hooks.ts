import path from "node:path";
import { hasFailed, isSameCommand, pickOwner } from "./attribution.js";
import { type CodeState, type JudgedCode, readCode, readJudgedCode } from "./codeHash.js";
import { appendEvidenceRuns, asStored } from "./evidenceStore.js";
import { trackApproaches } from "./failedApproach.js";
import { type GitSnapshot, getHeadSha, inspectGit } from "./gitInspector.js";
import { noteDeclaredCommands } from "./knownCommands.js";
import {
  reportedCommandFromProjectRoot,
  startedCommandFromProjectRoot,
  toProjectPath,
} from "./projectRoot.js";
import type { ReconciledNode } from "./reconciler.js";
import { findDispatch } from "./runners.js";
import type { EvidenceRun } from "./schema.js";
import { hidesExitCode, isVerificationCommand } from "./testCommand.js";
import { addSharing, listChanged } from "./verifier.js";
import { loadBlueprintFromDisk, loadWorkspaceSnapshot } from "./workspace.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
  | { kind: "edit"; filePaths: string[] }
  | ({ kind: "verify"; cmd: string } & CommandResult)
  /** `ranAs` is the command as seen from the project folder; missing if it ran in other code. */
  | { kind: "shell"; cmd: string; ranAs?: string }
  | { kind: "notify"; message: string };

/** Folders the host says the session was opened in, as opposed to where the agent is now. */
export function listOpenedFolders(
  payload: Record<string, unknown> | null,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return [
    env.CLAUDE_PROJECT_DIR,
    env.GEMINI_PROJECT_DIR,
    ...[payload?.workspacePaths, payload?.workspace_roots].flat(),
  ].filter((folder): folder is string => typeof folder === "string" && folder.length > 0);
}

/** Claude Code puts the shell back when a command leaves the workspace, so it ran in other code. */
function ranOutsideWorkspace(payload: Record<string, unknown>): boolean {
  const resp = payload.tool_response;
  return [isRecord(resp) ? resp.stderr : undefined, payload.error].some(
    (text) => typeof text === "string" && /(?:^|\n)Shell cwd was reset to /.test(text),
  );
}

/** As test runners write it. "Failed to fetch" at the start of a line is only a log. */
const FAILURE_OUTPUT_RE = new RegExp(
  [
    String.raw`(?:^|\n)\s*(?:FAIL(?:ED)?\b(?! \(0\))|FAILURES!|[ℹ#] fail [1-9])`,
    String.raw`\bFAIL \([1-9]|\bBUILD FAIL(?:ED|URE)\b|\bFail(?:ed|ures):\s*[1-9]`,
    String.raw`\b[1-9]\d*\s+(?:failed|failing|failures?)\b`,
    "AssertionError|ERR_ASSERTION|Command exited with code [1-9]",
  ].join("|"),
);

function extractExitCode(resp: Record<string, unknown>): number | null {
  if (typeof resp.exit_code === "number") return resp.exit_code;
  if (typeof resp.exitCode === "number") return resp.exitCode;
  if (resp.interrupted === true) return 130;
  return resp.is_error === true ? 1 : null;
}

function readReportedResult(resp: unknown): CommandResult | null {
  const exitCode = isRecord(resp) ? extractExitCode(resp) : null;
  return exitCode === null ? null : { exitCode, outputTail: extractOutputText(resp) };
}

/** For a command whose end nobody told. */
function readSeenFailure(resp: unknown): CommandResult | null {
  const outputTail = extractOutputText(resp);
  return FAILURE_OUTPUT_RE.test(outputTail) ? { exitCode: 1, outputTail, isOnlySeen: true } : null;
}

/**
 * Claude Code sends no exit code on success. Its contract is that PostToolUse follows a call that
 * succeeded and PostToolUseFailure one that failed, so the event itself carries the result.
 */
function extractClaudeEventExitCode(
  payload: Record<string, unknown>,
  cmd: string,
): CommandResult | null {
  if (payload.hook_event_name === "PostToolUseFailure") {
    const error = typeof payload.error === "string" ? payload.error : "";
    const code = Number(/^(?:Error: )?Exit code (\d+)/.exec(error)?.[1] ?? 0);
    if (code === 0 || payload.is_interrupt === true) return null;
    if (!hidesExitCode(cmd)) return { exitCode: code, outputTail: error };
    const isSeen = FAILURE_OUTPUT_RE.test(error);
    return isSeen ? { exitCode: code, outputTail: error, isOnlySeen: true } : null;
  }
  if (payload.hook_event_name === "PostToolUse") {
    const resp = payload.tool_response;
    const input = isRecord(payload.tool_input) ? payload.tool_input : {};
    if (
      !isRecord(resp) ||
      resp.interrupted !== false ||
      resp.hiddenRunFailure !== undefined ||
      resp.backgroundTaskId !== undefined ||
      input.run_in_background === true ||
      hidesExitCode(cmd)
    ) {
      return null;
    }
    return { exitCode: 0, outputTail: extractOutputText(resp) };
  }
  return null;
}

function extractOutputText(resp: unknown): string {
  if (typeof resp === "string") return resp;
  if (!isRecord(resp)) return "";
  const parts: string[] = [];
  if (typeof resp.stdout === "string" && resp.stdout.length > 0) {
    parts.push(resp.stdout);
  }
  if (typeof resp.stderr === "string" && resp.stderr.length > 0) {
    parts.push(resp.stderr);
  }
  if (parts.length > 0) return parts.join("\n");
  if (typeof resp.output === "string") return resp.output;
  if (typeof resp.content === "string") return resp.content;
  return "";
}

interface CommandResult {
  exitCode: number;
  outputTail: string;
  /** Nobody said how it ended, but the output shows a failure. A pass is never taken from there. */
  isOnlySeen?: true;
}

/** Trusts `exitCode` unless the command hides it; then only a failure visible in the output counts. */
function resultOf(cmd: string, exitCode: number | null, output: string): CommandResult | null {
  if (exitCode !== null && !hidesExitCode(cmd)) return { exitCode, outputTail: output };
  if (!FAILURE_OUTPUT_RE.test(output)) return null;
  return { exitCode: exitCode || 1, outputTail: output, isOnlySeen: true };
}

const GEMINI_FIELDS_RE =
  /(?:(?:^|\n)(?:Error|Exit Code|Signal|Background PIDs|Process Group PGID): [^\n]*)+$/;

/** Gemini CLI appends its own fields to the output and lists the exit code only on failure. */
function readGeminiResult(cmd: string, llmContent: string): CommandResult | null {
  const text = llmContent
    .replace(/^\s*<untrusted_context>\n?/, "")
    .replace(/\n?<\/untrusted_context>\s*$/, "")
    .trimEnd();
  const fields = GEMINI_FIELDS_RE.exec(text)?.[0] ?? "";
  if (/(?:^|\n)(?:Error|Signal): /.test(fields)) return null;
  const listed = /(?:^|\n)Exit Code: (-?\d+)/.exec(fields)?.[1];
  // The process group is listed once a process really ran; without it, silence is not success.
  const ran = /(?:^|\n)Process Group PGID: /.test(fields);
  const output = text.slice(0, text.length - fields.length).replace(/^Output: /, "");
  return resultOf(cmd, listed ? Number(listed) : ran ? 0 : null, output);
}

/** Antigravity states the exit code above the command's own output. */
function readAntigravityResult(cmd: string, result: string): CommandResult | null {
  const [header = "", ...rest] = result.split(/^Command output:\r?\n/m);
  const code = /^Command exited with code (-?\d+)/m.exec(header)?.[1];
  if (code === undefined) return null;
  return resultOf(cmd, Number(code), rest.join("Command output:\n").trim());
}

/**
 * Commands from terminals that report the folder a command was started in, unlike Claude Code,
 * which reports the one it ended in. Undefined for every other payload.
 */
function readStartedCommand(
  payload: Record<string, unknown>,
  cwd: string,
): { cmd: string; startedIn: string; result: CommandResult | null } | undefined {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  if (isRecord(payload.toolCall)) {
    const args = isRecord(payload.toolCall.args) ? payload.toolCall.args : {};
    if (payload.toolCall.name !== "run_command") return undefined;
    const cmd = text(args.CommandLine).trim();
    const startedIn = path.resolve(cwd, text(args.Cwd));
    return { cmd, startedIn, result: readAntigravityResult(cmd, text(payload.result)) };
  }

  const input = isRecord(payload.tool_input) ? payload.tool_input : {};
  const response = payload.tool_response;
  const cmd = text(input.command).trim();
  if (
    payload.tool_name === "run_shell_command" &&
    isRecord(response) &&
    typeof response.llmContent === "string"
  ) {
    const result = input.is_background === true ? null : readGeminiResult(cmd, response.llmContent);
    return { cmd, startedIn: path.resolve(cwd, text(input.dir_path)), result };
  }
  // Codex uses Claude Code's names, but sends a turn id and plain text without an exit code.
  if (payload.tool_name === "Bash" && typeof payload.turn_id === "string") {
    const output = typeof response === "string" ? response : extractOutputText(response);
    return { cmd, startedIn: cwd, result: resultOf(cmd, null, output) };
  }
  return undefined;
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "edit_file", "write_file", "replace"]);

/** Files named by the headers of a Codex patch; content lines always start with +, - or a space. */
function listPatchedFiles(patch: string): string[] {
  return [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(
    (header) => header[1]!.trim(),
  );
}

/** `cwd` is where the agent is now; paths and commands are returned as seen from `root`. */
export function extractToolActivity(
  payload: Record<string, unknown>,
  root: string,
  cwd = root,
  projectCommands?: () => string[],
): ExtractedToolActivity | null {
  const editOf = (...files: string[]): ExtractedToolActivity | null => {
    const filePaths = files.flatMap((file) => (file && toProjectPath(file, cwd, root)) || []);
    return filePaths.length > 0 ? { kind: "edit", filePaths: [...new Set(filePaths)] } : null;
  };
  const runOf = (
    cmd: string,
    seenFromRoot: string | null,
    readResult: () => CommandResult | null,
  ): ExtractedToolActivity => {
    if (seenFromRoot === null) return { kind: "shell", cmd };
    const result = isVerificationCommand(seenFromRoot, projectCommands) ? readResult() : null;
    return result
      ? { kind: "verify", cmd: seenFromRoot, ...result }
      : { kind: "shell", cmd, ranAs: seenFromRoot };
  };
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
    return editOf(typeof payload.file_path === "string" ? payload.file_path : "");
  }
  if (eventName === "afterShellExecution") {
    const cmd = typeof payload.command === "string" ? payload.command.trim() : "";
    if (cmd.length === 0) return null;
    return runOf(
      cmd,
      reportedCommandFromProjectRoot(cmd, cwd, root),
      () => readReportedResult(payload) ?? readSeenFailure(payload),
    );
  }

  // 3. Tool events of Claude Code, Codex, Gemini CLI and Antigravity
  const toolCall = isRecord(payload.toolCall) ? payload.toolCall : null;
  const toolName = toolCall ? toolCall.name : payload.tool_name;
  const rawInput = toolCall ? toolCall.args : payload.tool_input;
  const toolInput = isRecord(rawInput) ? rawInput : {};

  if (toolName === "apply_patch") {
    return editOf(
      ...listPatchedFiles(typeof toolInput.command === "string" ? toolInput.command : ""),
    );
  }
  if (typeof toolName === "string" && EDIT_TOOLS.has(toolName)) {
    const file = [toolInput.file_path, toolInput.path, toolInput.Path].find(
      (value) => typeof value === "string",
    );
    return editOf(typeof file === "string" ? file : "");
  }

  const started = readStartedCommand(payload, cwd);
  if (started) {
    if (started.cmd.length === 0) return null;
    return runOf(
      started.cmd,
      startedCommandFromProjectRoot(started.cmd, started.startedIn, root),
      () => started.result,
    );
  }

  if (toolName === "Bash" || toolName === "run_shell_command" || toolName === "run_command") {
    const rawCmd = toolInput.command ?? toolInput.CommandLine;
    const cmd = typeof rawCmd === "string" ? rawCmd.trim() : "";
    if (cmd.length === 0) return null;
    if (ranOutsideWorkspace(payload)) return { kind: "shell", cmd };
    return runOf(
      cmd,
      reportedCommandFromProjectRoot(cmd, cwd, root),
      () =>
        readReportedResult(payload.tool_response) ??
        extractClaudeEventExitCode(payload, cmd) ??
        readSeenFailure(payload.tool_response),
    );
  }

  return null;
}

/** Commands the milestones name as their own checks; none when the blueprint cannot be read. */
export function listVerifyCommands(root: string, planPath?: string): string[] {
  try {
    return loadBlueprintFromDisk(root, planPath).nodes.flatMap((node) => node.verifyCmd ?? []);
  } catch {
    return [];
  }
}

/**
 * Call after a finished check: follows what was tried for the one milestone it is about, and
 * returns that milestone. Best effort, since the result itself is already saved.
 */
export async function followUpCheck(params: {
  root: string;
  cmd: string;
  exitCode: number;
  output: string;
  nodeId?: string;
  planPath?: string;
  locale: "zh" | "en";
}): Promise<string | undefined> {
  const { root, nodeId, cmd } = params;
  try {
    const { nodes, baseRef } = loadBlueprintFromDisk(root, params.planPath);
    const open = nodes.filter((node) => !node.iterationId && !node.existing);
    if (open.length === 0) return undefined;
    let { files } = await inspectGit(root, "HEAD");
    if (files.length === 0) files = (await inspectGit(root, baseRef)).files;
    const owner = pickOwner(open, {
      cmd,
      nodeId,
      dispatchedNodeId: findDispatch(root)?.request?.targetNodeId,
      changedFiles: files.map((file) => file.path),
    });
    const node = open.find((item) => item.id === owner);
    if (!node) return undefined;
    await trackApproaches({ ...params, nodeId: node.id, expectedFiles: node.expectedFiles });
    return node.id;
  } catch {
    return undefined;
  }
}

/**
 * The milestones a command says something about that was run without naming one. Those whose check
 * it is come first, then those that failed with this very command, and else a test is about the one
 * milestone somebody works on: what was accepted, delivered or there before has nothing to do with it.
 */
async function findTested(
  root: string,
  params: {
    cmd: string;
    exitCode: number;
    isOnlySeen?: boolean;
    planPath?: string;
    code?: CodeState;
  },
): Promise<{ nodeIds: Array<string | null>; git: GitSnapshot }> {
  const { cmd, exitCode, isOnlySeen, planPath, code } = params;
  const { nodes, git } = await loadWorkspaceSnapshot(root, { planPath, code });
  const begun = nodes.filter(({ status }) => status !== "not_started");
  const named = nodes.filter(({ verifyCmd }) => verifyCmd && isSameCommand(verifyCmd, cmd));
  // A check that several share says nothing about those that nobody has begun.
  const own = named.length > 1 ? named.filter((node) => begun.includes(node)) : named;
  // It cannot pass on a branch without the work.
  const isAbout = ({ checks }: ReconciledNode) => exitCode === 0 || checks.level !== "elsewhere";
  const answer = (ids: string[]) => ({ nodeIds: ids.length > 0 ? ids : [null], git });
  if (own.length > 0) return answer(own.filter(isAbout).map(({ id }) => id));

  const stored = asStored(root, cmd);
  const failed = begun.filter(
    ({ latestEvidence: run }) => run && hasFailed(run) && isSameCommand(run.cmd, stored),
  );
  if (failed.length > 0) return answer(failed.map(({ id }) => id));
  if (!isVerificationCommand(cmd)) return answer([]);
  const open = begun.filter(
    ({ humanState }) => humanState !== "human_accepted" && humanState !== "existing",
  );
  const id = pickOwner(open, {
    cmd,
    dispatchedNodeId: findDispatch(root)?.request?.targetNodeId,
    changedFiles: git.files.map((file) => file.path),
  });
  const owner = open.find((node) => node.id === id);
  // A check of its own runs again by itself. Without one, only a pass could take the failure back,
  // and where only the output tells how it went no pass is ever noted.
  const isForGood = isOnlySeen === true && !owner?.verifyCmd;
  return answer(owner && !isForGood ? [owner.id] : []);
}

export async function appendEvidenceRecord(params: {
  cwd: string;
  cmd: string;
  exitCode: number;
  durationMs: number;
  outputTail: string;
  isOnlySeen?: boolean;
  /** Whoever ran it said so. Without this and `allChanged`, it has to be found out. */
  nodeId?: string;
  allChanged?: boolean;
  planPath?: string;
  /** What the command judged, if it was watched; otherwise the files as they are now. */
  code?: JudgedCode & { treeHash?: string };
}): Promise<EvidenceRun[]> {
  const { cwd, cmd, exitCode, isOnlySeen, durationMs, outputTail, allChanged, planPath } = params;
  const blueprint = loadBlueprintFromDisk(cwd, planPath);
  const nodeId = params.nodeId?.trim();
  // Any file can be the reason for a failure. A pass of its own check tells where the work is.
  const isOwn = blueprint.nodes.some(({ verifyCmd = "" }) => isSameCommand(verifyCmd, cmd));
  const code = !params.code && (exitCode !== 0 || isOwn) ? await readCode(cwd) : undefined;
  const said = nodeId ? [nodeId] : allChanged ? await listChanged(cwd, planPath) : undefined;
  const { nodeIds, git } = said
    ? { nodeIds: await addSharing(cwd, blueprint, cmd, said, planPath), git: undefined }
    : await findTested(cwd, { cmd, exitCode, isOnlySeen, planPath, code });

  let gitHead: string | undefined;
  try {
    const sha = await getHeadSha(cwd);
    if (sha.length > 0) gitHead = sha;
  } catch {
    gitHead = undefined;
  }

  noteDeclaredCommands(
    cwd,
    cmd,
    blueprint.nodes.flatMap((node) => node.verifyCmd ?? []),
    // A hook is not told how long the command took.
    durationMs > 0 ? durationMs : undefined,
  );
  const judged = params.code ?? (await readJudgedCode(cwd, blueprint, nodeIds, { git, code }));
  return appendEvidenceRuns({
    ...judged,
    root: cwd,
    planPath,
    nodeIds,
    cmd,
    exitCode,
    durationMs,
    output: outputTail,
    gitHead,
  });
}
