import { execFileSync } from "node:child_process";
import { type JournalEntry, readJournal } from "./journal.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import {
  checkMilestones,
  listBuiltMilestones,
  listMilestones,
  renderMilestoneIndex,
} from "./milestoneIndex.js";
import { isFinished, type ReconciledNode, type WorkbenchSnapshot } from "./reconciler.js";
import { isOwnerLesson } from "./rules.js";
import { extractAsciiTokens, extractCjkBigrams, type RequirementRequest } from "./runners.js";
import { findRequestNode, isHousekeepingRequest } from "./tasks.js";

export type RelatedMemoryKind =
  | "delivered"
  | "in_progress"
  | "rework"
  | "failed_attempt"
  | "lesson";

export interface RelatedMemoryItem {
  kind: RelatedMemoryKind;
  /** Node id, request id, or journal event id, depending on where the match came from. */
  id: string;
  origin: "node" | "request" | "journal";
  title: string;
  detail?: string;
  at?: string;
  nodeId?: string;
  score: number;
  /** The milestone was accepted later, so this failure is background rather than a warning. */
  resolved?: boolean;
  /** The files involved were committed again after this was recorded. */
  maybeOutdated?: boolean;
}

export interface RelatedMemoryQuery {
  title: string;
  body: string;
  /** The milestone and request being dispatched; they must never match themselves. */
  excludeIds?: string[];
  nodeId?: string;
  dependsOnNodeIds?: string[];
  files?: string[];
}

/**
 * On 60 requests written without seeing this code, 0.2 found 6 of 30 repeats, 0.12 finds 12 with
 * a stray hint on 5 of 30 new topics. Wording alone cannot do better, so dispatched agents also
 * get the full list of delivered milestones to judge by meaning (renderMilestoneIndex).
 */
export const MATCH_THRESHOLD = 0.12;
const FILE_MATCH_THRESHOLD = 0.08;
/** A title alone is so short that one common word would pass the threshold above. */
const MIN_SHARED_WITH_TITLE = 2;
const MAX_ITEMS = 5;

/** Words that appear in almost every request and say nothing about its subject. */
const GENERIC_TERMS = new Set([
  ..."优化 进一 一步 步优 整体 体优 希望 我希 页面 支持 增加 新增 功能 实现 可以 需要 进行 一个 能够 用户 项目 目前 现在 问题 修复".split(
    " ",
  ),
  ..."add new support feature improve update fix make use user users page project should can when from into all it is be we that this".split(
    " ",
  ),
]);

/** Small bilingual bridge; each hit adds one shared token to both sides. */
const SYNONYMS: readonly (readonly string[])[] = [
  ["dark", "暗黑", "暗色", "深色"],
  ["theme", "主题", "配色"],
  ["ui", "ux", "界面", "视觉", "美化", "样式"],
  ["login", "signin", "auth", "登录", "登陆", "鉴权"],
  ["export", "导出"],
  ["import", "导入"],
  ["search", "搜索", "检索"],
  ["performance", "slow", "性能", "卡顿"],
  ["context", "上下文"],
  ["memory", "forget", "记忆", "遗忘", "忘记"],
  ["notification", "notify", "通知"],
  ["database", "sqlite", "postgres", "数据库"],
  ["cache", "缓存"],
  ["deploy", "部署", "发布"],
  ["payment", "支付"],
  ["mobile", "移动端", "手机"],
];

function tokenize(text: string): Set<string> {
  const ascii = extractAsciiTokens(text);
  const tokens = new Set<string>();
  for (const token of [...ascii, ...extractCjkBigrams(text)]) {
    if (!GENERIC_TERMS.has(token)) tokens.add(token);
  }
  SYNONYMS.forEach((group, i) => {
    if (group.some((word) => (/^[a-z]/.test(word) ? ascii.has(word) : text.includes(word)))) {
      tokens.add(`~${i}`);
    }
  });
  return tokens;
}

function countShared(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared;
}

/** Shared tokens over the shorter side, so a brief request can match a long description. */
function overlap(a: Set<string>, b: Set<string>): number {
  return a.size === 0 || b.size === 0 ? 0 : countShared(a, b) / Math.min(a.size, b.size);
}

export function scoreRelatedText(a: string, b: string): number {
  return overlap(tokenize(a), tokenize(b));
}

function changedSince(cwd: string, files: string[], at: string): boolean {
  if (files.length === 0) return false;
  try {
    const last = execFileSync("git", ["log", "-1", "--format=%cI", "--", ...files], {
      cwd,
      encoding: "utf8",
      timeout: 3_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return last.length > 0 && Date.parse(last) > Date.parse(at);
  } catch {
    return false;
  }
}

const KIND_ORDER: Record<RelatedMemoryKind, number> = {
  failed_attempt: 0,
  rework: 1,
  lesson: 2,
  in_progress: 3,
  delivered: 4,
};

/**
 * Finds earlier work that looks like the given task. Purely lexical: results are hints
 * ("possibly related"), never grounds for blocking a dispatch.
 */
export function findRelatedMemory(params: {
  cwd: string;
  query: RelatedMemoryQuery;
  nodes: ReconciledNode[];
  requests: RequirementRequest[];
  entries: JournalEntry[];
}): RelatedMemoryItem[] {
  const { cwd, query, nodes, requests, entries } = params;
  const excluded = new Set([...(query.excludeIds ?? []), ...(query.nodeId ? [query.nodeId] : [])]);
  const linkedNodes = new Set([
    ...(query.nodeId ? [query.nodeId] : []),
    ...(query.dependsOnNodeIds ?? []),
  ]);
  const queryTokens = tokenize(`${query.title} ${query.body}`);
  const fileOwners = new Map<string, number>();
  for (const node of nodes) {
    for (const file of node.expectedFiles) fileOwners.set(file, (fileOwners.get(file) ?? 0) + 1);
  }
  // A file many milestones share says little about whether two tasks are related.
  const ownFiles = new Set((query.files ?? []).filter((file) => (fileOwners.get(file) ?? 0) <= 1));
  const items: RelatedMemoryItem[] = [];
  const filesById = new Map<string, string[]>();

  for (const node of nodes) {
    if (excluded.has(node.id)) continue;
    const score = overlap(queryTokens, tokenize(`${node.title} ${node.summary}`));
    if (score < MATCH_THRESHOLD) continue;
    items.push({
      kind: isFinished(node)
        ? "delivered"
        : node.humanSignoff?.action === "rework"
          ? "rework"
          : "in_progress",
      id: node.id,
      origin: "node",
      title: node.title,
      detail:
        node.humanSignoff?.action === "rework" && node.humanSignoff.note
          ? node.humanSignoff.note
          : node.summary,
      nodeId: node.id,
      score,
    });
  }

  for (const req of requests) {
    if (excluded.has(req.id) || isHousekeepingRequest(req) || req.status === "failed") continue;
    // Requests that became a milestone are already covered by that milestone.
    if (findRequestNode(req, nodes)) continue;
    const score = overlap(queryTokens, tokenize(`${req.title} ${req.expectedOutcome}`));
    if (score < MATCH_THRESHOLD) continue;
    items.push({
      kind: req.status === "done" ? "delivered" : "in_progress",
      id: req.id,
      origin: "request",
      title: req.title,
      detail: req.expectedOutcome,
      at: req.createdAt,
      score,
    });
  }

  for (const item of listMilestones({ nodes }, entries)) {
    if (item.inPlan || excluded.has(item.id)) continue;
    const titleTokens = tokenize(item.title);
    const score = overlap(queryTokens, titleTokens);
    if (score < MATCH_THRESHOLD) continue;
    if (countShared(queryTokens, titleTokens) < MIN_SHARED_WITH_TITLE) continue;
    items.push({
      kind: "delivered",
      id: item.recordId ?? item.id,
      origin: "journal",
      title: item.title,
      ...(item.deliveredAt ? { at: item.deliveredAt } : {}),
      nodeId: item.id,
      score,
    });
  }

  for (const entry of entries) {
    const { event } = entry;
    if (entry.retracted || (event.kind === "attempt" && event.unconfirmed)) continue;
    // Sent with the rules.
    if (isOwnerLesson(event)) continue;
    if (event.kind !== "lesson" && !(event.kind === "attempt" && event.result !== "worked")) {
      continue;
    }
    const reason = event.kind === "attempt" ? event.reason : undefined;
    const textScore = overlap(queryTokens, tokenize(`${event.text} ${reason ?? ""}`));
    const linked = event.nodeId !== undefined && linkedNodes.has(event.nodeId);
    const sharesFile = event.files.some((file) => ownFiles.has(file));
    if (!linked && textScore < (sharesFile ? FILE_MATCH_THRESHOLD : MATCH_THRESHOLD)) continue;
    filesById.set(event.id, event.files);
    items.push({
      kind: event.kind === "lesson" ? "lesson" : "failed_attempt",
      id: event.id,
      origin: "journal",
      title: event.text,
      ...(reason ? { detail: reason } : {}),
      at: event.at,
      ...(event.nodeId ? { nodeId: event.nodeId } : {}),
      score: linked ? Math.max(textScore, 1) : textScore,
      ...(entry.resolvedBy ? { resolved: true } : {}),
    });
  }

  return items
    .sort(
      (a, b) =>
        Number(a.resolved ?? false) - Number(b.resolved ?? false) ||
        KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
        b.score - a.score ||
        (b.at ?? "").localeCompare(a.at ?? ""),
    )
    .slice(0, MAX_ITEMS)
    .map((item) => {
      const files = filesById.get(item.id);
      return files && item.at && changedSince(cwd, files, item.at)
        ? { ...item, maybeOutdated: true }
        : item;
    });
}

const KIND_LABELS: Record<"zh" | "en", Record<RelatedMemoryKind, string>> = {
  zh: {
    delivered: "已做好",
    in_progress: "进行中",
    rework: "被打回",
    failed_attempt: "试过未成功",
    lesson: "经验",
  },
  en: {
    delivered: "Built",
    in_progress: "In progress",
    rework: "Sent back",
    failed_attempt: "Tried, did not work",
    lesson: "Lesson",
  },
};

/** Prompt section for a dispatch; empty when nothing useful was found. */
export function renderRelatedMemory(items: RelatedMemoryItem[], locale: "zh" | "en"): string {
  const useful = items.filter((item) => !item.resolved);
  if (useful.length === 0) return "";
  const zh = locale === "zh";
  const lines = [
    zh ? "## 可能相关的历史" : "## Possibly Related History",
    zh
      ? "> 以下是历史资料，供参考。和当前任务或规矩不一致时，以当前任务和规矩为准。"
      : "> Background from earlier work. The current task and the rules take priority.",
  ];
  for (const item of useful) {
    const label = KIND_LABELS[locale][item.kind];
    const detail = item.detail ? quoteMemoryText(item.detail, 120) : "";
    const stale = item.maybeOutdated
      ? zh
        ? "（相关文件之后改过，可能已过期）"
        : " (files changed since; may be outdated)"
      : "";
    const elsewhere =
      item.origin === "journal" && item.kind === "delivered"
        ? zh
          ? "（不在当前蓝图里）"
          : " (not in the current plan)"
        : "";
    const sep = zh ? "：" : ": ";
    const id = safeId(item.kind === "delivered" && item.nodeId ? item.nodeId : item.id);
    lines.push(
      `> - [${label}] ${quoteMemoryText(item.title)}${detail ? `${sep}${detail}` : ""}${elsewhere}${stale} (${id})`,
    );
  }
  return lines.join("\n");
}

/** What a dispatched agent is told about earlier work, ending with everything already built. */
export async function renderTaskHistory(params: {
  cwd: string;
  query: RelatedMemoryQuery;
  snapshot: Pick<WorkbenchSnapshot, "nodes" | "blueprint" | "git">;
  requests: RequirementRequest[];
  locale: "zh" | "en";
}): Promise<string> {
  const { cwd, query, snapshot, requests, locale } = params;
  const { entries } = readJournal(cwd);
  const built = await checkMilestones(
    cwd,
    listBuiltMilestones(snapshot, entries, query.nodeId),
    snapshot,
  );
  const { mappedAt } = snapshot.blueprint;
  return [
    renderRelatedMemory(
      findRelatedMemory({ cwd, query, nodes: snapshot.nodes, requests, entries }),
      locale,
    ),
    renderMilestoneIndex(built, { projectRoot: cwd, locale, mappedAt }),
  ]
    .filter(Boolean)
    .join("\n\n");
}
