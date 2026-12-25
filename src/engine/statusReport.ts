import { describeAttention } from "./attention.js";
import { describeSetup } from "./brokenWork.js";
import { describeBaseWarning, describeFileStatus, describeRework, shortRef } from "./feedback.js";
import type { CheckLine } from "./milestoneChecks.js";
import { describeBrought } from "./ownerVerdicts.js";
import type { HumanNodeState, ReconciledNode } from "./reconciler.js";
import { describeOpen } from "./resume.js";
import { describeViolation } from "./ruleScan.js";
import { describeStanding } from "./standing.js";
import type { ProjectSnapshot } from "./workspace.js";

type Locale = "zh" | "en";

/** With the heading at most ten lines, so that the rest of the report stays in sight. */
const MAX_ATTENTION_ITEMS = 9;

const CHECKS: Record<Locale, Record<CheckLine["level"], string>> = {
  zh: {
    failed: "没通过",
    "cannot-run": "跑不起来",
    changed: "代码已变",
    "not-run": "没在这里查过",
    examples: "例子通过",
    self: "只有自测",
    unconfirmed: "例子没确认",
    none: "没有检查",
    "not-started": "未开始",
    elsewhere: "在别的分支",
  },
  en: {
    failed: "fails",
    "cannot-run": "cannot run",
    changed: "code changed",
    "not-run": "not checked",
    examples: "examples pass",
    self: "self-tested",
    unconfirmed: "unconfirmed",
    none: "no check",
    "not-started": "not started",
    elsewhere: "elsewhere",
  },
};

const OWNER: Record<Locale, Record<HumanNodeState, string>> = {
  zh: {
    needs_decision: "等拍板",
    needs_rework: "要返工",
    blocked_upstream: "被上游卡住",
    in_progress: "进行中",
    ready_for_review: "等你看",
    checked: "做完了",
    human_accepted: "验收过",
    existing: "已有",
    unfinished: "做了一半",
    waiting: "未开始",
  },
  en: {
    needs_decision: "[DECIDE]",
    needs_rework: "[REWORK]",
    blocked_upstream: "[BLOCK]",
    in_progress: "[WIP]",
    ready_for_review: "[REVIEW]",
    checked: "[DONE]",
    human_accepted: "[ACCEPT]",
    existing: "[BEFORE]",
    unfinished: "[HALF]",
    waiting: "[WAIT]",
  },
};

const HEADINGS: Record<Locale, string[]> = {
  zh: ["检查", "负责人", "模块", "改过的文件", "待拍板"],
  en: ["CHECKS", "OWNER", "PART", "FILES", "OPEN"],
};

/** Chinese characters take two columns in a terminal. */
const widthOf = (text: string): number =>
  [...text].reduce(
    (width, char) =>
      width +
      (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/.test(char)
        ? 2
        : 1),
    0,
  );
const pad = (text: string, width: number): string =>
  text + " ".repeat(Math.max(0, width - widthOf(text)));

function table(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => widthOf(row[i]!))));
  return rows.map((row) =>
    row
      .map((cell, i) => pad(cell, widths[i]!))
      .join("  ")
      .trimEnd(),
  );
}

/** What stands below the line of a part of the project. */
function describeDetails({ lastFailed, madeIn }: CheckLine, zh: boolean): string[] {
  return [
    ...(lastFailed ? [zh ? "~ 上次没过，之后还没重查" : "~ failed last, not run since"] : []),
    ...(madeIn ? [zh ? `~ 在 ${madeIn} 分支上，这里还没有` : `~ on ${madeIn}, not here yet`] : []),
  ];
}

function describeMilestone(node: ReconciledNode, zh: boolean): string[] {
  const locale = zh ? "zh" : "en";
  const { humanState, broughtVerdict, changedSinceAccepted, upstreamSentBack, findings } = node;
  const isSentBack = humanState === "needs_rework" || humanState === "blocked_upstream";
  const open = node.openBecause ? describeOpen(node, locale) : "";
  return [
    ...(isSentBack ? describeRework(node, locale).map((reason) => `< ${reason}`) : []),
    ...(broughtVerdict ? [`< ${describeBrought(broughtVerdict, zh)}`] : []),
    ...(open ? [`< ${open}`] : []),
    ...(node.missing ? [`< ${node.missing}`] : []),
    ...describeDetails(node.checks, zh),
    ...(changedSinceAccepted
      ? [
          humanState === "existing"
            ? zh
              ? "~ 最近改过"
              : "~ changed lately"
            : zh
              ? "~ 验收之后改过"
              : "~ changed since it was accepted",
        ]
      : []),
    ...(upstreamSentBack ? [zh ? "~ 上游打回中" : "~ something upstream was sent back"] : []),
    ...findings.map(
      ({ path, line, marker, snippet }) => `! ${path}:${line} [${marker}] ${snippet}`,
    ),
  ];
}

interface Part {
  checks: CheckLine;
  /** The other columns. */
  cells: string[];
  details: string[];
}

/** The cards of the page: milestones, then what no milestone covers. */
function listParts({ nodes, cards }: ProjectSnapshot, locale: Locale): Part[] {
  const zh = locale === "zh";
  const { project, areas } = cards;
  const other = (checks: CheckLine, name: string, changed: string): Part => ({
    checks,
    cells: ["", name, changed, ""],
    details: describeDetails(checks, zh),
  });
  return [
    ...nodes.map((node) => {
      const { id, title, checks, humanState, expectedFiles, matchedFiles, assumptionStates } = node;
      const changed = String(matchedFiles.length);
      const cells = [
        OWNER[locale][humanState],
        `${id} (${title})`,
        expectedFiles.length > 0 ? `${changed}/${expectedFiles.length}` : changed,
        String(assumptionStates.filter(({ state }) => state === "pending").length),
      ];
      return { checks, cells, details: describeMilestone(node, zh) };
    }),
    ...(project.examples.length > 0
      ? [other(project.checks, zh ? "整个项目" : "Whole project", "")]
      : []),
    ...areas.map(({ checks, name, changedFiles }) =>
      other(checks, name, String(changedFiles.length)),
    ),
  ];
}

function drawParts(parts: Part[], locale: Locale): string[] {
  if (parts.length === 0) return [locale === "zh" ? "计划里还没有里程碑。" : "No milestones yet."];
  const rows = parts.map(({ checks, cells }) => [CHECKS[locale][checks.level], ...cells]);
  const [head = "", ...lines] = table([HEADINGS[locale], ...rows]);
  return [
    head,
    "-".repeat(widthOf(head)),
    ...lines.flatMap((line, i) => [line, ...parts[i]!.details.map((detail) => `    ${detail}`)]),
  ];
}

function listAttention(snapshot: ProjectSnapshot, locale: Locale): string[] {
  const { now } = snapshot.attention;
  if (now.length === 0) return [];
  const zh = locale === "zh";
  const isLong = now.length > MAX_ATTENTION_ITEMS;
  const shown = now.slice(0, isLong ? MAX_ATTENTION_ITEMS - 1 : MAX_ATTENTION_ITEMS);
  const more = now.length - shown.length;
  return [
    `${zh ? "需要负责人处理" : "Needs the Owner"} (${now.length}):`,
    ...shown.map((item) => `  - ${describeAttention(item, snapshot, locale)}`),
    ...(isLong ? [zh ? `  另有 ${more} 件，在网页上看` : `  and ${more} more, on the page`] : []),
    "",
  ];
}

/** What git cannot read of the code, and why. The page says the same below its first sentence. */
export function describeGap({ codeGap }: ProjectSnapshot, locale: Locale): string {
  if (!codeGap) return "";
  const zh = locale === "zh";
  const { reason, files } = codeGap;
  if (reason) {
    return zh
      ? `git 读不出代码，看不出改没改，也不会自动重跑：${reason}`
      : `Git cannot read the code, so nobody can tell whether it changed, and nothing runs again by itself: ${reason}`;
  }
  return zh
    ? `git 读不了这些，里面改了也看不出来：${files.join("、")}`
    : `Git cannot read these, so changes in there go unnoticed: ${files.join(", ")}`;
}

/** What `planlens status` prints. It begins with the sentence at the top of the page. */
export function formatStatusReport(snapshot: ProjectSnapshot, locale: Locale): string {
  const zh = locale === "zh";
  const { blueprint, git, attention, scopeDriftFiles, ruleViolations = [] } = snapshot;
  const parts = listParts(snapshot, locale);
  const checks = parts.map((part) => part.checks);
  const warning = describeBaseWarning(snapshot, locale);
  const standing = describeStanding(attention.now, checks, locale, snapshot);
  const setup = standing.isSetup ? undefined : describeSetup(snapshot, locale);
  const branch = git.branch || (zh ? "没有分支" : "(detached)");
  const head = git.headSha ? git.headSha.slice(0, 7) : zh ? "还没有提交" : "unborn";
  const base = shortRef(git.baseRef);
  const list = (title: string, items: string[]) =>
    items.length > 0
      ? ["", `${title} (${items.length}):`, ...items.map((item) => `  - ${item}`)]
      : [];
  return [
    standing.text,
    "",
    `${zh ? "项目：" : "Project: "}${blueprint.title}`,
    git.isGitRepo
      ? zh
        ? `分支：${branch}，提交 ${head}，改动从 ${base} 算起`
        : `Git: branch=${branch} head=${head} base=${base}`
      : zh
        ? "这里没有 git，看不出代码改没改。"
        : "Git: not a git repository",
    ...[describeGap(snapshot, locale), warning, setup]
      .filter(Boolean)
      .map((text) => `${zh ? "提醒：" : "Warning: "}${text}`),
    "",
    ...listAttention(snapshot, locale),
    ...drawParts(parts, locale),
    ...list(
      zh ? "计划外的改动" : "Scope Drift",
      scopeDriftFiles.map((file) => `${file.path} (${describeFileStatus(file, zh)})`),
    ),
    ...list(
      zh ? "可能没照规矩做" : "Rule Violations",
      ruleViolations.map((item) => describeViolation(item, zh)),
    ),
  ].join("\n");
}

/** Whether somebody has to repair something. Where the owner only has to choose, the code is right. */
export const needsRepair = ({ nodes, attention, scopeDriftFiles }: ProjectSnapshot): boolean =>
  scopeDriftFiles.length > 0 ||
  nodes.some(
    ({ status, humanState }) => status === "drift_or_failed" || humanState === "needs_rework",
  ) ||
  attention.now.some(
    (item) =>
      item.kind === "failing" || (item.kind === "broken" && item.advice !== "wording-waits"),
  );
