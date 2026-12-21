import type { WorkbenchSnapshot } from "./reconciler.js";
import type { ReviewDecision } from "./schema.js";

export type FeedbackLocale = "en" | "zh";

function collectActiveDecisions(snapshot: WorkbenchSnapshot): ReviewDecision[] {
  const byId = new Map<string, ReviewDecision>();
  for (const node of snapshot.nodes) {
    for (const assumption of node.assumptionStates) {
      if (assumption.decision) {
        byId.set(assumption.id, assumption.decision);
      }
    }
  }
  return Array.from(byId.values());
}

function formatReworkDetailLine(
  detail: NonNullable<WorkbenchSnapshot["nodes"][number]["reworkDetails"]>[number],
  zh: boolean,
): string {
  const noteSuffix = detail.note?.trim() ? `：${detail.note.trim()}` : "";
  const noteSuffixEn = detail.note?.trim() ? `: ${detail.note.trim()}` : "";
  switch (detail.kind) {
    case "signoff":
      return zh ? `人工打回返工${noteSuffix}` : `Sign-off rework${noteSuffixEn}`;
    case "override":
      return zh
        ? `改选方案「${detail.assumptionId ?? ""}」${detail.selectedOption ? ` -> ${detail.selectedOption}` : ""}${noteSuffix}`
        : `Assumption "${detail.assumptionId ?? ""}" overridden${detail.selectedOption ? ` -> ${detail.selectedOption}` : ""}${noteSuffixEn}`;
    case "reject":
      return zh
        ? `驳回假设「${detail.assumptionId ?? ""}」${noteSuffix}`
        : `Assumption "${detail.assumptionId ?? ""}" rejected${noteSuffixEn}`;
    case "upstream":
      return zh
        ? `因上游「${detail.sourceNodeTitle}」需返工${noteSuffix}`
        : `Upstream "${detail.sourceNodeTitle}" (${detail.sourceNodeId}) requires rework${noteSuffixEn}`;
  }
}

export function formatReviewFeedback(
  snapshot: WorkbenchSnapshot,
  locale: FeedbackLocale = "zh",
): string {
  const zh = locale === "zh";
  const lines: string[] = [];

  lines.push(
    zh
      ? `# PlanLens 评审反馈：${snapshot.blueprint.title}`
      : `# PlanLens Review Feedback: ${snapshot.blueprint.title}`,
  );
  lines.push("");
  lines.push(
    zh
      ? `- **蓝图版本：** ${snapshot.blueprint.version} | **整体状态：** ${snapshot.overallStatus}`
      : `- **Blueprint version:** ${snapshot.blueprint.version} | **Overall status:** ${snapshot.overallStatus}`,
  );
  if (snapshot.git.isGitRepo) {
    const shortHead = snapshot.git.headSha ? snapshot.git.headSha.slice(0, 7) : "unborn";
    lines.push(
      zh
        ? `- **分支：** \`${snapshot.git.branch || "(detached)"}\` | **基准引用：** \`${snapshot.git.baseRef}\` | **HEAD：** \`${shortHead}\``
        : `- **Branch:** \`${snapshot.git.branch || "(detached)"}\` | **Base ref:** \`${snapshot.git.baseRef}\` | **HEAD:** \`${shortHead}\``,
    );
  }
  if (snapshot.git.warning) {
    lines.push(
      zh
        ? `- **Git 告警：** ${snapshot.git.warning}`
        : `- **Git warning:** ${snapshot.git.warning}`,
    );
  }
  const s = snapshot.summary;
  lines.push(
    zh
      ? `- **当前进度：** ${s.verifiedCount}/${s.totalNodes} 已验真，${s.failedOrDriftCount} 失败/偏离，${s.warningsCount} 项诚信告警，${s.scopeDriftCount} 个范围漂移文件`
      : `- **Progress:** ${s.verifiedCount}/${s.totalNodes} verified, ${s.failedOrDriftCount} failed, ${s.warningsCount} honesty warning(s), ${s.scopeDriftCount} scope-drift file(s)`,
  );
  lines.push("");

  const nodeTitleById = new Map(snapshot.nodes.map((n) => [n.id, n.title]));
  const assumptionStatementById = new Map<string, string>();
  for (const node of snapshot.nodes) {
    for (const a of node.assumptionStates) {
      assumptionStatementById.set(a.id, a.statement);
    }
  }

  const decisions = collectActiveDecisions(snapshot);
  const overrides = decisions.filter((d) => d.action === "override");
  const rejections = decisions.filter((d) => d.action === "reject");
  const approvedCount = decisions.filter((d) => d.action === "approve").length;
  const noteLabel = zh ? "备注：" : "Note:";

  lines.push(zh ? "## 评审决策" : "## Review Decisions");
  if (overrides.length === 0 && rejections.length === 0) {
    if (approvedCount > 0) {
      lines.push(
        zh
          ? `- 无改选或驳回（已批准 ${approvedCount} 项假设）。`
          : `- No overrides or rejections (${approvedCount} assumption(s) approved).`,
      );
    } else {
      lines.push(zh ? "- 暂未记录任何假设决策。" : "- No assumption decisions recorded yet.");
    }
  } else {
    if (overrides.length > 0) {
      lines.push(zh ? "### 改选方案" : "### Overrides");
      for (const d of overrides) {
        const nodeLabel = nodeTitleById.get(d.nodeId) ?? d.nodeId;
        const stmt = assumptionStatementById.get(d.assumptionId);
        const choice = d.selectedOption ? ` -> **${d.selectedOption}**` : "";
        const note = d.note ? ` — ${noteLabel} ${d.note}` : "";
        lines.push(
          `- **[${nodeLabel}]** \`${d.assumptionId}\`${choice}${stmt ? ` ("${stmt}")` : ""}${note}`,
        );
      }
      lines.push("");
    }
    if (rejections.length > 0) {
      lines.push(zh ? "### 已驳回" : "### Rejections");
      for (const d of rejections) {
        const nodeLabel = nodeTitleById.get(d.nodeId) ?? d.nodeId;
        const stmt = assumptionStatementById.get(d.assumptionId);
        const note = d.note ? ` — ${noteLabel} ${d.note}` : "";
        lines.push(
          `- **[${nodeLabel}]** \`${d.assumptionId}\`${stmt ? ` ("${stmt}")` : ""}${note}`,
        );
      }
      lines.push("");
    }
    if (approvedCount > 0) {
      lines.push(
        zh
          ? `- （另有 ${approvedCount} 项假设已批准。）`
          : `- (${approvedCount} other assumption(s) approved.)`,
      );
    }
  }
  lines.push("");

  const approvedWithNotes = decisions.filter(
    (d) => d.action === "approve" && d.note && d.note.trim().length > 0,
  );
  if (approvedWithNotes.length > 0) {
    lines.push(zh ? "## 已批准假设的附加备注" : "## Notes on Approved Assumptions");
    for (const d of approvedWithNotes) {
      const nodeLabel = nodeTitleById.get(d.nodeId) ?? d.nodeId;
      lines.push(`- **[${nodeLabel}]** \`${d.assumptionId}\`: ${d.note}`);
    }
    lines.push("");
  }

  if (snapshot.scopeDriftFiles.length > 0) {
    lines.push(zh ? "## 范围漂移（超出蓝图的文件）" : "## Scope Drift (Files Outside Blueprint)");
    for (const file of snapshot.scopeDriftFiles) {
      lines.push(`- \`${file.path}\` (${file.status}, +${file.additions}/-${file.deletions})`);
    }
    lines.push(
      zh
        ? "请说明这些超出蓝图范围的修改原因，回滚非预期改动，或更新 `.planlens/blueprint.json`。"
        : "Please justify these out-of-blueprint edits, revert unintended changes, or update `.planlens/blueprint.json`.",
    );
    lines.push("");
  }

  const nodesWithFindings = snapshot.nodes.filter((n) => n.findings.length > 0);
  if (nodesWithFindings.length > 0) {
    lines.push(zh ? "## 诚信扫描告警" : "## Honesty Scan Warnings");
    for (const node of nodesWithFindings) {
      lines.push(`- **${node.title}** (\`${node.id}\`):`);
      for (const f of node.findings.slice(0, 10)) {
        lines.push(`  - \`${f.path}:${f.line}\` [${f.marker}] \`${f.snippet}\``);
      }
      if (node.findings.length > 10) {
        lines.push(
          zh
            ? `  - ...另有 ${node.findings.length - 10} 项`
            : `  - ...and ${node.findings.length - 10} more`,
        );
      }
    }
    lines.push("");
  }

  const failedNodes = snapshot.nodes.filter((n) => n.status === "drift_or_failed");
  if (failedNodes.length > 0) {
    lines.push(zh ? "## 验证失败的节点" : "## Failed Verification Nodes");
    for (const node of failedNodes) {
      const exitCode = node.latestEvidence?.exitCode ?? (zh ? "未知" : "unknown");
      const exitLabel = zh ? "退出码" : "exit";
      lines.push(
        `- **${node.title}** (\`${node.id}\`) — ${exitLabel} ${exitCode}${node.verifyCmd ? ` (\`${node.verifyCmd}\`)` : ""}`,
      );
    }
    lines.push("");
  }

  const reworkNodes = snapshot.nodes.filter((n) => n.humanState === "needs_rework");
  const blockedNodes = snapshot.nodes.filter((n) => n.humanState === "blocked_upstream");
  const acceptedNodes = snapshot.nodes.filter((n) => n.humanState === "human_accepted");
  if (reworkNodes.length > 0 || blockedNodes.length > 0 || acceptedNodes.length > 0) {
    lines.push(zh ? "## 节点人工验收与返工联动" : "## Human Node Sign-Offs & Rework Cascade");
    if (reworkNodes.length > 0) {
      lines.push(
        zh
          ? "### 需返工节点（含下游联动）"
          : "### Nodes Requiring Rework (Including Downstream Cascade)",
      );
      for (const node of reworkNodes) {
        const formattedReasons =
          node.reworkDetails && node.reworkDetails.length > 0
            ? node.reworkDetails.map((d) => formatReworkDetailLine(d, zh))
            : node.reworkReasons;
        const reasons = formattedReasons.length > 0 ? ` — ${formattedReasons.join("；")}` : "";
        lines.push(`- **${node.title}** (\`${node.id}\`)${reasons}`);
      }
      lines.push("");
    }
    if (blockedNodes.length > 0) {
      lines.push(zh ? "### 待上游返工（未开始）" : "### Blocked by Upstream Rework (Not Started)");
      for (const node of blockedNodes) {
        const formattedReasons =
          node.reworkDetails && node.reworkDetails.length > 0
            ? node.reworkDetails.map((d) => formatReworkDetailLine(d, zh))
            : node.reworkReasons;
        const reasons = formattedReasons.length > 0 ? ` — ${formattedReasons.join("；")}` : "";
        lines.push(`- **${node.title}** (\`${node.id}\`)${reasons}`);
      }
      lines.push("");
    }
    if (acceptedNodes.length > 0) {
      lines.push(
        zh
          ? `- 已人工验收通过：${acceptedNodes.map((n) => `\`${n.id}\``).join("、")}`
          : `- Human-accepted nodes: ${acceptedNodes.map((n) => `\`${n.id}\``).join(", ")}`,
      );
      lines.push("");
    }
  }

  const generalNotes = snapshot.review?.generalNotes?.trim() ?? "";
  if (generalNotes.length > 0) {
    lines.push(zh ? "## 全局备注" : "## General Notes");
    lines.push(generalNotes);
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function formatTerminalBanner(submission: {
  submissionId: string;
  submittedAt: string;
  overallStatus: string;
  feedbackMarkdown: string;
  feedbackPath?: string;
}): string {
  const header = "==================== PLANLENS HUMAN REVIEW ====================";
  const footer = "===============================================================";
  const metaLines = [
    `Submission: ${submission.submissionId} | Status: ${submission.overallStatus} | At: ${submission.submittedAt}`,
  ];
  if (submission.feedbackPath) {
    metaLines.push(`Saved file: ${submission.feedbackPath}`);
  }
  return [header, ...metaLines, "", submission.feedbackMarkdown.trimEnd(), footer].join("\n");
}
