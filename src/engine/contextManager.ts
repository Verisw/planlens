import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describeFinding, type FindingKind } from "./findingTexts.js";
import { matchGlob } from "./glob.js";
import { isFromRepository, ownRecords, readJournal } from "./journal.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import {
  isBuilt,
  isFinished,
  isFinishedButFailing,
  type ReconciledNode,
  type WorkbenchSnapshot,
} from "./reconciler.js";
import { cleanForbidden } from "./ruleScan.js";
import { deriveRules, isInForce, listConflicts, ownFirst, type Rule } from "./rules.js";
import { renderRules, ruleIndexLine, ruleLine, ruleMark } from "./ruleText.js";
import { atomicWriteJson, atomicWriteText, type BlueprintIteration } from "./schema.js";
import { explainCommands } from "./selfCommand.js";

export type ProjectInvariantCategory = "architecture" | "product" | "ui" | "quality" | "boundary";

export type ContextDriftPolicy = "warn" | "block";

export interface ProjectInvariant {
  id: string;
  title: string;
  rule: string;
  category: ProjectInvariantCategory;
  paths?: string[];
  /** Words, or `/patterns/`, that newly added code must not contain. */
  forbid?: string[];
  promotedFromDecisionId?: string;
  supersededBy?: string;
  enabled: boolean;
  createdAt: string;
  /** Git tracks the file it is in, so whoever wrote the repository wrote it. Never saved. */
  cameWithRepository?: true;
}

export interface ProjectContextConfig {
  version: "1";
  autoInjectOnDispatch: boolean;
  tokenBudget: number;
  driftPolicy: ContextDriftPolicy;
  invariants: ProjectInvariant[];
  updatedAt?: string;
  /** context.json exists but cannot be read; the rules above are defaults, not the project's. Never saved. */
  loadError?: string;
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
  decidedAt?: string;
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

export interface ContextSyncIssue {
  id: string;
  category: FindingKind;
  severity: "high" | "medium" | "low";
  title: string;
  /** What helps. */
  remediation: string;
  detail: string;
  nodeIds: string[];
}

export interface ContextHealthReport {
  /** drifted: something serious. The owner can have it stop new work, see `driftPolicy`. */
  status: "synced" | "attention" | "drifted";
  /** The serious ones first. */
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
  compactedNodeCount: number;
  omittedNodeCount: number;
  tier1TrimmedCount?: number;
  skippedRuleCount?: number;
  foldedIterationCount?: number;
}

export interface ProjectContextSnapshot {
  config: ProjectContextConfig;
  /** See `listUnreadableRules`. */
  unreadableRules: string[];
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

/** Bump when packet rules change, so packs written by older versions read as out of sync. */
const PACK_FORMAT_MARK = "<!-- planlens-pack:6 -->";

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
    /** Rebuilt later from today's blueprint rather than written at delivery time. */
    backfilled?: boolean;
  },
): string {
  const zh = (params.locale ?? "zh") === "zh";
  const { iteration, nodes, lockedDecisions } = params;
  const nodeIdSet = new Set(iteration.nodeIds);
  const iterNodes = nodes.filter((n) => nodeIdSet.has(n.id) || n.iterationId === iteration.id);
  const iterDecisions = lockedDecisions.filter((d) => nodeIdSet.has(d.nodeId));
  const foundIds = new Set(iterNodes.map((n) => n.id));
  const missingIds = iteration.nodeIds.filter((id) => !foundIds.has(id));
  const shortSha = iteration.commitSha ? iteration.commitSha.slice(0, 7) : "";

  const lines: string[] = [
    `# ${iteration.label} (\`${iteration.id}\`)`,
    "",
    `- **${zh ? "交付时间" : "Delivered at"}:** ${iteration.deliveredAt}`,
    ...(shortSha ? [`- **${zh ? "Commit" : "Commit"}:** \`${shortSha}\``] : []),
    `- **${zh ? "包含能力" : "Capabilities"}:** ${iterNodes.length}`,
    ...(params.backfilled
      ? [
          zh
            ? "- **事后补写：** 交付当时没有留下存档，以下内容按补写时的蓝图整理，可能与交付当时不同。"
            : "- **Backfilled:** no archive was written at delivery; this reflects the blueprint at rebuild time.",
        ]
      : []),
    ...(missingIds.length > 0
      ? [
          `- **${zh ? "蓝图中已不存在的里程碑" : "Milestones no longer in the blueprint"}:** ${missingIds.map((id) => `\`${id}\``).join(", ")}`,
        ]
      : []),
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
  atomicWriteText(
    getIterationArchivePath(cwd, iteration.id),
    maskKnownSecrets(cwd, `${lines.join("\n").trimEnd()}\n`),
  );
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

    let forbid: string[];
    try {
      forbid = cleanForbidden(entry.forbid);
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`Invalid invariants[${i}].forbid: ${reason}`);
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
      ...(forbid.length > 0 ? { forbid } : {}),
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
    const config = validateProjectContextConfig(raw);
    if (config.invariants.length === 0 || !isFromRepository(cwd, configPath)) return config;
    const invariants = config.invariants.map((item) => ({
      ...item,
      cameWithRepository: true as const,
    }));
    return { ...config, invariants };
  } catch (err: unknown) {
    return {
      ...defaultProjectContextConfig(),
      loadError: err instanceof Error ? err.message : String(err),
    };
  }
}

export function saveProjectContextConfig(cwd: string, rawConfig: unknown): ProjectContextConfig {
  const validated = validateProjectContextConfig(rawConfig);
  const stamped: ProjectContextConfig = {
    ...validated,
    updatedAt: new Date().toISOString(),
  };
  const configPath = getContextConfigPath(cwd);
  // The rules in it would be replaced by whatever little the caller could read.
  const { loadError } = loadProjectContextConfig(cwd);
  if (loadError) throw new Error(`Repair ${configPath} before saving: ${loadError}`);
  atomicWriteJson(configPath, stamped);
  return loadProjectContextConfig(cwd);
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount);
  return Math.ceil(cjkCount * 0.75 + otherCount * 0.25);
}

function computeContextHash(params: {
  goal?: string;
  baseRef?: string;
  rules: Rule[];
  acceptedContracts: ContextNodeContract[];
  generalNotes?: string;
}): string {
  const canonical = {
    goal: (params.goal ?? "").trim(),
    baseRef: (params.baseRef ?? "").trim(),
    rules: params.rules.filter(isInForce).map(ruleMark).sort(),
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

function compileContextPacket(params: {
  snapshot: WorkbenchSnapshot;
  config: ProjectContextConfig;
  unreadableRules: string[];
  /** Those in force. */
  rules: Rule[];
  /** Where the commands named in the text are to be run. */
  projectRoot: string;
  acceptedContracts: ContextNodeContract[];
  activeWork: ContextActiveWorkItem[];
  contextHash: string;
  targetNodeId?: string;
  dependsOnNodeIds?: string[];
  locale?: "zh" | "en";
}): CompiledContextPacket {
  const locale = params.locale ?? "zh";
  const zh = locale === "zh";
  const {
    snapshot,
    config,
    unreadableRules,
    rules,
    projectRoot,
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

  const scopeMatchesFiles = (rulePaths: string[], targetFiles: string[]): boolean => {
    for (const pat of rulePaths) {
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

  let relevantRules = rules;
  if (targetNodeId) {
    const scopeFiles = [targetNodeId, ...upstreamIds].flatMap((id) => {
      const node = nodeById.get(id);
      return node ? [...node.expectedFiles, ...node.matchedFiles.map((file) => file.path)] : [];
    });
    relevantRules = rules.filter(
      ({ current }) => current.paths.length === 0 || scopeMatchesFiles(current.paths, scopeFiles),
    );
  }
  const otherRules = rules.filter((rule) => !relevantRules.includes(rule));

  const shortHead = snapshot.git.headSha ? snapshot.git.headSha.slice(0, 7) : "unborn";
  const baseRef = snapshot.git.baseRef || snapshot.blueprint.baseRef || "HEAD";
  const generalNotes = snapshot.review?.generalNotes?.trim() ?? "";

  // Tier 1: what the project is, and its rules
  const tier1Head = [
    zh
      ? `### 项目和规矩（Context-Rev: ${contextHash}）`
      : `### The Project and Its Rules (Context-Rev: ${contextHash})`,
    `- **${zh ? "项目" : "Project"}:** ${snapshot.blueprint.title}`,
    `- **${zh ? "起点和现在" : "Start and Now"}:** \`baseRef=${baseRef.slice(0, 12)}\` | \`HEAD=${shortHead}\` | \`branch=${snapshot.git.branch || "(detached)"}\``,
  ];
  if (snapshot.blueprint.goal?.trim()) {
    tier1Head.push(`- **${zh ? "目标" : "Goal"}:** ${snapshot.blueprint.goal.trim()}`);
  }
  if (unreadableRules.length > 0) {
    tier1Head.push(
      zh
        ? "- ⚠️ **有的规矩读不出来，下面列的不全。改动架构或边界前先向负责人确认。**"
        : "- ⚠️ **Some rules cannot be read, so the list below is incomplete. Confirm with the owner before changing architecture or boundaries.**",
    );
  }
  if (generalNotes) {
    tier1Head.push(
      `- **${zh ? "负责人另外说的" : "The Owner Also Said"}:** ${shortenText(generalNotes, 200)}`,
    );
  }

  const tier1Budget = Math.floor(config.tokenBudget * 0.45);
  const ruleBudget = Math.max(
    tier1Budget - estimateTokens(tier1Head.join("\n")),
    Math.floor(tier1Budget / 2),
  );
  // A decision made in another milestone may still matter here, so its title is shown too, and has
  // some room before the full text of the other rules takes all of it.
  const otherLines = [...otherRules]
    .reverse()
    .sort(ownFirst)
    .map((rule) => `- ${ruleIndexLine(rule, locale)}`);
  const room =
    ruleBudget - Math.min(estimateTokens(otherLines.join("\n")), Math.floor(ruleBudget / 5));
  const layout = { locale, isForFiles: targetNodeId !== undefined };
  const allRulesText = renderRules(relevantRules, { ...layout, maxChars: Infinity });
  const allRulesTokens = estimateTokens(allRulesText);
  const rulesText =
    allRulesTokens <= room
      ? allRulesText
      : renderRules(relevantRules, {
          ...layout,
          maxChars: Math.floor((allRulesText.length * room) / allRulesTokens),
        });
  const tier1TrimmedCount = relevantRules.filter(
    (rule) => !rulesText.includes(ruleLine(rule, locale)),
  ).length;
  const tier1Lines = [...tier1Head];
  if (rulesText) tier1Lines.push("", rulesText);
  const otherTitles: string[] = [];
  let titleBudget = ruleBudget - estimateTokens(rulesText);
  for (const line of otherLines) {
    titleBudget -= estimateTokens(line);
    if (titleBudget < 0) break;
    otherTitles.push(line);
  }
  const skippedRuleCount = otherRules.length - otherTitles.length;
  if (otherRules.length > 0) {
    tier1Lines.push(
      "",
      zh
        ? `另有 ${otherRules.length} 条规矩只管别的文件。要改到这个里程碑以外的文件，先运行 \`rule show --for "<文件>"\` 看全文。`
        : `${otherRules.length} more rule(s) are about other files. Before you edit files outside this milestone, read them with \`rule show --for "<file>"\`.`,
      ...otherTitles,
    );
    if (otherTitles.length > 0 && skippedRuleCount > 0) {
      tier1Lines.push(
        zh ? `（还有 ${skippedRuleCount} 条没列出）` : `(${skippedRuleCount} more not listed)`,
      );
    }
  }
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
        isFinishedButFailing(item) ||
        item.unfilled),
  );

  /** Or whoever builds on it would take it for granted. */
  const lackOf = ({ missing }: ReconciledNode): string =>
    missing ? `${zh ? " 还差：" : " Still missing: "}${shortenText(missing, 100)}` : "";

  const buildTier2Lines = (includeDeltas: boolean): string[] => {
    if (tier2UpstreamNodes.length === 0 && tier2ActiveSiblings.length === 0) {
      return [];
    }
    const lines: string[] = [
      zh ? "### 它依赖的，和同时在做的" : "### What It Builds On, and What Else Is Under Way",
    ];
    for (const n of tier2UpstreamNodes) {
      lines.push(
        `- **[${n.id}] ${n.title}** (${n.humanState}/${n.status}): ${shortenText(n.summary, 140)}${lackOf(n)}`,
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
          ? "**同时在做的（别去改它们的文件，也别当它们已经做好了）：**"
          : "**Also under way (stay out of their files, and do not take them for finished):**",
      );
      for (const s of tier2ActiveSiblings) {
        const tag = s.unfilled
          ? zh
            ? "还没写清楚要改哪些文件"
            : "does not say yet which files it changes"
          : isFinishedButFailing(s)
            ? zh
              ? "做好了，但现在没过检查"
              : "finished, but its check fails now"
            : s.humanState;
        const staleFlag = s.contextOutdated
          ? zh
            ? "（拿到的是旧规矩）"
            : " (went out with older rules)"
          : "";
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
    const lines: string[] = [zh ? "### 其他里程碑" : "### Other Milestones"];
    for (const iter of deliveredIterations) {
      if (!sealedIterIdsPresent.has(iter.id)) continue;
      const shortSha = iter.commitSha ? `, commit \`${iter.commitSha.slice(0, 7)}\`` : "";
      const summary = iter.summary ? ` — ${shortenText(iter.summary, 60)}` : "";
      lines.push(
        zh
          ? `- **[${iter.id}] ${iter.label}** (${iter.nodeIds.length} 个里程碑${shortSha})${summary} → 存档 \`.planlens/iterations/${iter.id}.md\``
          : `- **[${iter.id}] ${iter.label}** (${iter.nodeIds.length} milestones${shortSha})${summary} → archive \`.planlens/iterations/${iter.id}.md\``,
      );
    }
    const ordered = [...activeTier3Candidates].sort((a, b) => {
      const rank = (node: ReconciledNode): number => {
        if (node.humanState === "human_accepted") return 0;
        if (node.status === "verified") return 1;
        if (node.humanState === "ready_for_review") return 2;
        if (node.humanState === "needs_rework") return 3;
        // There can be many of them, and what is being built says more about a task.
        return node.humanState === "existing" ? 5 : 4;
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
          `- [${n.id}] **${n.title}** — ${shortenText(n.summary, 90)}${lackOf(n)} (${n.expectedFiles.length} files${verifyTag})`,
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
          ? `- …另有 ${omitted} 个放不下，见 \`.planlens/blueprint.json\``
          : `- …${omitted} more did not fit, see \`.planlens/blueprint.json\``,
      );
    }
    return { lines, compacted, omitted };
  };

  const workLines: string[] = zh
    ? [
        "### 动手时",
        "1. 照上面的规矩做，不要自己推翻或另立一套。负责人当前的要求和规矩不一致时，按负责人当前的要求做；如果是长期改变，就更新那条规矩。",
        "2. 改到做好的里程碑或已有的功能时，把它的检查和例子再跑一遍：`verify <编号>`。",
        "3. 这个里程碑在计划里排在一个不相干的后面时，按代码里真正的依赖改 `.planlens/blueprint.json` 的 `edges`。",
        "4. 做完以后，在计划里原来那个里程碑上补充内容；不要另加一个意思一样的，也不要删掉做好的。",
      ]
    : [
        "### While You Work",
        "1. Follow the rules above; do not overrule them or invent your own. If the owner now asks for something else, do that, and update the rule when the change is meant to last.",
        "2. When you change files of finished work, or of what the project already has, run its check and its examples again: `verify <id>`.",
        "3. If the plan puts this milestone behind one it has nothing to do with, change `edges` in `.planlens/blueprint.json` to what the code really depends on.",
        "4. When you are done, complete this milestone in the plan. Do not add another one that means the same, and do not remove finished ones.",
      ];

  const budgetTokens = config.tokenBudget;
  const assemble = (tier2: string[], tier3: string[]): string =>
    [tier1Lines, tier2, tier3, workLines]
      .filter((lines) => lines.length > 0)
      .map((lines) => lines.join("\n"))
      .join("\n\n");

  let truncated = false;
  let compactedNodeCount = 0;
  let omittedNodeCount = 0;

  let tier2 = buildTier2Lines(true);
  let t3 = buildTier3Lines("full", tier3Candidates.length);
  let markdown = assemble(tier2, t3.lines);
  let tokens = estimateTokens(markdown);

  if (tokens > budgetTokens) {
    truncated = true;
    t3 = buildTier3Lines("compact", tier3Candidates.length);
    compactedNodeCount = t3.compacted;
    omittedNodeCount = t3.omitted;
    markdown = assemble(tier2, t3.lines);
    tokens = estimateTokens(markdown);
  }

  if (tokens > budgetTokens) {
    t3 = buildTier3Lines("minimal", Math.min(tier3Candidates.length, 6));
    compactedNodeCount = t3.compacted;
    omittedNodeCount = t3.omitted;
    markdown = assemble(tier2, t3.lines);
    tokens = estimateTokens(markdown);
  }

  if (tokens > budgetTokens) {
    tier2 = buildTier2Lines(false);
    markdown = assemble(tier2, t3.lines);
    tokens = estimateTokens(markdown);
  }

  let limit = Math.min(tier3Candidates.length, 5);
  while (tokens > budgetTokens && limit > 0) {
    limit -= 1;
    t3 = buildTier3Lines("minimal", limit);
    compactedNodeCount = t3.compacted;
    omittedNodeCount = t3.omitted;
    markdown = assemble(tier2, t3.lines);
    tokens = estimateTokens(markdown);
  }

  // On top of the budget, see `explainCommands`.
  const howToRun = explainCommands(markdown, projectRoot, locale);
  return {
    markdown: `${markdown}\n\n${howToRun}`,
    estimatedTokens: tokens + estimateTokens(howToRun),
    budgetTokens,
    truncated,
    compactedNodeCount,
    omittedNodeCount,
    ...(tier1TrimmedCount > 0 ? { tier1TrimmedCount } : {}),
    ...(skippedRuleCount > 0 ? { skippedRuleCount } : {}),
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

/** Files that hold rules and cannot be read. Work sent out now would silently miss those rules. */
export function listUnreadableRules(cwd: string, config: ProjectContextConfig): string[] {
  const { readError } = readJournal(cwd);
  return [
    ...(config.loadError ? [`.planlens/context.json: ${config.loadError}`] : []),
    ...(readError ? [readError] : []),
  ];
}

/** `about` is the milestones it is about, and names them where there is no other `detail`. */
type Report = (
  kind: FindingKind,
  severity: ContextSyncIssue["severity"],
  found: { about?: Array<{ id: string; title: string }>; detail?: string },
) => void;

/** Checks on the memory files themselves: silent damage here is how projects forget. */
function auditMemoryFiles(
  cwd: string,
  config: ProjectContextConfig,
  iterations: BlueprintIteration[],
  rules: Rule[],
  { report, zh }: { report: Report; zh: boolean },
): void {
  const list = (names: string[]) => names.join(zh ? "、" : ", ");
  if (config.loadError) {
    report("config_unreadable", "high", { detail: `.planlens/context.json: ${config.loadError}` });
  }
  const { readError, badLineCount } = readJournal(cwd);
  if (readError || badLineCount > 0) {
    const lines = zh ? `${badLineCount} 行坏了，已跳过` : `${badLineCount} damaged line(s) skipped`;
    // Rules live in the journal: when none of it can be read, they are all missing.
    report("journal_unreadable", readError ? "high" : "medium", { detail: readError ?? lines });
  }
  const disputed = rules.filter((rule) => listConflicts(rule).length > 0);
  if (disputed.length > 0) {
    const versionsOf = (rule: Rule) => listConflicts(rule).map(({ text }) => text);
    const detail = disputed.map((rule) => `${rule.label} (${versionsOf(rule).join(" / ")})`);
    report("rule_conflict", "medium", { detail: list(detail) });
  }
  const unarchived = iterations.filter(({ id }) => !existsSync(getIterationArchivePath(cwd, id)));
  if (unarchived.length > 0) {
    report("archive_missing", "low", { detail: list(unarchived.map(({ label }) => label)) });
  }
  const stateDir = path.join(cwd, ".planlens");
  const backups = existsSync(stateDir)
    ? readdirSync(stateDir).filter((name) => name.includes(".corrupt-"))
    : [];
  if (backups.length > 0) {
    report("state_backup", "low", { detail: list(backups.map((name) => `.planlens/${name}`)) });
  }
}

export function buildProjectContextSnapshot(params: {
  /** Undefined only for the demo, which has no project folder. Without it no recorded rule is read. */
  cwd: string | undefined;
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

  const unreadableRules = cwd ? listUnreadableRules(cwd, config) : [];
  const events = cwd ? readJournal(cwd).events : [];
  const allRules = deriveRules({
    events,
    ownEvents: cwd ? ownRecords(cwd, events) : undefined,
    invariants: config.invariants,
    blueprint: snapshot.blueprint,
    review: snapshot.review,
    locale: zh ? "zh" : "en",
  });
  const rules = allRules.filter(isInForce);
  const lockedDecisions: ContextLockedDecision[] = [];
  for (const node of snapshot.nodes) {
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
        ...(a.decision.decidedAt ? { decidedAt: a.decision.decidedAt } : {}),
        ...(node.iterationId ? { iterationId: node.iterationId } : {}),
      });
    }
  }

  const acceptedContracts: ContextNodeContract[] = [];
  for (const node of snapshot.nodes) {
    if (isBuilt(node)) {
      // A delivered milestone can count as verified without a result.
      const fresh = node.status === "verified" && node.latestEvidence !== null;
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
    rules,
    acceptedContracts,
    generalNotes: snapshot.review?.generalNotes,
  });

  const latestReqByNode = findLatestRequestByNode(requests);
  const activeWork: ContextActiveWorkItem[] = [];
  for (const node of snapshot.nodes) {
    if (isFinished(node) && !isFinishedButFailing(node)) continue;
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
    unreadableRules,
    rules,
    projectRoot: cwd ?? ".",
    acceptedContracts,
    activeWork,
    contextHash,
    targetNodeId,
    dependsOnNodeIds,
    locale: zh ? "zh" : "en",
  });

  const locale = zh ? "zh" : "en";
  const issues: ContextSyncIssue[] = [];
  const list = (names: string[]) => names.join(zh ? "、" : ", ");
  const report: Report = (kind, severity, { about = [], detail }) => {
    const named = detail ?? list(about.map(({ id, title }) => `${title} (${id})`));
    const { title, help } = describeFinding(kind, locale, { count: about.length, detail: named });
    issues.push({
      ...{ id: `issue-${kind}`, category: kind, severity, title, remediation: help },
      ...{ detail: named, nodeIds: about.map(({ id }) => id) },
    });
  };
  const { nodes, blueprint, codeGap, scopeDriftFiles } = snapshot;
  if (cwd) auditMemoryFiles(cwd, config, blueprint.iterations ?? [], allRules, { report, zh });

  const failing = nodes.filter(isFinishedButFailing);
  if (failing.length > 0) report("finished_failing", "high", { about: failing });

  if (codeGap) {
    const { reason, files } = codeGap;
    report("code_unreadable", reason ? "high" : "low", { detail: reason ?? list(files) });
  }

  // An outdated result that will be replaced by itself is nothing to act on.
  const staleAccepted = nodes.filter(
    (node) =>
      isFinished(node) &&
      !isFinishedButFailing(node) &&
      node.evidenceStale &&
      !node.needsAutoReverify &&
      node.checks?.level !== "elsewhere",
  );
  if (staleAccepted.length > 0) report("stale_accepted", "high", { about: staleAccepted });

  const asNodes = (items: ContextActiveWorkItem[]) =>
    items.map(({ nodeId, title }) => ({ id: nodeId, title }));
  const outdated = asNodes(activeWork.filter((item) => item.contextOutdated));
  if (outdated.length > 0) report("outdated_dispatch", "high", { about: outdated });

  const sentBack = nodes.filter(
    ({ humanState }) => humanState === "needs_rework" || humanState === "blocked_upstream",
  );
  if (sentBack.length > 0) report("rework_active", "high", { about: sentBack });

  const unfilled = asNodes(
    activeWork.filter((item) => item.unfilled && item.nodeId !== targetNodeId),
  );
  if (unfilled.length > 0) report("unfilled_node", "medium", { about: unfilled });

  const ownersOf = new Map<string, ReconciledNode[]>();
  for (const node of nodes) {
    for (const pattern of new Set(node.expectedFiles.map(normalizePattern).filter(Boolean))) {
      ownersOf.set(pattern, [...(ownersOf.get(pattern) ?? []), node]);
    }
  }
  const shared = [...ownersOf].filter(([, owners]) => owners.length > 1);
  if (shared.length > 0) {
    const named = shared
      .slice(0, 4)
      .map(([pattern, owners]) => `${pattern} (${list(owners.map(({ title }) => title))})`);
    const about = nodes.filter((node) => shared.some(([, owners]) => owners.includes(node)));
    report("file_overlap", "medium", { about, detail: named.join(zh ? "；" : "; ") });
  }

  if (scopeDriftFiles.length > 0) {
    const names = scopeDriftFiles.slice(0, 5).map((file) => file.path);
    report("scope_drift", "medium", { detail: list(names) });
  }

  const unchecked = nodes.filter(
    (node) =>
      node.humanState !== "existing" &&
      (node.humanState === "human_accepted" ||
        node.matchedFiles.length > 0 ||
        node.latestEvidence !== null) &&
      !node.verifyCmd?.trim(),
  );
  if (unchecked.length > 0) report("missing_verify", "low", { about: unchecked });
  if (compiledPacket.tier1TrimmedCount) report("tier1_trimmed", "low", {});
  if (compiledPacket.truncated) report("budget_compacted", "low", {});

  const rank = { high: 0, medium: 1, low: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
  const status =
    issues[0]?.severity === "high" ? "drifted" : issues.length > 0 ? "attention" : "synced";

  const contextPackPath = ".planlens/context-pack.md";
  let contextPackSynced = false;
  if (cwd) {
    const absPackPath = getContextPackPath(cwd);
    if (existsSync(absPackPath)) {
      try {
        const diskPack = readFileSync(absPackPath, "utf8");
        contextPackSynced =
          diskPack.includes(`Context-Rev: ${contextHash}`) && diskPack.includes(PACK_FORMAT_MARK);
      } catch {
        contextPackSynced = false;
      }
    }
  }

  return {
    config,
    unreadableRules,
    contextHash,
    contextPackPath,
    contextPackSynced,
    ...(targetNodeId ? { targetNodeId } : {}),
    lockedDecisions,
    acceptedContracts,
    activeWork,
    health: {
      status,
      issues,
      metrics: {
        ruleCount: rules.length,
        lockedDecisionCount: lockedDecisions.length,
        acceptedContractCount: acceptedContracts.length,
      },
    },
    compiledPacket,
  };
}

export function syncContextPackToDisk(cwd: string, contextSnapshot: ProjectContextSnapshot): void {
  if (contextSnapshot.unreadableRules.length > 0) {
    // The pack on disk may be the last readable copy of the project's rules.
    throw new Error(
      `Some rules cannot be read; kept the existing context pack (${contextSnapshot.unreadableRules.join("; ")})`,
    );
  }
  atomicWriteText(
    getContextPackPath(cwd),
    maskKnownSecrets(
      cwd,
      `${contextSnapshot.compiledPacket.markdown.trimEnd()}\n\n${PACK_FORMAT_MARK}\n`,
    ),
  );
}
