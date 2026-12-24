import {
  type BrokenItem,
  describeBroken,
  groupBroken,
  listBroken,
  listChoices,
} from "./brokenWork.js";
import type { ChangedFileInfo } from "./gitInspector.js";
import { describeLostVerdict } from "./ownerVerdicts.js";
import {
  isFinished,
  isFinishedButFailing,
  type ReconciledNode,
  type ReworkDetail,
  type WorkbenchSnapshot,
} from "./reconciler.js";
import { describeViolation } from "./ruleScan.js";
import type { ReviewDecision } from "./schema.js";
import { explainCommands } from "./selfCommand.js";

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

type Reworked = Pick<ReconciledNode, "reworkDetails" | "reworkReasons"> &
  Partial<Pick<ReconciledNode, "assumptionStates">>;

function describeReworkDetail(
  detail: ReworkDetail,
  { assumptionStates = [] }: Reworked,
  zh: boolean,
): string {
  const { kind, assumptionId = "", selectedOption, sourceNodeTitle, sourceNodeId } = detail;
  const note = detail.note?.trim() ? `${zh ? "：" : ": "}${detail.note.trim()}` : "";
  const question = assumptionStates.find(({ id }) => id === assumptionId)?.statement;
  const asked = question ?? assumptionId;
  switch (kind) {
    case "signoff":
      return zh ? `负责人打回了${note}` : `The owner sent it back${note}`;
    case "override": {
      if (!selectedOption) {
        return zh ? `负责人改了「${asked}」${note}` : `The owner changed "${asked}"${note}`;
      }
      return zh
        ? `负责人把「${asked}」改选成“${selectedOption}”${note}`
        : `The owner chose "${selectedOption}" for "${asked}"${note}`;
    }
    case "reject":
      return zh ? `负责人驳回了「${asked}」${note}` : `The owner rejected "${asked}"${note}`;
    case "upstream":
      return zh
        ? `它依赖的「${sourceNodeTitle}」要重做${note}`
        : `"${sourceNodeTitle}" (${sourceNodeId}), which it builds on, has to be done again${note}`;
  }
}

const STATUS_ZH: Record<ChangedFileInfo["status"], string> = {
  added: "新增",
  untracked: "新增",
  modified: "改过",
  deleted: "删了",
};

/** What happened to a file, in one word. */
export const describeFileStatus = ({ status }: ChangedFileInfo, zh: boolean): string =>
  zh ? STATUS_ZH[status] : status;

/** A commit as people name it, or a branch. */
export const shortRef = (ref: string): string =>
  /^[0-9a-f]{40}$/.test(ref) ? ref.slice(0, 7) : ref;

/** Why committed changes may be missing, and what helps. Empty where nothing has to be done. */
export function describeBaseWarning(
  { git, nodes }: Pick<WorkbenchSnapshot, "git" | "nodes">,
  locale: FeedbackLocale,
): string {
  const zh = locale === "zh";
  const { isGitRepo, baseRefIsLiteralHead, baseRef, warning } = git;
  if (!isGitRepo || !warning) return "";
  if (!baseRefIsLiteralHead) {
    return zh
      ? `和起点 ${shortRef(baseRef)} 比较不了，改动可能列不全。${warning}`
      : `Changes cannot be compared with the starting point ${shortRef(baseRef)}, so some may be missing. ${warning}`;
  }
  // Only milestones are compared with it.
  if (nodes.length === 0) return "";
  const what = zh
    ? "计划还没定下改动从哪个提交算起，提交过的改动看不出来。"
    : "The plan does not say from which commit changes count, so committed ones do not show.";
  const help = zh
    ? "再运行一次 `planlens init` 就定好了。"
    : "Run `planlens init` once more to settle that.";
  return `${what}${zh ? "" : " "}${help}`;
}

/** Why a milestone goes back to the agent. */
export const describeRework = (node: Reworked, locale: FeedbackLocale): string[] => {
  const { reworkDetails = [], reworkReasons } = node;
  return reworkDetails.length > 0
    ? reworkDetails.map((detail) => describeReworkDetail(detail, node, locale === "zh"))
    : reworkReasons;
};

/** What the owner thinks of all of it. No objection does not mean that they looked at everything. */
function describeOutcome(
  { overallStatus, nodes }: Pick<WorkbenchSnapshot, "overallStatus" | "nodes">,
  zh: boolean,
): string {
  if (overallStatus === "changes_requested") return zh ? "有要改的" : "changes requested";
  if (overallStatus === "pending_review") return zh ? "还没看完" : "not finished";
  if (nodes.length > 0 && nodes.every(isFinished)) {
    return zh ? "都做完了" : "everything is done";
  }
  const unseen = nodes.filter(({ humanState }) => humanState === "ready_for_review").length;
  const rest = zh ? `，还有 ${unseen} 个没看` : `, ${unseen} not looked at yet`;
  return `${zh ? "没有要改的" : "nothing to change"}${unseen > 0 ? rest : ""}`;
}

/** `projectRoot`: where its short commands are to be run, unless what goes with it says so. */
export function formatReviewFeedback(
  snapshot: WorkbenchSnapshot,
  locale: FeedbackLocale = "zh",
  projectRoot?: string,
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
      ? `- **负责人的意见：** ${describeOutcome(snapshot, zh)}`
      : `- **Outcome:** ${describeOutcome(snapshot, zh)}`,
  );
  if (snapshot.git.isGitRepo) {
    const shortHead = snapshot.git.headSha ? snapshot.git.headSha.slice(0, 7) : "unborn";
    lines.push(
      zh
        ? `- **分支：** \`${snapshot.git.branch || "(detached)"}\`，提交 \`${shortHead}\`，改动从 \`${shortRef(snapshot.git.baseRef)}\` 算起`
        : `- **Branch:** \`${snapshot.git.branch || "(detached)"}\` at \`${shortHead}\`, changes since \`${shortRef(snapshot.git.baseRef)}\``,
    );
  }
  const baseWarning = describeBaseWarning(snapshot, locale);
  if (baseWarning) {
    lines.push(zh ? `- **提醒：** ${baseWarning}` : `- **Warning:** ${baseWarning}`);
  }
  const s = snapshot.summary;
  const counts: Array<[number, string, string]> = [
    [s.verifiedCount, "个检查通过", "pass their check"],
    [s.failedOrDriftCount, "个没过", "fail"],
    [s.warningsCount, "处占位内容", "placeholder(s)"],
    [s.scopeDriftCount, "个文件不在计划里", "file(s) outside of the plan"],
  ];
  const progress = [
    zh ? `${s.totalNodes} 个里程碑` : `${s.totalNodes} milestone(s)`,
    ...counts
      .filter(([count]) => count > 0)
      .map(([count, chinese, english]) => `${count} ${zh ? chinese : english}`),
  ];
  lines.push(zh ? `- **进度：** ${progress.join("，")}` : `- **Progress:** ${progress.join(", ")}`);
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
  /** The question, what the owner chose, and what they said to it. */
  const describeAnswer = ({ nodeId, assumptionId, selectedOption, note }: ReviewDecision) => {
    const asked = [assumptionStatementById.get(assumptionId), `\`${assumptionId}\``];
    const choice = selectedOption ? ` → **${selectedOption}**` : "";
    const said = note?.trim() ? `${zh ? "：" : ": "}${note.trim()}` : "";
    const milestone = nodeTitleById.get(nodeId) ?? nodeId;
    return `- **[${milestone}]** ${asked.filter(Boolean).join(" ")}${choice}${said}`;
  };

  lines.push(zh ? "## 负责人拍的板" : "## What the Owner Decided");
  if (overrides.length === 0 && rejections.length === 0) {
    if (approvedCount > 0) {
      lines.push(
        zh
          ? `- 都按推荐的来（同意了 ${approvedCount} 项）。`
          : `- Everything as recommended (${approvedCount} approved).`,
      );
    } else {
      lines.push(zh ? "- 还没有拍过板。" : "- Nothing decided yet.");
    }
  } else {
    if (overrides.length > 0) {
      lines.push(zh ? "### 改选了别的" : "### Chose Something Else");
      lines.push(...overrides.map(describeAnswer));
      lines.push("");
    }
    if (rejections.length > 0) {
      lines.push(zh ? "### 驳回了" : "### Rejected");
      lines.push(...rejections.map(describeAnswer));
      lines.push("");
    }
    if (approvedCount > 0) {
      lines.push(
        zh ? `- 另有 ${approvedCount} 项按推荐的来。` : `- ${approvedCount} more as recommended.`,
      );
    }
  }
  lines.push("");

  const lostVerdicts = snapshot.lostVerdicts ?? [];
  if (lostVerdicts.length > 0) {
    lines.push(
      zh ? "## 已不在计划里、但还没处理的要求" : "## Unresolved Requests No Longer in the Plan",
    );
    lines.push(...lostVerdicts.map((item) => `- ${describeLostVerdict(item, zh)}`));
    lines.push(
      zh
        ? "请放回计划并处理；如果确实不用做了，请负责人在网页上点“已处理”。"
        : "Put these back in the plan and deal with them. If one is no longer needed, ask the owner to mark it handled on the page.",
    );
    lines.push("");
  }

  const approvedWithNotes = decisions.filter(
    (d) => d.action === "approve" && d.note && d.note.trim().length > 0,
  );
  if (approvedWithNotes.length > 0) {
    lines.push(zh ? "## 同意时附带的话" : "## Said When Approving");
    lines.push(...approvedWithNotes.map(describeAnswer));
    lines.push("");
  }

  if (snapshot.scopeDriftFiles.length > 0) {
    lines.push(zh ? "## 不在计划里的改动" : "## Changes Outside of the Plan");
    for (const file of snapshot.scopeDriftFiles) {
      const what = `${describeFileStatus(file, zh)}, +${file.additions}/-${file.deletions}`;
      lines.push(`- \`${file.path}\` (${what})`);
    }
    lines.push(
      zh
        ? "你改的，就说明为什么要改，并把文件加进对应里程碑的 `expectedFiles`。不是你改的不要动，也不要撤掉。"
        : "If you made them, say why and add the files to `expectedFiles` of the milestone they belong to. Leave alone what you did not change, and do not revert it.",
    );
    lines.push("");
  }

  const nodesWithFindings = snapshot.nodes.filter((n) => n.findings.length > 0);
  if (nodesWithFindings.length > 0) {
    lines.push(zh ? "## 代码里的占位内容" : "## Placeholders in the Code");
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

  const violations = snapshot.ruleViolations ?? [];
  if (violations.length > 0) {
    lines.push(zh ? "## 可能没照规矩做" : "## Possibly Against a Rule");
    lines.push(...violations.slice(0, 20).map((item) => `- ${describeViolation(item, zh)}`));
    if (violations.length > 20) {
      const rest = violations.length - 20;
      lines.push(zh ? `- ...另有 ${rest} 项` : `- ...and ${rest} more`);
    }
    lines.push("");
  }

  const listItems = (title: string, items: BrokenItem[]) => {
    if (items.length === 0) return;
    lines.push(title, ...items.map((item) => `- ${describeBroken(item, locale)}`), "");
  };
  for (const { title, items } of groupBroken(listBroken(snapshot), locale)) {
    listItems(`## ${title}`, items);
  }
  listItems(
    zh ? "## 等负责人选新旧写法" : "## Wordings the Owner Has to Choose Between",
    listChoices(snapshot),
  );

  const failedNodes = snapshot.nodes.filter(
    (n) => n.status === "drift_or_failed" && !isFinishedButFailing(n),
  );
  if (failedNodes.length > 0) {
    lines.push(zh ? "## 检查没过的里程碑" : "## Milestones Whose Check Fails");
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
    lines.push(zh ? "## 验收和打回" : "## Accepted and Sent Back");
    if (reworkNodes.length > 0) {
      lines.push(
        zh
          ? "### 要重做的（包括依赖它们的）"
          : "### To Be Done Again (Including What Builds on Them)",
      );
      for (const node of reworkNodes) {
        const reasons = describeRework(node, locale).join(zh ? "；" : "; ");
        lines.push(`- **${node.title}** (\`${node.id}\`)${reasons ? ` — ${reasons}` : ""}`);
      }
      lines.push("");
    }
    if (blockedNodes.length > 0) {
      lines.push(
        zh
          ? "### 先别开始，等它依赖的做完"
          : "### Not to Be Started Before What It Builds On Is Done",
      );
      for (const node of blockedNodes) {
        const reasons = describeRework(node, locale).join(zh ? "；" : "; ");
        lines.push(`- **${node.title}** (\`${node.id}\`)${reasons ? ` — ${reasons}` : ""}`);
      }
      lines.push("");
    }
    if (acceptedNodes.length > 0) {
      const names = acceptedNodes.map(({ id, title }) => `${title} (\`${id}\`)`);
      lines.push(zh ? `- 验收过的：${names.join("、")}` : `- Accepted: ${names.join(", ")}`);
      lines.push("");
    }
  }

  const generalNotes = snapshot.review?.generalNotes?.trim() ?? "";
  if (generalNotes.length > 0) {
    lines.push(zh ? "## 其他要说的" : "## Anything Else");
    lines.push(generalNotes);
    lines.push("");
  }

  if (projectRoot !== undefined) {
    lines.push(explainCommands(lines.join("\n"), projectRoot, locale));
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
