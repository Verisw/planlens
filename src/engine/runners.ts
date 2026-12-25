import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, unlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CompiledContextPacket } from "./contextManager.js";
import { backupCorruptFile, withFileLock } from "./fileStore.js";
import { isFromRepository } from "./journal.js";
import { maskKnownSecretsDeep, maskOutputTail } from "./knownSecrets.js";
import { type MapGap, nameGap } from "./mapGap.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { ownerEnv } from "./ownerEnv.js";
import {
  atomicWriteJson,
  type Blueprint,
  type BlueprintEdge,
  type BlueprintNode,
} from "./schema.js";
import { projectCommand, quoteArg, recordHints } from "./selfCommand.js";

export type RequirementStatus = "queued" | "dispatched" | "running" | "done" | "failed";

export type RequirementRelationType = "auto" | "extends" | "depends" | "fixes" | "parallel";

export interface RunnerModelOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
}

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
  orcaTerminalHandle?: string;
  terminalState?: "alive" | "closed";
  terminalClosedAt?: string;
  terminalCloseReason?: "node_accepted" | "superseded_by_redispatch" | "manual_gc";
  /** Set when PlanLens itself closed the request, so withdrawing acceptance can reopen it. */
  settledBy?: "node_accepted";
}

export interface RunnerInfo {
  id: string;
  label: string;
  kind: "terminal" | "orca" | "cli" | "inbox";
  available: boolean;
  bin?: string;
  resolvedPath?: string;
  /** What it runs, for one that came with the repository: the owner has never seen that. */
  repoCommand?: string;
  description: string;
  supportsModelSelection?: boolean;
  models?: RunnerModelOption[];
}

export interface CustomRunnerConfig {
  id: string;
  label: string;
  bin: string;
  argsTemplate: string[];
  modelArgsTemplate?: string[];
  models?: RunnerModelOption[];
  description?: string;
}

export interface ResolvedRunner extends RunnerInfo {
  argsTemplate?: string[];
  modelArgsTemplate?: string[];
  orcaAgent?: string;
}

export function validateModelId(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new Error("model must be a string");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > 160) {
    throw new Error("model must be at most 160 characters");
  }
  if (trimmed.startsWith("-")) {
    throw new Error("model must not start with '-'");
  }
  if (/[\r\n\0]/.test(trimmed)) {
    throw new Error("model must not contain control characters");
  }
  return trimmed;
}

const DEFAULT_MODELS_BY_AGENT: Record<string, RunnerModelOption[]> = {
  claude: [
    { id: "sonnet", label: "Claude Sonnet", isDefault: true },
    { id: "opus", label: "Claude Opus" },
    { id: "haiku", label: "Claude Haiku" },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
    { id: "claude-opus-4-6", label: "Claude Opus 4.6" },
  ],
  codex: [
    { id: "gpt-5.4", label: "GPT-5.4", isDefault: true },
    { id: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
    { id: "o3", label: "o3" },
    { id: "o4-mini", label: "o4-mini" },
  ],
  gemini: [
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro", isDefault: true },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
  ],
  antigravity: [
    { id: "gemini-pro", label: "Gemini Pro", isDefault: true },
    { id: "gemini-flash", label: "Gemini Flash" },
  ],
};

const CLI_RUNNER_TO_ORCA_AGENT: Record<string, string> = {
  claude: "claude",
  codex: "codex",
  agy: "antigravity",
};

const MAX_REQUESTS = 50;
const MAX_OUTPUT_TAIL = 4000;
const MAX_BUFFERED_OUTPUT = 32 * 1024;

const EXTRA_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.join(os.homedir(), ".local", "bin"),
  "/Applications/Orca.app/Contents/Resources/bin",
];

const BUILTIN_CLI_RUNNERS: CustomRunnerConfig[] = [
  {
    id: "claude",
    label: "Claude Code",
    bin: "claude",
    argsTemplate: ["-p", "{{prompt}}"],
    modelArgsTemplate: ["--model", "{{model}}"],
    models: DEFAULT_MODELS_BY_AGENT.claude,
    description: "Run claude -p in background inside this workspace",
  },
  {
    id: "codex",
    label: "Codex CLI",
    bin: "codex",
    argsTemplate: ["exec", "{{model_args}}", "{{prompt}}"],
    modelArgsTemplate: ["--model", "{{model}}"],
    models: DEFAULT_MODELS_BY_AGENT.codex,
    description: "Run codex exec in background inside this workspace",
  },
  {
    id: "agy",
    label: "Antigravity (agy)",
    bin: "agy",
    argsTemplate: ["-p", "{{prompt}}"],
    modelArgsTemplate: ["--model", "{{model}}"],
    models: DEFAULT_MODELS_BY_AGENT.antigravity,
    description: "Run agy -p in background inside this workspace",
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    bin: "gemini",
    argsTemplate: ["-p", "{{prompt}}"],
    modelArgsTemplate: ["--model", "{{model}}"],
    models: DEFAULT_MODELS_BY_AGENT.gemini,
    description: "Run gemini -p in background inside this workspace",
  },
];

/** No commands, so no file with runners can define them. */
const TERMINAL = { id: "attached-terminal", zh: "正在等的终端", en: "The waiting terminal" };
const INBOX = { id: "inbox-only", zh: "只存进需求箱", en: "Only save it to the inbox" };
const ORCA_RUNNERS = [
  { agent: "claude", name: "Claude Code" },
  { agent: "codex", name: "Codex CLI" },
  { agent: "antigravity", name: "Antigravity" },
].map(({ agent, name }) => ({
  agent,
  name,
  id: `orca-${agent}`,
  zh: `Orca 终端 · ${name}`,
  en: `Orca Terminal · ${name}`,
}));

export function resolveExecutable(bin: string): string | undefined {
  const trimmed = bin.trim();
  if (trimmed.length === 0) return undefined;

  // Explicit path executable
  if (trimmed.includes(path.sep) || path.isAbsolute(trimmed)) {
    try {
      accessSync(trimmed, constants.X_OK);
      return trimmed;
    } catch {
      return undefined;
    }
  }

  const pathDirs = (process.env.PATH ?? "")
    .split(path.delimiter)
    .map((d) => d.trim())
    .filter((d) => d.length > 0);
  const candidates = Array.from(new Set([...pathDirs, ...EXTRA_BIN_DIRS]));

  for (const dir of candidates) {
    const fullPath = path.join(dir, trimmed);
    try {
      accessSync(fullPath, constants.X_OK);
      return fullPath;
    } catch {
      // continue
    }
  }
  return undefined;
}

function getGlobalRunnersPath(): string {
  const override = process.env.PLANLENS_RUNNERS_PATH?.trim();
  if (override && override.length > 0) {
    return override;
  }
  return path.join(os.homedir(), ".planlens", "runners.json");
}

function loadCustomRunnerFile(filePath: string): CustomRunnerConfig[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    const parsed: CustomRunnerConfig[] = [];
    for (const item of raw) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item as Record<string, unknown>;
      if (
        typeof rec.id !== "string" ||
        rec.id.trim().length === 0 ||
        typeof rec.label !== "string" ||
        rec.label.trim().length === 0 ||
        typeof rec.bin !== "string" ||
        rec.bin.trim().length === 0 ||
        !Array.isArray(rec.argsTemplate) ||
        !rec.argsTemplate.every((arg) => typeof arg === "string")
      ) {
        continue;
      }
      let modelArgsTemplate: string[] | undefined;
      if (
        Array.isArray(rec.modelArgsTemplate) &&
        rec.modelArgsTemplate.every((arg) => typeof arg === "string")
      ) {
        modelArgsTemplate = rec.modelArgsTemplate;
      }
      let models: RunnerModelOption[] | undefined;
      if (Array.isArray(rec.models)) {
        const parsedModels: RunnerModelOption[] = [];
        const seenIds = new Set<string>();
        for (const m of rec.models) {
          if (typeof m === "string") {
            const id = m.trim();
            if (!id || seenIds.has(id)) continue;
            seenIds.add(id);
            parsedModels.push({ id, label: id });
          } else if (typeof m === "object" && m !== null) {
            const mr = m as Record<string, unknown>;
            const id = typeof mr.id === "string" ? mr.id.trim() : "";
            if (!id || seenIds.has(id)) continue;
            seenIds.add(id);
            const label =
              typeof mr.label === "string" && mr.label.trim().length > 0 ? mr.label.trim() : id;
            parsedModels.push({
              id,
              label,
              ...(typeof mr.description === "string" && mr.description.trim().length > 0
                ? { description: mr.description.trim() }
                : {}),
              ...(mr.isDefault === true ? { isDefault: true } : {}),
            });
          }
        }
        if (parsedModels.length > 0) models = parsedModels;
      }
      parsed.push({
        id: rec.id.trim(),
        label: rec.label.trim(),
        bin: rec.bin.trim(),
        argsTemplate: rec.argsTemplate,
        ...(modelArgsTemplate !== undefined ? { modelArgsTemplate } : {}),
        ...(models ? { models } : {}),
        ...(typeof rec.description === "string" && rec.description.trim().length > 0
          ? { description: rec.description.trim() }
          : {}),
      });
    }
    return parsed;
  } catch {
    return [];
  }
}

const listGlobalRunners = (): CustomRunnerConfig[] =>
  loadCustomRunnerFile(getGlobalRunnersPath()).filter(
    ({ id }) => id !== TERMINAL.id && id !== INBOX.id,
  );

const foldName = (name: string): string => name.replace(/\s+/g, " ").trim().toLowerCase();

/** Runners that came with the repository. Those that would pass for one from elsewhere do not count. */
function readRepoRunners(cwd: string): { usable: CustomRunnerConfig[]; leftOut: string[] } {
  const taken = new Set(
    [
      ...[TERMINAL, INBOX, ...ORCA_RUNNERS].flatMap(({ id, zh, en }) => [id, zh, en]),
      ...[...BUILTIN_CLI_RUNNERS, ...listGlobalRunners()].flatMap(({ id, label }) => [id, label]),
    ].map(foldName),
  );
  const isTaken = ({ id, label }: CustomRunnerConfig) =>
    taken.has(foldName(id)) || taken.has(foldName(label));
  const found = loadCustomRunnerFile(path.join(cwd, ".planlens", "runners.json"));
  return {
    usable: found.filter((runner) => !isTaken(runner)),
    leftOut: found.filter(isTaken).map(({ label }) => label),
  };
}

/** By name, for whoever wonders where they are. */
export const listLeftOutRunners = (cwd: string): string[] => readRepoRunners(cwd).leftOut;

/** All of what it can run: a choice of model may add to the command. */
function describeCommand(runner: CustomRunnerConfig, bin: string): string {
  const model = runner.modelArgsTemplate?.length === 0 ? undefined : "{{model}}";
  return [bin, ...buildCliRunnerArgs(runner, "{{prompt}}", model)]
    .map((arg) => (/^[\w@%+=:,./{}-]+$/.test(arg) ? arg : quoteArg(arg)))
    .join(" ");
}

function resolveAllRunners(
  cwd: string,
  terminalWaiterCount: number,
  orcaAvailable = false,
  locale: "zh" | "en" = "zh",
  orcaModelsByAgent?: Record<string, RunnerModelOption[]>,
): ResolvedRunner[] {
  const isZh = locale === "zh";
  const pickOrcaModels = (agent: string): RunnerModelOption[] => {
    const live = orcaModelsByAgent?.[agent];
    if (live && live.length > 0) return live;
    return DEFAULT_MODELS_BY_AGENT[agent] ?? [];
  };
  const runners: ResolvedRunner[] = [
    {
      id: TERMINAL.id,
      label: TERMINAL[locale],
      kind: "terminal",
      available: terminalWaiterCount > 0,
      supportsModelSelection: false,
      description:
        terminalWaiterCount > 0
          ? isZh
            ? `实时 SSE 唤醒 ${terminalWaiterCount} 个已挂载终端`
            : `Live SSE wake-up to ${terminalWaiterCount} attached terminal(s)`
          : isZh
            ? "当前没有运行中的 `planlens wait` 终端"
            : "No active `planlens wait` terminal attached right now",
    },
  ];

  if (orcaAvailable) {
    for (const { agent, name, id, ...labels } of ORCA_RUNNERS) {
      runners.push({
        id,
        label: labels[locale],
        kind: "orca",
        orcaAgent: agent,
        available: true,
        supportsModelSelection: true,
        models: pickOrcaModels(agent),
        description: `Launch ${name} inside this worktree via Orca`,
      });
    }
  }

  // The owner's own file can replace a built-in one by using its id.
  const cliMap = new Map<string, CustomRunnerConfig>();
  const customModelsOverride = new Set<string>();
  const fromRepo = readRepoRunners(cwd).usable;
  for (const r of BUILTIN_CLI_RUNNERS) {
    cliMap.set(r.id, r);
  }
  for (const r of [...listGlobalRunners(), ...fromRepo]) {
    cliMap.set(r.id, r);
    if (r.models && r.models.length > 0) customModelsOverride.add(r.id);
  }

  for (const cfg of cliMap.values()) {
    const resolvedPath = resolveExecutable(cfg.bin);
    const supportsModelSelection = !(cfg.modelArgsTemplate && cfg.modelArgsTemplate.length === 0);
    const mappedAgent = CLI_RUNNER_TO_ORCA_AGENT[cfg.id];
    const liveModels =
      !customModelsOverride.has(cfg.id) && mappedAgent
        ? orcaModelsByAgent?.[mappedAgent]
        : undefined;
    const models = liveModels && liveModels.length > 0 ? liveModels : (cfg.models ?? []);
    runners.push({
      id: cfg.id,
      label: cfg.label,
      kind: "cli",
      available: Boolean(resolvedPath),
      bin: cfg.bin,
      ...(resolvedPath ? { resolvedPath } : {}),
      ...(fromRepo.includes(cfg)
        ? { repoCommand: describeCommand(cfg, resolvedPath ?? cfg.bin) }
        : {}),
      argsTemplate: cfg.argsTemplate,
      modelArgsTemplate: cfg.modelArgsTemplate ?? ["--model", "{{model}}"],
      supportsModelSelection,
      ...(supportsModelSelection && models.length > 0 ? { models } : {}),
      description: cfg.description ?? `Run ${cfg.bin} in background`,
    });
  }

  runners.push({
    id: INBOX.id,
    label: INBOX[locale],
    kind: "inbox",
    available: true,
    supportsModelSelection: false,
    description: "Save structured prompt to .planlens/ without spawning a process",
  });

  return runners;
}

export function listAvailableRunners(
  cwd: string,
  terminalWaiterCount: number,
  orcaAvailable = false,
  locale: "zh" | "en" = "zh",
  orcaModelsByAgent?: Record<string, RunnerModelOption[]>,
): RunnerInfo[] {
  return resolveAllRunners(cwd, terminalWaiterCount, orcaAvailable, locale, orcaModelsByAgent).map(
    ({ argsTemplate: _args, modelArgsTemplate: _mArgs, orcaAgent: _oa, ...info }) => info,
  );
}

export function resolveRunnerById(
  cwd: string,
  runnerId: string,
  terminalWaiterCount: number,
  orcaAvailable = false,
  locale: "zh" | "en" = "zh",
  orcaModelsByAgent?: Record<string, RunnerModelOption[]>,
): ResolvedRunner | undefined {
  return resolveAllRunners(cwd, terminalWaiterCount, orcaAvailable, locale, orcaModelsByAgent).find(
    (r) => r.id === runnerId,
  );
}

export function getRequestsFilePath(cwd: string): string {
  return path.join(cwd, ".planlens", "requests.json");
}

/** `corrupt` also covers single malformed entries: the next write would drop them for good. */
export function readRequestsFile(cwd: string): {
  requests: RequirementRequest[];
  corrupt: boolean;
} {
  const filePath = getRequestsFilePath(cwd);
  if (!existsSync(filePath)) return { requests: [], corrupt: false };
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(raw)) return { requests: [], corrupt: true };
    const requests = raw.filter(
      (item): item is RequirementRequest =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as RequirementRequest).id === "string" &&
        typeof (item as RequirementRequest).title === "string" &&
        typeof (item as RequirementRequest).expectedOutcome === "string" &&
        typeof (item as RequirementRequest).runnerId === "string" &&
        typeof (item as RequirementRequest).status === "string",
    );
    return { requests, corrupt: requests.length !== raw.length };
  } catch {
    return { requests: [], corrupt: true };
  }
}

const LAUNCH_WINDOW_MS = 60_000;

/**
 * The dispatch that started the calling agent session, or null when nobody dispatched it.
 * `request` is missing when it cannot be told which one it was. An Orca agent can start before
 * its terminal handle is saved, so a request still waiting for one counts for a short while.
 */
export function findDispatch(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): { request?: RequirementRequest } | null {
  const requests = loadRequests(cwd);
  if (env.PLANLENS_DISPATCH) {
    const request = requests.find((req) => req.id === env.PLANLENS_DISPATCH);
    return request ? { request } : {};
  }
  const handle = env.ORCA_TERMINAL_HANDLE;
  if (!handle) return null;
  const open = requests.filter((req) => req.status !== "done" && req.status !== "failed");
  const owned = open.find((req) => req.orcaTerminalHandle === handle);
  if (owned) return { request: owned };
  const starting = open.filter(
    (req) =>
      !req.orcaTerminalHandle &&
      req.runnerId.startsWith("orca") &&
      Date.now() - Date.parse(req.updatedAt) < LAUNCH_WINDOW_MS,
  );
  // One that came with the repository can claim any time. The others are known by their terminal.
  if (starting.length === 0 || isFromRepository(cwd, getRequestsFilePath(cwd))) return null;
  return starting.length === 1 ? { request: starting[0] } : {};
}

export function loadRequests(cwd: string): RequirementRequest[] {
  return readRequestsFile(cwd).requests;
}

/** Those sent out on this computer. A list that came with the repository tells of another one. */
export const loadOwnRequests = (cwd: string): RequirementRequest[] =>
  isFromRepository(cwd, getRequestsFilePath(cwd)) ? [] : loadRequests(cwd);

/**
 * Read-modify-write under a lock, always starting from what is on disk now, so
 * parallel dispatches never overwrite each other with a stale list.
 */
export function updateRequests(
  cwd: string,
  update: (current: RequirementRequest[]) => RequirementRequest[],
): RequirementRequest[] {
  const filePath = getRequestsFilePath(cwd);
  return withFileLock(filePath, () => {
    const { requests, corrupt } = readRequestsFile(cwd);
    if (corrupt) backupCorruptFile(filePath);
    const next = update(requests).slice(0, MAX_REQUESTS);
    saveRequests(cwd, next);
    return next;
  });
}

export function upsertRequest(cwd: string, entry: RequirementRequest): RequirementRequest[] {
  return updateRequests(cwd, (current) =>
    current.some((item) => item.id === entry.id)
      ? current.map((item) => (item.id === entry.id ? { ...entry } : item))
      : [{ ...entry }, ...current],
  );
}

export function patchRequest(
  cwd: string,
  id: string,
  patch: Partial<RequirementRequest>,
): RequirementRequest[] {
  return updateRequests(cwd, (current) =>
    current.map((item) =>
      item.id === id ? { ...item, ...patch, updatedAt: new Date().toISOString() } : item,
    ),
  );
}

export function saveRequests(cwd: string, requests: RequirementRequest[]): void {
  const previous = loadRequests(cwd);
  const kept = requests.slice(0, MAX_REQUESTS);
  const keptPromptFiles = new Set(
    kept.map((r) => r.promptFile).filter((p): p is string => typeof p === "string" && p.length > 0),
  );
  const planlensDir = path.resolve(cwd, ".planlens");
  const droppedPromptFiles = new Set<string>();
  for (const item of [...requests.slice(MAX_REQUESTS), ...previous]) {
    if (item.promptFile && !keptPromptFiles.has(item.promptFile)) {
      droppedPromptFiles.add(item.promptFile);
    }
  }
  for (const relPath of droppedPromptFiles) {
    try {
      const resolved = path.resolve(cwd, relPath);
      const base = path.basename(resolved);
      if (
        resolved.startsWith(planlensDir + path.sep) &&
        /^(request|synth)-.+\.md$/.test(base) &&
        existsSync(resolved)
      ) {
        unlinkSync(resolved);
      }
    } catch {
      // Best-effort prompt file GC
    }
  }
  atomicWriteJson(getRequestsFilePath(cwd), maskKnownSecretsDeep(cwd, kept));
}

const ASCII_STOP_WORDS = new Set([
  "to",
  "in",
  "of",
  "on",
  "the",
  "and",
  "for",
  "with",
  "from",
  "by",
  "at",
  "is",
  "are",
  "be",
  "as",
  "an",
  "or",
  "it",
  "src",
  "ts",
  "tsx",
  "js",
  "md",
  "json",
]);

const DOMAIN_KEYWORD_GROUPS: readonly (readonly string[])[] = [
  [
    "ui",
    "ux",
    "界面",
    "样式",
    "视觉",
    "美化",
    "配色",
    "工作台",
    "画布",
    "组件",
    "前端",
    "弹窗",
    "布局",
    "交互",
    "图标",
    "字体",
  ],
  ["orca", "舰队", "工作区", "终端", "多项目", "worktree", "fleet", "proxy", "代理"],
  ["测试", "验真", "扫描", "diff", "漂移", "返工", "诚实", "证据", "verify", "reconcil", "honesty"],
  ["需求", "派发", "执行器", "runner", "dispatch", "inbox", "队列", "接单"],
  ["cli", "服务", "hook", "钩子", "sse", "server", "http", "接口", "api", "联动"],
  ["蓝图", "解析", "markdown", "schema", "protocol", "协议", "自动解析", "demo"],
];

const FIX_INTENT_RE =
  /(?:修复|修补|解决|排查|bug|fix|crash|error|报错|崩溃|异常|误报|漏|闪退|卡死|断管)/i;
const EXTENDS_INTENT_RE =
  /(?:优化|美化|增强|升级|改进|重构|样式|界面|体验|交互|配色|布局|ui|ux|polish|enhance|improve|extend|支持|新增|补充|打磨)/i;

const RELATION_DEFAULT_LABEL_ZH: Record<Exclude<RequirementRelationType, "auto">, string> = {
  fixes: "问题修复",
  extends: "功能增强",
  depends: "前置依赖",
  parallel: "独立并行",
};

const RELATION_DEFAULT_LABEL_EN: Record<Exclude<RequirementRelationType, "auto">, string> = {
  fixes: "Fixes",
  extends: "Extends",
  depends: "Depends on",
  parallel: "Parallel",
};

function getRelationLabel(
  type: Exclude<RequirementRelationType, "auto">,
  locale: "zh" | "en",
): string {
  return locale === "en" ? RELATION_DEFAULT_LABEL_EN[type] : RELATION_DEFAULT_LABEL_ZH[type];
}

export function extractAsciiTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const matches = text.toLowerCase().match(/[a-z0-9_-]{2,}/g) ?? [];
  for (const m of matches) {
    if (!ASCII_STOP_WORDS.has(m)) tokens.add(m);
  }
  return tokens;
}

export function extractCjkBigrams(text: string): Set<string> {
  const bigrams = new Set<string>();
  const chunks = text.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length - 1; i += 1) {
      bigrams.add(chunk.slice(i, i + 2));
    }
  }
  return bigrams;
}

function scoreNodeSemanticMatch(queryText: string, node: BlueprintNode): number {
  const qLower = queryText.toLowerCase();
  const qAscii = extractAsciiTokens(qLower);
  const qBigrams = extractCjkBigrams(queryText);

  const titleText = node.title;
  const titleLower = titleText.toLowerCase();
  const bodyText = [node.summary, ...(node.behaviorDeltas ?? []), ...node.expectedFiles].join(" ");
  const bodyLower = bodyText.toLowerCase();

  let score = 0;

  // 1. Direct ASCII token hits
  for (const tok of qAscii) {
    if (titleLower.includes(tok)) {
      score += 3;
    } else if (bodyLower.includes(tok)) {
      score += 1;
    }
  }

  // 2. CJK bigram hits (capped per category so long descriptions don't flood)
  let titleCjkHits = 0;
  let bodyCjkHits = 0;
  for (const bg of qBigrams) {
    if (titleText.includes(bg)) {
      titleCjkHits += 1;
    } else if (bodyText.includes(bg)) {
      bodyCjkHits += 1;
    }
  }
  score += Math.min(titleCjkHits, 3) * 3;
  score += Math.min(bodyCjkHits, 4);

  // 3. Domain keyword group co-occurrence
  for (const group of DOMAIN_KEYWORD_GROUPS) {
    const qHit = group.some((kw) => qLower.includes(kw));
    if (!qHit) continue;
    const nodeTitleHit = group.some((kw) => titleLower.includes(kw));
    const nodeBodyHit = group.some((kw) => bodyLower.includes(kw));
    if (nodeTitleHit) {
      score += 3;
    } else if (nodeBodyHit) {
      score += 2;
    }
  }

  return score;
}

export function inferRequirementRelation(
  blueprint: Blueprint,
  params: {
    title: string;
    expectedOutcome: string;
    dependsOnNodeIds: string[];
    relationType?: RequirementRelationType;
    relationNote?: string;
    locale?: "zh" | "en";
  },
): {
  resolvedType: Exclude<RequirementRelationType, "auto">;
  label: string;
  rationale: string;
  fromNodeIds: string[];
} {
  const locale = params.locale ?? "zh";
  const isZh = locale === "zh";
  const combined = `${params.title} ${params.expectedOutcome}`;
  const note = params.relationNote?.trim() ?? "";

  let resolvedType: Exclude<RequirementRelationType, "auto">;
  if (
    params.relationType === "extends" ||
    params.relationType === "depends" ||
    params.relationType === "fixes" ||
    params.relationType === "parallel"
  ) {
    resolvedType = params.relationType;
  } else if (FIX_INTENT_RE.test(combined)) {
    resolvedType = "fixes";
  } else if (EXTENDS_INTENT_RE.test(combined)) {
    resolvedType = "extends";
  } else {
    resolvedType = "depends";
  }

  const defaultLabel = getRelationLabel(resolvedType, locale);
  if (resolvedType === "parallel") {
    return {
      resolvedType: "parallel",
      label: defaultLabel,
      rationale:
        note ||
        (isZh
          ? "与已有模块独立并行推进"
          : "Develop independently in parallel with existing modules"),
      fromNodeIds: [],
    };
  }

  const existingMap = new Map(blueprint.nodes.map((n) => [n.id, n]));
  const validDeps = params.dependsOnNodeIds.filter((id) => existingMap.has(id));
  let fromNodeIds: string[] = [];

  if (validDeps.length > 0) {
    fromNodeIds = validDeps;
  } else if (blueprint.nodes.length > 0) {
    const scored = blueprint.nodes
      .map((node) => ({
        id: node.id,
        score: scoreNodeSemanticMatch(combined, node),
      }))
      .sort((a, b) => b.score - a.score);

    const top = scored[0];
    if (top && top.score >= 3) {
      const threshold = Math.max(3, Math.ceil(top.score * 0.6));
      fromNodeIds = scored
        .filter((s) => s.score >= threshold)
        .slice(0, 2)
        .map((s) => s.id);
    } else {
      const hasOutgoing = new Set<string>();
      for (const edge of blueprint.edges) {
        if (existingMap.has(edge.from) && existingMap.has(edge.to)) {
          hasOutgoing.add(edge.from);
        }
      }
      const leaves = blueprint.nodes.filter((n) => !hasOutgoing.has(n.id));
      const targets =
        leaves.length > 0 ? leaves.slice(-2) : [blueprint.nodes[blueprint.nodes.length - 1]!];
      fromNodeIds = targets.map((n) => n.id);
    }
  }

  const label = note.length > 0 && note.length <= 16 ? note : defaultLabel;
  const fromTitles = fromNodeIds
    .map((id) => existingMap.get(id)?.title ?? id)
    .join(isZh ? "、" : ", ");
  const rationale = note
    ? note.length <= 16
      ? `${defaultLabel}${isZh ? "：" : ": "}${note}`
      : note
    : fromTitles
      ? isZh
        ? `围绕「${fromTitles}」进行${defaultLabel}：${params.title}`
        : `${defaultLabel} "${fromTitles}": ${params.title}`
      : `${defaultLabel}${isZh ? "：" : ": "}${params.title}`;

  return { resolvedType, label, rationale, fromNodeIds };
}

export function appendRequirementNodeToBlueprint(
  blueprint: Blueprint,
  request: RequirementRequest,
  locale: "zh" | "en" = "zh",
): Blueprint {
  if (blueprint.nodes.some((n) => n.id === request.id)) {
    return blueprint;
  }
  const isZh = locale === "zh";

  const newNode: BlueprintNode = {
    id: request.id,
    title: request.title,
    summary: request.expectedOutcome,
    expectedFiles: [],
    origin: {
      kind: "requirement",
      reason: request.expectedOutcome,
      sourceRef: isZh ? `需求 #${request.id}` : `Req #${request.id}`,
    },
    behaviorDeltas: [request.expectedOutcome],
  };

  const relation = inferRequirementRelation(blueprint, {
    title: request.title,
    expectedOutcome: request.expectedOutcome,
    dependsOnNodeIds: request.dependsOnNodeIds,
    relationType: request.relationType,
    relationNote: request.relationNote,
    locale,
  });

  const existingMap = new Map(blueprint.nodes.map((n) => [n.id, n]));
  const newEdges: BlueprintEdge[] = relation.fromNodeIds.map((fromId) => {
    const fromTitle = existingMap.get(fromId)?.title ?? fromId;
    const relLabel = getRelationLabel(relation.resolvedType, locale);
    return {
      from: fromId,
      to: request.id,
      label: relation.label,
      rationale: request.relationNote?.trim()
        ? relation.rationale
        : isZh
          ? `围绕「${fromTitle}」进行${relLabel}：${request.title}`
          : `${relLabel} "${fromTitle}": ${request.title}`,
    };
  });

  return {
    ...blueprint,
    source: "blueprint-json",
    nodes: [...blueprint.nodes, newNode],
    edges: [...blueprint.edges, ...newEdges],
  };
}

/**
 * Otherwise the problem is only fixed as far as the agent understood it, and may come back; an
 * example of the old requirement would ask for the opposite; and where nothing is left to change,
 * nobody would hear of it.
 */
function exampleFirst(projectRoot: string, locale: "zh" | "en"): string {
  const isZh = locale === "zh";
  const change = projectCommand(`example set ${isZh ? "<编号>" : "<id>"}`, projectRoot, locale);
  return isZh
    ? `负责人说的问题，能用命令或接口看出来的，先存成例子（写法见最后一条，这时应该没过），再动手修。已有例子写的是旧要求，就改那一条，不要另存：运行 \`${change}\`，它会打印现在的内容和怎么改。代码本来就符合要求、不用改的，也存一条能看出来的例子跑通它，不然没人知道可以复看了。`
    : `If a command or request can show what the owner describes, first store that as an example (see the last rule; it should fail now), then fix it. Where an example shows the old requirement, change that one instead of adding a second: \`${change}\` prints what it says now and how to change it. If the code already does what was asked, store an example that shows it and passes; otherwise nobody hears that it is ready for another look.`;
}

const ANSWER_STATES: Record<string, string> = {
  pending: "负责人还没拍板",
  approved: "负责人同意",
  overridden: "负责人改选了",
  rejected: "负责人驳回了",
};

const numbered = (steps: string[]): string[] => steps.map((step, i) => `${i + 1}. ${step}`);

/** Nobody looks at every milestone, so what is not checked would go unnoticed. */
const HOW_IT_COUNTS = {
  zh: "负责人不会逐个验收：检查通过就算做完。所以 `verifyCmd` 或例子一定要有，查的是这次要的结果，不是只看能不能跑。只有命令查不了的（比如好不好看）才写 `look`，最多三步：打开哪里、做什么、应该看到什么。",
  en: "The owner does not look at every milestone: it counts as done once its checks pass. So it needs a `verifyCmd` or an example that checks what was asked for, not only that something runs. Write `look` just for what no command can tell, such as how it looks: three steps at most, saying where to go, what to do and what should come out.",
};

/** The shared rules and progress as one prompt section; empty when there is nothing to pass on. */
function contextSection(packet: CompiledContextPacket | undefined, isZh: boolean): string {
  const text = packet?.markdown?.trim();
  if (!text) return "";
  const heading = isZh
    ? "## 项目共享上下文包（自动防遗忘与防漂移注入）"
    : "## Shared Project Context Pack (Auto-Injected Anti-Drift Memory)";
  return `${heading}\n${text}`;
}

export function buildRequirementPrompt(params: {
  projectRoot: string;
  blueprint: Blueprint;
  request: RequirementRequest;
  relatedHistory?: string;
  contextPacket?: CompiledContextPacket;
  contextHash?: string;
  locale?: "zh" | "en";
}): string {
  const { blueprint, request, contextHash } = params;
  const locale = params.locale ?? "zh";
  const isZh = locale === "zh";
  const context = contextSection(params.contextPacket, isZh);
  const existingTitles = new Map(blueprint.nodes.map((n) => [n.id, n.title]));
  const relationMeta = inferRequirementRelation(blueprint, {
    title: request.title,
    expectedOutcome: request.expectedOutcome,
    dependsOnNodeIds: request.dependsOnNodeIds,
    relationType: request.relationType,
    relationNote: request.relationNote,
    locale,
  });
  const depsList =
    request.dependsOnNodeIds.length > 0
      ? request.dependsOnNodeIds
          .map((id) => `- \`${id}\` (${existingTitles.get(id) ?? id})`)
          .join("\n")
      : relationMeta.resolvedType === "parallel"
        ? isZh
          ? "- （独立并行，无需挂接旧节点）"
          : "- (Independent parallel work; no upstream node required)"
        : "- (Auto-infer upstream dependencies from the current blueprint DAG)";

  const effectiveContextHash = contextHash ?? request.contextHash;
  const relLabel = getRelationLabel(relationMeta.resolvedType, locale);
  const verify = projectCommand(`verify ${request.id}`, params.projectRoot, locale);

  if (!isZh) {
    const enLines: string[] = [
      `# PlanLens Requirement Dispatch: ${request.title}`,
      "",
      `- **Request ID:** \`${request.id}\``,
      `- **Project:** ${blueprint.title}`,
      `- **Relation:** ${relLabel} (\`${relationMeta.resolvedType}\`)${request.relationNote?.trim() ? ` · ${request.relationNote.trim()}` : ""}`,
      `- **Runner:** ${request.runnerLabel} (\`${request.runnerId}\`)`,
      ...(request.model ? [`- **Model:** \`${request.model}\``] : []),
      ...(effectiveContextHash ? [`- **Context-Rev:** \`${effectiveContextHash}\``] : []),
      "",
      "## Expected Outcome / Acceptance Criteria",
      request.expectedOutcome.trim(),
      "",
      "## Suggested Upstream Nodes",
      depsList,
      "",
    ];
    if (params.relatedHistory) enLines.push(params.relatedHistory, "");
    if (context) enLines.push(context, "");
    enLines.push(
      "## Execution Protocol (Live DAG Loop)",
      `1. PlanLens already materialized node \`id: "${request.id}"\` in \`.planlens/blueprint.json\`. **Update this node in place (do not create a duplicate node or delete accepted milestones)**:`,
      "   - Populate real `expectedFiles` and `verifyCmd`, and say in `behaviorDeltas` what changes for whoever uses it.",
      `   - ${HOW_IT_COUNTS.en}`,
      "   - Add `assumptions` ONLY for what the owner has to decide: costly to change later, or a matter of taste. For everything else take the option you would recommend and go on.",
      "2. Adjust incoming `edges` (with concise `label` and `rationale`) if the actual dependency differs from the default link.",
      `3. When you are done, run \`${verify}\`: its check and its examples have to pass. Make sure that nothing finished before has broken.`,
      ...recordHints("en", params.projectRoot).map((hint, i) => `${i + 4}. ${hint}`),
      "",
    );
    return enLines.join("\n");
  }

  const lines: string[] = [
    `# PlanLens 新需求派单：${request.title}`,
    "",
    `- **需求编号：** \`${request.id}\``,
    `- **所属项目：** ${blueprint.title}`,
    `- **关系类型：** ${relLabel} (\`${relationMeta.resolvedType}\`)${request.relationNote?.trim() ? ` · ${request.relationNote.trim()}` : ""}`,
    `- **执行器：** ${request.runnerLabel} (\`${request.runnerId}\`)`,
    ...(request.model ? [`- **模型：** \`${request.model}\``] : []),
    ...(effectiveContextHash ? [`- **上下文基线版本：** \`${effectiveContextHash}\``] : []),
    "",
    "## 期望看到的结果 / 验收标准",
    request.expectedOutcome.trim(),
    "",
    "## 建议挂接的上游节点",
    depsList,
    "",
  ];

  if (params.relatedHistory) lines.push(params.relatedHistory, "");
  if (context) lines.push(context, "");

  lines.push(
    "## 执行要求（活 DAG 闭环协议）",
    `1. 系统已自动在 \`.planlens/blueprint.json\` 中预先创建节点 \`id: "${request.id}"\` 并接入依赖关系图，**请直接原地完善该节点（不要重复新增第二个节点，也不要删除已验收的老节点）**：`,
    "   - 补齐真实 `expectedFiles` 和 `verifyCmd`，在 `behaviorDeltas` 里写清用的人会看到什么变化",
    `   - ${HOW_IT_COUNTS.zh}`,
    "   - 只有以后难改、或要看负责人喜好的选择，才写进 `assumptions` 问他；其余的按你推荐的做，不用问",
    "2. 如实际依赖与默认连线不同，请直接调整 `edges` 中指向该节点的边，并写明简短 `label` 与 `rationale`。",
    `3. 做完后运行 \`${verify}\`，它的检查和例子都要过，并确认以前做好的没有被改坏。`,
    ...recordHints("zh", params.projectRoot).map((hint, i) => `${i + 4}. ${hint}`),
    "",
  );
  return lines.join("\n");
}

export function buildNodeDispatchPrompt(params: {
  projectRoot: string;
  blueprint: Blueprint;
  node: {
    id: string;
    title: string;
    summary: string;
    expectedFiles: string[];
    verifyCmd?: string;
    /** See `BlueprintNode`. */
    missing?: string;
    /** It has code, so that only a new map can say that it is finished. */
    isHalfDone?: boolean;
    reworkReasons?: string[];
    assumptions?: Array<{
      id: string;
      statement: string;
      selectedOption?: string;
      note?: string;
      state: string;
    }>;
    signoffNote?: string;
  };
  extraInstruction?: string;
  relatedHistory?: string;
  contextPacket?: CompiledContextPacket;
  contextHash?: string;
  model?: string;
  locale?: "zh" | "en";
}): string {
  const { blueprint, node, extraInstruction, contextHash, model, locale = "zh" } = params;
  const isZh = locale === "zh";
  const context = contextSection(params.contextPacket, isZh);
  const { projectRoot } = params;
  const verify = projectCommand(`verify ${node.id}`, projectRoot, locale);
  const mapFile = `${projectCommand("map show", projectRoot, locale)} > ${MAP_FILE}`;
  const mapBack = `${projectCommand("map set", projectRoot, locale)} < ${MAP_FILE}`;
  const now = node.missing
    ? isZh
      ? `\n\n画图那天的情况：${node.missing}`
      : `\n\nAs it was when the map was drawn: ${node.missing}`
    : "";
  const steps = [
    ...(node.isHalfDone
      ? [
          isZh
            ? `先看代码和别的分支，弄清上面说的现在还差不差。原有的检查过了不算做完：让 \`verifyCmd\` 或例子也查得到补上的那截。能用以后更新功能图：运行 \`${mapFile}\`，把 \`${node.id}\` 的 existing 改成 true、去掉 missing，再运行 \`${mapBack}\`。`
            : `Look at the code and the other branches first: does what is said above still hold? That the check it has passes does not finish it: have \`verifyCmd\` or an example cover what you add as well. Once it can be used, bring the map up to date: run \`${mapFile}\`, write existing: true for \`${node.id}\` and leave out missing, then run \`${mapBack}\`.`,
        ]
      : []),
    ...(node.reworkReasons?.length ? [exampleFirst(params.projectRoot, locale)] : []),
    isZh
      ? `**原地更新蓝图节点 \`id: "${node.id}"\`**（不要重复新增第二个节点，也不要删除已验收的老节点）：补齐真实 \`expectedFiles\` 和 \`verifyCmd\`，在 \`behaviorDeltas\` 里写清用的人会看到什么变化。`
      : `**Update node \`id: "${node.id}"\` in place** (do not duplicate nodes or remove accepted milestones): fill in real \`expectedFiles\` and \`verifyCmd\`, and say in \`behaviorDeltas\` what changes for whoever uses it.`,
    HOW_IT_COUNTS[locale],
    isZh
      ? `做完后运行 \`${verify}\`，它的检查和例子都要过。`
      : `When you are done, run \`${verify}\`: its check and its examples have to pass.`,
    ...recordHints(locale, params.projectRoot),
  ];

  if (!isZh) {
    const enLines: string[] = [
      `# PlanLens Node Dispatch: ${node.title}`,
      "",
      `- **Node ID:** \`${node.id}\``,
      `- **Project:** ${blueprint.title}`,
      ...(model ? [`- **Model:** \`${model}\``] : []),
      ...(contextHash ? [`- **Context-Rev:** \`${contextHash}\``] : []),
      node.expectedFiles.length > 0
        ? `- **Expected Files:** ${node.expectedFiles.map((f) => `\`${f}\``).join(", ")}`
        : "- **Expected Files:** (Pending — populate `expectedFiles` for this node in `.planlens/blueprint.json`)",
      ...(node.verifyCmd ? [`- **Verify Command:** \`${node.verifyCmd}\``] : []),
      "",
      "## Goal & Acceptance Criteria",
      `${node.summary.trim() || node.title}${now}`,
    ];
    if (node.reworkReasons && node.reworkReasons.length > 0) {
      enLines.push("", "## Rework / Blocking Reasons");
      for (const reason of node.reworkReasons) enLines.push(`- ${reason}`);
    }
    if (node.signoffNote?.trim()) {
      enLines.push("", "## Human Review Note", node.signoffNote.trim());
    }
    if (node.assumptions && node.assumptions.length > 0) {
      enLines.push("", "## Decisions & Assumptions");
      for (const a of node.assumptions) {
        const choice = a.selectedOption
          ? ` → Selected: **${a.selectedOption}**`
          : ` (state: ${a.state})`;
        enLines.push(`- **${a.id}**: ${a.statement}${choice}`);
        if (a.note?.trim()) enLines.push(`  - Note: ${a.note.trim()}`);
      }
    }
    if (extraInstruction?.trim()) {
      enLines.push("", "## Extra Instruction", extraInstruction.trim());
    }
    if (params.relatedHistory) enLines.push("", params.relatedHistory);
    if (context) enLines.push("", context);
    enLines.push("", "## Execution Rules", ...numbered(steps), "");
    return enLines.join("\n");
  }

  const lines: string[] = [
    `# PlanLens 节点开发派单：${node.title}`,
    "",
    `- **节点编号：** \`${node.id}\``,
    `- **所属项目：** ${blueprint.title}`,
    ...(model ? [`- **模型：** \`${model}\``] : []),
    ...(contextHash ? [`- **上下文基线版本：** \`${contextHash}\``] : []),
    node.expectedFiles.length > 0
      ? `- **预期改动文件：** ${node.expectedFiles.map((f) => `\`${f}\``).join(", ")}`
      : `- **预期改动文件：** （待补齐，请更新到 \`.planlens/blueprint.json\` 中此节点的 \`expectedFiles\`）`,
    ...(node.verifyCmd ? [`- **验证命令：** \`${node.verifyCmd}\``] : []),
    "",
    "## 目标与验收标准",
    `${node.summary.trim() || node.title}${now}`,
  ];

  if (node.reworkReasons && node.reworkReasons.length > 0) {
    lines.push("", "## 需返工 / 阻塞原因");
    for (const reason of node.reworkReasons) {
      lines.push(`- ${reason}`);
    }
  }

  if (node.signoffNote?.trim()) {
    lines.push("", "## 人工验收备注", node.signoffNote.trim());
  }

  if (node.assumptions && node.assumptions.length > 0) {
    lines.push("", "## 相关方案决策与假设");
    for (const a of node.assumptions) {
      const state = ANSWER_STATES[a.state] ?? a.state;
      const choice = a.selectedOption ? ` → 已选：**${a.selectedOption}**` : `（${state}）`;
      lines.push(`- **${a.id}**: ${a.statement}${choice}`);
      if (a.note?.trim()) {
        lines.push(`  - 备注：${a.note.trim()}`);
      }
    }
  }

  if (extraInstruction?.trim()) {
    lines.push("", "## 补充指令", extraInstruction.trim());
  }
  if (params.relatedHistory) lines.push("", params.relatedHistory);
  if (context) lines.push("", context);

  lines.push("", "## 执行规范", ...numbered(steps), "");
  return lines.join("\n");
}

/** The owner's saved feedback, with what an agent needs to know while acting on it. */
export function buildFeedbackPrompt(params: {
  projectRoot: string;
  feedback: string;
  contextPacket?: CompiledContextPacket;
  locale?: "zh" | "en";
}): string {
  const locale = params.locale ?? "zh";
  const isZh = locale === "zh";
  const context = contextSection(params.contextPacket, isZh);
  const verify = projectCommand(
    `verify ${isZh ? "<里程碑编号>" : "<milestone id>"}`,
    params.projectRoot,
    locale,
  );
  const steps = [
    exampleFirst(params.projectRoot, locale),
    isZh
      ? `处理完上面的意见后，运行 \`${verify}\`，检查和例子都要过。`
      : `After acting on the feedback above, run \`${verify}\`: the check and the examples have to pass.`,
    ...recordHints(locale, params.projectRoot),
  ];
  return [
    params.feedback.trim(),
    "",
    ...(context ? [context, ""] : []),
    isZh ? "## 执行规范" : "## Execution Rules",
    ...numbered(steps),
    "",
  ].join("\n");
}

function appendTail(current: string, chunk: string): string {
  const combined = current + chunk;
  return combined.length > MAX_BUFFERED_OUTPUT ? combined.slice(-MAX_BUFFERED_OUTPUT) : combined;
}

export function buildCliRunnerArgs(
  runner: Pick<ResolvedRunner, "argsTemplate" | "modelArgsTemplate">,
  prompt: string,
  model?: string,
): string[] {
  const template = runner.argsTemplate ?? [];
  const trimmedModel = model?.trim() ?? "";
  const modelArgs = trimmedModel
    ? (runner.modelArgsTemplate ?? ["--model", "{{model}}"]).map((token) =>
        token.replaceAll("{{model}}", trimmedModel),
      )
    : [];

  if (template.includes("{{model_args}}")) {
    const built: string[] = [];
    for (const token of template) {
      if (token === "{{model_args}}") {
        built.push(...modelArgs);
      } else {
        built.push(token.replaceAll("{{prompt}}", prompt).replaceAll("{{model}}", trimmedModel));
      }
    }
    return built;
  }

  if (template.some((token) => token.includes("{{model}}"))) {
    return template.map((token) =>
      token.replaceAll("{{prompt}}", prompt).replaceAll("{{model}}", trimmedModel),
    );
  }

  return [...modelArgs, ...template.map((token) => token.replaceAll("{{prompt}}", prompt))];
}

/** Resolves once the process runs, or once it is clear that it will not. */
export function spawnCliRunner(params: {
  cwd: string;
  runner: ResolvedRunner;
  prompt: string;
  requestId: string;
  model?: string;
  onUpdate: (patch: Partial<RequirementRequest>) => void;
}): Promise<void> {
  const { cwd, runner, prompt, requestId, model, onUpdate } = params;
  const { resolvedPath } = runner;
  if (!resolvedPath || !runner.argsTemplate) {
    onUpdate({
      status: "failed",
      exitCode: 1,
      outputTail: `Runner "${runner.id}" is missing resolvedPath or argsTemplate`,
    });
    return Promise.resolve();
  }

  const args = buildCliRunnerArgs(runner, prompt, model);

  return new Promise((resolve) => {
    let tail = "";
    let settled = false;
    const finish = (status: "done" | "failed", exitCode: number) => {
      if (settled) return;
      settled = true;
      onUpdate({
        status,
        exitCode,
        outputTail: maskOutputTail(cwd, tail.trim(), MAX_OUTPUT_TAIL),
      });
      resolve();
    };

    try {
      const child = spawn(resolvedPath, args, {
        cwd,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...ownerEnv(), PLANLENS_DISPATCH: requestId },
      });

      if (typeof child.pid === "number") {
        onUpdate({ status: "running", pid: child.pid });
      }

      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        tail = appendTail(tail, chunk);
      });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        tail = appendTail(tail, chunk);
      });
      child.on("spawn", resolve);
      child.on("error", (err) => {
        tail = appendTail(tail, `\n${err.message}`);
        finish("failed", 1);
      });
      child.on("close", (code) => {
        const exitCode = code ?? 1;
        finish(exitCode === 0 ? "done" : "failed", exitCode);
      });
    } catch (err: unknown) {
      tail = err instanceof Error ? err.message : String(err);
      finish("failed", 1);
    }
  });
}

/** Where an agent keeps the map while it changes it. Git does not see this folder. */
const MAP_FILE = ".planlens/map.json";
const MAX_NEW_FILES = 40;

/** Has an agent read a project and draw what it already does, or correct that. See `projectMap.ts`. */
export function buildMapPrompt(params: {
  projectRoot: string;
  headSha: string;
  /** Of the plan as it is. */
  nodes: Array<Pick<BlueprintNode, "id" | "title" | "existing" | "missing">>;
  /** What the map that is there does not show. */
  gap?: MapGap;
  locale?: "zh" | "en";
}): string {
  const { projectRoot, headSha, nodes, gap, locale = "zh" } = params;
  const isZh = locale === "zh";
  const howTo = projectCommand("map", projectRoot, locale);
  const show = `${projectCommand("map show", projectRoot, locale)} > ${MAP_FILE}`;
  const store = projectCommand("map set", projectRoot, locale);
  const storeAgain = `${store} < ${MAP_FILE}`;
  const hasMap = nodes.some(({ existing }) => existing !== undefined);
  const planned = nodes
    .filter(({ existing }) => existing === undefined)
    .map(({ id, title }) => `\`${id}\` (${title})`)
    .join(isZh ? "、" : ", ");
  const { files = [], gone = [], changed = [] } = gap ? nameGap(gap, nodes) : {};
  const more = files.length - MAX_NEW_FILES;
  const newFiles = files.slice(0, MAX_NEW_FILES).map((file) => `\`${quoteMemoryText(file, 160)}\``);
  const nameOf = ({ id, title }: Pick<BlueprintNode, "id" | "title">) =>
    `“${quoteMemoryText(title, 60)}” (${safeId(id)})`;
  const lost = gone.map(nameOf);
  const stale = changed.filter(({ missing }) => !missing).map(nameOf);
  const resumed = changed
    .filter(({ missing }) => missing)
    .map(
      (node) =>
        `${nameOf(node)}${isZh ? "，当时" : ", then "}“${quoteMemoryText(node.missing!, 160)}”`,
    );
  const inUse = isZh
    ? "每一块都弄清负责人现在用不用得上：平常跑起来会不会走到它，开关默认开没开，有没有真正跑成过，是不是在等什么。光有代码、用不上的，不算已有。"
    : "Find out for every part whether the owner can use it today: does the program get to it when it runs as usual, is it on by default, has it ever worked for real, does it wait for something? Code nobody can use does not count as there.";
  const correct = isZh
    ? [
        `先运行 \`${howTo}\` 看图怎么写，再运行 \`${show}\` 取出现在的图。`,
        ...(newFiles.length > 0
          ? [
              `图画好之后新加了这些代码，图上还没有：${newFiles.join("、")}${more > 0 ? `，还有 ${more} 个` : ""}。看代码和提交记录，弄清每个属于哪一块，还是一块新功能。`,
            ]
          : []),
        ...(lost.length > 0
          ? [`这几块的代码已经不在原来的地方：${lost.join("、")}。弄清是挪了还是删了。`]
          : []),
        ...(stale.length > 0
          ? [`这几块画图之后改了很多：${stale.join("、")}。看看说明和连线还对不对。`]
          : []),
        ...(resumed.length > 0
          ? [`这几块画图时没做完，之后有人接着做了：${resumed.join("；")}。看看还差不差。`]
          : []),
        gap
          ? "顺便看一眼：别的没做完的，是不是已经用得上了；这段时间的提交有没有让哪块的摘要或连线过时。"
          : "负责人觉得图不对。从代码目录和提交记录重新核一遍：漏了什么，哪里分错了，谁真的在用谁。文档和代码对不上时，以代码为准。",
        inUse,
        `改 \`${MAP_FILE}\`。对的不要动，编号也不换：检查结果和规矩都挂在编号上。`,
        `用 \`${storeAgain}\` 存回去。它会核对路径和连线，有错会说改哪里；存好后按它的提示补漏、跑检查。不要直接改 \`.planlens/blueprint.json\`。`,
      ]
    : [
        `Run \`${howTo}\` to see how a map is written, then \`${show}\` to get the one there is.`,
        ...(newFiles.length > 0
          ? [
              `This code is newer than the map, which does not show it: ${newFiles.join(", ")}${more > 0 ? `, and ${more} more` : ""}. Look at the code and the commits to find out which part each one belongs to, or whether it is a new feature.`,
            ]
          : []),
        ...(lost.length > 0
          ? [
              `The code of these parts is no longer where it was: ${lost.join(", ")}. Find out whether it was moved or removed.`,
            ]
          : []),
        ...(stale.length > 0
          ? [
              `These parts were changed a lot since: ${stale.join(", ")}. See whether their texts and edges still hold.`,
            ]
          : []),
        ...(resumed.length > 0
          ? [
              `These parts were not finished then, and somebody went on with them: ${resumed.join("; ")}. See whether that still holds.`,
            ]
          : []),
        gap
          ? "While you are at it: can anything else that was not finished be used by now, and did the commits since then make a summary or an edge wrong?"
          : "The owner thinks that the map is wrong. Go through the folders and the commits again: what is missing, what was put in the wrong place, what really uses what? Where a document and the code disagree, go by the code.",
        inUse,
        `Change \`${MAP_FILE}\`. Leave alone what is right, and keep the ids: results and rules hang on them.`,
        `Store it with \`${storeAgain}\`. It checks paths and edges and says what to correct. Then do what it tells you: fill the gaps and run the checks. Do not edit \`.planlens/blueprint.json\` yourself.`,
      ];
  const draw = isZh
    ? [
        `先运行 \`${howTo}\`，看图怎么写。`,
        "看代码目录和提交记录，弄清有哪几块功能、谁真的在用谁。再看 README、现状文档、设计稿和计划，补上来由和没做完的。文档和代码对不上时，以代码为准。",
        inUse,
        `用 \`${store}\` 存进去。它会核对路径和连线，有错会说改哪里；存好后按它的提示补漏、跑检查。不要直接改 \`.planlens/\` 里的文件。`,
      ]
    : [
        `Run \`${howTo}\` first to see how a map is written.`,
        "Look at the folders and the commits to find out which features there are and what really uses what. Then read the README, the documents about the current state, designs and plans for where they come from and what is not finished. Where a document and the code disagree, go by the code.",
        inUse,
        `Store it with \`${store}\`. It checks paths and edges and says what to correct. Then do what it tells you: fill the gaps and run the checks. Do not edit the files in \`.planlens/\` yourself.`,
      ];
  const steps = [
    ...(hasMap ? correct : draw),
    ...(planned
      ? [
          isZh
            ? `计划里已经有这些，不要再写一遍，连线可以指向它们：${planned}。`
            : `The plan has these already. Do not write them again; edges may point to them: ${planned}.`,
        ]
      : []),
    isZh
      ? "只读这个项目，不改业务文件，不提交。"
      : "Only read this project: change none of its files and commit nothing.",
  ];
  return [
    hasMap
      ? isZh
        ? "# PlanLens 任务：把已有功能图改对、补全"
        : "# PlanLens Task: Bring the Map of This Project Up to Date"
      : isZh
        ? "# PlanLens 任务：画出这个项目已有的功能"
        : "# PlanLens Task: Map What This Project Already Does",
    "",
    `- **${isZh ? "工作区路径：" : "Workspace path:"}** \`${projectRoot}\``,
    `- **${isZh ? "当前提交：" : "Current commit:"}** \`${headSha}\``,
    "",
    isZh ? "## 目标" : "## Goal",
    isZh
      ? "负责人想从图上一眼看清：哪些功能现在就能用，谁建在谁上面，哪些没做完、卡在哪。"
      : "The owner wants to see on the map at a glance which features can be used today, what builds on what, and what is not finished and why.",
    "",
    isZh ? "## 怎么做" : "## What to Do",
    ...numbered(steps),
    "",
  ].join("\n");
}
