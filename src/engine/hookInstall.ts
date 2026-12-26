import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { hideFromGit, isIgnored, isTracked, keepRecordsPrivate, showToGit } from "./gitExclude.js";
import { sharedFolder } from "./journal.js";
import { markProject } from "./projectRoot.js";
import { atomicWriteJson, atomicWriteText } from "./schema.js";
import {
  isOnPath,
  isPlanlensOnPath,
  planlensCommand,
  recordHintsFor,
  splitCommand,
} from "./selfCommand.js";

export const TERMINALS = ["claude", "codex", "antigravity", "gemini", "cursor"] as const;
export type TerminalName = (typeof TERMINALS)[number];
export type HookTarget = "auto" | "all" | TerminalName;
/** `global` covers every project on this computer. */
export type HookScope = "project" | "global";

interface HookCommand {
  type: "command";
  command: string;
  timeout?: number;
  additionalContextLimit?: number;
}

type HookEntry = HookCommand | { command: string } | { matcher?: string; hooks: HookCommand[] };

export type HookEvents = Record<string, HookEntry[]>;

type CommandBuilder = (
  action: string,
  extra?: Pick<HookCommand, "timeout" | "additionalContextLimit">,
) => HookCommand;

interface TerminalSetup {
  label: string;
  bin: string;
  /** A project folder that only this terminal uses. */
  folder?: string;
  projectFile: string;
  globalFile: () => string;
  events: (command: CommandBuilder) => HookEvents;
}

const inHome = (...parts: string[]) => path.join(os.homedir(), ...parts);

/**
 * An agent whose hook is cut off begins without knowing anything of the project. In a large one, on
 * a busy computer, the answer has taken more than ten seconds.
 */
export const START_LIMIT_S = 30;

const SETUPS: Record<TerminalName, TerminalSetup> = {
  claude: {
    label: "Claude Code",
    bin: "claude",
    folder: ".claude",
    projectFile: ".claude/settings.local.json",
    globalFile: () =>
      path.join(process.env.CLAUDE_CONFIG_DIR || inHome(".claude"), "settings.json"),
    events: (command) => ({
      SessionStart: [{ hooks: [command("session-start", { timeout: START_LIMIT_S })] }],
      SubagentStart: [{ hooks: [command("session-start", { timeout: START_LIMIT_S })] }],
      UserPromptSubmit: [{ hooks: [command("session-start", { timeout: START_LIMIT_S })] }],
      PostToolUse: [
        { matcher: "Edit|Write|MultiEdit|Bash|Agent|Task", hooks: [command("post-tool")] },
      ],
      PostToolUseFailure: [{ matcher: "Bash", hooks: [command("post-tool")] }],
      SubagentStop: [{ hooks: [command("stop", { timeout: 15 })] }],
      Stop: [{ hooks: [command("stop", { timeout: 15 })] }],
    }),
  },
  codex: {
    label: "Codex",
    bin: "codex",
    folder: ".codex",
    projectFile: ".codex/hooks.json",
    globalFile: () => path.join(process.env.CODEX_HOME || inHome(".codex"), "hooks.json"),
    events: (command) => {
      // 0 lifts Codex's default cap, which would replace a long summary with a file path.
      const start = command("session-start", { timeout: START_LIMIT_S, additionalContextLimit: 0 });
      return {
        SessionStart: [{ hooks: [start] }],
        SubagentStart: [{ hooks: [start] }],
        UserPromptSubmit: [{ hooks: [start] }],
        PostToolUse: [{ matcher: "Bash|apply_patch|Edit|Write", hooks: [command("post-tool")] }],
        Stop: [{ hooks: [command("stop", { timeout: 15 })] }],
      };
    },
  },
  antigravity: {
    label: "Antigravity",
    bin: "agy",
    projectFile: ".agents/hooks.json",
    globalFile: () => inHome(".gemini", "config", "hooks.json"),
    events: (command) => ({
      // Its SessionStart does not fire for resumed conversations; this runs before every model call.
      PreInvocation: [command("session-start", { timeout: START_LIMIT_S })],
      PostToolUse: [
        {
          matcher: "run_command|write_file|edit_file",
          hooks: [command("post-tool", { timeout: 10 })],
        },
      ],
      Stop: [command("stop", { timeout: 15 })],
    }),
  },
  gemini: {
    label: "Gemini CLI",
    bin: "gemini",
    folder: ".gemini",
    projectFile: ".gemini/settings.json",
    globalFile: () => inHome(".gemini", "settings.json"),
    events: (command) => {
      // Gemini CLI counts timeouts in milliseconds.
      const start = () => [
        { hooks: [command("session-start", { timeout: START_LIMIT_S * 1_000 })] },
      ];
      return {
        SessionStart: start(),
        // SessionStart does not fire after compaction, so these two bring the summary back.
        PreCompress: start(),
        BeforeAgent: start(),
        AfterAgent: [{ hooks: [command("stop", { timeout: 15_000 })] }],
        AfterTool: [
          {
            matcher: "edit_file|write_file|replace|run_shell_command|run_command",
            hooks: [command("post-tool")],
          },
        ],
      };
    },
  },
  cursor: {
    label: "Cursor",
    bin: "cursor",
    folder: ".cursor",
    projectFile: ".cursor/hooks.json",
    globalFile: () => inHome(".cursor", "hooks.json"),
    events: (command) => {
      // No session hook: Cursor does not reliably deliver its context to the agent.
      const run = (action: string) => [{ command: command(action).command }];
      return {
        beforeSubmitPrompt: run("session-start"),
        afterFileEdit: run("post-tool"),
        afterShellExecution: run("post-tool"),
        stop: run("stop"),
      };
    },
  },
};

/** What people call an agent. One that is not known here keeps the name that others give it. */
export function nameAgent(id: string): string {
  const terminal = TERMINALS.find((name) => name === id);
  return terminal ? SETUPS[terminal].label : id;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function generateHooks(
  terminal: TerminalName,
  opts: { prefix: string; scope?: HookScope },
): HookEvents {
  const { prefix, scope = "project" } = opts;
  const suffix = `--target ${terminal}${scope === "global" ? " --global" : ""}`;
  return SETUPS[terminal].events((action, extra) => ({
    type: "command",
    command: `${prefix} hook ${action} ${suffix}`,
    ...extra,
  }));
}

/** The folder of a checkout can have any name; then the end of the command tells. */
const OWN_HOOK_RE =
  /(?:planlens.*|\bdist[\\/]cli\.js["']?(?=.*\s--target\s))\shook\s+([a-z][a-z-]*\b.*)$/;
/** With --cmd the program can have any name, too. */
const RENAMED_HOOK_RE = new RegExp(
  `\\shook\\s+([a-z-]+\\s+--target\\s+(?:${TERMINALS.join("|")})\\b.*)$`,
);

/** What one of our hooks does, without the path of the program; undefined for everybody else's. */
const readOwnHook = (command: string): string | undefined =>
  (OWN_HOOK_RE.exec(command) ?? RENAMED_HOOK_RE.exec(command))?.[1];

function hooksIn(entries: unknown): Array<{ command: string; timeout?: unknown }> {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    if (typeof entry.command === "string") {
      return [{ command: entry.command, timeout: entry.timeout }];
    }
    return hooksIn(entry.hooks);
  });
}

const commandsIn = (entries: unknown): string[] => hooksIn(entries).map(({ command }) => command);

/** Drops hooks written by an earlier install (moved checkout, old command), keeps everyone else's. */
function withoutOwnHooks(entries: unknown[], commands: Set<string>): unknown[] {
  const isOwn = (value: unknown) =>
    isRecord(value) &&
    typeof value.command === "string" &&
    (commands.has(value.command) || readOwnHook(value.command) !== undefined);
  return entries.flatMap((entry) => {
    if (isOwn(entry)) return [];
    if (!isRecord(entry) || !Array.isArray(entry.hooks) || !entry.hooks.some(isOwn)) {
      return [entry];
    }
    const others = entry.hooks.filter((hook) => !isOwn(hook));
    return others.length > 0 ? [{ ...entry, hooks: others }] : [];
  });
}

/** Always writes our entries anew, so an old install also gets new events, matchers and timeouts. */
function mergeEvents(existing: unknown, generated: HookEvents): Record<string, unknown> {
  const current = isRecord(existing) ? existing : {};
  const commands = new Set(Object.values(generated).flatMap(commandsIn));
  const merged: Record<string, unknown> = {};
  for (const event of new Set([...Object.keys(current), ...Object.keys(generated)])) {
    const before = current[event];
    const added = generated[event] ?? [];
    if (!Array.isArray(before)) {
      merged[event] = added.length > 0 ? added : before;
      continue;
    }
    const entries = [...withoutOwnHooks(before, commands), ...added];
    if (entries.length > 0 || before.length === 0) merged[event] = entries;
  }
  return merged;
}

export function mergeHooks(
  terminal: TerminalName,
  existing: Record<string, unknown>,
  generated: HookEvents,
): Record<string, unknown> {
  // Antigravity groups hooks by the tool that brought them, so ours have a key to themselves.
  if (terminal === "antigravity") return { ...existing, planlens: generated };
  const merged = { ...existing, hooks: mergeEvents(existing.hooks, generated) };
  return terminal === "cursor" ? { version: 1, ...merged } : merged;
}

const PLANLENS_BLOCK_START = "<!-- planlens:start -->";
const PLANLENS_BLOCK_END = "<!-- planlens:end -->";

export function generateCodexAgentsBlock(commandPrefix = "planlens"): string {
  return [
    PLANLENS_BLOCK_START,
    "## PlanLens Local Review & Verification Workbench",
    "",
    `- If this session did not begin with a PlanLens resume brief, run \`${commandPrefix} resume\` before starting work to see progress, active decisions, failed approaches and the next step.`,
    ...recordHintsFor("en", (args) => `${commandPrefix} ${args}`).map((hint) => `- ${hint}`),
    `- When pausing for human plan approval, run \`${commandPrefix} wait\` (receives browser confirmation directly on stdout, zero copy-paste).`,
    `- Run tests the way you normally do. If PlanLens could not read a result, its hook runs the milestone's own check after you stop; without that hook, finish with \`${commandPrefix} verify <id>\`.`,
    "- Optional: write a concise `.planlens/blueprint.json` (1-sentence summary, genuine unspoken assumptions only).",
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

/** The text without our block, or null when there is none in it. */
function withoutAgentsBlock(text: string): string | null {
  const start = text.indexOf(PLANLENS_BLOCK_START);
  return start !== -1 && text.indexOf(PLANLENS_BLOCK_END) > start ? mergeAgentsMd(text, "") : null;
}

export function generateCodexConfigTomlSnippet(commandPrefix = planlensCommand()): string {
  const parts = splitCommand(commandPrefix);
  const notifyArray = [...parts, "hook", "notify"];
  return `notify = ${JSON.stringify(notifyArray)}`;
}

function isDetected(root: string, terminal: TerminalName): boolean {
  const { folder, bin } = SETUPS[terminal];
  return (folder !== undefined && existsSync(path.join(root, folder))) || isOnPath(bin);
}

export function detectInstalledTerminals(root: string): TerminalName[] {
  return TERMINALS.filter((terminal) => isDetected(root, terminal));
}

function readJsonObject(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return isRecord(parsed) ? parsed : {};
  } catch (err: unknown) {
    throw new Error(
      `Failed to parse existing ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export interface HookFile {
  terminal: TerminalName;
  /** As shown to the user: relative to the project, or the full path of a global file. */
  label: string;
  path: string;
  content: Record<string, unknown> | string;
  /** Nobody else's settings are in it, so hiding it from git hides nothing of the user's. */
  ownFile: boolean;
}

/** Works everything out before anything is written, so an unreadable file changes nothing. */
export function planHookFiles(
  root: string,
  terminals: TerminalName[],
  opts: { scope: HookScope; prefix?: string; agentsMd?: boolean },
): HookFile[] {
  const { scope, agentsMd = scope === "project" } = opts;
  return terminals.flatMap((terminal) => {
    const setup = SETUPS[terminal];
    const target =
      scope === "global" ? setup.globalFile() : path.join(root, ...setup.projectFile.split("/"));
    // Claude Code keeps the file of a project out of commits, and nobody commits those in the home
    // folder. The others can be committed, so they carry no machine path when it can be avoided. A
    // worktree must repeat the main checkout's command word for word: Claude Code reads both files
    // and only then runs it once.
    const canBeCommitted = scope === "project" && terminal !== "claude";
    const prefix =
      opts.prefix ?? (canBeCommitted && isPlanlensOnPath() ? "planlens" : planlensCommand());
    const existing = readJsonObject(target);
    const others = mergeHooks(terminal, existing, {});
    const files: HookFile[] = [
      {
        terminal,
        label: scope === "global" ? target : setup.projectFile,
        path: target,
        content: mergeHooks(terminal, existing, generateHooks(terminal, { prefix, scope })),
        ownFile:
          terminal === "claude" ||
          Object.entries(others).every(
            ([key, value]) =>
              key === "version" || (isRecord(value) && Object.keys(value).length === 0),
          ),
      },
    ];
    if (terminal === "codex" && agentsMd) {
      const agentsPath = path.join(root, "AGENTS.md");
      files.push({
        terminal,
        label: "AGENTS.md",
        path: agentsPath,
        content: mergeAgentsMd(
          existsSync(agentsPath) ? readFileSync(agentsPath, "utf8") : "",
          generateCodexAgentsBlock(opts.prefix),
        ),
        ownFile: false,
      });
    }
    return files;
  });
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

const HIDDEN_HOOKS = "PlanLens hooks on this computer";

/** Hook settings belong to this computer. Returns the labels git still sees. */
function keepOutOfCommits(root: string, files: HookFile[]): string[] {
  if (sharedFolder(root) === null) return [];
  const isSeen = (label: string) => !isIgnored(root, label);
  const own = files
    .filter(({ label, ownFile }) => ownFile && isSeen(label) && !isTracked(root, label))
    .map(({ label }) => label);
  hideFromGit(root, own, HIDDEN_HOOKS);
  return files.map(({ label }) => label).filter(isSeen);
}

/**
 * Hooks for a project make the folder one, so that they have something to say from the first
 * session on. Returns the labels of files that the next "commit everything" would include.
 */
export function writeHookFiles(root: string, files: HookFile[], scope: HookScope): string[] {
  for (const file of files) {
    // Settings in the home folder are often links into a dotfiles repository.
    const target = existsSync(file.path) ? realpathSync(file.path) : file.path;
    if (typeof file.content === "string") atomicWriteText(target, file.content);
    else atomicWriteJson(target, file.content);
  }
  if (scope === "global") return [];
  markProject(root);
  keepRecordsPrivate(root);
  return keepOutOfCommits(
    root,
    files.filter((file) => typeof file.content !== "string"),
  );
}

/** What is left of the settings once ours are gone; empty when nothing else was in them. */
function withoutOurs(
  terminal: TerminalName,
  config: Record<string, unknown>,
): Record<string, unknown> {
  const { planlens, hooks, ...others } = mergeHooks(terminal, config, {});
  const rest: Record<string, unknown> = { ...others };
  if (terminal !== "antigravity" && planlens !== undefined) rest.planlens = planlens;
  if (isRecord(hooks) ? Object.keys(hooks).length > 0 : hooks !== undefined) rest.hooks = hooks;
  // Cursor wants a version in the file, which means nothing without hooks.
  return Object.keys(rest).every((key) => key === "version") ? {} : rest;
}

/** Leaves no file behind that holds nothing any more. */
function putBack(file: string, content: Record<string, unknown> | string): void {
  const isEmpty =
    typeof content === "string" ? content.trim() === "" : Object.keys(content).length === 0;
  // A link into a dotfiles repository is the user's; only what it leads to is ours to change.
  if (isEmpty && !lstatSync(file).isSymbolicLink()) rmSync(file);
  else if (typeof content === "string") atomicWriteText(realpathSync(file), content);
  else atomicWriteJson(realpathSync(file), content);
}

/**
 * Takes our hooks out again, for whoever stops using PlanLens, and leaves everybody else's settings
 * as they are. Works everything out before anything is written. Returns the labels of what changed,
 * and of files with our hooks that nobody can read, which stay as they are.
 */
export function removeHookFiles(
  root: string,
  terminals: readonly TerminalName[],
  scope: HookScope,
): { removed: string[]; unreadable: string[] } {
  const changes: Array<Pick<HookFile, "label" | "path" | "content">> = [];
  const unreadable: string[] = [];
  for (const terminal of terminals) {
    const { projectFile, globalFile } = SETUPS[terminal];
    const file = scope === "global" ? globalFile() : path.join(root, ...projectFile.split("/"));
    const label = scope === "global" ? file : projectFile;
    let config: Record<string, unknown>;
    try {
      config = readJsonObject(file);
    } catch {
      if (/\shook\s+[a-z-]+\s+--target\s/.test(readFileSync(file, "utf8"))) unreadable.push(label);
      continue;
    }
    if (ownHookTails(terminal, config).size > 0) {
      changes.push({ label, path: file, content: withoutOurs(terminal, config) });
    }
  }
  const agentsPath = path.join(root, "AGENTS.md");
  if (scope === "project" && terminals.includes("codex") && existsSync(agentsPath)) {
    const content = withoutAgentsBlock(readFileSync(agentsPath, "utf8"));
    if (content !== null) changes.push({ label: "AGENTS.md", path: agentsPath, content });
  }
  for (const { path: file, content } of changes) putBack(file, content);
  const removed = changes.map(({ label }) => label);
  if (scope === "project") showToGit(root, removed, HIDDEN_HOOKS);
  return { removed, unreadable };
}

export interface HookInstallState {
  terminal: TerminalName;
  label: string;
  installed: HookScope | null;
  /** Written by an older version, so part of the memory does not reach the agent. */
  outdated: boolean;
}

/**
 * `event action flags` of each of our hooks, with how long the terminal waits for it. Leaves out the
 * program path, which may differ.
 */
function ownHookTails(
  terminal: TerminalName,
  config: Record<string, unknown>,
): Map<string, number> {
  const events = terminal === "antigravity" ? config.planlens : config.hooks;
  return new Map(
    Object.entries(isRecord(events) ? events : {}).flatMap(([event, entries]) =>
      hooksIn(entries).flatMap(({ command, timeout }): Array<[string, number]> => {
        const tail = readOwnHook(command);
        const limit = typeof timeout === "number" ? timeout : Number.POSITIVE_INFINITY;
        return tail ? [[`${event} ${tail}`, limit]] : [];
      }),
    ),
  );
}

function readInstall(
  terminal: TerminalName,
  file: string,
  scope: HookScope,
): { outdated: boolean } | null {
  let tails: Map<string, number>;
  try {
    tails = ownHookTails(terminal, readJsonObject(file));
  } catch {
    return null;
  }
  if (tails.size === 0) return null;
  const wanted = ownHookTails(
    terminal,
    mergeHooks(terminal, {}, generateHooks(terminal, { prefix: "planlens", scope })),
  );
  const isAsWanted = ([tail, limit]: [string, number]): boolean => {
    const own = tails.get(tail);
    // Somebody may have given it more time than that.
    return own !== undefined && (own >= limit || limit === Number.POSITIVE_INFINITY);
  };
  return { outdated: tails.size !== wanted.size || ![...wanted].every(isAsWanted) };
}

/** The same project in the main checkout, whose hooks Claude Code and Codex also run. */
function mainCheckoutFolder(root: string): string | null {
  const [common = "", prefix = ""] = (
    git(root, ["rev-parse", "--git-common-dir", "--show-prefix"]) ?? ""
  ).split("\n");
  const commonDir = path.resolve(root, common);
  return common && path.basename(commonDir) === ".git"
    ? path.join(path.dirname(commonDir), prefix)
    : null;
}

/** Terminals that are on this computer or have our hooks. */
export function listHookInstalls(root: string): HookInstallState[] {
  const main = mainCheckoutFolder(root);
  return TERMINALS.flatMap((terminal): HookInstallState[] => {
    const { label, projectFile, globalFile } = SETUPS[terminal];
    const folders =
      main && (terminal === "claude" || terminal === "codex") ? new Set([root, main]) : [root];
    const inProject = [...folders]
      .map((folder) => readInstall(terminal, path.join(folder, projectFile), "project"))
      .find((state) => state !== null);
    if (inProject) return [{ terminal, label, installed: "project", ...inProject }];
    const everywhere = readInstall(terminal, globalFile(), "global");
    if (everywhere) return [{ terminal, label, installed: "global", ...everywhere }];
    return isDetected(root, terminal)
      ? [{ terminal, label, installed: null, outdated: false }]
      : [];
  });
}
