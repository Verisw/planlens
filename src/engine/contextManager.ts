import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { matchGlob } from "./glob.js";
import type { ReconciledNode, WorkbenchSnapshot } from "./reconciler.js";
import { atomicWriteJson, atomicWriteText, type BlueprintIteration } from "./schema.js";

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
  status: ReconciledNode["status"];
  humanState: ReconciledNode["humanState"];
  fresh: boolean;
}

export interface ContextActiveWorkItem {
  nodeId: string;
  title: string;
  humanState: ReconciledNode["humanState"];
  status: ReconciledNode["status"];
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

export interface ContextRequestLike {
  id: string;
  targetNodeId?: string;
  title?: string;
  runnerId: string;
  runnerLabel: string;
  status: "queued" | "dispatched" | "running" | "done" | "failed";
  createdAt: string;
  updatedAt: string;
  contextHash?: string;
  contextTokenEstimate?: number;
}

const VALID_CATEGORIES = new Set<ProjectInvariantCategory>([
  "architecture",
  "product",
  "ui",
  "quality",
  "boundary",
]);

const VALID_DRIFT_POLICIES = new Set<ContextDriftPolicy>(["warn", "block"]);

const MIN_TOKEN_BUDGET = 800;
const MAX_TOKEN_BUDGET = 8000;
const DEFAULT_TOKEN_BUDGET = 2400;

const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g;

export function getContextConfigPath(cwd: string): string {
  return path.join(cwd, ".planlens", "context.json");
}

export function getContextPackPath(cwd: string): string {
  return path.join(cwd, ".planlens", "context-pack.md");
}

export function getIterationArchivePath(cwd: string, iterationId: string): string {
  const safeId = iterationId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return path.join(cwd, ".planlens", "iterations", `${safeId}.md`);
}

export function writeIterationArchive(
  cwd: string,
  params: {
    iteration: BlueprintIteration;
    nodes: ReconciledNode[];
    lockedDecisions: ContextLockedDecision[];
    locale?: "zh" | "en";
  },
): string {
  const zh = (params.locale ?? "zh") === "zh";
  const { iteration, nodes, lockedDecisions } = params;
  const nodeIdSet = new Set(iteration.nodeIds);
  const iterNodes = nodes.filter((n) => nodeIdSet.has(n.id) || n.iterationId === iteration.id);
  const iterDecisions = lockedDecisions.filter((d) => nodeIdSet.has(d.nodeId));
  const shortSha = iteration.commitSha ? iteration.commitSha.slice(0, 7) : "";

  const lines: string[] = [
    `# ${iteration.label} (\`${iteration.id}\`)`,
    "",
    `- **${zh ? "交付时间" : "Delivered at"}:** ${iteration.deliveredAt}`,
    ...(shortSha ? [`- **${zh ? "Commit" : "Commit"}:** \`${shortSha}\``] : []),
    `- **${zh ? "包含能力" : "Capabilities"}:** ${iterNodes.length}`,
    "",
    `## ${zh ? "已交付里程碑契约" : "Delivered Milestone Contracts"}`,
  ];
  for (const n of iterNodes) {
    lines.push(
      `### [${n.id}] ${n.title}`,
      n.summary,
      ...(n.expectedFiles.length > 0
        ? [`- **Files:** ${n.expectedFiles.map((f) => `\`${f}\``).join(", ")}`]
        : []),
      ...(n.verifyCmd ? [`- **Verify:** \`${n.verifyCmd}\``] : []),
      ...(n.behaviorDeltas && n.behaviorDeltas.length > 0
        ? n.behaviorDeltas.map((d) => `- Δ ${d}`)
        : []),
      "",
    );
  }
  if (iterDecisions.length > 0) {
    lines.push(`## ${zh ? "本轮已沉降拍板决策（ADR）" : "Settled Decisions (ADR)"}`);
    for (const d of iterDecisions) {
      const choice = d.selectedOption ? ` -> **${d.selectedOption}**` : "";
      const note = d.note?.trim() ? ` (${d.note.trim()})` : "";
      lines.push(
        `- [${d.nodeId}] \`${d.assumptionId}\` (${d.action})${choice}: ${d.statement}${note}`,
      );
    }
    lines.push("");
  }

  const safeId = iteration.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  atomicWriteText(getIterationArchivePath(cwd, iteration.id), `${lines.join("\n").trimEnd()}\n`);
  return `.planlens/iterations/${safeId}.md`;
}

export function defaultProjectContextConfig(): ProjectContextConfig {
  return {
    version: "1",
    autoInjectOnDispatch: true,
    tokenBudget: DEFAULT_TOKEN_BUDGET,
    driftPolicy: "warn",
    invariants: [],
  };
}

function clampTokenBudget(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_TOKEN_BUDGET;
  }
  return Math.max(MIN_TOKEN_BUDGET, Math.min(MAX_TOKEN_BUDGET, Math.round(raw)));
}

export function validateProjectContextConfig(raw: unknown): ProjectContextConfig {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid context config: expected JSON object");
  }
  const rec = raw as Record<string, unknown>;

  const autoInjectOnDispatch =
    rec.autoInjectOnDispatch === undefined
      ? true
      : typeof rec.autoInjectOnDispatch === "boolean"
        ? rec.autoInjectOnDispatch
        : (() => {
            throw new Error("Invalid autoInjectOnDispatch: expected boolean");
          })();

  const tokenBudget = clampTokenBudget(rec.tokenBudget);

  let driftPolicy: ContextDriftPolicy = "warn";
  if (rec.driftPolicy !== undefined) {
    if (
      typeof rec.driftPolicy !== "string" ||
      !VALID_DRIFT_POLICIES.has(rec.driftPolicy as ContextDriftPolicy)
    ) {
      throw new Error('Invalid driftPolicy: expected "warn" or "block"');
    }
    driftPolicy = rec.driftPolicy as ContextDriftPolicy;
  }

  const rawInvariants = rec.invariants === undefined ? [] : rec.invariants;
  if (!Array.isArray(rawInvariants)) {
    throw new Error("Invalid invariants: expected array");
  }

  const seenIds = new Set<string>();
  const invariants: ProjectInvariant[] = [];
  for (let i = 0; i < rawInvariants.length; i += 1) {
    const item = rawInvariants[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new Error(`Invalid invariants[${i}]: expected object`);
    }
    const entry = item as Record<string, unknown>;
    const rawId = typeof entry.id === "string" ? entry.id.trim() : "";
    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    const rule = typeof entry.rule === "string" ? entry.rule.trim() : "";
    if (!title) {
      throw new Error(`Invalid invariants[${i}].title: expected non-empty string`);
    }
    if (!rule) {
      throw new Error(`Invalid invariants[${i}].rule: expected non-empty string`);
    }
    const id = rawId || `inv-${i + 1}`;
    if (seenIds.has(id)) {
      continue;
    }
    seenIds.add(id);

    const catRaw = typeof entry.category === "string" ? entry.category.trim() : "architecture";
    const category: ProjectInvariantCategory = VALID_CATEGORIES.has(
      catRaw as ProjectInvariantCategory,
    )
      ? (catRaw as ProjectInvariantCategory)
      : "architecture";

    const enabled = typeof entry.enabled === "boolean" ? entry.enabled : true;
    const createdAt =
      typeof entry.createdAt === "string" && entry.createdAt.trim().length > 0
        ? entry.createdAt.trim()
        : new Date().toISOString();

    let paths: string[] | undefined;
    if (Array.isArray(entry.paths)) {
      const cleaned = Array.from(
        new Set(
          entry.paths
            .filter((p): p is string => typeof p === "string")
            .map((p) =>
              p
                .trim()
                .replace(/\\/g, "/")
                .replace(/^(?:\.\/)+/, ""),
            )
            .filter(Boolean),
        ),
      );
      if (cleaned.length > 0) paths = cleaned;
    }

    const promotedFromDecisionId =
      typeof entry.promotedFromDecisionId === "string" &&
      entry.promotedFromDecisionId.trim().length > 0
        ? entry.promotedFromDecisionId.trim()
        : undefined;
    const supersededBy =
      typeof entry.supersededBy === "string" && entry.supersededBy.trim().length > 0
        ? entry.supersededBy.trim()
        : undefined;

    invariants.push({
      id,
      title,
      rule,
      category,
      ...(paths ? { paths } : {}),
      ...(promotedFromDecisionId ? { promotedFromDecisionId } : {}),
      ...(supersededBy ? { supersededBy } : {}),
      enabled,
      createdAt,
    });
  }

  const config: ProjectContextConfig = {
    version: "1",
    autoInjectOnDispatch,
    tokenBudget,
    driftPolicy,
    invariants,
  };
  if (typeof rec.updatedAt === "string" && rec.updatedAt.trim().length > 0) {
    config.updatedAt = rec.updatedAt.trim();
  }
  return config;
}

export function loadProjectContextConfig(cwd: string): ProjectContextConfig {
  const configPath = getContextConfigPath(cwd);
  if (!existsSync(configPath)) {
    return defaultProjectContextConfig();
  }
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    return validateProjectContextConfig(raw);
  } catch {
    return defaultProjectContextConfig();
  }
}

export function saveProjectContextConfig(cwd: string, rawConfig: unknown): ProjectContextConfig {
  const validated = validateProjectContextConfig(rawConfig);
  const stamped: ProjectContextConfig = {
    ...validated,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(getContextConfigPath(cwd), stamped);
  return stamped;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount);
  return Math.ceil(cjkCount * 0.75 + otherCount * 0.25);
}

export function computeContextHash(params: {
  goal?: string;
  baseRef?: string;
  invariants: ProjectInvariant[];
  lockedDecisions: ContextLockedDecision[];
  acceptedContracts: ContextNodeContract[];
  generalNotes?: string;
}): string {
  const canonical = {
    goal: (params.goal ?? "").trim(),
    baseRef: (params.baseRef ?? "").trim(),
    invariants: params.invariants
      .filter((inv) => inv.enabled && !inv.supersededBy)
      .map((inv) => ({
        id: inv.id,
        category: inv.category,
        title: inv.title.trim(),
        rule: inv.rule.trim(),
        ...(inv.paths && inv.paths.length > 0 ? { paths: [...inv.paths].sort() } : {}),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    lockedDecisions: params.lockedDecisions
      .map((d) => ({
        assumptionId: d.assumptionId,
        action: d.action,
        selectedOption: (d.selectedOption ?? "").trim(),
        note: (d.note ?? "").trim(),
      }))
      .sort((a, b) => a.assumptionId.localeCompare(b.assumptionId)),
    acceptedContracts: params.acceptedContracts
      .map((c) => ({
        nodeId: c.nodeId,
        summary: c.summary.trim(),
        expectedFiles: [...c.expectedFiles].sort(),
        verifyCmd: (c.verifyCmd ?? "").trim(),
      }))
      .sort((a, b) => a.nodeId.localeCompare(b.nodeId)),
    generalNotes: (params.generalNotes ?? "").trim(),
  };
  return createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex").slice(0, 8);
}

function normalizePattern(pattern: string): string {
  return pattern
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function resolveUpstreamNodeIds(params: {
  nodes: ReconciledNode[];
  edges: WorkbenchSnapshot["edges"];
  targetNodeId?: string;
  dependsOnNodeIds?: string[];
}): Set<string> {
  const validIds = new Set(params.nodes.map((n) => n.id));
  const incoming = new Map<string, string[]>();
  for (const edge of params.edges) {
    if (!validIds.has(edge.from) || !validIds.has(edge.to)) continue;
    const list = incoming.get(edge.to);
    if (list) list.push(edge.from);
    else incoming.set(edge.to, [edge.from]);
  }

  const resolved = new Set<string>();
  const queue: Array<{ id: string; depth: number }> = [];

  for (const depId of params.dependsOnNodeIds ?? []) {
    if (validIds.has(depId) && depId !== params.targetNodeId) {
      resolved.add(depId);
      queue.push({ id: depId, depth: 1 });
    }
  }

  if (params.targetNodeId && validIds.has(params.targetNodeId)) {
    for (const parentId of incoming.get(params.targetNodeId) ?? []) {
      if (parentId !== params.targetNodeId && !resolved.has(parentId)) {
        resolved.add(parentId);
        queue.push({ id: parentId, depth: 1 });
      }
    }
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= 2) continue;
    for (const parentId of incoming.get(current.id) ?? []) {
      if (parentId !== params.targetNodeId && !resolved.has(parentId)) {
        resolved.add(parentId);
        queue.push({ id: parentId, depth: current.depth + 1 });
      }
    }
  }

  return resolved;
}

function shortenText(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

export function compileContextPacket(params: {
  snapshot: WorkbenchSnapshot;
  config: ProjectContextConfig;
  lockedDecisions: ContextLockedDecision[];
  acceptedContracts: ContextNodeContract[];
  activeWork: ContextActiveWorkItem[];
  contextHash: string;
  targetNodeId?: string;
  dependsOnNodeIds?: string[];
  locale?: "zh" | "en";
}): CompiledContextPacket {
  const zh = (params.locale ?? "zh") === "zh";
  const {
    snapshot,
    config,
    lockedDecisions,
    activeWork,
    contextHash,
    targetNodeId,
    dependsOnNodeIds,
  } = params;

  const nodeById = new Map(snapshot.nodes.map((n) => [n.id, n]));
  const upstreamIds = resolveUpstreamNodeIds({
    nodes: snapshot.nodes,
    edges: snapshot.edges,
    targetNodeId,
    dependsOnNodeIds,
  });

  const allEnabledInvariants = config.invariants.filter((inv) => inv.enabled && !inv.supersededBy);
  const scopeMatchesFiles = (invPaths: string[], targetFiles: string[]): boolean => {
    for (const pat of invPaths) {
      const normPat = normalizePattern(pat);
      for (const file of targetFiles) {
        const normFile = normalizePattern(file);
        if (normPat === normFile) return true;
        if (matchGlob(normPat, normFile)) return true;
        const patPrefix = normPat.replace(/\*.*$/, "");
        if (patPrefix.length > 0 && normFile.startsWith(patPrefix)) return true;
      }
    }
    return false;
  };

  let enabledInvariants = allEnabledInvariants;
  let skippedScopedInvariantsCount = 0;
  if (targetNodeId) {
    const scopeFiles: string[] = [];
    const tNode = nodeById.get(targetNodeId);
    if (tNode) {
      scopeFiles.push(...tNode.expectedFiles, ...tNode.matchedFiles.map((f) => f.path));
    }
    for (const upId of upstreamIds) {
      const upNode = nodeById.get(upId);
      if (upNode) {
        scopeFiles.push(...upNode.expectedFiles, ...upNode.matchedFiles.map((f) => f.path));
      }
    }
    enabledInvariants = [];
    for (const inv of allEnabledInvariants) {
      if (!inv.paths || inv.paths.length === 0) {
        enabledInvariants.push(inv);
      } else if (scopeFiles.length > 0 && scopeMatchesFiles(inv.paths, scopeFiles)) {
        enabledInvariants.push(inv);
      } else {
        skippedScopedInvariantsCount += 1;
      }
    }
  }

  // ADR local settlement: settled decisions belonging to sealed historical
  // iterations stay in cold archive unless directly relevant or promoted.
  const activeDecisions = lockedDecisions.filter(
    (d) =>
      !d.settled ||
      d.promoted ||
      !targetNodeId ||
      d.nodeId === targetNodeId ||
      upstreamIds.has(d.nodeId),
  );
  const settledHiddenCount = lockedDecisions.filter(
    (d) =>
      d.settled &&
      !d.promoted &&
      Boolean(targetNodeId) &&
      d.nodeId !== targetNodeId &&
      !upstreamIds.has(d.nodeId),
  ).length;

  const shortHead = snapshot.git.headSha ? snapshot.git.headSha.slice(0, 7) : "unborn";
  const baseRef = snapshot.git.baseRef || snapshot.blueprint.baseRef || "HEAD";
  const generalNotes = snapshot.review?.generalNotes?.trim() ?? "";

  // Tier 1: Pinned Project Memory with 45% budget guardrail
  const buildTier1 = (
    invList: ProjectInvariant[],
    decList: ContextLockedDecision[],
    trimmedCount: number,
  ): string[] => {
    const lines: string[] = [
      zh
        ? `### [Tier 1] 项目固定记忆（Context-Rev: ${contextHash}）`
        : `### [Tier 1] Pinned Project Memory (Context-Rev: ${contextHash})`,
      `- **${zh ? "项目" : "Project"}:** ${snapshot.blueprint.title}`,
      `- **${zh ? "基准引用" : "Baseline"}:** \`baseRef=${baseRef.slice(0, 12)}\` | \`HEAD=${shortHead}\` | \`branch=${snapshot.git.branch || "(detached)"}\``,
    ];
    if (snapshot.blueprint.goal?.trim()) {
      lines.push(`- **${zh ? "全局目标" : "Goal"}:** ${snapshot.blueprint.goal.trim()}`);
    }
    if (invList.length > 0) {
      lines.push("", zh ? "**项目不变量 / 红线规则：**" : "**Project Invariants / Hard Rules:**");
      for (const inv of invList) {
        const scopeTag =
          inv.paths && inv.paths.length > 0 ? ` [scope: ${inv.paths.join(", ")}]` : "";
        lines.push(`- [${inv.category}]${scopeTag} **${inv.title}**: ${inv.rule}`);
      }
    }
    if (skippedScopedInvariantsCount > 0) {
      lines.push(
        zh
          ? `- _（已按路径作用域跳过 ${skippedScopedInvariantsCount} 条与当前模块无关的细则）_`
          : `- _(${skippedScopedInvariantsCount} path-scoped rule(s) omitted as irrelevant to this module)_`,
      );
    }
    if (decList.length > 0) {
      lines.push(
        "",
        zh ? "**已锁定的老板拍板决策（ADR）：**" : "**Locked Decisions (ADR from review.json):**",
      );
      for (const d of decList) {
        const choice = d.selectedOption ? ` -> **${d.selectedOption}**` : "";
        const note = d.note?.trim() ? ` (${shortenText(d.note, 80)})` : "";
        lines.push(
          `- [${d.nodeId}] \`${d.assumptionId}\` (${d.action})${choice}: ${shortenText(d.statement, 100)}${note}`,
        );
      }
    }
    if (settledHiddenCount > 0) {
      lines.push(
        zh
          ? `- _（另有 ${settledHiddenCount} 条历史迭代局部拍板已沉降至 \`.planlens/iterations/\`，改到对应老模块时再按需读取）_`
          : `- _(${settledHiddenCount} settled historical decision(s) archived under \`.planlens/iterations/\`; load on demand when editing legacy modules)_`,
      );
    }
    if (trimmedCount > 0) {
      lines.push(
        zh
          ? `- _（Tier 1 触及 45% 预算上限，已省略 ${trimmedCount} 条低优先级条目；完整清单见 \`.planlens/context.json\`）_`
          : `- _(Tier 1 hit 45% budget cap; ${trimmedCount} lower-priority item(s) omitted — see \`.planlens/context.json\`)_`,
      );
    }
    if (generalNotes) {
      lines.push(
        "",
        `- **${zh ? "全局评审备注" : "General Notes"}:** ${shortenText(generalNotes, 200)}`,
      );
    }
    return lines;
  };

  const tier1Budget = Math.floor(config.tokenBudget * 0.45);
  let keptInvs = [...enabledInvariants];
  let keptDecs = [...activeDecisions];
  let tier1TrimmedCount = 0;
  let tier1Lines = buildTier1(keptInvs, keptDecs, tier1TrimmedCount);
  let tier1Tokens = estimateTokens(tier1Lines.join("\n"));

  // Always protect at least the first 2 invariants & first 2 active decisions
  while (tier1Tokens > tier1Budget && (keptDecs.length > 2 || keptInvs.length > 2)) {
    if (keptDecs.length > 2) {
      keptDecs = keptDecs.slice(0, keptDecs.length - 1);
      tier1TrimmedCount += 1;
    } else if (keptInvs.length > 2) {
      keptInvs = keptInvs.slice(0, keptInvs.length - 1);
      tier1TrimmedCount += 1;
    }
    tier1Lines = buildTier1(keptInvs, keptDecs, tier1TrimmedCount);
    tier1Tokens = estimateTokens(tier1Lines.join("\n"));
  }
  const tier1TokenRatio =
    config.tokenBudget > 0 ? Math.round((tier1Tokens / config.tokenBudget) * 100) : 0;

  // Tier 2: Direct Upstream & Active Sibling Context
  const tier2UpstreamNodes = Array.from(upstreamIds)
    .map((id) => nodeById.get(id))
    .filter((n): n is ReconciledNode => Boolean(n));
  const tier2ActiveSiblings = activeWork.filter(
    (item) =>
      item.nodeId !== targetNodeId &&
      !upstreamIds.has(item.nodeId) &&
      (item.humanState === "needs_rework" ||
        item.humanState === "blocked_upstream" ||
        item.humanState === "in_progress" ||
        item.unfilled),
  );

  const buildTier2Lines = (includeDeltas: boolean): string[] => {
    if (tier2UpstreamNodes.length === 0 && tier2ActiveSiblings.length === 0) {
      return [];
    }
    const lines: string[] = [
      zh
        ? "### [Tier 2] 直接上游依赖与并行动态"
        : "### [Tier 2] Direct Upstream & Active Sibling Work",
    ];
    for (const n of tier2UpstreamNodes) {
      lines.push(
        `- **[${n.id}] ${n.title}** (${n.humanState}/${n.status}): ${shortenText(n.summary, 140)}`,
      );
      if (includeDeltas && n.behaviorDeltas && n.behaviorDeltas.length > 0) {
        for (const delta of n.behaviorDeltas.slice(0, 2)) {
          lines.push(`  - Δ ${shortenText(delta, 100)}`);
        }
      }
      if (n.expectedFiles.length > 0) {
        const preview = n.expectedFiles.slice(0, 4).join(", ");
        const more = n.expectedFiles.length > 4 ? ` (+${n.expectedFiles.length - 4})` : "";
        lines.push(`  - Files: \`${preview}${more}\``);
      }
      if (n.verifyCmd) {
        lines.push(`  - Verify: \`${n.verifyCmd}\``);
      }
    }
    if (tier2ActiveSiblings.length > 0) {
      lines.push(
        zh
          ? "**并行/未收敛节点（避免撞车或误继承默认连线）：**"
          : "**Active / Unsettled Siblings (avoid collisions or blind edge inheritance):**",
      );
      for (const s of tier2ActiveSiblings) {
        const tag = s.unfilled
          ? zh
            ? "未细化空壳节点"
            : "unfilled requirement node"
          : s.humanState;
        const staleFlag = s.contextOutdated ? (zh ? " [上下文已过期]" : " [outdated context]") : "";
        lines.push(`- [${s.nodeId}] ${s.title} — ${tag}${staleFlag}`);
      }
    }
    return lines;
  };

  // Tier 3: Warm Iteration Folding + Compact Active Milestone Map
  const deliveredIterations = snapshot.blueprint.iterations ?? [];
  const deliveredIterById = new Map(deliveredIterations.map((it) => [it.id, it]));
  const tier3Candidates = snapshot.nodes.filter(
    (n) => n.id !== targetNodeId && !upstreamIds.has(n.id),
  );
  const sealedIterIdsPresent = new Set<string>();
  const activeTier3Candidates: ReconciledNode[] = [];
  for (const n of tier3Candidates) {
    if (n.iterationId && deliveredIterById.has(n.iterationId)) {
      sealedIterIdsPresent.add(n.iterationId);
    } else {
      activeTier3Candidates.push(n);
    }
  }
  const foldedIterationCount = sealedIterIdsPresent.size;
  const buildTier3Lines = (
    mode: "full" | "compact" | "minimal",
    limit: number,
  ): { lines: string[]; compacted: number; omitted: number } => {
    if (foldedIterationCount === 0 && activeTier3Candidates.length === 0) {
      return { lines: [], compacted: 0, omitted: 0 };
    }
    const lines: string[] = [
      zh ? "### [Tier 3] 全局里程碑契约摘要" : "### [Tier 3] Global Milestone Contracts",
    ];
    for (const iter of deliveredIterations) {
      if (!sealedIterIdsPresent.has(iter.id)) continue;
      const shortSha = iter.commitSha ? `, commit \`${iter.commitSha.slice(0, 7)}\`` : "";
      const summary = iter.summary ? ` — ${shortenText(iter.summary, 60)}` : "";
      lines.push(
        zh
          ? `- **[${iter.id}] ${iter.label}** (${iter.nodeIds.length} 能力${shortSha})${summary} → 存档 \`.planlens/iterations/${iter.id}.md\``
          : `- **[${iter.id}] ${iter.label}** (${iter.nodeIds.length} capabilities${shortSha})${summary} → archive \`.planlens/iterations/${iter.id}.md\``,
      );
    }
    const ordered = [...activeTier3Candidates].sort((a, b) => {
      const rank = (node: ReconciledNode): number => {
        if (node.humanState === "human_accepted") return 0;
        if (node.status === "verified") return 1;
        if (node.humanState === "ready_for_review") return 2;
        if (node.humanState === "needs_rework") return 3;
        return 4;
      };
      return rank(a) - rank(b);
    });
    const shown = ordered.slice(0, limit);
    const omitted = Math.max(0, ordered.length - shown.length);
    let compacted = 0;
    for (const n of shown) {
      const verifyTag = n.verifyCmd ? `; verify: \`${n.verifyCmd}\`` : "";
      if (mode === "full") {
        lines.push(
          `- [${n.id}] **${n.title}** — ${shortenText(n.summary, 90)} (${n.expectedFiles.length} files${verifyTag})`,
        );
      } else if (mode === "compact") {
        compacted += 1;
        lines.push(`- [${n.id}] **${n.title}** (${n.expectedFiles.length} files, ${n.humanState})`);
      } else {
        compacted += 1;
        lines.push(`- [${n.id}] ${n.title}`);
      }
    }
    if (omitted > 0) {
      lines.push(
        zh
          ? `- …另有 ${omitted} 个低优先级节点因 token 预算省略（详见 \`.planlens/blueprint.json\`）`
          : `- …${omitted} lower-priority node(s) omitted due to token budget (see \`.planlens/blueprint.json\`)`,
      );
    }
    return { lines, compacted, omitted };
  };

  // Tier 4: Anti-Hallucination & Pace-Sync Guardrails
  const tier4Lines: string[] = zh
    ? [
        "### [Tier 4] 防幻觉与步调一致护栏",
        "1. 严格遵守 Tier 1 中的红线规则与已锁定决策，不得擅自推翻或重新发明同类约定。",
        "2. 若本次修改触及任意已验收里程碑（accepted contract）的文件范围，必须重跑对应 `verifyCmd` 并在 `.planlens/evidence.json` 记录新证据。",
        "3. 若当前节点被默认挂接在无关的未细化节点（unfilled）之后，请按真实代码依赖调整 `.planlens/blueprint.json` 的 `edges`。",
        "4. 完成实现后原地完善当前蓝图节点（不要重复新增同义节点，也不要删除已验收老节点）。",
      ]
    : [
        "### [Tier 4] Anti-Hallucination & Pace-Sync Guardrails",
        "1. Honor all Tier 1 invariants and locked decisions; do not contradict or silently replace them.",
        "2. If your edits touch files owned by any accepted contract, re-run its `verifyCmd` and refresh `.planlens/evidence.json`.",
        "3. If this node was default-attached behind an unrelated unfilled node, rewire `.planlens/blueprint.json` edges to match real dependencies.",
        "4. Update the existing blueprint node in place; never duplicate nodes or remove accepted milestones.",
      ];

  const budgetTokens = config.tokenBudget;
  const assemble = (tier2: string[], tier3: string[]): { markdown: string; sections: string[] } => {
    const blocks: string[] = [tier1Lines.join("\n")];
    const sections = ["tier1_pinned"];
    if (tier2.length > 0) {
      blocks.push(tier2.join("\n"));
      sections.push("tier2_upstream_active");
    }
    if (tier3.length > 0) {
      blocks.push(tier3.join("\n"));
      sections.push("tier3_global_map");
    }
    blocks.push(tier4Lines.join("\n"));
    sections.push("tier4_guardrails");
    return { markdown: blocks.join("\n\n"), sections };
  };

  let truncated = false;
  let compactedNodeCount = 0;
  let omittedNodeCount = 0;

  let tier2 = buildTier2Lines(true);
  let t3 = buildTier3Lines("full", tier3Candidates.length);
  let result = assemble(tier2, t3.lines);
  let tokens = estimateTokens(result.markdown);

  if (tokens > budgetTokens) {
    truncated = true;
    t3 = buildTier3Lines("compact", tier3Candidates.length);
    compactedNodeCount = t3.compacted;
    omittedNodeCount = t3.omitted;
    result = assemble(tier2, t3.lines);
    tokens = estimateTokens(result.markdown);
  }

  if (tokens > budgetTokens) {
    t3 = buildTier3Lines("minimal", Math.min(tier3Candidates.length, 6));
    compactedNodeCount = t3.compacted;
    omittedNodeCount = t3.omitted;
    result = assemble(tier2, t3.lines);
    tokens = estimateTokens(result.markdown);
  }

  if (tokens > budgetTokens) {
    tier2 = buildTier2Lines(false);
    result = assemble(tier2, t3.lines);
    tokens = estimateTokens(result.markdown);
  }

  let limit = Math.min(tier3Candidates.length, 5);
  while (tokens > budgetTokens && limit > 0) {
    limit -= 1;
    t3 = buildTier3Lines("minimal", limit);
    compactedNodeCount = t3.compacted;
    omittedNodeCount = t3.omitted;
    result = assemble(tier2, t3.lines);
    tokens = estimateTokens(result.markdown);
  }

  return {
    markdown: result.markdown,
    estimatedTokens: tokens,
    budgetTokens,
    truncated,
    compactedNodeCount,
    omittedNodeCount,
    includedSections: result.sections,
    tier1Tokens,
    tier1TokenRatio,
    ...(tier1TrimmedCount > 0 ? { tier1TrimmedCount } : {}),
    ...(skippedScopedInvariantsCount > 0 ? { skippedScopedInvariantsCount } : {}),
    ...(settledHiddenCount > 0 ? { settledDecisionCount: settledHiddenCount } : {}),
    ...(foldedIterationCount > 0 ? { foldedIterationCount } : {}),
  };
}

function findLatestRequestByNode(requests: ContextRequestLike[]): Map<string, ContextRequestLike> {
  const sorted = [...requests].sort((a, b) => {
    const tA = Date.parse(a.updatedAt || a.createdAt);
    const tB = Date.parse(b.updatedAt || b.createdAt);
    if (Number.isFinite(tA) && Number.isFinite(tB) && tA !== tB) return tB - tA;
    return 0;
  });
  const map = new Map<string, ContextRequestLike>();
  for (const req of sorted) {
    const keys = new Set<string>([req.id]);
    if (req.targetNodeId) keys.add(req.targetNodeId);
    for (const key of keys) {
      if (!map.has(key)) {
        map.set(key, req);
      }
    }
  }
  return map;
}

export function buildProjectContextSnapshot(params: {
  cwd?: string;
  snapshot: WorkbenchSnapshot;
  config: ProjectContextConfig;
  requests?: ContextRequestLike[];
  targetNodeId?: string;
  dependsOnNodeIds?: string[];
  locale?: "zh" | "en";
}): ProjectContextSnapshot {
  const zh = (params.locale ?? "zh") === "zh";
  const { cwd, snapshot, config, targetNodeId, dependsOnNodeIds } = params;
  const requests = params.requests ?? [];

  const deliveredIterIds = new Set((snapshot.blueprint.iterations ?? []).map((it) => it.id));
  const promotedDecisionIds = new Set(
    config.invariants
      .filter((inv) => inv.enabled && !inv.supersededBy && inv.promotedFromDecisionId)
      .map((inv) => inv.promotedFromDecisionId!),
  );
  const lockedDecisions: ContextLockedDecision[] = [];
  for (const node of snapshot.nodes) {
    const settled = Boolean(node.iterationId && deliveredIterIds.has(node.iterationId));
    for (const a of node.assumptionStates) {
      if (!a.decision) continue;
      lockedDecisions.push({
        nodeId: node.id,
        nodeTitle: node.title,
        assumptionId: a.id,
        statement: a.statement,
        action: a.decision.action,
        ...(a.decision.selectedOption ? { selectedOption: a.decision.selectedOption } : {}),
        ...(a.decision.note ? { note: a.decision.note } : {}),
        ...(node.iterationId ? { iterationId: node.iterationId } : {}),
        ...(settled ? { settled: true } : {}),
        ...(promotedDecisionIds.has(a.id) ? { promoted: true } : {}),
      });
    }
  }

  const acceptedContracts: ContextNodeContract[] = [];
  for (const node of snapshot.nodes) {
    if (node.humanState === "human_accepted" || node.status === "verified") {
      const fresh =
        !node.evidenceStale &&
        !node.signoffStale &&
        node.findings.length === 0 &&
        node.status !== "drift_or_failed";
      acceptedContracts.push({
        nodeId: node.id,
        title: node.title,
        summary: node.summary,
        expectedFiles: node.expectedFiles,
        ...(node.verifyCmd ? { verifyCmd: node.verifyCmd } : {}),
        status: node.status,
        humanState: node.humanState,
        fresh,
      });
    }
  }

  const contextHash = computeContextHash({
    goal: snapshot.blueprint.goal,
    baseRef: snapshot.git.baseRef || snapshot.blueprint.baseRef,
    invariants: config.invariants,
    lockedDecisions,
    acceptedContracts,
    generalNotes: snapshot.review?.generalNotes,
  });

  const latestReqByNode = findLatestRequestByNode(requests);
  const activeWork: ContextActiveWorkItem[] = [];
  for (const node of snapshot.nodes) {
    if (node.humanState === "human_accepted") continue;
    const unfilled =
      node.expectedFiles.length === 0 &&
      node.matchedFiles.length === 0 &&
      node.latestEvidence === null;
    const req = latestReqByNode.get(node.id);
    const contextOutdated = Boolean(
      req?.contextHash &&
        req.contextHash !== contextHash &&
        (req.status === "running" || req.status === "dispatched"),
    );
    activeWork.push({
      nodeId: node.id,
      title: node.title,
      humanState: node.humanState,
      status: node.status,
      unfilled,
      ...(req
        ? { requestId: req.id, requestStatus: req.status, runnerLabel: req.runnerLabel }
        : {}),
      ...(req?.contextHash ? { contextHash: req.contextHash } : {}),
      contextOutdated,
    });
  }

  const compiledPacket = compileContextPacket({
    snapshot,
    config,
    lockedDecisions,
    acceptedContracts,
    activeWork,
    contextHash,
    targetNodeId,
    dependsOnNodeIds,
    locale: zh ? "zh" : "en",
  });

  // Deterministic consistency & anti-drift audit
  const issues: ContextSyncIssue[] = [];
  let score = 100;

  const staleAccepted = acceptedContracts.filter((c) => !c.fresh);
  if (staleAccepted.length > 0) {
    score -= 20;
    issues.push({
      id: "issue-stale-accepted",
      category: "stale_accepted",
      severity: "high",
      title: zh
        ? `${staleAccepted.length} 个已验收里程碑的证据已过期或出现告警`
        : `${staleAccepted.length} accepted milestone(s) have stale evidence or warnings`,
      detail: staleAccepted.map((c) => `${c.title} (${c.nodeId})`).join("、"),
      nodeIds: staleAccepted.map((c) => c.nodeId),
      remediation: zh
        ? "请先重跑对应节点的 verifyCmd 或处理诚实告警，确保老基线重新绿灯。"
        : "Re-run verifyCmd on affected accepted nodes or clear warnings before adding new work.",
    });
  }

  const outdatedItems = activeWork.filter((item) => item.contextOutdated);
  if (outdatedItems.length > 0) {
    score -= 15;
    issues.push({
      id: "issue-outdated-dispatch",
      category: "outdated_dispatch",
      severity: "high",
      title: zh
        ? `${outdatedItems.length} 个执行中任务持有旧版上下文基线`
        : `${outdatedItems.length} active dispatch(es) use an outdated context revision`,
      detail: outdatedItems
        .map((item) => `${item.title} (${item.contextHash ?? "?"} → ${contextHash})`)
        .join("、"),
      nodeIds: outdatedItems.map((item) => item.nodeId),
      remediation: zh
        ? "项目规则或决策已变更，建议同步 context-pack 并重新派发最新上下文。"
        : "Sync context-pack and re-dispatch so active agents see the latest context revision.",
    });
  }

  const reworkNodes = snapshot.nodes.filter(
    (n) => n.humanState === "needs_rework" || n.humanState === "blocked_upstream",
  );
  if (reworkNodes.length > 0) {
    score -= 15;
    issues.push({
      id: "issue-rework-active",
      category: "rework_active",
      severity: "high",
      title: zh
        ? `${reworkNodes.length} 个节点处于返工/阻塞状态`
        : `${reworkNodes.length} node(s) require rework or are blocked upstream`,
      detail: reworkNodes.map((n) => `${n.title} (${n.id})`).join("、"),
      nodeIds: reworkNodes.map((n) => n.id),
      remediation: zh
        ? "避免在未收敛的上游基础上继续叠新需求，建议先完成返工并验真。"
        : "Resolve active rework nodes before stacking more dependent requirements.",
    });
  }

  const unfilledNodes = activeWork.filter((item) => item.unfilled && item.nodeId !== targetNodeId);
  if (unfilledNodes.length > 0) {
    score -= 10;
    issues.push({
      id: "issue-unfilled-node",
      category: "unfilled_node",
      severity: "medium",
      title: zh
        ? `${unfilledNodes.length} 个待细化需求节点尚未补齐边界`
        : `${unfilledNodes.length} unfilled requirement node(s) lack file boundaries`,
      detail: unfilledNodes.map((item) => `${item.title} (${item.nodeId})`).join("、"),
      nodeIds: unfilledNodes.map((item) => item.nodeId),
      remediation: zh
        ? "细化预期文件与验证命令，并确认新需求没有误挂接在这些空壳节点后面。"
        : "Populate expectedFiles and verifyCmd, and verify new nodes do not blindly depend on unfilled nodes.",
    });
  }

  // Exact file pattern overlap across distinct nodes
  const patternOwners = new Map<string, string[]>();
  for (const node of snapshot.nodes) {
    const uniquePatterns = new Set(node.expectedFiles.map(normalizePattern).filter(Boolean));
    for (const pat of uniquePatterns) {
      const owners = patternOwners.get(pat);
      if (owners) owners.push(node.id);
      else patternOwners.set(pat, [node.id]);
    }
  }
  const overlappingEntries = Array.from(patternOwners.entries()).filter(
    ([, owners]) => owners.length >= 2,
  );
  if (overlappingEntries.length > 0) {
    score -= 8;
    const overlapNodeIds = Array.from(new Set(overlappingEntries.flatMap(([, owners]) => owners)));
    issues.push({
      id: "issue-file-overlap",
      category: "file_overlap",
      severity: "medium",
      title: zh
        ? `检测到 ${overlappingEntries.length} 处节点预期文件重叠`
        : `${overlappingEntries.length} expected file pattern(s) overlap across nodes`,
      detail: overlappingEntries
        .slice(0, 4)
        .map(([pat, owners]) => `${pat} (${owners.join(", ")})`)
        .join("；"),
      nodeIds: overlapNodeIds,
      remediation: zh
        ? "共享文件改动需明确归属并重跑关联节点验证，防止多需求互相覆盖步调。"
        : "Re-verify all nodes sharing overlapping files whenever those files change.",
    });
  }

  if (snapshot.scopeDriftFiles.length > 0) {
    score -= 10;
    issues.push({
      id: "issue-scope-drift",
      category: "scope_drift",
      severity: "medium",
      title: zh
        ? `存在 ${snapshot.scopeDriftFiles.length} 个超出蓝图范围的改动文件`
        : `${snapshot.scopeDriftFiles.length} file(s) changed outside blueprint scope`,
      detail: snapshot.scopeDriftFiles
        .slice(0, 5)
        .map((f) => f.path)
        .join("、"),
      nodeIds: [],
      remediation: zh
        ? "将计划外文件归属到对应节点或回滚，避免隐性修改脱离蓝图视野。"
        : "Assign unplanned changes to an owning node or revert them so the blueprint stays accurate.",
    });
  }

  const missingVerifyNodes = snapshot.nodes.filter(
    (n) =>
      (n.humanState === "human_accepted" ||
        n.matchedFiles.length > 0 ||
        n.latestEvidence !== null) &&
      !n.verifyCmd?.trim(),
  );
  if (missingVerifyNodes.length > 0) {
    score -= 5;
    issues.push({
      id: "issue-missing-verify",
      category: "missing_verify",
      severity: "low",
      title: zh
        ? `${missingVerifyNodes.length} 个已实现节点缺少 verifyCmd`
        : `${missingVerifyNodes.length} implemented node(s) have no verifyCmd`,
      detail: missingVerifyNodes.map((n) => `${n.title} (${n.id})`).join("、"),
      nodeIds: missingVerifyNodes.map((n) => n.id),
      remediation: zh
        ? "补充可自动执行的 verifyCmd，便于后续需求回归检验。"
        : "Declare a verifyCmd so future iterations can verify zero regressions objectively.",
    });
  }

  const enabledInvariantCount = config.invariants.filter((i) => i.enabled).length;
  if (enabledInvariantCount === 0) {
    score -= 5;
    issues.push({
      id: "issue-no-invariants",
      category: "no_invariants",
      severity: "low",
      title: zh ? "尚未配置项目红线 / 不变量规则" : "No project invariants configured yet",
      detail: zh
        ? "添加架构、安全或 UI 约定后，每次派发都会自动置顶注入给 AI。"
        : "Add architecture, UI, or quality invariants so every dispatch pins them in Tier 1.",
      nodeIds: [],
      remediation: zh
        ? "在“规则与基线”页签添加 2–5 条核心约定并保存。"
        : "Add 2–5 core rules in the Rules & Baselines tab and save.",
    });
  }

  if (compiledPacket.truncated) {
    score -= 4;
    issues.push({
      id: "issue-budget-compacted",
      category: "budget_compacted",
      severity: "low",
      title: zh
        ? "上下文包已触发分层预算压缩"
        : "Context packet triggered tiered budget compaction",
      detail: zh
        ? `已压缩 ${compiledPacket.compactedNodeCount} 个节点、省略 ${compiledPacket.omittedNodeCount} 个低优先级节点，Tier 1 红线与决策完整保留。`
        : `Compacted ${compiledPacket.compactedNodeCount} node(s) and omitted ${compiledPacket.omittedNodeCount} lower-priority node(s); Tier 1 pinned memory kept intact.`,
      nodeIds: [],
      remediation: zh
        ? "如需更详细的全局节点摘要，可在规则页上调 Token 预算。"
        : "Increase the token budget in Rules & Baselines if you want fuller Tier 3 summaries.",
    });
  }

  const enabledInvariantList = config.invariants.filter((i) => i.enabled && !i.supersededBy);
  const globalInvariantCount = enabledInvariantList.filter(
    (i) => !i.paths || i.paths.length === 0,
  ).length;
  const scopedInvariantCount = enabledInvariantList.length - globalInvariantCount;
  const activeDecisionCount = lockedDecisions.filter((d) => !d.settled || d.promoted).length;
  const settledDecisionCount = lockedDecisions.filter((d) => d.settled && !d.promoted).length;
  if (
    globalInvariantCount > 8 ||
    ((compiledPacket.tier1TokenRatio ?? 0) > 45 &&
      (globalInvariantCount > 2 || activeDecisionCount > 4))
  ) {
    score -= 5;
    issues.push({
      id: "issue-tier1-bloat",
      category: "tier1_bloat",
      severity: "low",
      title: zh
        ? `固定记忆（Tier 1）偏臃肿（${globalInvariantCount} 条全局红线，占比 ${compiledPacket.tier1TokenRatio ?? 0}%）`
        : `Pinned memory (Tier 1) is bloated (${globalInvariantCount} global rules, ${compiledPacket.tier1TokenRatio ?? 0}% of budget)`,
      detail: zh
        ? "过多的常驻红线会挤占当前上游依赖（Tier 2）的注意力预算。"
        : "Too many always-on rules compete with active upstream context (Tier 2).",
      nodeIds: [],
      remediation: zh
        ? "建议为局部规范补充 paths 路径作用域，或合并/停用过时红线。"
        : "Add path globs (`paths`) to module-specific rules or merge/disable obsolete invariants.",
    });
  }

  const clampedScore = Math.max(0, Math.min(100, score));
  const highCount = issues.filter((i) => i.severity === "high").length;
  const mediumCount = issues.filter((i) => i.severity === "medium").length;
  const status: ContextHealthReport["status"] =
    highCount > 0 || clampedScore < 60
      ? "drifted"
      : clampedScore >= 85 && issues.length <= 1 && mediumCount === 0
        ? "synced"
        : "attention";

  const contextPackPath = ".planlens/context-pack.md";
  let contextPackSynced = false;
  if (cwd) {
    const absPackPath = getContextPackPath(cwd);
    if (existsSync(absPackPath)) {
      try {
        const diskPack = readFileSync(absPackPath, "utf8");
        contextPackSynced = diskPack.includes(`Context-Rev: ${contextHash}`);
      } catch {
        contextPackSynced = false;
      }
    }
  }

  return {
    config,
    contextHash,
    contextPackPath,
    contextPackSynced,
    ...(targetNodeId ? { targetNodeId } : {}),
    lockedDecisions,
    acceptedContracts,
    activeWork,
    health: {
      score: clampedScore,
      status,
      issues,
      metrics: {
        invariantCount: config.invariants.length,
        enabledInvariantCount,
        lockedDecisionCount: lockedDecisions.length,
        acceptedContractCount: acceptedContracts.length,
        staleAcceptedCount: staleAccepted.length,
        activeWorkCount: activeWork.length,
        unfilledNodeCount: unfilledNodes.length,
        outdatedDispatchCount: outdatedItems.length,
        fileOverlapCount: overlappingEntries.length,
        scopeDriftCount: snapshot.scopeDriftFiles.length,
        globalInvariantCount,
        scopedInvariantCount,
        settledDecisionCount,
      },
    },
    compiledPacket,
  };
}

export function syncContextPackToDisk(cwd: string, contextSnapshot: ProjectContextSnapshot): void {
  atomicWriteText(
    getContextPackPath(cwd),
    `${contextSnapshot.compiledPacket.markdown.trimEnd()}\n`,
  );
}
