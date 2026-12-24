import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type CodeState, identifySetup } from "./codeHash.js";
import { contentOf, type Difference } from "./exampleCheck.js";
import { deriveExamples, type Example, isHidden } from "./examples.js";
import { backupCorruptFile, createExclusive, withFileLock } from "./fileStore.js";
import {
  type ExampleEvent,
  isFromRepository,
  type JournalEvent,
  readJournal,
  sharedFolder,
} from "./journal.js";
import { mayRunUnattended, noteCommand } from "./knownCommands.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { quoteMemoryText } from "./memoryText.js";
import { locateGuards, type Whereabouts } from "./passNotes.js";
import { atomicWriteJson } from "./schema.js";
import { redactSecrets } from "./secretPatterns.js";
import { listNames } from "./standing.js";

/** What running examples showed in this worktree, and what it says about the code as it is now. */

export type Trouble = {
  kind:
    | "prepare"
    | "start"
    | "not-found"
    | "timeout"
    | "output-too-large"
    | "port-in-use"
    | "no-network"
    | "missing-variable"
    | "writes-project"
    | "code-changing"
    | "holds-secret"
    | "not-set-up";
  /** The end of what was printed, or the number or names the text about it needs. */
  detail?: string;
  /** not-set-up: what this worktree lacks, by path from the project folder. */
  names?: string[];
};

export interface ExampleRun {
  outcome: "passed" | "failed" | "cannot-run";
  at: string;
  durationMs: number;
  /** `CodeState.id` of the code it ran on. */
  codeId?: string;
  /** Content of the files it guards. */
  ownId?: string;
  /** What the program said when it ended with another exit code than it should. */
  crash?: string;
  difference?: Difference;
  /** Why it could not run. */
  trouble?: Trouble;
  /** This code used to pass, and then failed twice in a row. */
  isSameCode?: true;
  /** Masked, at most 4 KB. */
  output: string;
  /** The end of the error output of a run that passed although there was some. */
  errors?: string;
}

/** What is known about one wording of an example in this worktree. */
export interface ExampleRecord {
  /** The latest run that says something about the code. */
  last?: ExampleRun;
  lastPass?: { at: string; codeId?: string };
  /** The first failure in a run somebody asked for: what it looked like before the fix. */
  caught?: ExampleRun;
  /** The latest attempt that says nothing about the code. */
  blocked?: { at: string; codeId?: string; trouble: Trouble };
  /** Did not pass on a branch it does not guard, which is nothing against it: not tried again. */
  tried?: { codeId?: string; ownId?: string };
  /** `identifySetup` of then, while it has never passed here: another one can be all it needs. */
  setupId?: string;
  isUnstable?: true;
  /** Whether it passed twice in a row on the same code. */
  isRepeatable?: boolean;
  /** Ignored files it changes, such as a local database. */
  touches?: string[];
  /** Project files it changes. */
  writes?: string[];
}

/** Trouble that changed code can cause. The other kinds come from the computer or the example. */
const FROM_CODE = new Set<Trouble["kind"]>(["prepare", "start", "not-found", "timeout"]);

/** Whether a run says something about the code, rather than about where it ran. */
export const isAboutCode = ({ trouble }: Pick<ExampleRun, "trouble">): boolean =>
  !trouble || FROM_CODE.has(trouble.kind);

/** Decides what a run means: the same result can be the code's fault, the example's or nobody's. */
export function recordRun(
  record: ExampleRecord,
  run: ExampleRun,
  { isAsked }: { isAsked: boolean },
): ExampleRecord {
  const { at, codeId, trouble } = run;
  const when = { at, ...(codeId === undefined ? {} : { codeId }) };
  if (run.outcome === "passed") {
    const { blocked, tried, isUnstable, setupId, ...rest } = record;
    return { ...rest, last: run, lastPass: when };
  }
  if (trouble && !isAboutCode(run)) return { ...record, blocked: { ...when, trouble } };
  const { last, lastPass } = record;
  if (lastPass && codeId !== undefined && lastPass.codeId === codeId && !run.isSameCode) {
    const isPass = last?.codeId === codeId && last.outcome === "passed";
    return { ...record, last: isPass ? last : passOf(run, lastPass.at), isUnstable: true };
  }
  const failed: ExampleRun = { ...run, outcome: trouble && !lastPass ? "cannot-run" : "failed" };
  const isFirstCatch = isAsked && !trouble && !lastPass && !record.caught;
  return { ...record, last: failed, ...(isFirstCatch ? { caught: failed } : {}) };
}

/** The pass this code had before other code was tried. Without it the code would have no result. */
function passOf(run: ExampleRun, at: string): ExampleRun {
  const { difference, trouble, ...rest } = run;
  return { ...rest, outcome: "passed", at };
}

/** What a new worktree lacks. `checks` names those that cannot run, unless that is clear. */
export function describeLack(names: string[], zh: boolean, checks: string[] = []): string {
  const what = listNames(names, zh);
  const who = listNames(checks, zh);
  if (zh) {
    const effect = who ? `，所以 ${who}${who.endsWith("个") ? "" : " "}跑不了` : "";
    return `这个工作区里还没有 ${what}，通过的那边有${effect}。装好或拷过来以后会自动再跑。`;
  }
  return who
    ? `This worktree does not have ${what} yet, unlike where they passed, so ${who} cannot run. Once that is installed or copied, they run again by themselves.`
    : `This worktree does not have ${what} yet, unlike where it passed. Once that is installed or copied, it runs again by itself.`;
}

function troubleText({ kind, detail, names = [] }: Trouble, zh: boolean): string {
  const why = detail ? `${zh ? "：" : ": "}${detail}` : zh ? "。" : ".";
  return {
    prepare: zh ? `准备这一步没做成${why}` : `The prepare step failed${why}`,
    start: zh
      ? `服务没起来，或者没用 PORT 给它的端口${why}`
      : `The service did not start, or not on the port it is given as PORT${why}`,
    "not-found": zh
      ? `要运行的命令找不到，或者不能执行${why}`
      : `The command cannot be found or executed${why}`,
    timeout: zh
      ? `${detail} 秒还没跑完，停掉了。`
      : `It had not finished after ${detail} seconds and was stopped.`,
    "output-too-large": zh
      ? `打印的内容超过 ${detail}，没法比对。`
      : `It prints more than ${detail}, which is too much to compare.`,
    "port-in-use": zh
      ? `端口 ${detail} 被别的程序占着，这次没跑成。`
      : `Another program uses port ${detail}, so it did not run this time.`,
    "no-network": zh
      ? "这里不让开端口，这次没跑成。"
      : "Opening a port is not allowed here, so it did not run this time.",
    "missing-variable": zh
      ? `没找到 ${detail} 的值：环境变量和 .env 文件里都没有。`
      : `${detail} has no value, neither in the environment nor in a .env file.`,
    "writes-project": zh
      ? `每次运行都会改动 ${detail}，请写到 $PLANLENS_TMP。`
      : `Every run changes ${detail}. Write to $PLANLENS_TMP instead.`,
    "code-changing": zh
      ? `有 AI 正在改代码（${detail}），这次没跑成。`
      : `An AI agent is changing the code (${detail}), so it did not run this time.`,
    "holds-secret": zh
      ? "里面有个值现在是密钥了，请改成 $NAME。"
      : "A value in it is a secret by now. Write $NAME instead.",
    "not-set-up": describeLack(names, zh),
  }[kind];
}

/** One or two sentences on a single line, like `describeDifference`. */
export const describeTrouble = (trouble: Trouble, locale: "zh" | "en"): string =>
  quoteMemoryText(troubleText(trouble, locale === "zh"), Number.POSITIVE_INFINITY);

export interface ExampleState {
  state: "passed" | "failed" | "cannot-run" | "changed" | "not-run";
  /** Other code changed since it passed, but none of its own files. */
  isEarlier?: true;
  lastFailed?: true;
  isUnstable?: true;
  /** Nobody can tell whether the code changed since: there is no git, or it cannot read the code. */
  isUnchecked?: true;
}

/** What was in the way of one attempt only: the sandbox of an agent, or something that has ended. */
const MAY_BE_GONE = new Set<Trouble["kind"]>(["no-network", "port-in-use", "code-changing"]);

/** Never ran, and somebody has to do something first, whatever the code. */
export const isStuck = ({ last, blocked }: ExampleRecord): boolean =>
  !last &&
  blocked !== undefined &&
  blocked.trouble.kind !== "not-set-up" &&
  !MAY_BE_GONE.has(blocked.trouble.kind);

/** What the last result says about `code`; without that nothing can be compared, so it stands. */
export function stateOf(
  record: ExampleRecord | undefined,
  code: { id: string; ownId: string } | undefined,
): ExampleState {
  const { last, blocked } = record ?? {};
  if (!record || !last) {
    const isLacking = blocked?.trouble.kind === "not-set-up" && blocked.codeId === code?.id;
    return { state: isLacking || (record && isStuck(record)) ? "cannot-run" : "not-run" };
  }
  const unstable = record.isUnstable ? { isUnstable: true as const } : {};
  if (!code) return { state: last.outcome, isUnchecked: true, ...unstable };
  if (last.codeId === code.id) return { state: last.outcome, ...unstable };
  if (last.outcome === "passed" && last.ownId === code.ownId) {
    return { state: "passed", isEarlier: true, ...unstable };
  }
  const failed = last.outcome === "failed" ? { lastFailed: true as const } : {};
  return { state: "changed", ...failed, ...unstable };
}

/** Whether this code has no result yet, and no attempt that another one would only repeat. */
export function isDue(record: ExampleRecord | undefined, code: { id: string }): boolean {
  const { last, blocked, tried } = record ?? {};
  const isBlocked = blocked?.codeId === code.id && !MAY_BE_GONE.has(blocked.trouble.kind);
  return last?.codeId !== code.id && tried?.codeId !== code.id && !isBlocked;
}

/** What is set and installed now. Finding out takes a while, so only where a result depends on it. */
export const readSetup = (
  results: Map<string, ExampleRecord>,
  code: CodeState | undefined,
): string | undefined =>
  code && [...results.values()].some(({ setupId }) => setupId !== undefined)
    ? identifySetup(code)
    : undefined;

/** Whether that changed since it did not pass here, where it never has. */
export const isSetUpAnew = (
  record: Pick<ExampleRecord, "setupId"> | undefined,
  now: string | undefined,
): boolean => record?.setupId !== undefined && now !== undefined && record.setupId !== now;

export type Obstacle =
  | "retired"
  | "holds-secret"
  | "manual"
  | "no-git"
  | "writes"
  | "touches"
  | "not-repeatable"
  | "unconfirmed"
  | "never-asked";

/** Somebody asked for a run of exactly this, so that from now on it may also run by itself. */
export const noteAsked = (root: string, { check }: Pick<ExampleEvent, "check">): void =>
  noteCommand(root, contentOf(check));

/** What keeps an example from running while nobody watches. */
export function findObstacle(
  root: string,
  { current, isConfirmed, isRetired }: Example,
  record: ExampleRecord | undefined,
): Obstacle | undefined {
  if (isRetired) return "retired";
  if (isHidden(current)) return "holds-secret";
  if (current.manualOnly) return "manual";
  // It would never be known when to run it again.
  if (!sharedFolder(root)) return "no-git";
  if (record?.writes?.length) return "writes";
  if (record?.touches?.length) return "touches";
  if (record?.isRepeatable === false) return "not-repeatable";
  // Nobody agreed to it, so it has to be a command that was shown to do no harm.
  const isProven = record?.lastPass !== undefined && record.isRepeatable === true;
  if (!isConfirmed && !(isProven && "run" in current.check)) return "unconfirmed";
  // Records can come from somebody else, the note about what was asked for here cannot.
  return mayRunUnattended(root, contentOf(current.check)) ? undefined : "never-asked";
}

/** Whether an example may run while nobody watches: agreed to, or shown to do no harm. */
export const mayRunByItself = (
  root: string,
  example: Example,
  record: ExampleRecord | undefined,
): boolean => findObstacle(root, example, record) === undefined;

/** One wording of one example. */
export const resultKey = ({
  exampleId,
  contentId,
}: Pick<ExampleEvent, "exampleId" | "contentId">): string => `${exampleId}@${contentId}`;

const isObject = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const resultsFile = (cwd: string): string =>
  path.join(cwd, ".planlens", "memory", "examples.json");

function readResults(cwd: string): { results: Map<string, ExampleRecord>; isDamaged: boolean } {
  const file = resultsFile(cwd);
  if (isFromRepository(cwd, file)) return { results: new Map(), isDamaged: false };
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (isObject(raw) && Object.values(raw).every(isObject)) {
      return { results: new Map(Object.entries(raw)), isDamaged: false };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { results: new Map(), isDamaged: false };
    }
  }
  return { results: new Map(), isDamaged: true };
}

export const loadResults = (cwd: string): Map<string, ExampleRecord> => readResults(cwd).results;

const MAX_KEPT = 4_096;

/** Output is quoted in several places of a record. None may keep a secret or go on forever. */
export function tidy<T extends ExampleRecord | ExampleRun>(cwd: string, record: T): T {
  const clean = (text: string) =>
    // Cut first, because huge text would make the search for secrets slow.
    redactSecrets(maskKnownSecrets(cwd, text).slice(0, MAX_KEPT * 4)).slice(0, MAX_KEPT);
  return JSON.parse(JSON.stringify(record), (_key, value: unknown) =>
    typeof value === "string" ? clean(value) : value,
  ) as T;
}

/** Results of examples that are gone are dropped along the way. */
function writeResults(cwd: string, file: string, results: Map<string, ExampleRecord>): void {
  const { events, readError } = readJournal(cwd);
  const examples = deriveExamples(events);
  const isKnown = (name: string) =>
    examples.some(({ exampleId }) => name.startsWith(`${exampleId}@`));
  const kept = [...results].filter(([name]) => readError !== undefined || isKnown(name));
  createExclusive(path.join(path.dirname(file), ".gitignore"), "*\n");
  atomicWriteJson(file, Object.fromEntries(kept));
}

function changeResults<T>(cwd: string, change: (results: Map<string, ExampleRecord>) => T): T {
  const file = resultsFile(cwd);
  return withFileLock(file, () => {
    const { results, isDamaged } = readResults(cwd);
    if (isDamaged) backupCorruptFile(file);
    const answer = change(results);
    writeResults(cwd, file, results);
    return answer;
  });
}

export const updateResult = (
  cwd: string,
  key: string,
  change: (record: ExampleRecord) => ExampleRecord,
): ExampleRecord =>
  changeResults(cwd, (results) => {
    const record = tidy(cwd, change(results.get(key) ?? {}));
    results.set(key, record);
    return record;
  });

/** What is known about running an example, in the project folder of any worktree. */
export function dropResults(cwd: string, exampleId: string): void {
  if (!existsSync(resultsFile(cwd)) || readResults(cwd).isDamaged) return;
  changeResults(cwd, (results) => {
    for (const key of [...results.keys()]) {
      if (key.startsWith(`${exampleId}@`)) results.delete(key);
    }
  });
}

/** What `locateGuards` says about the present wording of each example, by `resultKey`. */
export const locateExamples = (
  cwd: string,
  examples: Example[],
  { code, results }: { code: CodeState | undefined; results: Map<string, ExampleRecord> },
  options: { mayNote: boolean },
): Promise<Map<string, Whereabouts>> => {
  const guards = examples.map(({ current }) => {
    const key = resultKey(current);
    return { key, hasPassed: results.get(key)?.lastPass !== undefined, paths: current.paths };
  });
  return locateGuards(cwd, guards, async () => code, options);
};

/**
 * Whether an example guards what is checked out here. All worktrees see it, but a branch without
 * the code it is about would only turn red.
 */
export function countsHere(
  { exampleId, current }: Example,
  whereabouts: Map<string, Whereabouts>,
  /** See `recordsOfBranch`. */
  made: JournalEvent[],
): boolean {
  // Where it passed says more than where it was written down: that was often before the branch.
  return (
    whereabouts.get(resultKey(current))?.isHere ??
    made.some((event) => event.kind === "example" && event.exampleId === exampleId)
  );
}
