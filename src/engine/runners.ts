import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, unlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CompiledContextPacket } from "./contextManager.js";
import {
  atomicWriteJson,
  type Blueprint,
  type BlueprintEdge,
  type BlueprintNode,
} from "./schema.js";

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
      id: "attached-terminal",
      label: isZh ? "当前挂载终端" : "Attached Terminal",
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
    runners.push(
      {
        id: "orca-claude",
        label: isZh ? "Orca 终端 · Claude Code" : "Orca Terminal · Claude Code",
        kind: "orca",
        orcaAgent: "claude",
        available: true,
        supportsModelSelection: true,
        models: pickOrcaModels("claude"),
        description: "Launch Claude Code inside this worktree via Orca",
      },
      {
        id: "orca-codex",
        label: isZh ? "Orca 终端 · Codex CLI" : "Orca Terminal · Codex CLI",
        kind: "orca",
        orcaAgent: "codex",
        available: true,
        supportsModelSelection: true,
        models: pickOrcaModels("codex"),
        description: "Launch Codex CLI inside this worktree via Orca",
      },
      {
        id: "orca-antigravity",
        label: isZh ? "Orca 终端 · Antigravity" : "Orca Terminal · Antigravity",
        kind: "orca",
        orcaAgent: "antigravity",
        available: true,
        supportsModelSelection: true,
        models: pickOrcaModels("antigravity"),
        description: "Launch Antigravity inside this worktree via Orca",
      },
    );
  }

  // Merge built-in + global custom + workspace custom (later overrides by id)
  const cliMap = new Map<string, CustomRunnerConfig>();
  const customModelsOverride = new Set<string>();
  for (const r of BUILTIN_CLI_RUNNERS) {
    cliMap.set(r.id, r);
  }
  for (const r of loadCustomRunnerFile(getGlobalRunnersPath())) {
    if (r.id === "attached-terminal" || r.id === "inbox-only") continue;
    cliMap.set(r.id, r);
    if (r.models && r.models.length > 0) customModelsOverride.add(r.id);
  }
  for (const r of loadCustomRunnerFile(path.join(cwd, ".planlens", "runners.json"))) {
    if (r.id === "attached-terminal" || r.id === "inbox-only") continue;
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
      argsTemplate: cfg.argsTemplate,
      modelArgsTemplate: cfg.modelArgsTemplate ?? ["--model", "{{model}}"],
      supportsModelSelection,
      ...(supportsModelSelection && models.length > 0 ? { models } : {}),
      description: cfg.description ?? `Run ${cfg.bin} in background`,
    });
  }

  runners.push({
    id: "inbox-only",
    label: isZh ? "仅存需求箱" : "Inbox Only",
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

export function loadRequests(cwd: string): RequirementRequest[] {
  const filePath = getRequestsFilePath(cwd);
  if (!existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (item): item is RequirementRequest =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as RequirementRequest).id === "string" &&
        typeof (item as RequirementRequest).title === "string" &&
        typeof (item as RequirementRequest).expectedOutcome === "string" &&
        typeof (item as RequirementRequest).runnerId === "string" &&
        typeof (item as RequirementRequest).status === "string",
    );
  } catch {
    return [];
  }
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
  atomicWriteJson(getRequestsFilePath(cwd), kept);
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

function extractAsciiTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const matches = text.toLowerCase().match(/[a-z0-9_-]{2,}/g) ?? [];
  for (const m of matches) {
    if (!ASCII_STOP_WORDS.has(m)) tokens.add(m);
  }
  return tokens;
}

function extractCjkBigrams(text: string): Set<string> {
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

export function buildRequirementPrompt(params: {
  blueprint: Blueprint;
  request: RequirementRequest;
  contextPacket?: CompiledContextPacket;
  contextHash?: string;
  locale?: "zh" | "en";
}): string {
  const { blueprint, request, contextPacket, contextHash } = params;
  const locale = params.locale ?? "zh";
  const isZh = locale === "zh";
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
    if (contextPacket?.markdown?.trim()) {
      enLines.push(
        "## Shared Project Context Pack (Auto-Injected Anti-Drift Memory)",
        contextPacket.markdown.trim(),
        "",
      );
    }
    enLines.push(
      "## Execution Protocol (Live DAG Loop)",
      `1. PlanLens already materialized node \`id: "${request.id}"\` in \`.planlens/blueprint.json\`. **Update this node in place (do not create a duplicate node or delete accepted milestones)**:`,
      "   - Populate real `expectedFiles`, `verifyCmd`, and optional `tryIt` presets so humans can verify outcomes without reading diffs.",
      "   - Add `assumptions` ONLY for genuinely undecided choices that require human approval now.",
      "2. Adjust incoming `edges` (with concise `label` and `rationale`) if the actual dependency differs from the default link.",
      "3. After implementation and tests pass, ensure prior accepted nodes have no regressions and record verification evidence in `.planlens/evidence.json`.",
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

  if (contextPacket?.markdown?.trim()) {
    lines.push("## 项目共享上下文包（自动防遗忘与防漂移注入）", contextPacket.markdown.trim(), "");
  }

  lines.push(
    "## 执行要求（活 DAG 闭环协议）",
    `1. 系统已自动在 \`.planlens/blueprint.json\` 中预先创建节点 \`id: "${request.id}"\` 并接入依赖关系图，**请直接原地完善该节点（不要重复新增第二个节点，也不要删除已验收的老节点）**：`,
    "   - 补齐真实 `expectedFiles`、`verifyCmd` 与 `tryIt` 命令及预设场景（让用户无需看代码即可现场试跑验证结果）",
    "   - 仅在存在真正尚未定型、仍需老板现在拍板的开放分歧时补充 `assumptions`",
    "2. 如实际依赖与默认连线不同，请直接调整 `edges` 中指向该节点的边，并写明简短 `label` 与 `rationale`。",
    `3. 完成代码实现与自动化测试后，确保老节点无回归（运行相关验证并将证据写入 \`.planlens/evidence.json\`）。`,
    "",
  );
  return lines.join("\n");
}

export function buildNodeDispatchPrompt(params: {
  blueprint: Blueprint;
  node: {
    id: string;
    title: string;
    summary: string;
    expectedFiles: string[];
    verifyCmd?: string;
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
  contextPacket?: CompiledContextPacket;
  contextHash?: string;
  model?: string;
  locale?: "zh" | "en";
}): string {
  const { blueprint, node, extraInstruction, contextPacket, contextHash, model } = params;
  const isZh = (params.locale ?? "zh") === "zh";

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
      node.summary.trim() || node.title,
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
    if (contextPacket?.markdown?.trim()) {
      enLines.push(
        "",
        "## Shared Project Context Pack (Auto-Injected Anti-Drift Memory)",
        contextPacket.markdown.trim(),
      );
    }
    enLines.push(
      "",
      "## Execution Rules",
      `1. **Update node \`id: "${node.id}"\` in place** (do not duplicate nodes or remove accepted milestones): fill in real \`expectedFiles\`, \`verifyCmd\`, and optional \`tryIt\` presets.`,
      "2. After implementation and tests pass, run verification and record objective evidence in `.planlens/evidence.json` (or via `planlens verify`).",
      "3. PlanLens refreshes automatically once complete for human sign-off.",
      "",
    );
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
    node.summary.trim() || node.title,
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
      const choice = a.selectedOption ? ` → 已选：**${a.selectedOption}**` : `（状态：${a.state}）`;
      lines.push(`- **${a.id}**: ${a.statement}${choice}`);
      if (a.note?.trim()) {
        lines.push(`  - 备注：${a.note.trim()}`);
      }
    }
  }

  if (extraInstruction?.trim()) {
    lines.push("", "## 补充指令", extraInstruction.trim());
  }

  if (contextPacket?.markdown?.trim()) {
    lines.push("", "## 项目共享上下文包（自动防遗忘与防漂移注入）", contextPacket.markdown.trim());
  }

  lines.push(
    "",
    "## 执行规范",
    `1. **原地更新蓝图节点 \`id: "${node.id}"\`**（不要重复新增第二个节点，也不要删除已验收的老节点）：补齐真实 \`expectedFiles\`、\`verifyCmd\` 和 \`tryIt\` 试跑命令及预设场景。`,
    "2. 完成代码实现与自动化测试后，运行验证命令并将客观证据写入 `.planlens/evidence.json`（或使用 `planlens verify`）。",
    "3. 完成后 PlanLens 页面会自动刷新状态，供人工试跑验收。",
    "",
  );
  return lines.join("\n");
}

function appendTail(current: string, chunk: string): string {
  const combined = current + chunk;
  if (combined.length <= MAX_OUTPUT_TAIL) return combined;
  return combined.slice(combined.length - MAX_OUTPUT_TAIL);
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

export function spawnCliRunner(params: {
  cwd: string;
  runner: ResolvedRunner;
  prompt: string;
  requestId: string;
  model?: string;
  onUpdate: (patch: Partial<RequirementRequest>) => void;
}): void {
  const { cwd, runner, prompt, model, onUpdate } = params;
  if (!runner.resolvedPath || !runner.argsTemplate) {
    onUpdate({
      status: "failed",
      exitCode: 1,
      outputTail: `Runner "${runner.id}" is missing resolvedPath or argsTemplate`,
    });
    return;
  }

  const args = buildCliRunnerArgs(runner, prompt, model);

  let tail = "";
  let settled = false;
  const finish = (status: "done" | "failed", exitCode: number) => {
    if (settled) return;
    settled = true;
    onUpdate({
      status,
      exitCode,
      outputTail: tail.trim(),
    });
  };

  try {
    const child = spawn(runner.resolvedPath, args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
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
}

export function buildSynthesizeBlueprintPrompt(params: {
  cwd: string;
  blueprint: Blueprint;
  changedFiles: string[];
  headSha: string;
  baseRef?: string;
  locale?: "zh" | "en";
}): string {
  const { cwd, blueprint, changedFiles, headSha } = params;
  const isZh = (params.locale ?? "zh") === "zh";
  const baseRef =
    params.baseRef && params.baseRef !== "HEAD"
      ? params.baseRef
      : blueprint.baseRef && blueprint.baseRef !== "HEAD"
        ? blueprint.baseRef
        : headSha || "HEAD";
  const fileSample =
    changedFiles.length > 0
      ? changedFiles
          .slice(0, 20)
          .map((f) => `- \`${f}\``)
          .join("\n")
      : "- (No uncommitted diff files; inspect README, docs/plans, and recent git log)";

  if (!isZh) {
    return [
      "# PlanLens Task: Synthesize a Plain-Language Blueprint (.planlens/blueprint.json)",
      "",
      `- **Workspace Path:** \`${cwd}\``,
      `- **Current Source:** ${blueprint.source ?? "unknown"}${blueprint.sourcePath ? ` (\`${blueprint.sourcePath}\`)` : ""}`,
      `- **Pinned baseRef (merge-base):** \`${baseRef}\``,
      "",
      "## Goal",
      "The current view is a rough fallback preview. Read this repository's README, design docs, recent commits, and key changes, then produce a crisp, human-readable `.planlens/blueprint.json` focused on outcomes rather than file dumps.",
      "",
      "## Changed File Clues",
      fileSample,
      "",
      "## Output Specification",
      "1. **Do not edit source code or git history** — write only `.planlens/blueprint.json`.",
      `2. Include \`version: "1"\`, short \`title\`, one-sentence \`goal\`, \`baseRef: "${baseRef}"\`, and \`source: "blueprint-json"\`. **Keep this exact \`baseRef\` (branch merge-base) — never replace it with latest \`HEAD\`**.`,
      "3. Group into **3–7 capability milestone nodes** (not one node per file), each with:",
      "   - `id` (kebab-case), `title` (concise), `summary` (1–2 outcome-focused sentences)",
      '   - `origin`: `{ kind: "goal"|"requirement"|"decision"|"dependency", reason, sourceRef? }`',
      "   - `behaviorDeltas`: up to 3 user-observable changes",
      "   - `expectedFiles`: real file paths/globs",
      "   - `verifyCmd`: objective verification command (if any)",
      "   - `assumptions`: **ONLY for genuinely open decisions needing human input now; never invent retrospective decisions for already-implemented modules** (include `options`, `recommended`, and `optionDetails`)",
      "   - `tryIt`: optional live command reading `PLANLENS_TRY_INPUT` / stdin with 1–2 presets",
      "4. `edges` must reflect real dependencies/branches/merges with concise `label` and `rationale`.",
      "5. Save the file — PlanLens refreshes automatically.",
      "",
    ].join("\n");
  }

  const lines: string[] = [
    `# PlanLens 任务：整理高可读性的中文白话蓝图（.planlens/blueprint.json）`,
    "",
    `- **工作区路径：** \`${cwd}\``,
    `- **当前来源：** ${blueprint.source ?? "unknown"}${blueprint.sourcePath ? ` (\`${blueprint.sourcePath}\`)` : ""}`,
    `- **基准 baseRef（分支分叉点 / merge-base）：** \`${baseRef}\``,
    "",
    "## 目标",
    "当前页面只是根据 Markdown/Git 粗解析出的预览，缺少大白话说明、真实依赖关系和试跑台。请你快速通读本仓库的 `README`、规划文档/设计稿、最近 commit 与关键改动，生成一份**老板/非代码细节视角一眼能看懂**的 `.planlens/blueprint.json`。",
    "",
    "## 涉及文件线索",
    fileSample,
    "",
    "## 输出规范（严格遵守）",
    "1. **绝不修改任何业务源码或 Git 历史**，只写入 `.planlens/blueprint.json`。",
    `2. 顶层必须包含 \`version: "1"\`、简短中文 \`title\`、一句话 \`goal\`、\`baseRef: "${baseRef}"\`、\`source: "blueprint-json"\`。**必须原样保留此 \`baseRef\`（分支分叉点 / merge-base），严禁将其替换为最新 \`HEAD\`**（否则已实现的上游节点会被误判为“未开始”，而下游节点却显示“待验证”）。`,
    "3. 拆成 **3–7 个「能力里程碑」节点**（不要按文件名机械拆分），每个节点必须包含：",
    "   - `id`（简短 kebab-case）、`title`（10 字以内大白话）、`summary`（1–2 句说清解决什么痛点/带来什么结果，不要堆砌 `Create: xxx.ts`）",
    '   - `origin`: `{ kind: "goal"|"requirement"|"decision"|"dependency", reason: "为什么有这一步", sourceRef?: "对应文档或 commit" }`',
    "   - `behaviorDeltas`: 最多 3 条用户可感知的行为变化",
    "   - `expectedFiles`: 真实对应的文件路径（支持 glob）",
    "   - `verifyCmd`: 可直接执行的验证命令（如有）",
    "   - `assumptions`: **仅用于当前真正尚未定型、仍需要老板现在拍板的开放分歧（或尚未实现的下一阶段节点）；严禁为已经写完并提交进代码的模块编造历史性的“待拍板”假设**（已实现模块请留空 `assumptions`，让它如实显示为「③ 做完待验」）。真正未定的假设需补上 `options`、`recommended`、`optionDetails`（写清改选后果与受影响节点）",
    "   - `tryIt`: 若模块可局部运行，补上读取 `process.env.PLANLENS_TRY_INPUT` 或 stdin 的试跑命令与 1–2 个预设场景（让用户不用看代码也能直接点「试跑一次」验结果）",
    "4. `edges` 必须反映**真实依赖/分叉/汇合关系**（不要盲目连成一条直线），每条边写简短 `label` 与 `rationale`。",
    "5. 写完保存后，PlanLens 页面会自动实时刷新。",
    "",
  ];
  return lines.join("\n");
}
