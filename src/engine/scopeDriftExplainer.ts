import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { getFileDiff } from "./gitInspector.js";
import type { WorkbenchSnapshot } from "./reconciler.js";
import type { RequirementRequest } from "./runners.js";

const execFileAsync = promisify(execFile);

export interface ScopeDriftCommitCause {
  sha: string;
  shortSha: string;
  subject: string;
  date: string;
  matchedReasonLine?: string;
  coChangedNodeIds: string[];
}

export interface ScopeDriftReference {
  fromFile: string;
  nodeId?: string;
  nodeTitle?: string;
}

export interface ScopeDriftExplanation {
  file: string;
  status: string;
  additions: number;
  deletions: number;
  fileRole: string;
  causedBySummary: string;
  reasonSummary: string;
  changeHighlights: string[];
  commits: ScopeDriftCommitCause[];
  referencedBy: ScopeDriftReference[];
  relatedNodes: Array<{
    nodeId: string;
    title: string;
    relation: string;
  }>;
  relatedRequest?: {
    id: string;
    title: string;
    runnerLabel: string;
    status: string;
  };
  suggestedNodeId?: string;
  suggestedNodeTitle?: string;
  suggestedReason?: string;
  diff: string;
}

async function execGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
}

function classifyFileRole(filePath: string, locale: "zh" | "en"): string {
  const norm = normalizePath(filePath);
  const base = path.posix.basename(norm);
  const lower = base.toLowerCase();
  const isZh = locale === "zh";

  if (
    lower === "agents.md" ||
    lower === "claude.md" ||
    lower === "skill.md" ||
    lower.endsWith("manifest.toml")
  ) {
    return isZh ? "Agent / 项目规范文档" : "Agent / project rules doc";
  }
  if (/(^|\/)(test|tests|__tests__)\//.test(norm) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(lower)) {
    return isZh ? "自动化测试文件" : "Automated test file";
  }
  if (
    lower === "package.json" ||
    lower === "package-lock.json" ||
    lower === ".gitignore" ||
    /^tsconfig.*\.json$/.test(lower) ||
    /\.(toml|ya?ml)$/.test(lower)
  ) {
    return isZh ? "依赖 / 项目配置" : "Config / dependency file";
  }
  if (/\.(css|scss|html)$/.test(lower)) {
    return isZh ? "样式 / 页面入口" : "Styles / page entry";
  }
  if (/\.(tsx|jsx)$/.test(lower) || (/(^|\/)ui\//.test(norm) && /\.[cm]?[jt]s$/.test(lower))) {
    return isZh ? "前端界面组件" : "Frontend UI component";
  }
  if (/\.(md|mdx|txt|rst)$/.test(lower)) {
    return isZh ? "说明 / 设计文档" : "Documentation";
  }
  if (/\.(ts|js|mjs|cjs|py|go|rs)$/.test(lower)) {
    return isZh ? "业务 / 引擎模块" : "Core / engine module";
  }
  return isZh ? "仓库文件" : "Repository file";
}

function statusLabel(status: string, locale: "zh" | "en"): string {
  const isZh = locale === "zh";
  switch (status) {
    case "added":
    case "untracked":
      return isZh ? "新增" : "added";
    case "deleted":
      return isZh ? "删除" : "deleted";
    default:
      return isZh ? "修改" : "modified";
  }
}

function dirPrefix(filePath: string): string {
  const norm = normalizePath(filePath);
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(0, idx + 1) : "";
}

function extractMatchingReasonLine(body: string, filePath: string): string | undefined {
  const base = path.posix.basename(filePath);
  const stem = base.replace(/\.[^.]+$/, "");
  const needles = [base.toLowerCase()];
  if (stem.length >= 4 && stem.toLowerCase() !== base.toLowerCase()) {
    needles.push(stem.toLowerCase());
  }

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^[-*•]\s*/, "");
    if (!line) continue;
    const lower = line.toLowerCase();
    if (needles.some((needle) => lower.includes(needle))) {
      return line.length > 200 ? `${line.slice(0, 197)}...` : line;
    }
  }
  return undefined;
}

function extractChangeHighlights(filePath: string, diff: string, locale: "zh" | "en"): string[] {
  const isZh = locale === "zh";
  if (!diff.trim()) return [];

  const highlights: string[] = [];
  const seen = new Set<string>();
  const push = (text: string) => {
    const clean = text.trim().replace(/\s+/g, " ");
    if (!clean || clean.length < 3) return;
    const capped = clean.length > 110 ? `${clean.slice(0, 107)}...` : clean;
    if (seen.has(capped)) return;
    seen.add(capped);
    highlights.push(capped);
  };

  const addedLines: string[] = [];
  const removedLines: string[] = [];
  const hunkContexts: string[] = [];

  for (const rawLine of diff.split(/\r?\n/)) {
    if (rawLine.startsWith("@@")) {
      const m = rawLine.match(/@@[^@]+@@\s*(.+)$/);
      if (m?.[1]?.trim()) {
        hunkContexts.push(m[1].trim());
      }
      continue;
    }
    if (rawLine.startsWith("+++") || rawLine.startsWith("---")) continue;
    if (rawLine.startsWith("+")) {
      addedLines.push(rawLine.slice(1));
    } else if (rawLine.startsWith("-")) {
      removedLines.push(rawLine.slice(1));
    }
  }

  const lower = filePath.toLowerCase();
  const isMd = /\.(md|mdx|txt|rst)$/.test(lower);

  const exportSymbols: string[] = [];
  const testTitles: string[] = [];
  for (const line of addedLines) {
    const symMatch = line.match(
      /^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class|interface|type)\s+(\w+)/,
    );
    if (symMatch?.[1]) {
      exportSymbols.push(symMatch[1]);
      continue;
    }
    const pyMatch = line.match(/^\s*(?:async\s+)?(?:def|class)\s+(\w+)/);
    if (pyMatch?.[1] && !pyMatch[1].startsWith("_")) {
      exportSymbols.push(pyMatch[1]);
      continue;
    }
    const testMatch = line.match(/^\s*(?:it|test|describe)\(\s*["']([^"']+)["']/);
    if (testMatch?.[1]) {
      testTitles.push(testMatch[1]);
    }
  }

  if (exportSymbols.length > 0) {
    const list = Array.from(new Set(exportSymbols)).slice(0, 5).join(", ");
    push(isZh ? `导出符号：${list}` : `Exported symbols: ${list}`);
  }
  if (testTitles.length > 0) {
    const list = Array.from(new Set(testTitles)).slice(0, 3).join(" / ");
    push(isZh ? `覆盖用例：${list}` : `Test cases: ${list}`);
  }

  if (isMd) {
    for (const ctx of hunkContexts.slice(0, 2)) {
      push(isZh ? `涉及章节：${ctx}` : `Section: ${ctx}`);
    }
  }

  if (highlights.length < 3) {
    for (const line of addedLines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("import ") || trimmed === "{" || trimmed === "}") {
        continue;
      }
      push(isZh ? `新增：${trimmed}` : `Added: ${trimmed}`);
      if (highlights.length >= 3) break;
    }
  }

  if (highlights.length < 3 && removedLines.length > 0) {
    for (const line of removedLines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("import ")) continue;
      push(isZh ? `移除/替换：${trimmed}` : `Replaced: ${trimmed}`);
      if (highlights.length >= 3) break;
    }
  }

  return highlights.slice(0, 3);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildOwnerMap(
  snapshot: WorkbenchSnapshot,
): Map<string, { nodeId: string; title: string }> {
  const map = new Map<string, { nodeId: string; title: string }>();
  for (const node of snapshot.nodes) {
    for (const f of node.matchedFiles) {
      const norm = normalizePath(f.path);
      if (!map.has(norm)) {
        map.set(norm, { nodeId: node.id, title: node.title });
      }
    }
  }
  return map;
}

export async function explainScopeDriftFile(params: {
  cwd: string;
  filePath: string;
  snapshot: WorkbenchSnapshot;
  requests?: RequirementRequest[];
  locale?: "zh" | "en";
}): Promise<ScopeDriftExplanation> {
  const { cwd, snapshot } = params;
  const locale: "zh" | "en" = params.locale === "en" ? "en" : "zh";
  const isZh = locale === "zh";
  const normFile = normalizePath(params.filePath);

  const fileInfo =
    snapshot.scopeDriftFiles.find((f) => normalizePath(f.path) === normFile) ??
    snapshot.git.files.find((f) => normalizePath(f.path) === normFile);
  const status = fileInfo?.status ?? "modified";
  const additions = fileInfo?.additions ?? 0;
  const deletions = fileInfo?.deletions ?? 0;
  const fileRole = classifyFileRole(normFile, locale);

  let diff = "";
  try {
    diff = await getFileDiff(cwd, normFile, snapshot.git.baseRef);
  } catch {
    diff = "";
  }

  const ownerByFile = buildOwnerMap(snapshot);
  const nodeTitleById = new Map(snapshot.nodes.map((n) => [n.id, n.title]));

  // 1. Commit & co-change attribution
  const commits: ScopeDriftCommitCause[] = [];
  if (snapshot.git.isGitRepo && snapshot.git.baseRef && !snapshot.git.baseRefIsLiteralHead) {
    try {
      const rawLog = await execGit(cwd, [
        "log",
        "--no-merges",
        "-n",
        "5",
        "--format=%H%x1f%s%x1f%aI%x1f%b%x1e",
        `${snapshot.git.baseRef}..HEAD`,
        "--",
        normFile,
      ]);
      const records = rawLog
        .split("\x1e")
        .map((r) => r.trim())
        .filter(Boolean)
        .slice(0, 3);

      for (const rec of records) {
        const [sha = "", subject = "", date = "", body = ""] = rec.split("\x1f");
        if (!sha) continue;
        const matchedReasonLine = extractMatchingReasonLine(body, normFile);
        const coNodeSet = new Set<string>();
        try {
          const filesOut = await execGit(cwd, ["show", "--name-only", "--pretty=format:", sha]);
          for (const changed of filesOut.split(/\r?\n/)) {
            const cNorm = normalizePath(changed.trim());
            if (!cNorm || cNorm === normFile) continue;
            const owner = ownerByFile.get(cNorm);
            if (owner) coNodeSet.add(owner.nodeId);
          }
        } catch {
          // Non-fatal
        }
        commits.push({
          sha,
          shortSha: sha.slice(0, 7),
          subject: subject.trim(),
          date: date.trim(),
          ...(matchedReasonLine ? { matchedReasonLine } : {}),
          coChangedNodeIds: Array.from(coNodeSet),
        });
      }
    } catch {
      // Non-fatal when baseRef has no history for this file (e.g. untracked)
    }
  }

  // 2. Reverse-reference / import attribution
  const referencedBy: ScopeDriftReference[] = [];
  const ext = path.posix.extname(normFile).toLowerCase();
  const isCodeFile = /\.(ts|tsx|js|jsx|mjs|cjs|py|css)$/.test(ext);
  if (isCodeFile) {
    const stem = path.posix.basename(normFile, ext);
    if (stem.length >= 2) {
      const escapedStem = escapeRegex(stem);
      const jsImportRe = new RegExp(
        `(?:from|import|require)\\s*\\(?["'][^"']*(?:^|/)${escapedStem}(?:\\.[a-z0-9]+)?["']`,
      );
      const pyImportRe = new RegExp(
        `(?:from\\s+[\\w.]*\\b${escapedStem}\\b\\s+import|import\\s+[\\w.]*\\b${escapedStem}\\b)`,
      );

      const candidates = snapshot.git.files
        .filter((f) => {
          const n = normalizePath(f.path);
          return n !== normFile && f.status !== "deleted";
        })
        .slice(0, 40);

      for (const candidate of candidates) {
        const cNorm = normalizePath(candidate.path);
        const cExt = path.posix.extname(cNorm).toLowerCase();
        if (!/\.(ts|tsx|js|jsx|mjs|cjs|py|html)$/.test(cExt)) continue;
        try {
          const raw = await readFile(path.join(cwd, cNorm), "utf8");
          const snippet = raw.slice(0, 32 * 1024);
          if (jsImportRe.test(snippet) || (cExt === ".py" && pyImportRe.test(snippet))) {
            const owner = ownerByFile.get(cNorm);
            referencedBy.push({
              fromFile: cNorm,
              ...(owner ? { nodeId: owner.nodeId, nodeTitle: owner.title } : {}),
            });
            if (referencedBy.length >= 6) break;
          }
        } catch {
          // Ignore unreadable files
        }
      }
    }
  }

  // 3. Diff highlights
  const changeHighlights = extractChangeHighlights(normFile, diff, locale);

  // 4. Related AI request (when uncommitted)
  const latestReq =
    commits.length === 0 && params.requests && params.requests.length > 0
      ? params.requests.find(
          (r) => r.status === "running" || r.status === "dispatched" || r.status === "done",
        )
      : undefined;
  const relatedRequest = latestReq
    ? {
        id: latestReq.id,
        title: latestReq.title,
        runnerLabel: latestReq.runnerLabel,
        status: latestReq.status,
      }
    : undefined;

  // 5. Score nodes & pick smart triage target
  const scoreByNode = new Map<string, { score: number; relation: string; reason: string }>();
  const bump = (nodeId: string, delta: number, relation: string, reason: string) => {
    const prev = scoreByNode.get(nodeId);
    const nextScore = (prev?.score ?? 0) + delta;
    if (!prev || delta >= 3) {
      scoreByNode.set(nodeId, { score: nextScore, relation, reason });
    } else {
      scoreByNode.set(nodeId, {
        score: nextScore,
        relation: prev.relation,
        reason: prev.reason,
      });
    }
  };

  for (const ref of referencedBy) {
    if (!ref.nodeId) continue;
    bump(
      ref.nodeId,
      5,
      isZh ? "直接引用" : "Direct import",
      isZh
        ? `「${ref.nodeTitle}」的 ${path.posix.basename(ref.fromFile)} 直接引用了此文件`
        : `${path.posix.basename(ref.fromFile)} in "${ref.nodeTitle}" directly imports this file`,
    );
  }

  for (const commit of commits) {
    for (const coNodeId of commit.coChangedNodeIds) {
      const title = nodeTitleById.get(coNodeId) ?? coNodeId;
      bump(
        coNodeId,
        3,
        isZh ? `同提交 ${commit.shortSha}` : `Same commit ${commit.shortSha}`,
        isZh
          ? `与「${title}」在同一提交 ${commit.shortSha} 中一起修改`
          : `Modified alongside "${title}" in commit ${commit.shortSha}`,
      );
    }
  }

  const fileDir = dirPrefix(normFile);
  if (fileDir) {
    for (const node of snapshot.nodes) {
      const sameDir = node.expectedFiles.some((pat) => {
        const cleanPat = normalizePath(pat).replace(/\*.*$/, "");
        return (
          cleanPat.length > 0 && (fileDir.startsWith(cleanPat) || cleanPat.startsWith(fileDir))
        );
      });
      if (sameDir) {
        bump(
          node.id,
          2,
          isZh ? "同目录模块" : "Same directory",
          isZh
            ? `与「${node.title}」位于同一目录（${fileDir}）`
            : `Located in the same directory (${fileDir}) as "${node.title}"`,
        );
      }
    }
  }

  const rankedNodes = Array.from(scoreByNode.entries())
    .sort((a, b) => b[1].score - a[1].score)
    .map(([nodeId, info]) => ({
      nodeId,
      title: nodeTitleById.get(nodeId) ?? nodeId,
      relation: info.relation,
      reason: info.reason,
      score: info.score,
    }));

  const best = rankedNodes[0] && rankedNodes[0].score >= 2 ? rankedNodes[0] : undefined;

  // 6. Compose concise causal & reason summaries
  let causedBySummary: string;
  if (commits.length > 0) {
    const primary = commits[0]!;
    const coTitles = primary.coChangedNodeIds
      .slice(0, 2)
      .map((id) => `「${nodeTitleById.get(id) ?? id}」`)
      .join(isZh ? "、" : ", ");
    if (isZh) {
      causedBySummary = `由提交 ${primary.shortSha}（${primary.subject}）引入${
        coTitles ? `，同批改动涉及${coTitles}` : ""
      }。`;
    } else {
      causedBySummary = `Introduced by commit ${primary.shortSha} (${primary.subject})${
        coTitles ? `, co-changed with ${coTitles}` : ""
      }.`;
    }
  } else if (referencedBy.length > 0) {
    const firstRef = referencedBy[0]!;
    const nodePart = firstRef.nodeTitle ? `「${firstRef.nodeTitle}」` : "";
    causedBySummary = isZh
      ? `由当前工作区未提交改动引入，被${nodePart} ${firstRef.fromFile} 直接引用。`
      : `Uncommitted working-tree change referenced by ${nodePart} ${firstRef.fromFile}.`;
  } else if (relatedRequest) {
    causedBySummary = isZh
      ? `由当前工作区未提交改动引入，最近相关派单为「${relatedRequest.title}」（${relatedRequest.runnerLabel}）。`
      : `Uncommitted working-tree change; latest AI task is "${relatedRequest.title}" (${relatedRequest.runnerLabel}).`;
  } else {
    causedBySummary = isZh
      ? "由当前工作区未提交改动引入，尚未匹配到任何蓝图节点的 expectedFiles。"
      : "Uncommitted working-tree change not yet matched by any blueprint node.";
  }

  const matchedCommitReason = commits.find((c) => c.matchedReasonLine)?.matchedReasonLine;
  let reasonSummary: string;
  if (matchedCommitReason) {
    reasonSummary = isZh
      ? `提交说明中给出的理由：${matchedCommitReason}`
      : `Reason noted in commit message: ${matchedCommitReason}`;
  } else if (referencedBy.length > 0) {
    const refNames = referencedBy
      .slice(0, 2)
      .map((r) => path.posix.basename(r.fromFile))
      .join(isZh ? "、" : ", ");
    const highlightPart = changeHighlights[0]
      ? isZh
        ? `（${changeHighlights[0]}）`
        : ` (${changeHighlights[0]})`
      : "";
    reasonSummary = isZh
      ? `作为${fileRole}，它被 ${refNames} 引用以支撑功能实现${highlightPart}。`
      : `As a ${fileRole.toLowerCase()}, it is imported by ${refNames}${highlightPart}.`;
  } else if (changeHighlights.length > 0) {
    reasonSummary = isZh
      ? `作为${fileRole}，本次${statusLabel(status, locale)}了：${changeHighlights[0]}。`
      : `As a ${fileRole.toLowerCase()}, this change ${statusLabel(status, locale)}: ${changeHighlights[0]}.`;
  } else {
    reasonSummary = isZh
      ? `作为${fileRole}，本次${statusLabel(status, locale)}了 +${additions} / -${deletions} 行。`
      : `As a ${fileRole.toLowerCase()}, ${statusLabel(status, locale)} (+${additions} / -${deletions} lines).`;
  }

  return {
    file: normFile,
    status,
    additions,
    deletions,
    fileRole,
    causedBySummary,
    reasonSummary,
    changeHighlights,
    commits,
    referencedBy,
    relatedNodes: rankedNodes.slice(0, 4).map(({ nodeId, title, relation }) => ({
      nodeId,
      title,
      relation,
    })),
    ...(relatedRequest ? { relatedRequest } : {}),
    ...(best
      ? {
          suggestedNodeId: best.nodeId,
          suggestedNodeTitle: best.title,
          suggestedReason: best.reason,
        }
      : {}),
    diff,
  };
}
