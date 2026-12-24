/**
 * How the whole project stands, in one sentence: the same at the top of the page and of
 * `planlens status`. The page takes this file as it is, so it must not load anything.
 */
export interface Standing {
  tone: "danger" | "warn" | "success" | "neutral";
  text: string;
  /** It names what this worktree lacks. */
  isSetup?: true;
}

/** In one list of names. */
const MAX_NAMED = 4;

/** The first few names, and how many there are when that is not all. */
export function listNames(names: string[], zh: boolean): string {
  const shown = names.slice(0, MAX_NAMED).join(zh ? "、" : ", ");
  const more = names.length - MAX_NAMED;
  if (more <= 0) return shown;
  return zh ? `${shown} 等 ${names.length} 个` : `${shown} and ${more} more`;
}

/** As much of an `AttentionItem` as counts here. */
interface Item {
  kind: string;
  advice?: string;
  others?: unknown[];
}

/** As much of a `CheckLine` as counts here. */
interface Line {
  level: string;
  lastFailed?: true;
  isEarlier?: true;
  lacks?: string[];
}

/** As much of a snapshot as tells whether anybody can see that the code changed. */
interface Project {
  git: { isGitRepo: boolean };
  /** Set when git cannot read all of the code. */
  codeGap?: object;
  nodes?: Milestone[];
  examples?: Example[];
}

/** As much of a milestone as counts here. */
interface Milestone {
  humanState: string;
  reworkDetails?: Array<{ kind: string }>;
}

/** As much of an `ExampleView` as counts here. */
interface Example {
  isBroken: boolean;
  isConfirmed: boolean;
}

/** Whether the owner sent this one back, and not only something it builds on. */
export const isSentBack = ({ humanState, reworkDetails = [] }: Milestone): boolean =>
  humanState === "needs_rework" && reworkDetails.some(({ kind }) => kind !== "upstream");

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

const TEXTS = {
  zh: {
    broken: (n: number) => `${n} 个做好的东西现在没过，先看${plural(n, "它", "这些")}`,
    also: (n: number) => `；另外 ${n} 件事等你`,
    failedLast: (n: number) => `有 ${n} 处上次没过，还没重查`,
    stuck: (n: number) => `有 ${n} 处跑不起来`,
    lacking: (names: string) => `这个工作区还缺 ${names}，装好后会自动再查`,
    unfinished: (n: number) => `有 ${n} 个还没做完的没过，轮到 AI 改`,
    doubtful: (n: number) => `有 ${n} 条没确认过的例子没过，轮到 AI 看是哪边错了`,
    nothingBroken: "没有东西坏着",
    waiting: (n: number) => `，${n} 件事等你`,
    sentBack: (n: number) => `，${n} 个打回了等 AI 重做`,
    unchecked: (n: number) => `；有 ${n} 处还没用现在的代码查过`,
    allWell: "一切正常",
    withoutGit: "上次跑的都过了，但这里没有 git，看不出代码后来改没改",
    unreadable: "上次跑的都过了，但 git 读不全代码，看不出后来改没改",
    nothingToDo: "没有事等你",
  },
  en: {
    broken: (n: number) =>
      plural(
        n,
        "1 finished thing fails now, look at it first",
        `${n} finished things fail now, look at them first`,
      ),
    also: (n: number) => plural(n, "; 1 more waits for you", `; ${n} more wait for you`),
    failedLast: (n: number) =>
      plural(
        n,
        "1 check failed last time and has not run again",
        `${n} checks failed last time and have not run again`,
      ),
    stuck: (n: number) => plural(n, "1 check cannot run", `${n} checks cannot run`),
    lacking: (names: string) =>
      `This worktree still needs ${names}, and checks again by itself once that is there`,
    unfinished: (n: number) =>
      plural(
        n,
        "1 unfinished milestone fails its check, the AI's turn",
        `${n} unfinished milestones fail their checks, the AI's turn`,
      ),
    doubtful: (n: number) =>
      plural(
        n,
        "1 example nobody confirmed fails, the AI's turn to find out why",
        `${n} examples nobody confirmed fail, the AI's turn to find out why`,
      ),
    nothingBroken: "Nothing is broken",
    waiting: (n: number) => plural(n, ", 1 thing waits for you", `, ${n} things wait for you`),
    sentBack: (n: number) => `, ${n} sent back for the AI to do again`,
    unchecked: (n: number) =>
      plural(
        n,
        "; 1 check has not run on the code as it is now",
        `; ${n} checks have not run on the code as it is now`,
      ),
    allWell: "All is well",
    withoutGit:
      "Everything passed when it last ran, but without git nobody can tell whether the code changed since",
    unreadable:
      "Everything passed when it last ran, but git cannot read all of the code, so nobody can tell whether it changed since",
    nothingToDo: "Nothing waits for you",
  },
};

/** Broken examples that are no broken work: nobody can say so, or it is somebody's turn already. */
const NO_BREAKAGE = new Set(["wording-waits", "sent-back", "cannot-run", "unchecked"]);

/**
 * Whether a run of everything has something to check here. Of work nobody has begun, or that is on
 * another branch, a result would say something that is not true.
 */
export const isPartOfFullRun = ({
  verifyCmd,
  status,
  humanState,
  checks,
}: {
  verifyCmd?: string | undefined;
  status: string;
  humanState: string;
  checks?: Line | undefined;
}): boolean =>
  Boolean(verifyCmd?.trim()) &&
  (status !== "not_started" || humanState === "human_accepted") &&
  checks?.level !== "elsewhere";

/** Finished work, or an example the owner agreed to, that fails now. */
export const isBrokenNow = ({ kind, advice = "" }: Item): boolean =>
  kind === "failing" || (kind === "broken" && !NO_BREAKAGE.has(advice));

/** Only the owner can settle it. Every other broken example shows in the lines below as well. */
const waitsForOwner = ({ kind, advice }: Item): boolean =>
  kind !== "failing" && (kind !== "broken" || advice === "wording-waits");

/** `lines` are the checks of all cards. What says the worst about the project comes first. */
export function describeStanding(
  now: Item[],
  lines: Line[],
  locale: "zh" | "en",
  { git, codeGap, nodes = [], examples = [] }: Project,
): Standing {
  const t = TEXTS[locale];
  const waiting = now.filter(waitsForOwner).length;
  const also = waiting > 0 ? t.also(waiting) : "";
  const broken = now
    .filter(isBrokenNow)
    .reduce((count, { others = [] }) => count + 1 + others.length, 0);
  if (broken > 0) return { tone: "danger", text: t.broken(broken) + also };

  const tone = now.length > 0 ? "warn" : "neutral";
  const count = (fits: (line: Line) => boolean) => lines.filter(fits).length;
  const failedLast = count(({ lastFailed }) => lastFailed === true);
  if (failedLast > 0) return { tone, text: t.failedLast(failedLast) + also };
  const stuck = lines.filter(({ level }) => level === "cannot-run");
  if (stuck.length > 0 && stuck.every(({ lacks }) => lacks)) {
    const names = [...new Set(stuck.flatMap(({ lacks = [] }) => lacks))];
    return { tone, text: t.lacking(listNames(names, locale === "zh")) + also, isSetup: true };
  }
  if (stuck.length > 0) return { tone, text: t.stuck(stuck.length) + also };
  // Finished work that fails was named above.
  const unfinished = count(({ level }) => level === "failed");
  if (unfinished > 0) return { tone, text: t.unfinished(unfinished) + also };
  const doubtful = examples.filter((one) => one.isBroken && !one.isConfirmed).length;
  if (doubtful > 0) return { tone, text: t.doubtful(doubtful) + also };

  const unchecked = count(
    ({ level, isEarlier }) => level === "changed" || level === "not-run" || isEarlier === true,
  );
  const hasPassed = lines.some(({ level }) => level === "examples" || level === "self");
  const sentBack = nodes.filter(isSentBack).length;
  const turns =
    (waiting > 0 ? t.waiting(waiting) : "") + (sentBack > 0 ? t.sentBack(sentBack) : "");
  if (hasPassed && unchecked === 0) {
    if (!git.isGitRepo) return { tone, text: t.withoutGit + turns };
    if (codeGap) return { tone, text: t.unreadable + turns };
  }
  if (turns || unchecked > 0) {
    const rest = unchecked > 0 ? t.unchecked(unchecked) : "";
    return { tone, text: t.nothingBroken + turns + rest };
  }
  return hasPassed ? { tone: "success", text: t.allWell } : { tone, text: t.nothingToDo };
}
