import {
  type BrokenItem,
  describeBroken,
  groupBroken,
  isIdle,
  listBroken,
  listChoices,
} from "./brokenWork.js";
import { loadProjectContextConfig } from "./contextManager.js";
import { describeRework } from "./feedback.js";
import { type JournalEntry, type JournalSource, readJournal } from "./journal.js";
import { findMapGap, type NamedGap, nameGap } from "./mapGap.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import {
  checkMilestones,
  listMilestones,
  type Milestone,
  renderMilestoneIndex,
} from "./milestoneIndex.js";
import { type FoundWork, findWork } from "./otherWork.js";
import { describeBrought, describeLostVerdict } from "./ownerVerdicts.js";
import { type BorrowedPlan, borrowPlan } from "./planElsewhere.js";
import {
  type HumanNodeState,
  isFinished,
  type ReconciledNode,
  type WorkbenchSnapshot,
} from "./reconciler.js";
import { loadRules } from "./ruleStore.js";
import { isInForce, type Rule } from "./rules.js";
import { renderRules } from "./ruleText.js";
import { type RequirementRequest, readRequestsFile } from "./runners.js";
import type { Blueprint, EvidenceRun } from "./schema.js";
import { explainCommands, projectCommand, recordHints, recordHintsFor } from "./selfCommand.js";
import { loadBlueprintFromDisk, loadEvidenceFromDisk, loadWorkspaceSnapshot } from "./workspace.js";

type Locale = "zh" | "en";

export interface ResumeNode {
  id: string;
  title: string;
  /** `open`: not finished, and nobody has said here how far it is. */
  state: HumanNodeState | "open" | "unknown";
  reason?: string;
}

export interface ResumeBrief {
  root: string;
  project: string;
  goal: string;
  branch?: string;
  headSha?: string;
  /** Without what the project had before the plan. `done` includes what the owner accepted. */
  progress: { accepted: number; done: number; total: number };
  /** Nobody has planned anything here or mapped what there is. That says nothing about the project. */
  isUnrecorded?: true;
  nextStep: { nodeId?: string; text: string };
  /** Those in force. */
  rules: Rule[];
  /** What was finished and fails now; absent when nothing does. */
  broken?: BrokenItem[];
  /** Examples where the owner has to choose a wording; absent when there are none. */
  choices?: BrokenItem[];
  openNodes: ResumeNode[];
  /** Some of them are as they were when the map was drawn: nobody has compared that with the code. */
  hasOldNews?: true;
  /** Where the plan is kept that some of them are from, when that is another worktree. */
  planIn?: { folder: string; branch?: string };
  /** What the map of the project does not show; absent when it shows everything. */
  mapGap?: NamedGap;
  /** When the map was last compared with all of the code. */
  mappedAt?: string;
  /** What is done on other branches and in other worktrees and is not here yet; absent when nothing is. */
  otherWork?: FoundWork[];
  pendingDecisions: Array<{ id: string; nodeId: string; statement: string }>;
  failedAttempts: Array<{
    id: string;
    text: string;
    reason?: string;
    at: string;
    source: JournalSource;
  }>;
  milestones: Milestone[];
  recent: Array<{ id: string; at: string; text: string }>;
  repeatedFailures: Array<{ cmd: string; count: number }>;
  warnings: string[];
}

/** What to pick up first when several milestones are open. */
const NEXT_STEP_ORDER: Array<HumanNodeState | "failing"> = [
  "needs_rework",
  "failing",
  "in_progress",
  "needs_decision",
  "ready_for_review",
  "waiting",
  "blocked_upstream",
];

const STATE_LABELS: Record<Locale, Record<ResumeNode["state"] | "failing", string>> = {
  zh: {
    needs_rework: "需要返工",
    failing: "做好了，但现在没过检查",
    in_progress: "进行中",
    needs_decision: "等负责人拍板",
    ready_for_review: "等负责人看",
    waiting: "未开始",
    unfinished: "做了一半",
    blocked_upstream: "被上游卡住",
    checked: "做完了，检查通过",
    human_accepted: "已验收",
    existing: "已有",
    open: "没做完",
    unknown: "状态未知",
  },
  en: {
    needs_rework: "needs rework",
    failing: "finished, but its check fails now",
    in_progress: "in progress",
    needs_decision: "waiting for a human decision",
    ready_for_review: "waiting for the owner to look",
    waiting: "not started",
    unfinished: "half finished",
    blocked_upstream: "blocked by an upstream milestone",
    checked: "done, its checks pass",
    human_accepted: "accepted",
    existing: "already there",
    open: "not finished",
    unknown: "status unknown",
  },
};

const SOURCE_LABELS: Record<Locale, Record<JournalSource, string>> = {
  zh: { human: "负责人", agent: "AI 记录", system: "程序记录" },
  en: { human: "from the owner", agent: "noted by an AI", system: "recorded automatically" },
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Empty for records the brief leaves out or shows elsewhere. */
function describeEntry({ event }: JournalEntry, locale: Locale): string {
  const zh = locale === "zh";
  switch (event.kind) {
    case "attempt": {
      if (event.unconfirmed) return "";
      const label = {
        failed: zh ? "试过没成" : "Tried, failed",
        partial: zh ? "部分有效" : "Partly worked",
        worked: zh ? "做法有效" : "Worked",
      }[event.result];
      return `${label}: ${event.text}`;
    }
    case "milestone":
      return `${zh ? "迭代封存" : "Iteration sealed"}: ${event.label}`;
    case "signoff": {
      if (event.action === "accepted") return `${zh ? "验收通过" : "Accepted"}: ${event.title}`;
      // A note that holds from now on is listed with the rules.
      const note = event.note && event.noteScope !== "standing" ? ` (${event.note})` : "";
      return `${zh ? "打回返工" : "Sent back"}: ${event.title}${note}`;
    }
    default:
      return "";
  }
}

/**
 * `drawn`: what only the map calls still to be built. Nobody has asked for that yet.
 * `borrowed`: what is planned in another worktree. It is not the next step here.
 */
function pickNextStep(
  nodes: ReconciledNode[],
  broken: BrokenItem[],
  { drawn, borrowed }: { drawn: ReadonlySet<string>; borrowed?: BorrowedPlan },
  locale: Locale,
): ResumeBrief["nextStep"] {
  const zh = locale === "zh";
  for (const state of NEXT_STEP_ORDER) {
    const label = `${zh ? "：" : ": "}${STATE_LABELS[locale][state]}`;
    if (state === "failing") {
      const item = broken.find(({ setup }) => !setup);
      if (item && isIdle(item)) {
        const text = zh ? "看不出好坏，先让它跑一次" : "shows nothing now, get it to run";
        return { text: `${safeId(item.id)} ${item.title}${zh ? "：" : ": "}${text}` };
      }
      if (item?.advice) return { text: `${safeId(item.id)} ${item.title}${label}` };
      if (item) return { nodeId: item.id, text: `${item.title} (${safeId(item.id)})${label}` };
      continue;
    }
    const node = nodes.find(
      ({ id, humanState }) => humanState === state && !(state === "waiting" && drawn.has(id)),
    );
    if (node) return { nodeId: node.id, text: `${node.title} (${safeId(node.id)})${label}` };
  }
  if (nodes.length + (borrowed?.nodes.length ?? 0) === 0) {
    return {
      text: zh
        ? "没有记着要做的事，等负责人提需求。"
        : "Nothing is noted here that is to be done; wait for the owner.",
    };
  }
  const isOpen = (borrowed?.open.length ?? 0) > 0 || nodes.some((node) => !isFinished(node));
  return {
    text: zh
      ? `没有${isOpen ? "正在做的" : "未完成的里程碑"}，等负责人提新需求。`
      : `${isOpen ? "Nothing is in work" : "No open milestones"}; wait for the next requirement.`,
  };
}

/** What is missing before the owner can look at open work, or what they should know when they do. */
export function describeOpen(
  { openBecause, isUnproven }: Pick<ReconciledNode, "openBecause" | "isUnproven">,
  locale: Locale,
  isForAgent = false,
): string {
  const zh = locale === "zh";
  if (isUnproven) return zh ? "改过了，没有检查能证明" : "changed, but no check can prove it";
  if (!openBecause) return "";
  const list = (items: string[]) =>
    items.map((item) => quoteMemoryText(item)).join(zh ? "、" : ", ");
  if ("files" in openBecause) {
    return `${zh ? "计划里的这些文件还没动过：" : "planned files nobody has changed: "}${list(openBecause.files)}`;
  }
  if ("failing" in openBecause) {
    return `${zh ? "没过：" : "fails: "}${list(openBecause.failing)}`;
  }
  if ("unchecked" in openBecause) {
    return zh
      ? "检查还没用现在的代码跑过，跑通就算做完"
      : "its check has no result for the code as it is now; it is done once that passes";
  }
  if (!isForAgent) {
    return zh
      ? "没有检查，也没写怎么看，轮到 AI 补"
      : "nothing checks it and nobody says how to look, the AI's turn";
  }
  return zh
    ? "没有检查，看不出做没做完。补一个 verifyCmd 或例子；命令查不了的，写 look"
    : "nothing checks it, so nobody can tell whether it is done. Add a verifyCmd or an example; for what no command can tell, write look";
}

/** Adds what is planned in another worktree to what is planned here. */
function addBorrowed(brief: ResumeBrief, borrowed: BorrowedPlan, zh: boolean): void {
  const { open, progress, folder, branch } = borrowed;
  delete brief.isUnrecorded;
  brief.progress = {
    accepted: brief.progress.accepted + progress.accepted,
    done: brief.progress.done + progress.done,
    total: brief.progress.total + progress.total,
  };
  if (open.length === 0) return;
  brief.planIn = { folder, ...(branch ? { branch } : {}) };
  for (const { id, title, state, missing, sentBack } of open) {
    if (state !== "open") brief.hasOldNews = true;
    const said = sentBack?.note ? `${zh ? "：" : ": "}${sentBack.note}` : "";
    const reason = [
      sentBack && `${zh ? "负责人打回过" : "the owner sent it back"}${said}`,
      missing?.replace(/[。.]$/, ""),
    ]
      .filter(Boolean)
      .join(zh ? "；" : "; ");
    brief.openNodes.push({ id, title, state, ...(reason ? { reason } : {}) });
  }
}

/** Words in the code that usually mean that something is missing. */
function describeMarks(findings: ReconciledNode["findings"], locale: Locale): string {
  const [first] = findings;
  if (!first) return "";
  const { path, line, marker } = first;
  return locale === "zh"
    ? `代码里有 ${findings.length} 处“${marker}”这类记号，先看 ${path}:${line}`
    : `${findings.length} mark(s) like “${marker}” left in the code, see ${path}:${line}`;
}

/** Commands whose latest runs all failed, so a new session does not blindly run them a third time. */
function findRepeatedFailures(runs: EvidenceRun[]): ResumeBrief["repeatedFailures"] {
  const failing = new Map<string, number>();
  const settled = new Set<string>();
  const seen = new Set<string>();
  const newestFirst = [...runs].sort((a, b) => b.finishedAt.localeCompare(a.finishedAt));
  for (const run of newestFirst) {
    // One command run is stored once per milestone it touched.
    const key = `${run.cmd}\n${run.finishedAt}`;
    if (settled.has(run.cmd) || seen.has(key)) continue;
    seen.add(key);
    if (run.exitCode === 0) settled.add(run.cmd);
    else failing.set(run.cmd, (failing.get(run.cmd) ?? 0) + 1);
  }
  return [...failing]
    .filter(([, count]) => count >= 2)
    .map(([cmd, count]) => ({ cmd, count }))
    .slice(0, 3);
}

/** Never throws: a damaged state file costs its own section and adds a warning. */
export async function buildResumeBrief(
  cwd: string,
  opts: { locale: Locale; planPath?: string; snapshot?: WorkbenchSnapshot },
): Promise<ResumeBrief> {
  const { locale } = opts;
  const zh = locale === "zh";
  const brief: ResumeBrief = {
    root: cwd,
    project: "",
    goal: "",
    progress: { accepted: 0, done: 0, total: 0 },
    nextStep: { text: zh ? "无法判断，先修复下面的告警。" : "Unknown; fix the warnings below." },
    rules: loadRules(cwd, opts).rules.filter(isInForce),
    openNodes: [],
    pendingDecisions: [],
    failedAttempts: [],
    milestones: [],
    recent: [],
    repeatedFailures: [],
    warnings: [],
  };
  let plan: Pick<Blueprint, "nodes" | "iterations"> & Partial<Pick<Blueprint, "edges">> = {
    nodes: [],
  };
  let snapshot: WorkbenchSnapshot | undefined;
  let borrowed: BorrowedPlan | undefined;
  const elsewhere = findWork(cwd).catch(() => ({ work: [] }));

  try {
    snapshot =
      opts.snapshot ??
      (await loadWorkspaceSnapshot(cwd, { planPath: opts.planPath, locale, isBrief: true }));
    plan = snapshot.blueprint;
    brief.mappedAt = snapshot.blueprint.mappedAt;
    brief.project = snapshot.blueprint.title;
    brief.goal = snapshot.blueprint.goal ?? "";
    brief.branch = snapshot.git.branch;
    brief.headSha = snapshot.git.headSha;
    if (snapshot.nodes.length === 0) brief.isUnrecorded = true;
    const planned = snapshot.nodes.filter(({ humanState }) => humanState !== "existing");
    brief.progress = {
      accepted: planned.filter(({ humanState }) => humanState === "human_accepted").length,
      done: planned.filter(isFinished).length,
      total: planned.length,
    };
    if (!snapshot.blueprint.mappedRef) {
      borrowed = await borrowPlan(cwd, snapshot.blueprint).catch((err: unknown) => {
        const what = zh
          ? "项目的计划和图在另一个工作区里，没读出来，做到哪了可能没列全"
          : "The plan and the map are in another worktree and could not be read, so what is built and what is open may be incomplete here";
        brief.warnings.push(`${what}${zh ? "：" : ": "}${errorText(err)}`);
        // There is a record. It is only that nobody can read it.
        delete brief.isUnrecorded;
        return undefined;
      });
    }
    const drawn = new Set(
      plan.nodes.filter(({ existing }) => existing === false).map(({ id }) => id),
    );
    const gap = await findMapGap(cwd, snapshot.blueprint, snapshot.git.headSha);
    if (gap) brief.mapGap = nameGap(gap, snapshot.nodes);
    const lost = (snapshot.lostVerdicts ?? []).map((item) => describeLostVerdict(item, zh));
    brief.warnings.push(
      ...lost.map((text) => `${zh ? "已不在计划里：" : "Not in the plan: "}${text}`),
    );
    const broken = listBroken(snapshot);
    const choices = listChoices(snapshot);
    if (broken.length > 0) brief.broken = broken;
    if (choices.length > 0) brief.choices = choices;
    brief.nextStep =
      lost.length > 0
        ? {
            text: zh
              ? "负责人打回或驳回过的内容已不在计划里，先放回计划并处理。"
              : "Work the owner sent back or rejected is missing from the plan; put it back and deal with it first.",
          }
        : pickNextStep(snapshot.nodes, broken, { drawn, borrowed }, locale);
    for (const node of snapshot.nodes) {
      if (!isFinished(node)) {
        const isAsDrawn = node.humanState === "waiting" || node.humanState === "unfinished";
        if (isAsDrawn && drawn.has(node.id)) brief.hasOldNews = true;
        const reason = [
          node.missing?.replace(/[。.]$/, ""),
          describeRework(node, locale)[0],
          node.broughtVerdict && describeBrought(node.broughtVerdict, zh, true),
          describeOpen(node, locale, true),
          describeMarks(node.findings, locale),
        ]
          .filter(Boolean)
          .join(zh ? "；" : "; ");
        brief.openNodes.push({
          id: node.id,
          title: node.title,
          state: node.humanState,
          ...(reason ? { reason } : {}),
        });
      }
      for (const item of node.assumptionStates) {
        if (item.decision) continue;
        brief.pendingDecisions.push({ id: item.id, nodeId: node.id, statement: item.statement });
      }
    }
    if (borrowed) addBorrowed(brief, borrowed, zh);
  } catch (err: unknown) {
    brief.warnings.push(
      `${zh ? "项目状态读取失败" : "Project state could not be read"}: ${errorText(err)}`,
    );
    try {
      const blueprint = loadBlueprintFromDisk(cwd, opts.planPath);
      plan = blueprint;
      brief.project = blueprint.title;
      brief.goal = blueprint.goal ?? "";
      brief.progress.total = blueprint.nodes.length;
      brief.openNodes = blueprint.nodes
        .filter((node) => !node.iterationId && !node.existing)
        .map((node) => ({ id: node.id, title: node.title, state: "unknown" as const }));
    } catch {
      // The warning above already names the cause.
    }
  }

  try {
    brief.repeatedFailures = findRepeatedFailures(loadEvidenceFromDisk(cwd).runs);
  } catch {
    // Unreadable evidence already failed the snapshot above and is listed there.
  }

  const { loadError } = loadProjectContextConfig(cwd);
  if (loadError) {
    brief.warnings.push(
      zh
        ? `旧规则文件 .planlens/context.json 损坏，里面的规矩没有生效：${loadError}`
        : `.planlens/context.json is unreadable, so the rules kept in it are not in effect: ${loadError}`,
    );
  }

  if (readRequestsFile(cwd).corrupt) {
    brief.warnings.push(
      zh
        ? "需求记录 .planlens/requests.json 有损坏，派过的活可能显示不全；下次写入前会自动备份原文件。"
        : ".planlens/requests.json is damaged, so past dispatches may be incomplete; it is backed up before the next write.",
    );
  }

  const journal = readJournal(cwd);
  if (journal.readError) {
    brief.warnings.push(
      zh
        ? `开发日志打不开，里面的规矩和记录都没有列出来：${journal.readError}`
        : `The journal cannot be opened, so the rules and records in it are missing here: ${journal.readError}`,
    );
  }
  if (journal.badLineCount > 0) {
    brief.warnings.push(
      zh
        ? `开发日志有 ${journal.badLineCount} 行损坏，已跳过。`
        : `Skipped ${journal.badLineCount} damaged journal line(s).`,
    );
  }
  const newestFirst = journal.entries.filter((entry) => !entry.retracted).reverse();
  for (const { event, resolvedBy } of newestFirst) {
    if (event.kind !== "attempt" || event.result === "worked") continue;
    if (resolvedBy || event.unconfirmed) continue;
    brief.failedAttempts.push({
      id: event.id,
      text: event.text,
      at: event.at,
      source: event.source,
      ...(event.reason ? { reason: event.reason } : {}),
    });
  }
  brief.milestones = listMilestones(plan, journal.entries);
  if (snapshot) {
    const { blueprint } = snapshot;
    if (borrowed) {
      const { plan: other, nodes: parts } = borrowed;
      const nodes = [...parts, ...plan.nodes];
      const edges = [...other.edges, ...blueprint.edges];
      const iterations = [...(other.iterations ?? []), ...(plan.iterations ?? [])];
      brief.milestones = listMilestones({ nodes, edges, iterations }, journal.entries);
      brief.mappedAt = other.mappedAt;
      if (plan.nodes.length === 0) brief.project = other.title;
      brief.goal ||= other.goal ?? "";
    }
    // What a plan says is compared with the code of this worktree, so it cannot mislead here.
    const known = { ...snapshot, blueprint: borrowed?.plan ?? blueprint };
    brief.milestones = await checkMilestones(cwd, brief.milestones, known).catch(
      () => brief.milestones,
    );
  }
  const { work } = await elsewhere;
  if (work.length > 0) brief.otherWork = work;
  brief.recent = newestFirst
    .map((entry) => ({
      id: entry.event.id,
      at: entry.event.at,
      text: describeEntry(entry, locale),
    }))
    .filter((item) => item.text)
    .slice(0, 8);
  return brief;
}

/**
 * Without the line that explains the commands, see `explainCommands`, and without the milestone
 * list, which gets what is left of the total.
 */
const MAX_BRIEF_CHARS = 6_000;
/** Claude Code cuts injected text at 10,000 characters, and masking can lengthen it a little. */
const MAX_TOTAL_CHARS = 9_000;
const MAX_SUBAGENT_CHARS = 2_500;
const MAX_FILES_NAMED = 4;

/** How one record reads wherever it is quoted. */
export function recordLines(locale: Locale) {
  const zh = locale === "zh";
  const q = quoteMemoryText;
  const full = (text: string, max: number, command: string) =>
    q(text, max, zh ? `[已截短，全文见 \`${command}\`]` : `[cut, full text in \`${command}\`]`);
  const day = (iso?: string) => (iso ? iso.slice(0, 10) : zh ? "日期未知" : "undated");
  const from = (item: { id: string; at: string; source: JournalSource }) =>
    `${day(item.at)}, ${SOURCE_LABELS[locale][item.source]}, ${safeId(item.id)}`;
  return {
    day,
    failed: (item: ResumeBrief["failedAttempts"][number]) =>
      `${full(item.text, 400, "deadend list")}${item.reason ? `${zh ? "；原因：" : "; why: "}${full(item.reason, 300, "deadend list")}` : ""} (${from(item)})`,
    lesson: (item: Omit<ResumeBrief["failedAttempts"][number], "reason">) =>
      `${full(item.text, 600, "memory list")} (${from(item)})`,
  };
}

interface Section {
  title: string;
  lines: string[];
  /** Includes the items that did not make it into `lines`. */
  total: number;
  /** Shows the rest. */
  command: string;
  /** Holds for all of them, below the last one. */
  note?: string;
}

const section = <T>(
  title: string,
  items: T[],
  max: number,
  line: (item: T) => string,
  command = "resume --json",
): Section => ({
  title,
  lines: items.slice(0, max).map(line),
  total: items.length,
  command,
});

const brokenSections = (broken: BrokenItem[], max: number, locale: Locale): Section[] =>
  groupBroken(broken, locale).map(({ title, items }) => {
    const ids = items.slice(0, max).flatMap(({ id, setup }) => (setup ? [] : safeId(id)));
    const again = locale === "zh" ? "改好后再跑一次：" : "Run them again after the fix: ";
    return {
      ...section(title, items, max, (item) => `- ${describeBroken(item, locale)}`),
      ...(ids.length > 0 ? { note: `${again}\`verify ${ids.join(" ")}\`` } : {}),
    };
  });

function openSection(
  { openNodes: nodes, hasOldNews, planIn }: ResumeBrief,
  max: number,
  locale: Locale,
): Section {
  const zh = locale === "zh";
  const q = quoteMemoryText;
  const open = section(
    zh ? "未完成的里程碑" : "Open Milestones",
    nodes,
    max,
    (node) =>
      `- ${q(node.title)} (${safeId(node.id)}): ${STATE_LABELS[locale][node.state]}${node.reason ? ` - ${q(node.reason, 200)}` : ""}`,
  );
  const old = zh
    ? "做了一半和未开始的，写的是画图那天的情况，动手前先看代码和别的分支。"
    : "What is half finished or not started is described as it was when the map was drawn: look at the code and the other branches first.";
  const branch = planIn?.branch
    ? zh
      ? `（分支 ${q(planIn.branch, 80)}）`
      : ` (branch ${q(planIn.branch, 80)})`
    : "";
  const elsewhere =
    planIn &&
    (zh
      ? `计划和图存在 ${q(planIn.folder, 240)}${branch}，这里的代码可能不一样。`
      : `The plan and the map are kept in ${q(planIn.folder, 240)}${branch}. The code here may differ.`);
  // Where nothing is left to change, nothing else would show that the owner can look again.
  const again = zh
    ? "需要返工的，如果代码本来就符合要求，就存一条能看出来的例子跑通它：`example add --node <编号>`。不然没人知道可以复看了。已有的例子写的是旧要求，就改那一条，不要另存。"
    : "Where the code already does what was asked, store an example that shows it and passes: `example add --node <id>`. Otherwise nobody hears that it is ready for another look. Change an example that shows the old requirement instead of adding a second one.";
  const isSentBack = nodes.some(({ state }) => state === "needs_rework");
  const notes = [elsewhere, hasOldNews && old, isSentBack && again].filter(Boolean);
  return notes.length > 0 ? { ...open, note: notes.join("\n") } : open;
}

function describeAgo(iso: string, zh: boolean): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return zh ? "刚刚" : "just now";
  if (minutes < 60) return zh ? `${minutes} 分钟前` : `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return zh ? `${hours} 小时前` : `${hours} h ago`;
}

function otherSection(work: FoundWork[], max: number, locale: Locale): Section {
  const zh = locale === "zh";
  const q = quoteMemoryText;
  const line = ({ name, task = "", title = "", at, openFiles = 0, files }: FoundWork) => {
    const shown = files.slice(0, MAX_FILES_NAMED).map((file) => q(file, 80));
    const more = files.length - shown.length;
    const where = `${q(name, 80)}${zh ? "，" : ", "}${describeAgo(at, zh)}`;
    const what = [
      task && q(task, 120),
      title && q(title, 120),
      openFiles > 0 && (zh ? `${openFiles} 个文件还没提交` : `${openFiles} file(s) not committed`),
    ].filter(Boolean);
    return zh
      ? `- ${what.join("，")}（${where}）：${shown.join("、")}${more > 0 ? ` 等 ${files.length} 个文件` : ""}`
      : `- ${what.join(", ")} (${where}): ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  };
  return {
    ...section(
      zh ? "别的分支正在做，还没合进来" : "In Work on Other Branches, Not Merged Yet",
      work,
      max,
      line,
    ),
    note: zh
      ? "这些不要重复做。要改同一处时，先用 `git diff HEAD...<分支>` 看那边改了什么。"
      : "Do not build any of this a second time. Before you change the same place, look at what was done there: `git diff HEAD...<branch>`.",
  };
}

function mapSection({ files, gone, changed }: NamedGap, max: number, locale: Locale): Section {
  const zh = locale === "zh";
  const q = quoteMemoryText;
  const lines = [
    ...files.map((file) => `- ${q(file, 120)}`),
    ...gone.map(({ id, title }) =>
      zh
        ? `- ${q(title, 60)} (${safeId(id)}) 的代码已经不在原来的地方`
        : `- The code of ${q(title, 60)} (${safeId(id)}) is no longer where it was`,
    ),
    ...changed.map(({ id, title, missing }) => {
      const name = `${q(title, 60)} (${safeId(id)})`;
      if (missing) {
        return zh
          ? `- ${name} 画图时没做完：“${q(missing, 160)}”，之后有人接着做了，看看还差不差`
          : `- ${name} was not finished when the map was drawn: "${q(missing, 160)}". Somebody went on with it since, so see whether that still holds`;
      }
      return zh
        ? `- ${name} 改了很多，说明和连线可能不对了`
        : `- ${name} was changed a lot, so what the map says about it may be wrong`;
    }),
  ];
  return {
    ...section(
      zh ? "功能图落后于代码的地方" : "Where the Map Is Behind the Code",
      lines,
      max,
      (line) => line,
    ),
    note: zh
      ? "上面单列文件名的，是图上还没有的新代码。负责人和以后的 AI 都靠这张图了解项目，手上的事做完后改对，不用请示：`map show > .planlens/map.json` 取出现在的图；新文件写进它属于的那块，是新功能就加一块、连好线；写着没做完、现在已经用得上的，把 existing 改成 true、去掉 missing；再 `map set < .planlens/map.json` 存回去。工具脚本不用加，存过一次就不再提。"
      : "The files named above are new code that is on no part of the map. The owner and the agents after you learn from this map what the project is, so correct it when your task is done, without asking: `map show > .planlens/map.json` gets it; put each file into the part it belongs to, or add a part with its edges for a new feature; write existing: true and leave out missing for what can be used by now; then store it with `map set < .planlens/map.json`. Helper scripts can stay out; after that they are not mentioned again.",
  };
}

function briefSections(brief: ResumeBrief, locale: Locale) {
  const zh = locale === "zh";
  const q = quoteMemoryText;
  const record = recordLines(locale);
  const failedIds = new Set(brief.failedAttempts.map((item) => item.id));
  return {
    warnings: section(zh ? "告警" : "Warnings", brief.warnings, 5, (text) => `- ${q(text, 240)}`),
    broken: brokenSections(brief.broken ?? [], 6, locale),
    choices: section(
      zh ? "等负责人选新旧写法" : "Wordings the Owner Has to Choose Between",
      brief.choices ?? [],
      3,
      (item) => `- ${describeBroken(item, locale)}`,
    ),
    openNodes: openSection(brief, 8, locale),
    other: otherSection(brief.otherWork ?? [], 5, locale),
    map: brief.mapGap ? [mapSection(brief.mapGap, 8, locale)] : [],
    pending: section(
      zh ? "等负责人拍板" : "Pending Decisions",
      brief.pendingDecisions,
      5,
      (item) => `- ${q(item.statement)} (${safeId(item.id)})`,
    ),
    failed: section(
      zh ? "试过没成的做法（别原样再试）" : "Approaches That Failed (do not retry them unchanged)",
      brief.failedAttempts,
      6,
      (item) => `- ${record.failed(item)}`,
      "deadend list",
    ),
    repeated: section(
      zh ? "连续失败的命令" : "Commands Failing Repeatedly",
      brief.repeatedFailures,
      3,
      (item) =>
        zh
          ? `- ${q(item.cmd)}：最近连续失败 ${item.count} 次`
          : `- ${q(item.cmd)}: last ${item.count} runs failed`,
    ),
    recent: section(
      zh ? "最近发生的事" : "Recent Activity",
      brief.recent.filter((item) => !failedIds.has(item.id)),
      8,
      (item) => `- ${record.day(item.at)} ${q(item.text)}`,
      "memory list",
    ),
  };
}

/**
 * One item per section per round, so a long project shortens its lists instead of losing whole
 * ones. A section without room for a single item still says how many there are.
 */
function fitSections(sections: Section[], maxChars: number, locale: Locale): string[] {
  const moreLine = (item: Section, count: number) =>
    locale === "zh"
      ? `- 另有 ${count} 条，运行 \`${item.command}\` 查看`
      : `- ${count} more, run \`${item.command}\``;
  const render = (item: Section, count: number) => {
    const more = item.total > count ? [moreLine(item, item.total - count)] : [];
    const note = item.note ? [item.note] : [];
    return [`## ${item.title}`, ...item.lines.slice(0, count), ...more, ...note].join("\n");
  };
  const filled = sections.filter((item) => item.lines.length > 0);
  const whole = filled.map((item) => render(item, item.lines.length));
  if (whole.join("\n\n").length <= maxChars) return whole;

  const shown = new Map<Section, number>();
  // What every section needs comes first out of the budget.
  let room = filled.reduce((left, item) => left - render(item, 0).length - 3, maxChars);
  let growing = filled;
  while (growing.length > 0) {
    growing = growing.filter((item) => {
      const count = shown.get(item) ?? 0;
      const line = item.lines[count];
      if (line === undefined) return false;
      if (line.length + 1 > room) return false;
      room -= line.length + 1;
      shown.set(item, count + 1);
      return true;
    });
  }
  return filled.map((item) => render(item, shown.get(item) ?? 0));
}

/** Rules take what the other sections leave, and at least this share. */
const MIN_RULES_SHARE = 0.6;

function fitAroundRules(
  brief: ResumeBrief,
  sections: Section[],
  maxChars: number,
  locale: Locale,
): string[] {
  const wanted = fitSections(sections, Number.POSITIVE_INFINITY, locale).join("\n\n").length;
  const rules = renderRules(brief.rules, {
    locale,
    maxChars: Math.max(maxChars - wanted - 2, Math.floor(maxChars * MIN_RULES_SHARE)),
  });
  return [rules, ...fitSections(sections, maxChars - rules.length - 2, locale)].filter(Boolean);
}

/** For a project that PlanLens has only just met: to an agent, silence would sound like all is done. */
function describeUnrecorded(root: string, locale: Locale): string[] {
  const command = projectCommand("map", root, locale);
  return locale === "zh"
    ? [
        "进度：还没有记录，没有计划，也没画过功能图。做好了哪些、还差哪些，要看代码和提交记录。",
        `负责人想看清有哪些功能、做到哪了时，可以画一张功能图，以后每次开工都会带上：运行 \`${command}\` 看怎么画。`,
      ]
    : [
        "Progress: not recorded. There is no plan and no map, so what is built and what is missing only the code and the commits can tell.",
        `When the owner wants to see what there is and how far it is, offer to draw a map, which every later session is given: \`${command}\` prints how.`,
      ];
}

/** `request`: the task the session was started for; it replaces the project's own next step. */
export function renderResume(
  brief: ResumeBrief,
  locale: Locale,
  request?: Pick<RequirementRequest, "id" | "title" | "expectedOutcome" | "promptFile">,
): string {
  const zh = locale === "zh";
  const q = quoteMemoryText;
  const task = request
    ? [
        `${zh ? "本会话接的需求：" : "Task of this session: "}${q(request.title)} (${safeId(request.id)})`,
        `${zh ? "期望结果：" : "Expected outcome: "}${q(request.expectedOutcome, 600)}`,
        ...(request.promptFile
          ? [`${zh ? "完整派单内容：" : "Full instructions: "}${q(request.promptFile, 200)}`]
          : []),
      ]
    : [`${zh ? "下一步：" : "Next step: "}${q(brief.nextStep.text, 200)}`];
  const { total, done, accepted } = brief.progress;
  const header = [
    `# ${zh ? "接续摘要" : "Resume Brief"}: ${q(brief.project || (zh ? "未命名项目" : "Untitled project"))}`,
    zh
      ? "以下是项目记录：规矩照着做，其余供了解现状。用户当前的要求优先；要长期改的，就更新那条规矩。"
      : "Project records: follow the rules, the rest is background. The user's current request takes priority; if it changes a rule for good, update that rule.",
    ...(brief.goal ? [`${zh ? "目标：" : "Goal: "}${q(brief.goal, 240)}`] : []),
    ...(brief.branch
      ? [
          `${zh ? "分支：" : "Branch: "}${q(brief.branch)}${brief.headSha ? ` @ ${brief.headSha.slice(0, 7)}` : ""}`,
        ]
      : []),
    ...(brief.isUnrecorded
      ? describeUnrecorded(brief.root, locale)
      : [
          zh
            ? `进度：${total} 个里程碑，做完 ${done} 个，其中负责人验收过 ${accepted} 个`
            : `Progress: ${done} of ${total} milestones done, ${accepted} of them accepted by the owner`,
        ]),
    ...task,
  ].join("\n");
  const { warnings, broken, choices, openNodes, other, map, pending, failed, repeated, recent } =
    briefSections(brief, locale);
  const sections = [
    ...[warnings, ...broken, choices, openNodes, other, ...map],
    ...[pending, failed, repeated, recent],
  ];
  const room = MAX_BRIEF_CHARS - header.length - 4;
  const everything = fitAroundRules(brief, sections, Number.POSITIVE_INFINITY, locale);
  const spelledOut = recordHints(locale, brief.root).join("\n");
  // These commands take a quarter of the room. Where records would be cut for them, they are short
  // and explained once, like the others.
  const footer =
    everything.join("\n\n").length + spelledOut.length <= room
      ? spelledOut
      : recordHintsFor(locale, (args) => args).join("\n");
  const parts = [header, ...fitAroundRules(brief, sections, room - footer.length, locale)];
  const howToRun = explainCommands([...parts, footer].join("\n"), brief.root, locale);
  const body = [...parts, howToRun].filter(Boolean).join("\n\n");
  const open = new Set(brief.openNodes.map((node) => node.id));
  const milestones = renderMilestoneIndex(
    brief.milestones.filter((item) => !open.has(item.id)),
    {
      projectRoot: brief.root,
      locale,
      mappedAt: brief.mappedAt,
      maxChars: MAX_TOTAL_CHARS - body.length - footer.length - 4,
    },
  );
  return [body, milestones, footer].filter(Boolean).join("\n\n");
}

/** Sections as a message of their own, for a session that is under way. */
function renderAlone(sections: Section[], projectRoot: string, locale: Locale): string {
  const text = fitSections(sections, Number.POSITIVE_INFINITY, locale).join("\n\n");
  if (!text) return "";
  return [text.slice(1), explainCommands(text, projectRoot, locale)].join("\n");
}

/** What broke. Names the first few and counts the rest. */
export const renderBroken = (items: BrokenItem[], projectRoot: string, locale: Locale): string =>
  renderAlone(brokenSections(items, 3, locale), projectRoot, locale);

/** What the map lacks, for the agent that has just committed something. */
export const renderMapGap = (gap: NamedGap, projectRoot: string, locale: Locale): string =>
  renderAlone([mapSection(gap, 12, locale)], projectRoot, locale);

/** What the project knows, for an agent that starts without the main session's context. */
function renderMemory(brief: ResumeBrief, sections: Section[], locale: Locale): string {
  const zh = locale === "zh";
  const header = [
    `# ${zh ? "项目记忆" : "Project Memory"}: ${quoteMemoryText(brief.project || (zh ? "未命名项目" : "Untitled project"))}`,
    zh
      ? "以下是项目记录：规矩照着做，其余供了解背景。你接到的任务优先；它和某条规矩冲突时，在回复里指出来。"
      : "Project records: follow the rules, the rest is background. The task you were given takes priority; if it conflicts with a rule, say so in your reply.",
    ...(brief.goal ? [`${zh ? "目标：" : "Goal: "}${quoteMemoryText(brief.goal, 240)}`] : []),
  ].join("\n");
  const body = fitAroundRules(brief, sections, MAX_SUBAGENT_CHARS - header.length - 2, locale);
  return body.length > 0 ? [header, ...body].join("\n\n") : "";
}

const withHowTo = (text: string, { root }: ResumeBrief, locale: Locale): string =>
  [text, explainCommands(text, root, locale)].filter(Boolean).join("\n\n");

/**
 * For a helper agent. Leaves out open work and next steps, so it sticks to its own task. How to
 * record something fills the room that is left, what helps it most first. Empty when the project
 * has nothing it should know.
 */
export function renderSubagentBrief(brief: ResumeBrief, locale: Locale): string {
  const { broken, choices, failed } = briefSections(brief, locale);
  const memory = renderMemory(brief, [...broken, choices, failed], locale);
  if (!memory) return "";
  const lines = [memory, ""];
  // Where a rule had to be cut, there is no room.
  if (memory.includes(renderRules(brief.rules, { locale, maxChars: Infinity }))) {
    for (const hint of recordHintsFor(locale, (args) => args).reverse()) {
      if ([...lines, hint].join("\n").length <= MAX_SUBAGENT_CHARS) lines.push(hint);
    }
  }
  return withHowTo(lines.join("\n").trimEnd(), brief, locale);
}

/**
 * For an agent that starts a new line of work: what the project knows, plus what is already built.
 * What is broken stays out, because that is about other code. Empty when there is nothing to know.
 */
export function renderNewWorktreeBrief(brief: ResumeBrief, locale: Locale): string {
  const { failed } = briefSections(brief, locale);
  const memory = withHowTo(renderMemory(brief, [failed], locale), brief, locale);
  const open = new Set(brief.openNodes.map((node) => node.id));
  const milestones = renderMilestoneIndex(
    brief.milestones.filter((item) => !open.has(item.id)),
    {
      projectRoot: brief.root,
      locale,
      mappedAt: brief.mappedAt,
      maxChars: MAX_TOTAL_CHARS - memory.length,
    },
  );
  const parts = [memory, milestones].filter(Boolean);
  return parts.length > 0
    ? [...parts, recordHints(locale, brief.root).join("\n")].join("\n\n")
    : "";
}
