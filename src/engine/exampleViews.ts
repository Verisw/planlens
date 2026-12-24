import { existsSync } from "node:fs";
import path from "node:path";
import { type CodeState, hashCovered, lookAtCode } from "./codeHash.js";
import {
  describeCrash,
  describeDifference,
  type ExampleCheck,
  showsResult,
} from "./exampleCheck.js";
import {
  countsHere,
  describeTrouble,
  type ExampleRecord,
  type ExampleRun,
  type ExampleState,
  findObstacle,
  isSetUpAnew,
  loadResults,
  locateExamples,
  type Obstacle,
  readSetup,
  resultKey,
  resultsFile,
  stateOf,
} from "./exampleResults.js";
import { loadExamples } from "./exampleStore.js";
import { type Example, isHidden } from "./examples.js";
import {
  currentBranch,
  type ExampleEvent,
  findRetractions,
  isFromRepository,
  type JournalEvent,
  ownRecords,
  recordsOfBranch,
  runGit,
} from "./journal.js";
import { waitsForChoice } from "./milestoneChecks.js";
import { isOwnerAnswer } from "./ownerVerdicts.js";
import type { Whereabouts } from "./passNotes.js";
import { loadRules } from "./ruleStore.js";
import { findRule, type Rule } from "./rules.js";

/**
 * How examples stand, for everyone who shows them or acts on them: the page, the command line, the
 * brief for agents and the states of milestones.
 */

type Locale = "zh" | "en";

/** One wording of an example and what is known about it here. */
export interface ExampleVersionView extends ExampleState {
  title: string;
  check: ExampleCheck;
  contentId: string;
  /** Whether passing means more than "it ran". */
  showsResult: boolean;
  /** The latest result, in words of `locale`. `errors` is the end of the error output. */
  result?: {
    at: string;
    outcome: ExampleRun["outcome"];
    output: string;
    errors?: string;
    explanation?: string;
  };
  /** What it looked like before it was fixed. */
  caught?: { at: string; output: string; explanation?: string };
  /** An attempt since then that said nothing about the code. */
  blocked?: { at: string; explanation: string };
  /** What this worktree lacks, so that it cannot run here although it did elsewhere. */
  lacks?: string[];
  /** Something was set or installed here since it did not pass, so that it runs once more. */
  isSetUpAnew?: true;
}

export interface ExampleView extends ExampleVersionView {
  exampleId: string;
  label: string;
  base: string;
  kind: "command" | "http";
  isConfirmed: boolean;
  isRetired: boolean;
  paths: string[];
  about?: { nodeId: string; title: string };
  /** When somebody first wrote down what it checks now. */
  writtenAt?: string;
  /** The owner agreed to it here a moment ago, which runs it at once. */
  startsNow?: true;
  /** Guards this worktree; otherwise `madeIn` says where it comes from. */
  counts: boolean;
  madeIn?: string;
  proposal?: ExampleVersionView & { quote?: string };
  /** `hasChanged`: its text changed after this example was last confirmed or proposed. */
  rules: Array<{ label: string; hasChanged: boolean }>;
  runsByItself: boolean;
  /** Why not, for people. */
  whyNot?: Exclude<Obstacle, "retired">;
  /** What it changes, when that is why. */
  files?: string[];
  /** Has generated files that git does not know, and may meet old ones: nothing builds them first. */
  buildFolder?: string;
  /** It should pass here and does not. */
  isBroken: boolean;
  /**
   * What has to be done about it, absent while it does its job. The page, `planlens status`, the
   * delivery and the brief for agents all go by this.
   */
  advice?:
    | "fix"
    | "wording-waits"
    /** The owner sent its milestone back, or changed a decision, after confirming it: see `said`. */
    | "sent-back"
    | "rule-changed"
    | "unconfirmed"
    /** Confirmed, but it never passed here and cannot run. */
    | "cannot-run"
    /** Confirmed, it failed last, the code changed since, and it does not run again by itself. */
    | "unchecked";
  /** sent-back: the owner's words, or the option they chose. */
  said?: string;
}

/** What differed, or why there was nothing to compare. A pass needs no words. */
export function explainRun(
  { outcome, crash, difference, trouble, isSameCode }: ExampleRun,
  locale: Locale,
): string | undefined {
  const zh = locale === "zh";
  const texts: string[] = [];
  if (isSameCode) {
    texts.push(
      zh
        ? "代码没变，可能是配置、本地数据或编译产物变了："
        : "The code is the same, so settings, local data or a build may have changed.",
    );
  }
  if (crash) texts.push(describeCrash(crash, locale));
  if (difference) texts.push(describeDifference(difference, locale));
  if (trouble) {
    const text = describeTrouble(trouble, locale);
    // Trouble is only stored as a failure when it passed before.
    const isNew = outcome === "failed" && !isSameCode;
    texts.push(isNew ? (zh ? `改完以后跑不起来了：${text}` : `It no longer runs: ${text}`) : text);
  }
  return texts.join(zh ? "" : " ") || undefined;
}

const BUILD_FOLDERS = ["dist", "build", "out", "target", ".next"];

/** Where the project keeps what it generates, if git leaves that alone. */
export function findBuildFolder(root: string): string | undefined {
  const present = BUILD_FOLDERS.filter((name) => existsSync(path.join(root, name)));
  if (present.length === 0) return undefined;
  try {
    return runGit(root, ["check-ignore", ...present]).split("\n")[0];
  } catch {
    // Git ignores none of them.
    return undefined;
  }
}

interface Context {
  cwd: string;
  code: CodeState | undefined;
  /** See `currentBranch`. */
  branch: string | undefined;
  results: Map<string, ExampleRecord>;
  /** See `readSetup`. */
  setupId: string | undefined;
  locale: Locale;
  events: JournalEvent[];
  /** The records made in this worktree. */
  own: JournalEvent[];
  /** The records made on this branch. */
  made: JournalEvent[];
  /** Whether they passed on what is checked out here, by wording. */
  whereabouts: Map<string, Whereabouts>;
  rules: Rule[];
  buildFolder: string | undefined;
}

function viewVersion(
  version: ExampleEvent,
  { code, results, setupId, locale }: Context,
): ExampleVersionView {
  const { title, check, contentId, paths, at } = version;
  const about = { title, check, contentId, showsResult: showsResult(check) };
  if (isHidden(version)) {
    const explanation = describeTrouble({ kind: "holds-secret" }, locale);
    const result = { at, outcome: "cannot-run", output: "", explanation } as const;
    return { ...about, state: "cannot-run", result };
  }
  const record = results.get(resultKey(version));
  const { last, lastPass, caught, blocked } = record ?? {};
  const show = (run: ExampleRun) => {
    const { output, errors } = run;
    const explanation = explainRun(run, locale);
    return {
      at: run.at,
      output,
      ...(errors ? { errors } : {}),
      ...(explanation ? { explanation } : {}),
    };
  };
  const standing = stateOf(record, code && { id: code.id, ownId: hashCovered(code, paths) });
  const lacks = standing.state === "cannot-run" ? blocked?.trouble.names : undefined;
  return {
    ...about,
    ...standing,
    ...(lacks ? { lacks } : {}),
    ...(isSetUpAnew(record, setupId) ? { isSetUpAnew: true } : {}),
    ...(last ? { result: { ...show(last), outcome: last.outcome } } : {}),
    ...(caught && lastPass ? { caught: show(caught) } : {}),
    ...(blocked && !(last && last.at > blocked.at)
      ? { blocked: { at: blocked.at, explanation: describeTrouble(blocked.trouble, locale) } }
      : {}),
  };
}

/** Whether a rule says something else by now. Another title or other files do not matter. */
function hasChangedSince({ current, versions, replacedBy }: Rule, versionId: string): boolean {
  if (replacedBy !== undefined || current.status === "retired") return true;
  const then = versions.find(({ id }) => id === versionId);
  return !then || then.text !== current.text || (then.notFor ?? "") !== (current.notFor ?? "");
}

const viewRules = (rules: Rule[], { rules: linked = [] }: ExampleEvent): ExampleView["rules"] =>
  linked.map(({ ruleId, versionId }) => {
    // Another plan may not know a decision that was made here, which says nothing about it.
    const rule = findRule(rules, ruleId);
    return {
      label: rule?.label ?? ruleId,
      hasChanged: rule !== undefined && hasChangedSince(rule, versionId),
    };
  });

/** What the owner asked of its milestone after confirming it, until they accepted that. */
function askedSince({ about, at }: ExampleEvent, own: JournalEvent[]): string | undefined {
  const withdrawn = findRetractions(own);
  let said: string | undefined;
  for (const event of own) {
    if (event.at <= at || withdrawn.has(event.id)) continue;
    if (event.kind === "signoff" && event.nodeId === about?.nodeId) {
      said = event.action === "rework" ? (event.note ?? "") : undefined;
    }
    if (!isOwnerAnswer(event) || event.nodeId !== about?.nodeId) continue;
    // Agreeing to what the plan suggested asks for nothing new, nor does importing old answers.
    if (event.change === "baseline") continue;
    if (event.change === "made" && event.action === "approve") continue;
    said = [event.selectedOption, event.note].filter(Boolean).join(": ");
  }
  return said;
}

function adviceFor(
  view: ExampleView,
  current: ExampleEvent,
  own: JournalEvent[],
): Pick<ExampleView, "advice" | "said"> {
  const { isConfirmed, counts, state, isBroken, lastFailed, runsByItself, blocked, rules } = view;
  if (isBroken) {
    if (!isConfirmed) return { advice: "unconfirmed" };
    if (waitsForChoice(view)) return { advice: "wording-waits" };
    const said = askedSince(current, own);
    if (said !== undefined) return { advice: "sent-back", said };
    return { advice: rules.some(({ hasChanged }) => hasChanged) ? "rule-changed" : "fix" };
  }
  if (!isConfirmed || !counts) return {};
  // Its own trouble is one thing for all of them, and nothing the owner has to do.
  if (view.lacks) return {};
  if (state === "cannot-run") return { advice: "cannot-run" };
  const comesAgain = runsByItself && !blocked;
  return state === "changed" && lastFailed && !comesAgain ? { advice: "unchecked" } : {};
}

/** By then a run that somebody asked for has come to an end, or never began. */
const STARTED_LIMIT_MS = 10 * 60 * 1000;

/** Whether the owner has just agreed to this wording here. Later versions only change a setting. */
function hasJustBeenAgreed(key: string, { events, own, results }: Context): boolean {
  const agreed = events.find(
    (event) =>
      event.kind === "example" &&
      event.source === "human" &&
      event.status === "confirmed" &&
      resultKey(event) === key,
  );
  if (!agreed || !own.includes(agreed)) return false;
  const triedAt = results.get(key)?.blocked?.at ?? "";
  return triedAt < agreed.at && Date.now() - Date.parse(agreed.at) < STARTED_LIMIT_MS;
}

/** The branch or worktree that has the code of an example that is not here. */
function findOrigin(
  origin: JournalEvent | undefined,
  { branch }: Whereabouts = {},
  current?: string,
): string | undefined {
  return branch || [origin?.branch, origin?.worktree].find((name) => name && name !== current);
}

function viewExample(example: Example, context: Context): ExampleView {
  const { exampleId, label, base, current, isConfirmed, isRetired } = example;
  const { cwd, events, own, results, whereabouts, buildFolder } = context;
  const key = resultKey(current);
  const record = results.get(key);
  const counts = countsHere(example, whereabouts, context.made);
  // The owner may have confirmed it elsewhere; this is where it was written.
  const origin = events.find((event) => event.kind === "example" && resultKey(event) === key);
  const version = viewVersion(current, context);
  const proposal = example.proposal && {
    ...viewVersion(example.proposal, context),
    ...(example.proposal.quote ? { quote: example.proposal.quote } : {}),
  };
  const rules = viewRules(context.rules, current);
  // An agent writes a bug down before it fixes it. Until then it fails, but nothing broke.
  const shouldPass = isConfirmed || whereabouts.get(key)?.isHere === true;
  const isBroken = counts && shouldPass && !isRetired && version.state === "failed";
  const obstacle = findObstacle(cwd, example, record);
  const files = obstacle === "writes" || obstacle === "touches" ? record?.[obstacle] : undefined;
  const view: ExampleView = {
    ...version,
    exampleId,
    label,
    base,
    kind: "run" in current.check ? "command" : "http",
    isConfirmed,
    isRetired,
    paths: current.paths,
    ...(current.about ? { about: current.about } : {}),
    ...(origin ? { writtenAt: origin.at } : {}),
    ...(hasJustBeenAgreed(key, context) ? { startsNow: true } : {}),
    counts,
    ...(counts ? {} : { madeIn: findOrigin(origin, whereabouts.get(key), context.branch) }),
    ...(proposal ? { proposal } : {}),
    rules,
    runsByItself: obstacle === undefined,
    ...(obstacle && obstacle !== "retired" ? { whyNot: obstacle } : {}),
    ...(files ? { files } : {}),
    ...(buildFolder && !isConfirmed && !current.check.prepare ? { buildFolder } : {}),
    isBroken,
  };
  return { ...view, ...adviceFor(view, current, own) };
}

/** Why nobody can tell whether the code changed, or in which files nobody would notice. */
export interface CodeGap {
  reason?: string;
  files: string[];
}

/** `code` is what the states were worked out from. Without any example nothing asks for it. */
export async function loadExampleViews(
  cwd: string,
  options: {
    locale: Locale;
    /** Also those the owner took away. */
    all?: boolean;
    planPath?: string;
    /** Where nothing may be written, not even that a pass was seen at a commit. */
    isReadonly?: boolean;
    /** From a caller that has just read it. */
    code?: CodeState;
  },
): Promise<{ views: ExampleView[]; code?: CodeState; gap?: CodeGap; warnings: string[] }> {
  const { locale, all = false, planPath, isReadonly = false } = options;
  const { examples, events, readError } = loadExamples(cwd);
  const shown = examples.filter(({ isRetired }) => all || !isRetired);
  const warnings = readError === undefined ? [] : [readError];
  if (shown.length === 0) return { views: [], warnings };
  if (isFromRepository(cwd, resultsFile(cwd))) {
    const file = path.relative(cwd, resultsFile(cwd));
    warnings.push(
      locale === "zh"
        ? `${file} 是跟着仓库来的，里面的结果不算数。运行 git rm --cached ${file} 就好。`
        : `${file} came with the repository, so its results do not count. Run git rm --cached ${file}.`,
    );
  }

  const hasRules = shown.some(({ current: { rules } }) => rules?.length);
  const linked = hasRules ? loadRules(cwd, { locale, planPath }) : { rules: [], warnings: [] };
  const look: Awaited<ReturnType<typeof lookAtCode>> = options.code
    ? options
    : await lookAtCode(cwd);
  const { code, problem } = look;
  const [branch, results] = [currentBranch(cwd), loadResults(cwd)];
  const mayMeetOldBuild = shown.some(
    ({ current, isConfirmed }) => !isConfirmed && !current.check.prepare,
  );
  const context: Context = {
    cwd,
    code,
    branch,
    results,
    setupId: readSetup(results, code),
    locale,
    events,
    own: ownRecords(cwd, events),
    made: recordsOfBranch(cwd, events, branch),
    whereabouts: await locateExamples(cwd, shown, { code, results }, { mayNote: !isReadonly }),
    rules: linked.rules,
    buildFolder: mayMeetOldBuild ? findBuildFolder(cwd) : undefined,
  };
  const files = code?.unreadable ?? [];
  const gap =
    problem || files.length > 0 ? { ...(problem ? { reason: problem } : {}), files } : undefined;
  return {
    views: shown.map((example) => viewExample(example, context)),
    ...(code ? { code } : {}),
    ...(gap ? { gap } : {}),
    warnings: [...warnings, ...linked.warnings],
  };
}
