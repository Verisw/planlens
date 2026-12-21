import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { WorkbenchSnapshot } from "./reconciler.js";

const execFileAsync = promisify(execFile);

export interface DeliveryFileChange {
  path: string;
  status: string;
}

export interface DeliveryStatus {
  branch: string;
  headSha: string;
  baseRef: string;
  totalNodes: number;
  acceptedCount: number;
  verifiedCount: number;
  verifiableCount: number;
  pendingDecisionCount: number;
  reworkCount: number;
  scopeDriftCount: number;
  warningsCount: number;
  uncommittedFiles: DeliveryFileChange[];
  aheadCommitCount: number;
  readyToDeliver: boolean;
  blockers: string[];
  suggestedCommitMessage: string;
  deliverySummaryMarkdown: string;
}

function isPlanlensInternal(filePath: string): boolean {
  const normalized = filePath
    .replace(/\\/g, "/")
    .replace(/^"+|"+$/g, "")
    .replace(/^(?:\.\/)+/, "");
  return normalized === ".planlens" || normalized.startsWith(".planlens/");
}

async function execGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

function parsePorcelainStatus(output: string): DeliveryFileChange[] {
  const changes: DeliveryFileChange[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    if (rawLine.length < 4) continue;
    const statusCode = rawLine.slice(0, 2).trim() || "M";
    let filePath = rawLine.slice(3).trim();
    const arrowIdx = filePath.indexOf(" -> ");
    if (arrowIdx >= 0) {
      filePath = filePath.slice(arrowIdx + 4).trim();
    }
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1);
    }
    if (!filePath || isPlanlensInternal(filePath)) continue;
    changes.push({ path: filePath, status: statusCode });
  }
  return changes;
}

function buildSuggestedCommitMessage(
  cwd: string,
  snapshot: WorkbenchSnapshot,
  locale: "zh" | "en" = "zh",
): string {
  const isZh = locale === "zh";
  const scope = path.basename(cwd).replace(/[^a-zA-Z0-9_-]/g, "") || "app";
  const accepted = snapshot.nodes.filter((n) => n.humanState === "human_accepted");
  const targetNodes =
    accepted.length > 0
      ? accepted
      : snapshot.nodes.filter(
          (n) =>
            n.matchedFiles.length > 0 ||
            n.humanState === "ready_for_review" ||
            n.humanState === "in_progress",
        );

  if (targetNodes.length === 0) {
    return `feat(${scope}): ${snapshot.blueprint.title}`;
  }

  const headlineTitles = targetNodes
    .slice(0, 3)
    .map((n) => n.title)
    .join(isZh ? "、" : ", ");
  const suffix =
    targetNodes.length > 3
      ? isZh
        ? ` 等 ${targetNodes.length} 项`
        : ` & ${targetNodes.length - 3} more`
      : "";
  const lines = [`feat(${scope}): ${headlineTitles}${suffix}`, ""];
  for (const node of targetNodes.slice(0, 8)) {
    lines.push(`- ${node.title}: ${node.summary}`);
  }
  return lines.join("\n");
}

function buildDeliverySummaryMarkdown(
  snapshot: WorkbenchSnapshot,
  statusMeta: {
    branch: string;
    baseRef: string;
    aheadCommitCount: number;
    acceptedCount: number;
    verifiedCount: number;
    verifiableCount: number;
    uncommittedFiles: DeliveryFileChange[];
  },
  locale: "zh" | "en",
): string {
  const isZh = locale === "zh";
  const lines: string[] = [`## ${snapshot.blueprint.title}`, ""];
  if (snapshot.blueprint.goal?.trim()) {
    lines.push(
      isZh
        ? `> **目标：** ${snapshot.blueprint.goal.trim()}`
        : `> **Goal:** ${snapshot.blueprint.goal.trim()}`,
      "",
    );
  }
  lines.push(
    isZh
      ? `- **分支：** \`${statusMeta.branch || "(detached)"}\`（相对基准 \`${statusMeta.baseRef.slice(0, 8)}\` 领先 ${statusMeta.aheadCommitCount} 个提交）`
      : `- **Branch:** \`${statusMeta.branch || "(detached)"}\` (${statusMeta.aheadCommitCount} commit(s) ahead of \`${statusMeta.baseRef.slice(0, 8)}\`)`,
    isZh
      ? `- **人工验收：** ${statusMeta.acceptedCount}/${snapshot.nodes.length}`
      : `- **Human Sign-off:** ${statusMeta.acceptedCount}/${snapshot.nodes.length}`,
    isZh
      ? `- **自动化验证：** ${statusMeta.verifiedCount}/${snapshot.nodes.length}（${statusMeta.verifiableCount} 个节点配置了验证命令）`
      : `- **Automated Verification:** ${statusMeta.verifiedCount}/${snapshot.nodes.length} (${statusMeta.verifiableCount} verifiable)`,
    isZh
      ? `- **工作区未提交文件：** ${statusMeta.uncommittedFiles.length}`
      : `- **Uncommitted Workspace Files:** ${statusMeta.uncommittedFiles.length}`,
    "",
    isZh ? "### 交付能力清单" : "### Delivered Milestones",
  );

  for (const node of snapshot.nodes) {
    const icon =
      node.humanState === "human_accepted"
        ? "✅"
        : node.humanState === "ready_for_review"
          ? "🟡"
          : node.humanState === "needs_rework"
            ? "🔴"
            : "⏳";
    lines.push(`- ${icon} **${node.title}** — ${node.summary}`);
    if (node.behaviorDeltas && node.behaviorDeltas.length > 0) {
      for (const delta of node.behaviorDeltas.slice(0, 2)) {
        lines.push(`  - ${delta}`);
      }
    }
  }
  lines.push("");
  return lines.join("\n");
}

export async function getDeliveryStatus(
  cwd: string,
  snapshot: WorkbenchSnapshot,
  locale: "zh" | "en" = "zh",
): Promise<DeliveryStatus> {
  const isZh = locale === "zh";
  const totalNodes = snapshot.nodes.length;
  const acceptedCount = snapshot.nodes.filter((n) => n.humanState === "human_accepted").length;
  const verifiedCount = snapshot.nodes.filter((n) => n.status === "verified").length;
  const verifiableCount = snapshot.nodes.filter((n) => Boolean(n.verifyCmd?.trim())).length;
  const pendingDecisionCount = snapshot.summary.pendingAssumptionsCount;
  const reworkCount = snapshot.summary.needsReworkCount ?? 0;
  const scopeDriftCount = snapshot.summary.scopeDriftCount;
  const warningsCount = snapshot.summary.warningsCount;

  let uncommittedFiles: DeliveryFileChange[] = [];
  let aheadCommitCount = 0;

  if (snapshot.git.isGitRepo) {
    try {
      const porcelain = await execGit(cwd, ["status", "--porcelain", "--untracked-files=all"]);
      uncommittedFiles = parsePorcelainStatus(porcelain);
    } catch {
      uncommittedFiles = [];
    }

    const baseRef = snapshot.git.baseRef;
    if (baseRef && baseRef !== "HEAD" && !snapshot.git.baseRefIsLiteralHead) {
      try {
        const countRaw = await execGit(cwd, ["rev-list", "--count", `${baseRef}..HEAD`]);
        const parsed = Number.parseInt(countRaw.trim(), 10);
        if (Number.isFinite(parsed) && parsed >= 0) {
          aheadCommitCount = parsed;
        }
      } catch {
        aheadCommitCount = 0;
      }
    }
  }

  const blockers: string[] = [];
  if (totalNodes === 0) {
    blockers.push(isZh ? "蓝图尚无任何节点，请先创建或整理蓝图。" : "Blueprint has no nodes yet.");
  }
  if (acceptedCount < totalNodes) {
    const remaining = totalNodes - acceptedCount;
    blockers.push(
      isZh
        ? `仍有 ${remaining} 个节点尚未完成人工验收（${acceptedCount}/${totalNodes}）。`
        : `${remaining} node(s) still await human sign-off (${acceptedCount}/${totalNodes}).`,
    );
  }
  if (pendingDecisionCount > 0) {
    blockers.push(
      isZh
        ? `仍有 ${pendingDecisionCount} 个待拍板假设未处理。`
        : `${pendingDecisionCount} pending assumption(s) need decisions.`,
    );
  }
  if (reworkCount > 0) {
    blockers.push(
      isZh ? `仍有 ${reworkCount} 个节点处于返工状态。` : `${reworkCount} node(s) require rework.`,
    );
  }
  if (warningsCount > 0) {
    blockers.push(
      isZh
        ? `诚实扫描发现 ${warningsCount} 项占位/告警。`
        : `${warningsCount} honesty warning(s) remain.`,
    );
  }
  if (scopeDriftCount > 0) {
    blockers.push(
      isZh
        ? `存在 ${scopeDriftCount} 个未纳入蓝图的计划外改动。`
        : `${scopeDriftCount} out-of-scope file(s) need triage.`,
    );
  }

  const readyToDeliver =
    totalNodes > 0 &&
    acceptedCount === totalNodes &&
    pendingDecisionCount === 0 &&
    reworkCount === 0 &&
    warningsCount === 0 &&
    scopeDriftCount === 0;

  return {
    branch: snapshot.git.branch,
    headSha: snapshot.git.headSha,
    baseRef: snapshot.git.baseRef,
    totalNodes,
    acceptedCount,
    verifiedCount,
    verifiableCount,
    pendingDecisionCount,
    reworkCount,
    scopeDriftCount,
    warningsCount,
    uncommittedFiles,
    aheadCommitCount,
    readyToDeliver,
    blockers,
    suggestedCommitMessage: buildSuggestedCommitMessage(cwd, snapshot, locale),
    deliverySummaryMarkdown: buildDeliverySummaryMarkdown(
      snapshot,
      {
        branch: snapshot.git.branch,
        baseRef: snapshot.git.baseRef,
        aheadCommitCount,
        acceptedCount,
        verifiedCount,
        verifiableCount,
        uncommittedFiles,
      },
      locale,
    ),
  };
}

/**
 * Stage all workspace changes EXCLUDING `.planlens/` and create a local commit.
 * NEVER pushes or merges to main/remote.
 */
export async function commitLocalDelivery(
  cwd: string,
  message: string,
): Promise<{
  ok: boolean;
  commitSha?: string;
  message?: string;
  error?: string;
}> {
  const trimmed = message.trim();
  if (!trimmed) {
    return { ok: false, error: "Commit message must not be empty" };
  }

  try {
    try {
      await execGit(cwd, ["add", "--all", "--", ".", ":!.planlens"]);
    } catch {
      await execGit(cwd, ["add", "-A"]);
      try {
        await execGit(cwd, ["reset", "-q", "--", ".planlens"]);
      } catch {
        // Ignore when .planlens is untracked/ignored or empty
      }
    }

    const staged = (await execGit(cwd, ["diff", "--cached", "--name-only"]))
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !isPlanlensInternal(line));

    if (staged.length === 0) {
      return {
        ok: false,
        error: "No uncommitted workspace changes to commit (excluding .planlens/)",
      };
    }

    await execGit(cwd, ["commit", "-m", trimmed]);
    const commitSha = (await execGit(cwd, ["rev-parse", "HEAD"])).trim();
    return { ok: true, commitSha, message: trimmed };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, error: detail };
  }
}
