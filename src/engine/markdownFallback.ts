import type { Assumption, Blueprint, BlueprintEdge, BlueprintNode, RiskLevel } from "./schema.js";

const FILE_EXT_RE =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|sql|css|scss|html|yml|yaml|toml|py|go|rs|sh|txt|xml|svg|env)$/i;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const HEADING_RE = /^(#{1,3})\s+(.+?)\s*#*$/;
const CHECKLIST_RE = /^\s*[-*+]\s+\[([ xX])\]\s+(.+)$/;
const BULLET_RE = /^\s*[-*+]\s+(.+)$/;
const FENCE_OPEN_RE = /^\s*(```|~~~)\s*([a-zA-Z0-9_-]*)/;
const VERIFY_INLINE_RE = /(?:^|[\s*-])(?:Run|Verify|Test|运行|验证)\s*[:：]?\s*`([^`\n]+)`/i;
const TASK_HEADING_RE = /^(?:Task|Step|Phase|Stage|任务|步骤|阶段)\s*\d+/i;
const VERIFY_CMD_RUNNER_RE =
  /(?:^|&&\s*)(?:npm\s+(?:test|run\s+(?:test|build|smoke|lint|typecheck|check))|npx\s+(?:vitest|jest|tsc|eslint|playwright)|vitest|jest|pytest|go\s+test|cargo\s+test|tsc\b|bash\s+.*scripts\/|smoke_test\.sh|node\s+--test)/i;
const SHELL_LANGS = new Set(["bash", "sh", "shell", "zsh", ""]);
const HIGH_RISK_RE =
  /(?:breaking|security|auth|payment|migration|delete|drop|secret|permission|高风险|破坏性|安全|鉴权|支付|迁移|删除)/i;
const LOW_RISK_RE = /(?:cosmetic|naming|comment|typo|doc|低风险|命名|注释|文案)/i;
const GIT_CMD_RE = /^\s*git\s+(?:add|commit|push|pull|checkout|switch|status|diff|log|branch)\b/i;
const EXECUTION_STEP_CHECKBOX_RE =
  /^(?:\*\*)?(?:Step|Task|Phase|步骤|任务)\s*\d+\b|^(?:\*\*)?(?:Commit|Run tests|Verify|Install deps)\b|^(?:\*\*)?(?:测试|回归|提交|运行|验证|检查|部署)\s*[:：]/i;
const HR_LINE_RE = /^(?:[-*_]\s*){3,}$/;
const TABLE_DIVIDER_RE = /^\|?[\s:-]+\|[\s|:-]*$/;
const FILE_INVENTORY_LINE_RE =
  /^(?:[-*+]\s+)?(?:\*\*)?(?:Files?|Create|Modify|Delete|Test|Path|修改文件|新建文件|涉及文件)[:：]/i;
const MAX_SUMMARY_LENGTH = 180;

function stripWrappingBackticks(text: string): string {
  return text.replace(/`([^`\n]+)`/g, "$1").trim();
}

function cleanSummaryText(text: string): string {
  return text
    .replace(/^>\s*/g, "")
    .replace(/^[-*+]\s+/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function isNoiseSummaryLine(rawLine: string): boolean {
  const trimmed = rawLine.trim();
  if (trimmed.length === 0) return true;
  if (HR_LINE_RE.test(trimmed)) return true;
  if (TABLE_DIVIDER_RE.test(trimmed)) return true;
  if (FILE_INVENTORY_LINE_RE.test(trimmed)) return true;
  return false;
}

function slugify(title: string, fallbackIndex: number): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base.length > 0 ? base : `step-${fallbackIndex}`;
}

function uniqueId(base: string, used: Set<string>): string {
  let candidate = base;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

function inferRisk(text: string): RiskLevel {
  if (HIGH_RISK_RE.test(text)) return "high";
  if (LOW_RISK_RE.test(text)) return "low";
  return "medium";
}

function parseAssumptionStatement(raw: string): {
  statement: string;
  options?: string[];
  recommended?: string;
  risk: RiskLevel;
} {
  let statement = raw.trim();
  let options: string[] | undefined;

  const optSuffix = /\boptions?\s*[:：]\s*(.+)$/i.exec(statement);
  if (optSuffix) {
    const parsed = optSuffix[1]!
      .split(/[|/]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (parsed.length >= 2) {
      options = parsed;
      statement = statement
        .slice(0, optSuffix.index)
        .replace(/[\s;—,-]+$/, "")
        .trim();
    }
  } else {
    const parenOpts = /\(([^()|]+\|[^()]+)\)\s*$/.exec(statement);
    if (parenOpts) {
      const parsed = parenOpts[1]!
        .split("|")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parsed.length >= 2) {
        options = parsed;
        statement = statement.slice(0, parenOpts.index).trim();
      }
    }
  }

  const risk = inferRisk(raw);
  return {
    statement: statement.length > 0 ? statement : raw.trim(),
    ...(options ? { options, recommended: options[0] } : {}),
    risk,
  };
}

function extractFilePaths(line: string, target: Set<string>): void {
  INLINE_CODE_RE.lastIndex = 0;
  for (let match = INLINE_CODE_RE.exec(line); match !== null; match = INLINE_CODE_RE.exec(line)) {
    const raw = match[1]!.trim();
    if (
      raw.length === 0 ||
      raw.startsWith("-") ||
      /\s/.test(raw) ||
      raw.includes("://") ||
      raw.includes("<") ||
      raw.includes(">")
    ) {
      continue;
    }
    const cleaned = raw.replace(/^\.\//, "");
    if (cleaned.includes("/") || FILE_EXT_RE.test(cleaned)) {
      target.add(cleaned);
    }
  }
}

function pickVerifyCmdFromFence(lines: string[]): string | undefined {
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    if (GIT_CMD_RE.test(line)) continue;
    if (VERIFY_CMD_RUNNER_RE.test(line)) {
      return line;
    }
  }
  return undefined;
}

interface RawAssumption {
  statement: string;
  options?: string[];
  recommended?: string;
  risk: RiskLevel;
}

interface RawSection {
  title: string;
  level: number;
  summaryLines: string[];
  proseLines: string[];
  checklistItems: RawAssumption[];
  expectedFiles: Set<string>;
  verifyCmd?: string;
}

function newSection(title: string, level: number): RawSection {
  return {
    title,
    level,
    summaryLines: [],
    proseLines: [],
    checklistItems: [],
    expectedFiles: new Set<string>(),
  };
}

export function parseMarkdownPlan(
  markdown: string,
  options?: { title?: string; baseRef?: string; sourcePath?: string },
): Blueprint {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const sections: RawSection[] = [];
  let docTitle: string | undefined;
  let docGoal: string | undefined;
  let current: RawSection | null = null;
  let inFence = false;
  let fenceMarker = "";
  let fenceLang = "";
  let fenceLines: string[] = [];

  for (const line of lines) {
    if (!inFence) {
      const openMatch = FENCE_OPEN_RE.exec(line);
      if (openMatch) {
        inFence = true;
        fenceMarker = openMatch[1]!;
        fenceLang = (openMatch[2] ?? "").toLowerCase();
        fenceLines = [];
        continue;
      }
    } else {
      if (line.trim().startsWith(fenceMarker)) {
        if (current && !current.verifyCmd && SHELL_LANGS.has(fenceLang)) {
          const detected = pickVerifyCmdFromFence(fenceLines);
          if (detected) {
            current.verifyCmd = detected;
          }
        }
        inFence = false;
        fenceMarker = "";
        fenceLang = "";
        fenceLines = [];
        continue;
      }
      fenceLines.push(line);
      continue;
    }

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const headingText = stripWrappingBackticks(headingMatch[2]!);
      if (level === 1) {
        if (!docTitle && headingText.length > 0) {
          docTitle = headingText;
        }
      } else {
        current = newSection(headingText, level);
        sections.push(current);
      }
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    if (
      !docGoal &&
      !sections.some((s) => s.level >= 2 && s.title !== (docTitle ?? "Plan Overview"))
    ) {
      const goalMatch =
        /^\s*(?:[-*+]\s+)?(?:\*\*(?:Goal|目标)[:：]\*\*|(?:Goal|目标)[:：])\s*(.+)$/i.exec(line);
      if (goalMatch) {
        docGoal = stripWrappingBackticks(goalMatch[1]!);
        continue;
      }
    }

    if (!current) {
      current = newSection(docTitle ?? "Plan Overview", 2);
      sections.push(current);
    }

    extractFilePaths(line, current.expectedFiles);

    if (!current.verifyCmd) {
      const verifyMatch = VERIFY_INLINE_RE.exec(line);
      if (verifyMatch) {
        const candidate = verifyMatch[1]!.trim();
        if (
          candidate.length > 0 &&
          !GIT_CMD_RE.test(candidate) &&
          VERIFY_CMD_RUNNER_RE.test(candidate)
        ) {
          current.verifyCmd = candidate;
        }
      }
    }

    const checklistMatch = CHECKLIST_RE.exec(line);
    if (checklistMatch) {
      const checked = checklistMatch[1]!.toLowerCase() === "x";
      const statement = checklistMatch[2]!.trim();
      if (statement.length > 0) {
        if (checked || EXECUTION_STEP_CHECKBOX_RE.test(statement)) {
          current.summaryLines.push(statement);
        } else {
          current.checklistItems.push(parseAssumptionStatement(statement));
        }
      }
      continue;
    }

    const assumptionMatch =
      /^\s*(?:[-*+]\s+)?(?:\*\*(?:Assumption|Decision|Trade-off|Risk|Open Question|假设|决策|风险|待确认)[:：]\*\*|(?:Assumption|Decision|Trade-off|Risk|Open Question|假设|决策|风险|待确认)[:：])\s*(.+)$/i.exec(
        line,
      );
    if (assumptionMatch) {
      const rawStmt = assumptionMatch[1]!.trim();
      if (rawStmt.length > 0) {
        current.checklistItems.push(parseAssumptionStatement(rawStmt));
      }
      continue;
    }

    const bulletMatch = BULLET_RE.exec(line);
    if (bulletMatch) {
      const text = bulletMatch[1]!.trim();
      if (text.length > 0 && !isNoiseSummaryLine(text)) {
        current.summaryLines.push(text);
      }
      continue;
    }

    if (!isNoiseSummaryLine(trimmed)) {
      current.proseLines.push(trimmed);
    }
  }

  // Drop empty implicit overview section if explicit sections followed
  let effectiveSections =
    sections.length > 1
      ? sections.filter(
          (s, idx) =>
            idx > 0 ||
            s.summaryLines.length > 0 ||
            s.proseLines.length > 0 ||
            s.checklistItems.length > 0 ||
            s.expectedFiles.size > 0,
        )
      : sections;

  // When a plan document has >= 2 explicit Task/Step/Phase headings, keep
  // only the explicit task headings so reference/overview/self-review sections
  // don't clutter the blueprint DAG.
  const explicitTaskCount = effectiveSections.filter((s) => TASK_HEADING_RE.test(s.title)).length;
  if (explicitTaskCount >= 2) {
    effectiveSections = effectiveSections.filter((s) => TASK_HEADING_RE.test(s.title));
  }

  const finalSections =
    effectiveSections.length > 0
      ? effectiveSections
      : [newSection(options?.title ?? docTitle ?? "Markdown Plan", 2)];

  const usedNodeIds = new Set<string>();
  const nodes: BlueprintNode[] = finalSections.map((section, idx) => {
    const id = uniqueId(slugify(section.title, idx + 1), usedNodeIds);
    const rawSummaryCandidates =
      section.summaryLines.length > 0 ? section.summaryLines : section.proseLines;

    const cleanTitle = cleanSummaryText(section.title);
    const cleanedLines = rawSummaryCandidates
      .filter((raw) => !isNoiseSummaryLine(raw))
      .map(cleanSummaryText)
      .filter((part) => part.length > 0 && part !== cleanTitle);

    const joinedSummary = cleanedLines.slice(0, 2).join(" · ");
    const summary =
      joinedSummary.length > 0
        ? joinedSummary.length > MAX_SUMMARY_LENGTH
          ? `${joinedSummary.slice(0, MAX_SUMMARY_LENGTH - 1).trimEnd()}…`
          : joinedSummary
        : section.expectedFiles.size > 0
          ? `涉及 ${section.expectedFiles.size} 个代码/配置文件（建议点击「AI 整理蓝图」提炼白话说明与试跑台）`
          : section.title;

    const node: BlueprintNode = {
      id,
      title: section.title,
      summary,
      origin: {
        kind: "requirement",
        reason: options?.sourcePath
          ? `自动从 ${options.sourcePath} 粗解析（建议点击「AI 整理蓝图」提炼因果脉络）`
          : "自动从规划文档粗解析（建议点击「AI 整理蓝图」提炼因果脉络）",
        ...(options?.sourcePath ? { sourceRef: options.sourcePath } : {}),
      },
      expectedFiles: Array.from(section.expectedFiles),
    };

    if (section.verifyCmd !== undefined) {
      node.verifyCmd = section.verifyCmd;
    }

    if (section.checklistItems.length > 0) {
      const assumptions: Assumption[] = section.checklistItems.map((item, aIdx) => {
        const assumption: Assumption = {
          id: `a-${id}-${aIdx + 1}`,
          statement: item.statement,
          risk: item.risk,
        };
        if (item.options) assumption.options = item.options;
        if (item.recommended) assumption.recommended = item.recommended;
        return assumption;
      });
      node.assumptions = assumptions;
    }

    return node;
  });

  const edges: BlueprintEdge[] = [];
  for (let i = 1; i < nodes.length; i += 1) {
    edges.push({ from: nodes[i - 1]!.id, to: nodes[i]!.id });
  }

  const blueprint: Blueprint = {
    version: "1",
    title: options?.title ?? docTitle ?? "Markdown Plan",
    createdAt: new Date().toISOString(),
    source: "markdown-fallback",
    nodes,
    edges,
  };
  if (docGoal !== undefined) {
    blueprint.goal = docGoal;
  }
  if (options?.baseRef !== undefined) {
    blueprint.baseRef = options.baseRef;
  }
  if (options?.sourcePath !== undefined) {
    blueprint.sourcePath = options.sourcePath;
  }

  return blueprint;
}
