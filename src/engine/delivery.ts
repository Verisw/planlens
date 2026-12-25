import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { groupFailing, listOffGuard } from "./attention.js";
import { hasFailed } from "./attribution.js";
import { describeSetup, isIdle } from "./brokenWork.js";
import { plain } from "./exampleCheck.js";
import type { ExampleView } from "./exampleViews.js";
import { shortRef } from "./feedback.js";
import { maskKnownSecrets, maskOutputTail } from "./knownSecrets.js";
import { hasFailedLast, whatIsInTheWay } from "./milestoneChecks.js";
import {
  type HumanNodeState,
  isFinished,
  isFinishedButFailing,
  type ReconciledNode,
  type WorkbenchSnapshot,
} from "./reconciler.js";
import { redactSecrets } from "./secretPatterns.js";
import { isSentBack } from "./standing.js";

const execFileAsync = promisify(execFile);

/** How much of what a hook said is passed on. */
const MAX_SAID = 1_000;

export interface DeliveryFileChange {
  path: string;
  /** Two letters as git has them, first for what is staged. */
  status: string;
}

export interface DeliveryStatus {
  branch: string;
  headSha: string;
  baseRef: string;
  /** Without what the project had before the plan, like the counts below. */
  totalNodes: number;
  doneCount: number;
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
  /** Those that make a commit ask once more: what fails, or was not checked on this code. */
  doubts: string[];
  /** Ids of confirmed examples without a result for the code as it is now. */
  examplesToRun: string[];
  suggestedCommitMessage: string;
  deliverySummaryMarkdown: string;
}

async function execGit(cwd: string, args: string[], input = ""): Promise<string> {
  const run = execFileAsync("git", ["-c", "core.quotepath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  // Git may be done before it has read all of it.
  run.child.stdin?.on("error", () => undefined).end(input);
  return (await run).stdout;
}

/** Everything that is not committed, without the records of PlanLens: what a commit takes. */
async function listUncommitted(cwd: string): Promise<DeliveryFileChange[]> {
  const all = ["--untracked-files=all", "--", ":/", ":!.planlens"];
  const entries = (await execGit(cwd, ["status", "--porcelain", "-z", ...all])).split("\0");
  const changes: DeliveryFileChange[] = [];
  for (let i = 0; i < entries.length - 1; i += 1) {
    const status = entries[i]!.slice(0, 2);
    changes.push({ path: entries[i]!.slice(3), status });
    // The name it had before follows.
    if (/[RC]/.test(status)) i += 1;
  }
  return changes;
}

/** Nothing checks it, and nobody was told what to look at. */
const isBare = ({ openBecause }: ReconciledNode): boolean =>
  openBecause !== undefined && "noCheck" in openBecause;

/**
 * What a delivery takes along: finished work, and what nothing checks, which the owner is told
 * before. Not what failed last, before it passes, nor what is only on another branch.
 */
export const isDeliverable = (node: ReconciledNode): boolean =>
  !node.iterationId &&
  !hasFailedLast(node.checks) &&
  node.checks.level !== "elsewhere" &&
  (node.humanState === "human_accepted" || node.humanState === "checked" || isBare(node));

const isPlanned = ({ humanState }: ReconciledNode): boolean => humanState !== "existing";

function buildSuggestedCommitMessage(
  cwd: string,
  snapshot: WorkbenchSnapshot,
  locale: "zh" | "en" = "zh",
): string {
  const isZh = locale === "zh";
  const folder = snapshot.mode.demo ? "payments" : path.basename(cwd);
  const scope = folder.replace(/[^a-zA-Z0-9_-]/g, "") || "app";
  const planned = snapshot.nodes.filter(isPlanned);
  const done = planned.filter(isDeliverable);
  const targetNodes =
    done.length > 0
      ? done
      : planned.filter(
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
    doneCount: number;
    verifiedCount: number;
    verifiableCount: number;
    uncommittedFiles: DeliveryFileChange[];
  },
  locale: "zh" | "en",
): string {
  const isZh = locale === "zh";
  const nodes = snapshot.nodes.filter(isPlanned);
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
      ? `- **分支：** \`${statusMeta.branch || "没有分支"}\`（从 \`${shortRef(statusMeta.baseRef)}\` 算起，有 ${statusMeta.aheadCommitCount} 个新提交）`
      : `- **Branch:** \`${statusMeta.branch || "none"}\` (${statusMeta.aheadCommitCount} new commit(s) since \`${shortRef(statusMeta.baseRef)}\`)`,
    isZh
      ? `- **做完了：** ${statusMeta.doneCount}/${nodes.length}`
      : `- **Done:** ${statusMeta.doneCount}/${nodes.length}`,
    isZh
      ? `- **检查通过：** ${statusMeta.verifiedCount}/${nodes.length}（有检查命令的 ${statusMeta.verifiableCount} 个）`
      : `- **Checks passed:** ${statusMeta.verifiedCount}/${nodes.length} (${statusMeta.verifiableCount} have a check of their own)`,
    isZh
      ? `- **还没提交的文件：** ${statusMeta.uncommittedFiles.length}`
      : `- **Files not committed yet:** ${statusMeta.uncommittedFiles.length}`,
    "",
    isZh ? "### 里程碑" : "### Milestones",
  );

  for (const node of nodes) {
    const icon =
      node.humanState === "needs_rework" || isFinishedButFailing(node)
        ? "🔴"
        : isFinished(node)
          ? "✅"
          : node.humanState === "ready_for_review"
            ? "🟡"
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

const namesOf = (examples: ExampleView[], isZh: boolean): string =>
  examples
    .map((example) => {
      const why = whatIsInTheWay(example);
      return `${example.label} ${example.title}${why && (isZh ? `（${why}）` : ` (${why})`)}`;
    })
    .join(isZh ? "、" : ", ");

/** Confirmed examples whose result is about earlier code. */
const listToRun = (examples: ExampleView[]): ExampleView[] =>
  examples.filter(
    ({ isConfirmed, counts, state, isEarlier }) =>
      isConfirmed && counts && (state === "changed" || state === "not-run" || isEarlier),
  );

/** What fails or was not checked on this code. The list on the page decides what fails. */
function listDoubts({ nodes, examples = [] }: WorkbenchSnapshot, isZh: boolean): string[] {
  const setup = describeSetup({ nodes, examples }, isZh ? "zh" : "en");
  const join = (items: string[]) => items.join(isZh ? "、" : ", ");
  const failing = groupFailing(nodes).map(({ nodes: [first, ...others], culprits }) => {
    const more = isZh ? ` 等 ${others.length + 1} 个` : ` and ${others.length} more`;
    const why = isZh ? `（${join(culprits)}）` : ` (${join(culprits)})`;
    return `${first!.title}${others.length > 0 ? more : ""}${why}`;
  });
  const offGuard = listOffGuard(nodes, examples).filter(({ advice }) => advice !== "wording-waits");
  const nameWith = (title: string, some: ExampleView[]) => {
    const command = `\`planlens verify ${some.map(({ label }) => label).join(" ")}\``;
    const names = namesOf(some, isZh);
    return (
      some.length > 0 &&
      (isZh
        ? `${title}：${names}。改好后运行 ${command}。`
        : `${title}: ${names}. Run ${command} after the fix.`)
    );
  };
  // Finished long ago and never checked on this computer is no news.
  const unchecked = nodes.filter((node) => {
    const { checks, verifyCmd, latestEvidence, evidenceStale, iterationId, lacks } = node;
    return (
      isFinished(node) &&
      !lacks &&
      checks.level !== "failed" &&
      checks.level !== "elsewhere" &&
      Boolean(verifyCmd?.trim() || hasFailed(latestEvidence)) &&
      (latestEvidence ? evidenceStale : isPlanned(node) && !iterationId)
    );
  });
  const bare = nodes.filter(isBare);
  const toRun = listToRun(examples).filter((example) => !offGuard.includes(example));
  return [
    failing.length > 0 &&
      (isZh
        ? `做好的东西现在没过检查：${join(failing)}。`
        : `Finished work fails its check: ${join(failing)}.`),
    nameWith(
      isZh ? "确认过的例子没过" : "Confirmed examples fail",
      offGuard.filter((example) => !isIdle(example)),
    ),
    nameWith(
      isZh ? "确认过的例子现在看不出好坏" : "Confirmed examples show nothing now",
      offGuard.filter(isIdle),
    ),
    setup,
    unchecked.length > 0 &&
      (isZh
        ? `做好的东西改过以后还没重查：${join(unchecked.map(({ title }) => title))}。`
        : `Finished work was not checked on the code as it is now: ${join(unchecked.map(({ title }) => title))}.`),
    bare.length > 0 &&
      (isZh
        ? `没有检查、也没人看过，提交就算做完了：${join(bare.map(({ title }) => title))}。`
        : `Nothing checks these and nobody looked at them; a commit counts them as done: ${join(bare.map(({ title }) => title))}.`),
    toRun.length > 0 &&
      (isZh
        ? `有 ${toRun.length} 条例子还没用现在的代码跑过：${join(toRun.map(({ label }) => label))}。`
        : `${toRun.length} example(s) have not run on the code as it is now: ${join(toRun.map(({ label }) => label))}.`),
  ].filter((text): text is string => typeof text === "string");
}

const UNSETTLED: Record<"zh" | "en", Partial<Record<HumanNodeState, string>>> = {
  zh: {
    needs_rework: "打回了，等 AI 重做",
    ready_for_review: "等你看",
    needs_decision: "等你拍板",
  },
  en: {
    needs_rework: "sent back, the AI has to redo it",
    ready_for_review: "waits for you to look at it",
    needs_decision: "waits for your decision",
  },
};

/**
 * Work that is not settled and has changes, which only show compared with the base. Undefined when
 * the base can move without losing anything.
 */
export function describeUnsettled(
  nodes: ReconciledNode[],
  locale: "zh" | "en",
): string | undefined {
  const isZh = locale === "zh";
  const open = nodes.filter(
    (node) =>
      node.humanState === "needs_rework" ||
      node.humanState === "ready_for_review" ||
      (!isFinished(node) && node.matchedFiles.length > 0),
  );
  if (open.length === 0) return undefined;
  const names = open.map(({ title, humanState }) => {
    const state = UNSETTLED[locale][humanState] ?? (isZh ? "还在做" : "still being built");
    return isZh ? `${title}（${state}）` : `${title} (${state})`;
  });
  return isZh
    ? `起点一动，就看不出这些改过什么了：${names.join("、")}。先把它们做完，再重新算起。`
    : `Once the base moves, nobody can tell what changed in these: ${names.join(", ")}. Finish them first.`;
}

export async function getDeliveryStatus(
  cwd: string,
  snapshot: WorkbenchSnapshot,
  locale: "zh" | "en" = "zh",
): Promise<DeliveryStatus> {
  const isZh = locale === "zh";
  const planned = snapshot.nodes.filter(isPlanned);
  const totalNodes = planned.length;
  const doneCount = planned.filter(isFinished).length;
  const verifiedCount = planned.filter((n) => n.status === "verified").length;
  const verifiableCount = planned.filter((n) => Boolean(n.verifyCmd?.trim())).length;
  const pendingDecisionCount = snapshot.summary.pendingAssumptionsCount;
  // What only builds on such work is not counted again.
  const reworkCount = snapshot.nodes.filter(isSentBack).length;
  const scopeDriftCount = snapshot.summary.scopeDriftCount;
  const warningsCount = snapshot.summary.warningsCount;

  let uncommittedFiles: DeliveryFileChange[] = [];
  let aheadCommitCount = 0;

  if (snapshot.mode.demo) {
    // The folder it was started in has nothing to do with it.
    uncommittedFiles = snapshot.git.files.map(({ path: file, status }) => ({
      path: file,
      status: status === "added" ? "A" : "M",
    }));
  } else if (snapshot.git.isGitRepo) {
    try {
      uncommittedFiles = await listUncommitted(cwd);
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

  const examples = snapshot.examples ?? [];
  const blockers: string[] = [];
  const namesIn = (...states: HumanNodeState[]) =>
    planned
      .filter((node) => states.includes(node.humanState) && !isBare(node))
      .map(({ title }) => title);
  const undone = namesIn("waiting", "unfinished", "in_progress", "blocked_upstream");
  if (undone.length > 0) {
    blockers.push(
      isZh
        ? `还有 ${undone.length} 个没做完：${undone.join("、")}。`
        : `${undone.length} milestone(s) are not done: ${undone.join(", ")}.`,
    );
  }
  const unseen = namesIn("ready_for_review");
  if (unseen.length > 0) {
    blockers.push(
      isZh
        ? `有 ${unseen.length} 个要你看一眼：${unseen.join("、")}。`
        : `${unseen.length} milestone(s) wait for you to look: ${unseen.join(", ")}.`,
    );
  }
  if (pendingDecisionCount > 0) {
    blockers.push(
      isZh
        ? `还有 ${pendingDecisionCount} 个问题等你拍板。`
        : `${pendingDecisionCount} question(s) wait for your decision.`,
    );
  }
  if (reworkCount > 0) {
    blockers.push(
      isZh
        ? `有 ${reworkCount} 个打回了，还没重做完。`
        : `${reworkCount} milestone(s) were sent back and are not done again.`,
    );
  }
  const doubts = listDoubts(snapshot, isZh);
  blockers.push(...doubts);
  const choices = examples.filter(({ advice }) => advice === "wording-waits");
  if (choices.length > 0) {
    const names = namesOf(choices, isZh);
    blockers.push(isZh ? `等你选新写法还是旧写法：${names}。` : `Choose a wording: ${names}.`);
  }
  if (warningsCount > 0) {
    blockers.push(
      isZh
        ? `代码里有 ${warningsCount} 处“TODO”这类记号。`
        : `${warningsCount} mark(s) like “TODO” left in the code.`,
    );
  }
  if (scopeDriftCount > 0) {
    blockers.push(
      isZh
        ? `有 ${scopeDriftCount} 个改过的文件不在计划里。`
        : `${scopeDriftCount} changed file(s) are not in the plan.`,
    );
  }

  const lostVerdicts = snapshot.lostVerdicts ?? [];
  if (lostVerdicts.length > 0) {
    const titles = lostVerdicts.map((item) => item.title).join(isZh ? "、" : ", ");
    blockers.push(
      isZh
        ? `有 ${lostVerdicts.length} 条打回或驳回还没处理，但计划里已经找不到对应内容：${titles}。`
        : `${lostVerdicts.length} send-back(s) or rejection(s) are unresolved but gone from the plan: ${titles}.`,
    );
  }

  return {
    branch: snapshot.git.branch,
    headSha: snapshot.git.headSha,
    baseRef: snapshot.git.baseRef,
    totalNodes,
    doneCount,
    verifiedCount,
    verifiableCount,
    pendingDecisionCount,
    reworkCount,
    scopeDriftCount,
    warningsCount,
    uncommittedFiles,
    aheadCommitCount,
    readyToDeliver: blockers.length === 0,
    blockers,
    doubts,
    examplesToRun: listToRun(examples).map(({ exampleId }) => exampleId),
    suggestedCommitMessage: buildSuggestedCommitMessage(cwd, snapshot, locale),
    deliverySummaryMarkdown: buildDeliverySummaryMarkdown(
      snapshot,
      {
        branch: snapshot.git.branch,
        baseRef: snapshot.git.baseRef,
        aheadCommitCount,
        doneCount,
        verifiedCount,
        verifiableCount,
        uncommittedFiles,
      },
      locale,
    ),
  };
}

export type CommitOutcome =
  | { ok: true; commitSha: string; message: string }
  /** `files`: all there are now, when some of them are not among those the owner saw. */
  | { ok: false; code: "DELIVERY_FILES_CHANGED"; files: DeliveryFileChange[] }
  | { ok: false; code: "NOTHING_TO_COMMIT" }
  /** What git or a hook of the project said, if anything. */
  | { ok: false; code: "COMMIT_FAILED"; detail: string };

/**
 * Commits all changes except the records of PlanLens, but nothing the owner has not seen: `seen` is
 * missing for a page that is older than this. Never pushes or merges.
 */
export async function commitLocalDelivery(
  cwd: string,
  text: string,
  seen?: string[],
): Promise<CommitOutcome> {
  const message = redactSecrets(maskKnownSecrets(cwd, text)).trim();
  try {
    const files = await listUncommitted(cwd);
    if (files.length === 0) return { ok: false, code: "NOTHING_TO_COMMIT" };
    const known = new Set(seen);
    if (seen && files.some((file) => !known.has(file.path))) {
      return { ok: false, code: "DELIVERY_FILES_CHANGED", files };
    }
    // What is staged as a whole is ready, and git does not find it when it was deleted.
    const paths = files
      .filter(({ status }) => status[1] !== " ")
      .map((file) => `:(top,literal)${file.path}`);
    const fromInput = ["--pathspec-from-file=-", "--pathspec-file-nul"];
    if (paths.length > 0) await execGit(cwd, ["add", "--all", ...fromInput], paths.join("\0"));
    await execGit(cwd, ["reset", "-q", "--", ".planlens"]).catch(() => undefined);
    await execGit(cwd, ["commit", "-m", message]);
    const commitSha = (await execGit(cwd, ["rev-parse", "HEAD"])).trim();
    return { ok: true, commitSha, message };
  } catch (err: unknown) {
    const { stderr = "", stdout = "" } = err as { stderr?: string; stdout?: string };
    const detail = maskOutputTail(cwd, plain(stderr.trim() || stdout.trim()), MAX_SAID);
    return { ok: false, code: "COMMIT_FAILED", detail };
  }
}
