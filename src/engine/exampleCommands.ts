import { withCheckTurn } from "./checkTurn.js";
import {
  contentIdOf,
  describeHint,
  describeProblem,
  type ExampleInput,
  ExampleProblem,
  type ExampleProblemCode,
  listHints,
  listVariables,
  readExampleInput,
} from "./exampleCheck.js";
import { isAboutCode, type Trouble } from "./exampleResults.js";
import { type ExampleItem, type ExampleResult, runExamples } from "./exampleRunner.js";
import {
  changeExample,
  dropExample,
  loadExamples,
  proposeExamples,
  requireRead,
} from "./exampleStore.js";
import { type Example, findExample } from "./examples.js";
import {
  type ExampleVersionView,
  type ExampleView,
  explainRun,
  findBuildFolder,
  loadExampleViews,
} from "./exampleViews.js";
import { type ExampleEvent, MAX_TEXT } from "./journal.js";
import { findEnvValue } from "./knownSecrets.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { toProjectFiles } from "./projectRoot.js";
import { listWordings, withoutRepeats } from "./queuedChecks.js";
import type { CommandResult } from "./ruleCommands.js";
import { projectCommand } from "./selfCommand.js";
import { loadBlueprintFromDisk } from "./workspace.js";

type Locale = "zh" | "en";

export interface ExampleCall {
  root: string;
  /** Where the command was typed; paths are read from there. */
  typedIn: string;
  locale: Locale;
  planPath?: string;
  subcommand?: string;
  /** The ids. */
  rest: string[];
  flags: {
    node?: string;
    path?: string[];
    base?: string;
    quote?: string;
    reason?: string;
    all?: boolean;
    json?: boolean;
  };
  /** What was piped in. */
  readInput: () => Promise<string>;
  /** Ends the run of what was just stored. */
  signal?: AbortSignal;
}

const HOW_TO: Record<Locale, string> = {
  zh: `例子就是“这样跑，应该看到什么”。通过以后，代码一变程序就重跑，坏了会告诉你。
修 bug：先存一条能重现它的，这时应该没过；修好后再跑一次。做新功能：最多存两条。

planlens example add <<'JSON'
{ "title": "按日期导出，用新的起止标记",
  "prepare": "rm -rf dist && npm run build",
  "run": "node dist/cli.js export --from 2026-12-01",
  "expect": { "equals": "<<ITEM>>\\n1001\\t25.00\\n<</ITEM>>" } }
JSON

接口写 serve 和 request。服务要用环境变量 PORT 给的端口，不认的话写上 "port"：
{ "title": "没有登录不能看订单",
  "serve": "node dist/server.js",
  "request": { "method": "GET", "path": "/api/orders" },
  "expect": { "equals": "{\\"error\\":\\"login\\"}", "status": 401 } }

- 用负责人真正会用的命令或接口。equals 是全部输出，一字不差，尽量用它；也可以写 json、contains（数字写全，100 也能对上 1,100）、excludes、stderr、exitCode。
- prepare 里先清掉旧的编译结果再编译，不然改了名、删掉的文件还在，例子照样会过。
- 密码和密钥不要写进来，写成 $NAME，运行时从环境变量或 .env 里取。
- 跑测试的命令（npm test、pytest）只算自测，不算例子。
- 要写文件就写到 $PLANLENS_TMP，每次跑都是新的空文件夹。
- 几条一起存就写成列表 [ … ]。--node <里程碑> 说明为哪个里程碑写的，--path <路径> 说明它管着哪些文件。
- 要改：planlens example list EX-001 会给出命令。撤回自己提的：planlens example drop EX-001。`,
  en: `An example says "run it like this, this should come out". Once it has passed, it runs again
whenever the code changes, and you are told when it breaks.
To fix a bug, first store an example that shows it. It should fail now, and pass once you fixed it.
For a new feature, store two at most.

planlens example add <<'JSON'
{ "title": "Exports by date with the new marks",
  "prepare": "rm -rf dist && npm run build",
  "run": "node dist/cli.js export --from 2026-12-01",
  "expect": { "equals": "<<ITEM>>\\n1001\\t25.00\\n<</ITEM>>" } }
JSON

For a service, write serve and request. It has to listen on PORT from the environment, or add "port":
{ "title": "Orders need a login",
  "serve": "node dist/server.js",
  "request": { "method": "GET", "path": "/api/orders" },
  "expect": { "equals": "{\\"error\\":\\"login\\"}", "status": 401 } }

- Use what the owner would really type. equals is all of the output, word for word, and the best choice; there are also json, contains (write numbers in full, 100 is also in 1,100), excludes, stderr and exitCode.
- In prepare, remove the old build before building. A file that was renamed or deleted would still be there, and the example would pass.
- Never write down passwords or keys. Write $NAME, which is read from the environment or a .env file when it runs.
- A command that runs tests (npm test, pytest) only counts as a self-test, not as an example.
- Write files to $PLANLENS_TMP, a new empty folder for every run.
- Several at once: a list [ … ]. --node <id> names the milestone they are for, --path <path> the files they guard.
- To change one, "planlens example list EX-001" prints the command. To take back your own: "planlens example drop EX-001".`,
};

type Verdict = "PASS" | "FAIL" | "SKIP" | "UNSTABLE";

/** What came of a run. What only says something about where it ran is not held against the code. */
export function verdictOf({ run, record }: ExampleResult): Verdict {
  if (!run || !isAboutCode(run)) return "SKIP";
  if (run.outcome === "passed") return "PASS";
  // The same code passed before, and that pass was kept.
  const isUnstable = record.isUnstable === true && record.last?.outcome === "passed";
  return isUnstable ? "UNSTABLE" : "FAIL";
}

function explainResult(result: ExampleResult, locale: Locale): string | undefined {
  const zh = locale === "zh";
  const { example, version, run } = result;
  if (!run) {
    return zh
      ? "没跑完就停了，没有结果。"
      : "It was stopped before it finished, so it has no result.";
  }
  const isAgreed = example.isConfirmed && version === example.current;
  if (run.trouble?.kind === "no-network" && !isAgreed) {
    return zh
      ? "这里不让开端口，负责人确认时会由网页来跑。"
      : "Opening a port is not allowed here. The page runs it when the owner confirms it.";
  }
  const why = explainRun(run, locale);
  if (verdictOf(result) !== "UNSTABLE") return why;
  return zh
    ? `同一份代码之前通过过，这次没过：${why}`
    : `The same code passed before, but not this time: ${why}`;
}

/** What keeps it from running by itself although it passes. */
function describeSideEffects({ record, repeat }: ExampleResult, locale: Locale): string[] {
  const zh = locale === "zh";
  const files = record.touches?.join(", ");
  const second = repeat && explainRun(repeat, locale);
  const found: string[] = [];
  if (record.isRepeatable === false) {
    found.push(
      zh
        ? `不能重复跑${second ? `，马上再跑一次就没过：${second}` : "。"}`
        : `It cannot run twice in a row.${second ? ` The second time: ${second}` : ""}`,
    );
  }
  if (files) found.push(zh ? `每次跑都会改动 ${files}。` : `Every run changes ${files}.`);
  if (found.length === 0) return [];
  return [
    ...found,
    zh
      ? "这样的不会自动跑。让它用自己的数据，或者写到 $PLANLENS_TMP。"
      : "Like this it does not run by itself. Give it data of its own, or let it write to $PLANLENS_TMP.",
  ];
}

const titleOf = ({ title }: { title: string }): string => quoteMemoryText(title);
const indent = (lines: string[]): string[] => lines.map((line) => `  ${line}`);

/** The verdict with label and title, and below it whatever there is to say about that. */
export function describeResult(
  result: ExampleResult,
  locale: Locale,
  /** Takes the place of the verdict and its reason. */
  skipped?: string,
): string[] {
  const { example, version } = result;
  const zh = locale === "zh";
  const verdict = skipped === undefined ? verdictOf(result) : "SKIP";
  const why = skipped ?? explainResult(result, locale);
  const isWaiting = version === example.proposal;
  const mark = isWaiting ? (zh ? "（等负责人决定的新写法）" : " (new wording, not confirmed)") : "";
  return [
    `[${verdict}] ${safeId(example.label)} ${titleOf(version)}${mark}`,
    ...indent([...(why ? [why] : []), ...describeSideEffects(result, locale)]),
  ];
}

/** Where an example comes from that does not guard this worktree. */
export function describeOrigin({ madeIn }: Pick<ExampleView, "madeIn">, locale: Locale): string {
  return locale === "zh"
    ? `来自 ${madeIn ?? "别的工作区"}，还没在这个分支通过过`
    : `from ${madeIn ?? "another worktree"}, has not passed on this branch yet`;
}

function stateText(view: ExampleVersionView, zh: boolean): string {
  const text = resultText(view, zh);
  if (!view.isUnchecked) return text;
  return zh
    ? `${text}（看不出代码之后改没改）`
    : `${text} (nobody can tell if the code changed since)`;
}

function resultText(view: ExampleVersionView, zh: boolean): string {
  switch (view.state) {
    case "passed":
      if (view.isUnstable) return zh ? "结果不稳定" : "unstable result";
      if (view.isEarlier) return zh ? "通过（改动前的结果）" : "passes (from before the change)";
      return zh ? "通过" : "passes";
    case "failed":
      return zh ? "没通过" : "fails";
    case "cannot-run":
      return zh ? "跑不起来" : "cannot run";
    case "changed":
      if (view.lastFailed) return zh ? "代码已变（上次没过）" : "code changed (failed before)";
      return zh ? "代码已变" : "code changed";
    case "not-run":
      return zh ? "还没跑过" : "not run yet";
  }
}

function standingText(view: ExampleView, locale: Locale): string {
  const zh = locale === "zh";
  if (view.isRetired) return zh ? "负责人去掉了" : "removed by the owner";
  return [
    view.counts ? stateText(view, zh) : describeOrigin(view, locale),
    view.isConfirmed ? "" : zh ? "负责人还没确认" : "not confirmed by the owner",
    view.proposal ? (zh ? "有新写法等负责人决定" : "a new wording waits for the owner") : "",
    view.whyNot === "never-asked"
      ? zh
        ? "这台电脑上还没跑过，点名跑一次以后才会自动跑"
        : "never ran on this computer, runs by itself after somebody ran it once"
      : "",
    view.showsResult ? "" : zh ? "只算自测" : "only a self-test",
  ]
    .filter(Boolean)
    .join(zh ? "，" : ", ");
}

/** Never part of JSON text, so it can stand for a space for a while. */
const HELD_SPACE = "\u0001";

/** As it is written in JSON, and safe to quote. Every space stays, since output may be a table. */
function jsonText(value: unknown): string {
  const text = JSON.stringify(value)
    .replace(/[^\S ]/g, (space) => `\\u${space.charCodeAt(0).toString(16).padStart(4, "0")}`)
    .replace(/ {2,}/g, (spaces) => HELD_SPACE.repeat(spaces.length));
  return quoteMemoryText(text, Number.POSITIVE_INFINITY).replaceAll(HELD_SPACE, " ");
}

/** How to change an example, with proof that what it says now was read. */
function changeText({ root, locale }: ExampleCall, view: ExampleView): string {
  const zh = locale === "zh";
  const quote = view.isConfirmed ? ` --quote "${zh ? "<负责人原话>" : "<the owner's words>"}"` : "";
  const args = `example set ${safeId(view.label)} --base ${view.base}${quote}`;
  const command = projectCommand(args, root, locale);
  return zh
    ? `要改就把 JSON 传给 \`${command}\`，只写要改的字段，写 null 就去掉那个字段。`
    : `To change it, pipe JSON into \`${command}\`. Name only the fields to replace; null removes one.`;
}

const labelled = (name: string, value: string, zh: boolean): string =>
  `${name}${zh ? "：" : ": "}${value}`;

/** How one wording runs, what it expects, and what came out last if that was something else. */
function describeWording(view: ExampleVersionView, zh: boolean): string[] {
  const { check, result, blocked, state } = view;
  const { expect, ...how } = check;
  const why = result?.explanation;
  const isStuck = state === "cannot-run";
  const reason = isStuck ? (zh ? "原因" : "Why") : zh ? "上次没过" : "Last time";
  return [
    labelled(zh ? "怎么跑" : "Runs", jsonText(how), zh),
    labelled(zh ? "应该看到" : "Should show", jsonText(expect), zh),
    ...(why ? [labelled(reason, why, zh)] : []),
    ...(blocked ? [labelled(zh ? "最近一次没跑成" : "Last try", blocked.explanation, zh)] : []),
  ];
}

function describeProposal({ proposal }: ExampleView, zh: boolean): string[] {
  if (!proposal) return [];
  const { quote } = proposal;
  return [
    labelled(zh ? "等负责人决定的新写法" : "New wording, not confirmed", titleOf(proposal), zh),
    ...indent([
      labelled(zh ? "状态" : "State", stateText(proposal, zh), zh),
      ...describeWording(proposal, zh),
      ...(quote
        ? [labelled(zh ? "负责人原话" : "Owner's words", quoteMemoryText(quote, MAX_TEXT), zh)]
        : []),
    ]),
  ];
}

/** Everything there is to know before changing an example, and how to change it. */
function describeExample(call: ExampleCall, view: ExampleView): string {
  const { locale } = call;
  const zh = locale === "zh";
  const { about, paths, rules } = view;
  const scope = paths.map((item) => quoteMemoryText(item, 200)).join(", ");
  const linked = rules.map(({ label }) => safeId(label)).join(", ");
  return [
    `${safeId(view.label)} ${titleOf(view)}`,
    ...indent([
      labelled(zh ? "状态" : "State", standingText(view, locale), zh),
      ...describeWording(view, zh),
      labelled(zh ? "管着的文件" : "Guards", scope || (zh ? "整个项目" : "the whole project"), zh),
      ...(about ? [labelled(zh ? "为里程碑写的" : "For milestone", titleOf(about), zh)] : []),
      ...(linked ? [labelled(zh ? "关联的规矩" : "Rules", linked, zh)] : []),
      ...describeProposal(view, zh),
      changeText(call, view),
    ]),
  ].join("\n");
}

/** Refusals about how the example is written, not about which one is meant. */
const ABOUT_WRITING = new Set<ExampleProblemCode>([
  "bad-value",
  "unknown-field",
  "run-or-serve",
  "wrong-kind",
  "bad-request-path",
  "says-nothing",
  "too-long",
  "bad-path",
  "secret",
]);

async function refuse(
  call: ExampleCall,
  problem: ExampleProblem,
  /** Which one of several it is about. */
  place = "",
): Promise<CommandResult> {
  const { root, locale, planPath, subcommand } = call;
  const zh = locale === "zh";
  const { code, example } = problem;
  const { views } = example
    ? await loadExampleViews(root, { locale, planPath, all: true })
    : { views: [] };
  const view = views.find(({ exampleId }) => exampleId === example?.exampleId);
  const lead = subcommand === "list" ? "" : zh ? "没有写入。" : "Nothing was written. ";
  const lines = [`${lead}${place}${describeProblem(problem, locale)}`];
  if (view && code === "confirmed") {
    lines.push(
      zh
        ? "要去掉它，请负责人在网页上操作。"
        : "To have it removed, ask the owner to do so on the page.",
    );
    lines.push(changeText(call, view));
  } else if (view) {
    lines.push(describeExample(call, view));
  }
  if (view && subcommand === "drop" && code === "stale-base") {
    const again = projectCommand(
      `example drop ${safeId(view.label)} --base ${view.base}`,
      root,
      locale,
    );
    lines.push(`${zh ? "还是要撤回就运行 " : "To take it back all the same, run "}\`${again}\``);
  }
  if (ABOUT_WRITING.has(code)) {
    const howTo = projectCommand("example", root, locale);
    lines.push(`${zh ? "不带内容运行会打印写法：" : "This prints how to write one: "}\`${howTo}\``);
  }
  return { output: lines.join("\n"), exitCode: 1 };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Undefined when nothing was piped in. */
/** What was piped in. Undefined when that was nothing. */
export async function readPipedJson({
  readInput,
  locale,
}: Pick<ExampleCall, "readInput" | "locale">): Promise<unknown> {
  const text = (await readInput()).trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(
      locale === "zh"
        ? `没有写入。传进来的不是完整的 JSON：${why}。用 <<'JSON' 传，echo 会改掉里面的 \\n。`
        : `Nothing was written. What was piped in is not valid JSON: ${why}. Pass it with <<'JSON', because echo may turn a \\n in it into a line break.`,
    );
  }
}

function findMilestone({ root, planPath, locale }: ExampleCall, name: string) {
  const { nodes } = loadBlueprintFromDisk(root, planPath);
  const node = nodes.find(({ id }) => id === name.trim());
  if (node) return { nodeId: node.id, title: node.title, expectedFiles: node.expectedFiles };
  const known = nodes.map(({ id }) => id).join(", ");
  throw new Error(
    locale === "zh"
      ? `没有写入。计划里没有这个里程碑：${name} (${known})`
      : `Nothing was written. The plan has no such milestone: ${name} (${known})`,
  );
}

/** For when somebody ends a run in the middle of `prepare`. */
export const tellToWait = (locale: Locale) => (): void => {
  process.stderr.write(
    locale === "zh"
      ? "planlens: 准备这一步要做完才能停，正在等它结束。再按一次 Ctrl-C 就强行结束。\n"
      : "planlens: waiting for the prepare step, which has to finish. Press Ctrl-C again to end it by force.\n",
  );
};

/** Whoever writes an example learns at once what comes out. */
async function tryOut(
  { root, locale, signal }: ExampleCall,
  items: ExampleItem[],
): Promise<ExampleResult[]> {
  const results = await withCheckTurn(
    root,
    "foreground",
    (stop) =>
      runExamples(root, items, {
        isAsked: true,
        isAgentWaiting: true,
        stop,
        onWait: tellToWait(locale),
      }),
    { signal, locale },
  );
  return results ?? items.map((item) => ({ ...item, record: {} }));
}

/** What was in the way this time. The example can be right all the same. */
const FROM_OUTSIDE = new Set<Trouble["kind"] | undefined>([
  "no-network",
  "port-in-use",
  "code-changing",
]);

/** What came out, advice about how it is written, and how to go on when it did not pass. */
function describeTry(call: ExampleCall, results: ExampleResult[], known: Set<string>): string[] {
  const { root, locale } = call;
  const zh = locale === "zh";
  const buildFolder = findBuildFolder(root);
  const listUnset = (check: ExampleItem["version"]["check"]) =>
    listVariables(check)
      .filter(({ hasDefault }) => !hasDefault)
      .map(({ name }) => name)
      .filter((name) => !process.env[name] && !findEnvValue(root, name));
  const lines = results.flatMap((result) => [
    ...describeResult(result, locale),
    ...(known.has(result.example.exampleId)
      ? [
          zh
            ? "  已经有一条一样的，没有再存。"
            : "  There is one like this already, so it was not stored again.",
        ]
      : []),
    ...listHints(result.version.check, {
      buildFolder,
      unset: listUnset(result.version.check),
    }).map((hint) => `  ${zh ? "提醒：" : "Note: "}${describeHint(hint, locale)}`),
  ]);
  const failing = results.filter((result) => ["FAIL", "UNSTABLE"].includes(verdictOf(result)));
  if (failing.length > 0) {
    const labels = failing.map(({ example }) => safeId(example.label));
    const again = projectCommand(`verify ${labels.join(" ")}`, root, locale);
    lines.push(
      zh
        ? `现在没过。修好后运行 \`${again}\``
        : `It does not pass for now. Once it is fixed, run \`${again}\``,
    );
  }
  const change = results
    .filter(({ run }) => run && run.outcome !== "passed" && !FROM_OUTSIDE.has(run.trouble?.kind))
    .map(({ example }) => `\`example set ${safeId(example.label)} --base ${example.base}\``)
    .join(zh ? "、" : ", ");
  if (change) {
    lines.push(
      zh
        ? `如果是例子写错了，就用 ${change} 改它，不要另存一条。`
        : `If the example itself is wrong, change it with ${change} instead of adding another one.`,
    );
  }
  return lines;
}

async function addExamples(call: ExampleCall): Promise<CommandResult> {
  const { root, typedIn, locale, planPath, flags } = call;
  const zh = locale === "zh";
  if (call.rest.length > 0) {
    throw new Error(
      zh
        ? "例子从标准输入传进来，不写在参数里：planlens example add < 例子.json"
        : "Pipe the example in, it is no argument: planlens example add < example.json",
    );
  }
  const raw = await readPipedJson(call);
  const items = raw === undefined ? [] : [raw].flat();
  if (items.length === 0) return { output: HOW_TO[locale], exitCode: 0 };

  const about = flags.node === undefined ? undefined : findMilestone(call, flags.node);
  const paths = flags.path && toProjectFiles(flags.path, typedIn, root);
  const inputs: ExampleInput[] = [];
  for (const [i, item] of items.entries()) {
    try {
      // What an item says about itself comes before what was said for all of them.
      inputs.push(readExampleInput(root, isObject(item) ? { paths, ...item } : item));
    } catch (error) {
      if (!(error instanceof ExampleProblem)) throw error;
      const title =
        isObject(item) && typeof item.title === "string" ? titleOf({ title: item.title }) : "";
      const place = zh ? `第 ${i + 1} 条「${title}」：` : `Item ${i + 1} "${title}": `;
      return refuse(call, error, items.length > 1 ? place : "");
    }
  }
  const added = proposeExamples(
    root,
    inputs.map((input) => ({ ...input, about, source: "agent" })),
    { planPath },
  );
  const written = added.flatMap(({ example }, i) => {
    const contentId = contentIdOf(inputs[i]!.check);
    return listWordings(example).filter(({ version }) => version.contentId === contentId);
  });
  const results = await tryOut(call, withoutRepeats(written));
  const isNew = added.some((item) => item.isNew);
  const known = added.filter((item) => !item.isNew).map(({ example }) => example.exampleId);
  return {
    output: [
      ...(isNew
        ? [
            zh
              ? "存好了，通过以后代码一变就会重跑："
              : "Stored. Once it has passed, it runs again whenever the code changes:",
          ]
        : []),
      ...describeTry(call, results, new Set(known)),
    ].join("\n"),
    exitCode: 0,
  };
}

/** What the JSON leaves out stays as it is, except for what the other kind of check cannot have. */
function mergeInput({ title, check }: ExampleEvent, raw: unknown): Record<string, unknown> {
  if (!isObject(raw)) throw new ExampleProblem("bad-value", '{"expect": {"equals": "…"}}');
  const gone = "serve" in raw ? ["run", "input"] : "run" in raw ? ["serve", "request", "port"] : [];
  const kept = Object.entries(check).filter(([name]) => !gone.includes(name));
  const merged = { title, ...Object.fromEntries(kept), ...raw };
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== null));
}

const USAGE = {
  zh: {
    set: 'set <编号> --base <版本> [--quote "<负责人原话>"] < 例子.json',
    drop: 'drop <编号> [--base <版本>] [--reason "<原因>"]',
  },
  en: {
    set: 'set <id> --base <version> [--quote "<the owner\'s words>"] < example.json',
    drop: 'drop <id> [--base <version>] [--reason "<why>"]',
  },
};

const usageError = ({ locale }: ExampleCall, command: "set" | "drop"): Error =>
  new Error(`${locale === "zh" ? "写法：" : "Usage: "}planlens example ${USAGE[locale][command]}`);

function requireId(call: ExampleCall, command: "set" | "drop"): string {
  const [id, ...more] = call.rest;
  if (id?.trim() && more.length === 0) return id;
  throw usageError(call, command);
}

/** What the change means for what is in force. */
function describeChange({ label, base, isConfirmed, proposal }: Example, locale: Locale): string[] {
  const zh = locale === "zh";
  const name = safeId(label);
  if (!isConfirmed) {
    return [zh ? `${name} 改好了。` : `Changed ${name}.`];
  }
  if (!proposal) {
    return [
      zh
        ? `${name} 又和负责人确认过的一样了，没有要决定的。`
        : `${name} is what the owner confirmed again, so nothing waits for a decision.`,
    ];
  }
  const stored = zh
    ? `${name} 的新写法存好了。负责人确认过的旧写法照样算数，直到负责人在网页上决定。`
    : `Stored the new wording of ${name}. What the owner confirmed stays in force until the owner decides on the page.`;
  if (proposal.quote) return [stored];
  const words = zh ? "<负责人原话>" : "<the owner's words>";
  const command = `example set ${name} --base ${base} --quote "${words}"`;
  return [
    stored,
    zh
      ? `没有附负责人的原话。负责人没说过要改，该改的就是代码，不是例子；说过就补上：\`${command}\``
      : `It comes without the owner's words. Unless the owner asked for it, change the code and not the example. If so, add them: \`${command}\``,
  ];
}

async function setExample(call: ExampleCall): Promise<CommandResult> {
  const { root, locale, planPath, flags } = call;
  const { base, quote } = flags;
  const id = requireId(call, "set");
  const { current, proposal } = requireRead(loadExamples(root).examples, id, base);
  // The owner's words alone are a change as well.
  const raw = (await readPipedJson(call)) ?? (quote ? {} : undefined);
  if (raw === undefined) throw usageError(call, "set");
  const input = readExampleInput(root, mergeInput(proposal ?? current, raw));
  const change = { ...input, id, base, quote, source: "agent" as const };
  const example = changeExample(root, change, { planPath });
  const results = await tryOut(call, listWordings(example).slice(-1));
  return {
    output: [...describeChange(example, locale), ...describeTry(call, results, new Set())].join(
      "\n",
    ),
    exitCode: 0,
  };
}

async function listExamples(call: ExampleCall): Promise<CommandResult> {
  const { root, locale, planPath, rest, flags } = call;
  const zh = locale === "zh";
  const all = flags.all || rest.length > 0;
  const { views, warnings } = await loadExampleViews(root, { locale, planPath, all });
  const { examples } = loadExamples(root);
  const named = rest.map((name) => {
    const { exampleId } = findExample(examples, name) ?? {};
    const view = views.find((item) => item.exampleId === exampleId);
    if (view) return view;
    const known = views.filter(({ isRetired }) => !isRetired).map(({ label }) => label);
    throw new ExampleProblem("unknown", `${name} (${known.join(", ")})`);
  });
  const shown = rest.length > 0 ? named : views.filter(({ counts }) => counts || all);
  const exitCode = warnings.length > 0 ? 1 : 0;
  if (flags.json) return { output: shown, exitCode };
  const lines = [
    ...warnings.map((item) =>
      zh ? `读不出来，下面可能不全：${item}` : `Cannot be read, so this may be incomplete: ${item}`,
    ),
    ...shown.map((view) =>
      rest.length > 0
        ? describeExample(call, view)
        : `${safeId(view.label)} [${standingText(view, locale)}] ${titleOf(view)}`,
    ),
  ];
  return { output: lines.join("\n") || (zh ? "还没有例子。" : "No examples yet."), exitCode };
}

function takeBack(call: ExampleCall): CommandResult {
  const { root, locale, flags } = call;
  const zh = locale === "zh";
  const id = requireId(call, "drop");
  const now = findExample(loadExamples(root).examples, id);
  const { base = now?.base, reason } = flags;
  const left = dropExample(root, { id, base, reason, source: "agent" });
  const label = safeId(now?.label ?? id);
  const isKept = left?.isConfirmed;
  return {
    output: zh
      ? `已撤回 ${label}${isKept ? " 的新写法，负责人确认过的那版照旧" : ""}。`
      : `Took back ${isKept ? "the new wording of " : ""}${label}${isKept ? ". What the owner confirmed stays as it is" : ""}.`,
    exitCode: 0,
  };
}

/** Commands an agent runs, so what they write are proposals. */
export async function runExampleCommand(call: ExampleCall): Promise<CommandResult> {
  const { subcommand, locale } = call;
  try {
    switch (subcommand) {
      case undefined:
        return { output: HOW_TO[locale], exitCode: 0 };
      case "add":
        return await addExamples(call);
      case "set":
        return await setExample(call);
      case "list":
        return await listExamples(call);
      case "drop":
        return takeBack(call);
      default:
        throw new Error(
          `Unknown example subcommand: "${subcommand}". Expected "add", "set", "list", or "drop".`,
        );
    }
  } catch (error) {
    if (error instanceof ExampleProblem) return refuse(call, error);
    throw error;
  }
}
