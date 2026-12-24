import { coversFile } from "./glob.js";
import { MAX_TEXT, type RuleEvent } from "./journal.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { toProjectFiles } from "./projectRoot.js";
import { MATCH_THRESHOLD, scoreRelatedText } from "./relatedMemory.js";
import {
  loadRules,
  MAX_RULE_CHARS,
  type RuleChange,
  RuleProblem,
  retireRule,
  setRule,
  undoRule,
} from "./ruleStore.js";
import {
  dayOf,
  findRule,
  isInForce,
  isUnsorted,
  isWaiting,
  listConflicts,
  needsBaseToMerge,
  ownFirst,
  type Rule,
} from "./rules.js";
import { BROUGHT_HEADING, ruleIndexLine, ruleLine } from "./ruleText.js";
import { projectCommand } from "./selfCommand.js";

export interface CommandResult {
  /** Text to print, or data when `--json` was given. */
  output: unknown;
  exitCode: number;
}

export interface RuleCall {
  root: string;
  /** Where the command was typed; paths are read from there. */
  typedIn: string;
  locale: "zh" | "en";
  planPath?: string;
  subcommand?: string;
  /** The text of the rule, or the ids. */
  rest: string[];
  flags: {
    id?: string;
    base?: string;
    title?: string;
    path?: string[];
    "not-for"?: string;
    forbid?: string[];
    quote?: string;
    from?: string[];
    reason?: string;
    for?: string[];
    all?: boolean;
    json?: boolean;
  };
}

const MAX_SIMILAR = 3;

/** The whole text with its line breaks, every line cleaned the way it is for agents. */
const fullText = (text: string): string =>
  text
    .split("\n")
    .map((line) => quoteMemoryText(line, Number.POSITIVE_INFINITY))
    .filter(Boolean)
    .join("\n  ");

function scopeText(paths: string[], zh: boolean): string {
  if (paths.length === 0) return zh ? "整个项目" : "the whole project";
  return paths.map((item) => quoteMemoryText(item, 200)).join(", ");
}

/** The parts of a version that can change, as they are shown. */
function versionParts(version: RuleEvent, zh: boolean): Array<[name: string, value: string]> {
  const none = zh ? "无" : "none";
  return [
    [zh ? "正文" : "Text", fullText(version.text)],
    [zh ? "标题" : "Title", quoteMemoryText(version.title)],
    [zh ? "范围" : "Scope", scopeText(version.paths, zh)],
    [zh ? "不适用于" : "Not for", version.notFor ? fullText(version.notFor) : none],
    [zh ? "新代码不能出现" : "Not allowed in new code", version.forbid?.join("  ") || none],
  ];
}

function sourceText(version: RuleEvent, zh: boolean): string {
  const who = {
    human: zh ? "负责人写的" : "written by the owner",
    agent: zh ? "AI 记的" : "written down by an agent",
    system: zh ? "程序整理的" : "taken over by the program",
  }[version.source];
  const day = dayOf(version) ?? (zh ? "日期未知" : "undated");
  return zh ? `${day}，${who}` : `${day}, ${who}`;
}

function changeCommand(
  call: RuleCall,
  rule: Rule,
  action: "set" | "retire" | "undo" = "set",
): string {
  const zh = call.locale === "zh";
  const target = `--base ${rule.base}`;
  const label = safeId(rule.label);
  const args = {
    set: `rule set "${zh ? "<改好的完整正文>" : "<the complete new text>"}" --id ${label} ${target}`,
    retire: `rule retire ${label} ${target} --reason "${zh ? "<原因>" : "<why>"}"`,
    undo: `rule undo ${label} ${target}`,
  };
  return projectCommand(args[action], call.root, call.locale);
}

/** How to name a rule to `--from`, with proof that its current text was read. */
const fromArg = (rule: Rule): string =>
  `--from ${safeId(rule.label)}${needsBaseToMerge(rule) ? `@${rule.base}` : ""}`;

function stateText(rule: Rule, zh: boolean): string {
  if (rule.replacedBy !== undefined) {
    const by = safeId(rule.replacedBy);
    return zh ? `已并入 ${by}，不再单独发送` : `merged into ${by}, no longer sent`;
  }
  if (rule.origin === "heard" && rule.current.status === "suggested") {
    return zh ? "负责人说过的话，还不是规矩" : "something the owner said, not a rule yet";
  }
  if (!isInForce(rule)) return zh ? "已作废" : "retired";
  if (listConflicts(rule).length > 0) {
    return zh ? "生效，但有几处同时改了它，要合成一条" : "in force, but changed in several places";
  }
  if (isUnsorted(rule)) {
    return zh ? "生效，是负责人的原话，待整理" : "in force, in the owner's words, to be sorted";
  }
  if (rule.cameWithRepository) {
    return zh
      ? "生效，但是仓库里带来的，不是负责人在这台电脑上定的"
      : "in force, but it came with the repository and was not set by the owner on this computer";
  }
  return zh ? "生效" : "in force";
}

/** Everything there is to know before changing a rule, and how to change it. */
function describeRule(call: RuleCall, rule: Rule): string {
  const zh = call.locale === "zh";
  const colon = zh ? "：" : ": ";
  const list = (version: RuleEvent) =>
    versionParts(version, zh).map(([name, value]) => `  ${name}${colon}${value}`);
  const conflicts = listConflicts(rule);
  const { current } = rule;
  const body =
    conflicts.length > 0
      ? conflicts.flatMap((version, i) => [
          `(${i + 1}) ${sourceText(version, zh)}`,
          ...(version.status === "retired" ? [zh ? "  作废" : "  retired"] : list(version)),
        ])
      : list(current);
  const said = current.quote
    ? [`  ${zh ? "负责人原话" : "Owner's words"}${colon}${fullText(current.quote)}`]
    : [];
  const about = rule.about
    ? [`  ${zh ? "来自里程碑" : "About milestone"}${colon}${quoteMemoryText(rule.about.title)}`]
    : [];
  const from = rule.about?.files.length
    ? [`  ${zh ? "那个里程碑的文件" : "Its files"}${colon}${scopeText(rule.about.files, zh)}`]
    : [];
  const isOpen = rule.replacedBy === undefined;
  const how =
    rule.origin === "heard" && current.status === "suggested"
      ? projectCommand(
          `rule set "${zh ? "<一句话写清要求>" : "<the requirement in one sentence>"}" --from ${safeId(rule.label)}`,
          call.root,
          call.locale,
        )
      : changeCommand(call, rule);
  return [
    `${safeId(rule.label)}${colon}${stateText(rule, zh)}`,
    ...body,
    ...said,
    ...about,
    ...from,
    ...(conflicts.length > 0 || rule.cameWithRepository
      ? []
      : [`  ${zh ? "最近一次改动" : "Last change"}${colon}${sourceText(current, zh)}`]),
    ...(isOpen ? [`  ${zh ? "要改就运行" : "To change it"}${colon}\`${how}\``] : []),
  ].join("\n");
}

function changedParts(before: RuleEvent, after: RuleEvent, zh: boolean): string[] {
  const old = versionParts(before, zh);
  return versionParts(after, zh).flatMap(([name, value], i) => {
    const was = old[i]![1];
    if (was === value) return [];
    return [`${name}`, `  ${zh ? "旧：" : "was: "}${was}`, `  ${zh ? "新：" : "now: "}${value}`];
  });
}

/** What a person or agent has to see to notice at once that a change lost something. */
function changeText(call: RuleCall, change: RuleChange): string {
  const { root, locale } = call;
  const zh = locale === "zh";
  const { rule, before, merged } = change;
  const label = safeId(rule.label);
  const isAdopted = before?.source === "system" && !rule.cameWithRepository;
  const adopted = zh
    ? "它原来是仓库里带来的，现在算负责人定的了。"
    : "It came with the repository, and counts as set by the owner from now on.";
  const lines = before
    ? [
        zh ? `已更新 ${label}：` : `Updated ${label}:`,
        ...changedParts(before, rule.current, zh),
        ...(isAdopted ? [adopted] : []),
        `${zh ? "改错了就运行 " : "To take it back: "}\`${changeCommand(call, rule, "undo")}\``,
      ]
    : [
        zh
          ? "已记成规矩，后面的会话都会看到："
          : "This is a rule now, and every later session sees it:",
        `- ${ruleLine(rule, locale)}`,
      ];
  if (merged.length > 0) {
    lines.push(
      zh
        ? "下面的原文已并入这条，不再单独发送。漏了内容就补上："
        : "These were merged into it and are no longer sent on their own. Add anything that got lost:",
      ...merged.map(
        (item) => `- ${safeId(item.label)}${zh ? "：" : ": "}${fullText(item.current.text)}`,
      ),
      `\`${changeCommand(call, rule)}\``,
    );
  }
  if (before) return lines.join("\n");

  const words = (item: Rule) => `${item.current.title} ${item.current.text}`;
  const similar = loadRules(root, call)
    .rules.filter((item) => isInForce(item) && item.ruleId !== rule.ruleId)
    .map((item) => ({ item, score: scoreRelatedText(words(rule), words(item)) }))
    .filter(({ score }) => score >= MATCH_THRESHOLD)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SIMILAR);
  if (similar.length > 0) {
    lines.push(
      zh ? "已有的规矩里，这几条和它相近：" : "Rules that look similar:",
      ...similar.map(
        ({ item }) => `- ${ruleLine(item, locale)}${zh ? " → " : " -> "}\`${fromArg(item)}\``,
      ),
      zh
        ? `说的是同一件事就合成一条：运行下面的命令，末尾加上那一条后面的参数。\`${changeCommand(call, rule)}\``
        : `If one says the same, merge them: run this with the argument shown after that rule added: \`${changeCommand(call, rule)}\``,
    );
  }
  return lines.join("\n");
}

/** Refused because of a rule that was to be merged, not the one `--id` names. */
function isAboutMerged({ subcommand, flags }: RuleCall, { code, rule }: RuleProblem): boolean {
  if (subcommand !== "set" || !rule || (code !== "needs-base" && code !== "stale-base")) {
    return false;
  }
  return flags.id === undefined || !findRule([rule], flags.id);
}

function mergeProblemText(call: RuleCall, { code, detail }: RuleProblem, rule: Rule): string {
  const zh = call.locale === "zh";
  const label = safeId(rule.label);
  const why =
    code === "needs-base"
      ? zh
        ? `要并进来的 ${label} 没带版本。`
        : `${label}, which is to be merged, was named without a version.`
      : zh
        ? `要并进来的 ${label} 在你看过之后又改过了（你带的版本是 ${detail}）。`
        : `${label}, which is to be merged, was changed after you read it (you passed version ${detail}).`;
  return [
    zh ? `没有写入。${why}` : `Nothing was written. ${why}`,
    zh ? "它现在的内容：" : "It now says:",
    `- ${ruleLine(rule, call.locale)}`,
    zh
      ? `确认新正文没有漏掉这些内容，再用 \`${fromArg(rule)}\` 运行一次。`
      : `Make sure the new text keeps all of this, then run again with \`${fromArg(rule)}\`.`,
  ].join("\n");
}

function problemText(call: RuleCall, problem: RuleProblem): string {
  const zh = call.locale === "zh";
  const { code, detail, rule } = problem;
  if (rule && isAboutMerged(call, problem)) return mergeProblemText(call, problem, rule);
  const label = rule ? safeId(rule.label) : "";
  const why = {
    empty: zh ? "没有写正文。" : "The text is missing.",
    "too-long": zh
      ? `正文有 ${detail} 个字，最多 ${MAX_RULE_CHARS} 个。拆成几条，每条只说一件事。`
      : `The text has ${detail} characters, the limit is ${MAX_RULE_CHARS}. Split it so that each rule says one thing.`,
    "not-for-too-long": zh
      ? `“不适用于”有 ${detail} 个字，最多 ${MAX_TEXT} 个。改短一点。`
      : `"Not for" has ${detail} characters, the limit is ${MAX_TEXT}. Shorten it.`,
    "bad-path": zh
      ? `路径用不了：${detail}。要写项目里的路径，可以用 *、**、?；不支持 {a,b}，要分开写成几个 --path；最多 30 个。`
      : `Cannot use this path: ${detail}. Use paths inside the project with *, ** or ?. Write {a,b} as several --path. At most 30.`,
    "bad-forbid": zh ? `--forbid 的写法不对：${detail}` : `Cannot read --forbid: ${detail}`,
    secret: zh
      ? "--forbid 里有密码或密钥，不能写进规矩。换成变量名之类能认出它的写法。"
      : "--forbid holds a password or key, which must not be written into a rule. Use something that points to it, such as the variable name.",
    unknown: zh ? `没有这个编号：${detail}` : `No such id: ${detail}`,
    "needs-base": zh
      ? "要先看过它现在的内容，再带上 --base，免得盖掉别人的修改。"
      : "Read what it says now first, then pass --base, so nobody's change gets lost.",
    "stale-base": zh
      ? `它在你看过之后又改过了（你带的版本是 ${detail}）。以下面的内容为准再改。`
      : `It was changed after you read it (you passed version ${detail}). Start from what it says now.`,
    replaced: zh
      ? `${label} 已经并入 ${detail}，要改就改 ${detail}。`
      : `${label} was merged into ${detail}; change that one.`,
    unchanged: zh ? `${label} 已经是这样了。` : `${label} already is that way.`,
    conflict: zh
      ? "它有几处同时改过，要先合成一条，才能撤回。"
      : "It was changed in several places at once. Merge them before taking anything back.",
    "no-previous": zh ? "它没有上一版。" : "It has no earlier version.",
    unreadable: zh
      ? `规矩读不出来，为了不丢内容，先修好再改：${detail}`
      : `The rules cannot be read. Repair this first, so that nothing gets lost: ${detail}`,
    busy: zh
      ? "别的进程正在写，过几秒再试。"
      : "Someone else is writing. Try again in a few seconds.",
  }[code];
  const target = code === "replaced" ? findRule(loadRules(call.root, call).rules, detail) : rule;
  const isOutdated = code === "needs-base" || code === "stale-base";
  return [
    zh ? `没有写入。${why}` : `Nothing was written. ${why}`,
    ...(target ? [describeRule(call, target)] : []),
    ...(target && isOutdated && call.subcommand === "retire"
      ? [`${zh ? "要作废就运行：" : "To retire it: "}\`${changeCommand(call, target, "retire")}\``]
      : []),
    ...(target && isOutdated && call.subcommand === "undo"
      ? [
          `${zh ? "要撤回上面这版就运行：" : "To take this version back: "}\`${changeCommand(call, target, "undo")}\``,
        ]
      : []),
  ].join("\n");
}

/** One rule with what can be told from it, for `--json` and the workbench. */
export interface RuleView extends Rule {
  isInForce: boolean;
  isUnsorted: boolean;
  conflicts: RuleEvent[];
}

export const viewRule = (rule: Rule): RuleView => ({
  ...rule,
  isInForce: isInForce(rule),
  isUnsorted: isUnsorted(rule),
  conflicts: listConflicts(rule),
});

function showRules(call: RuleCall): CommandResult {
  const { root, typedIn, locale, rest, flags } = call;
  const zh = locale === "zh";
  const { rules } = loadRules(root, call);
  if (flags.for) {
    const files = toProjectFiles(flags.for, typedIn, root);
    const found = rules
      .filter(isInForce)
      .filter(({ heads }) =>
        heads.some(
          ({ status, paths }) =>
            status === "active" &&
            (paths.length === 0 || files.some((file) => coversFile(paths, file))),
        ),
      );
    if (flags.json) return { output: found.map(viewRule), exitCode: 0 };
    const isAbout = (rule: Rule) => rule.current.paths.length > 0;
    const ordered = [...found.filter(isAbout), ...found.filter((rule) => !isAbout(rule))].sort(
      ownFirst,
    );
    const title = zh ? `改 ${files.join("、")} 要守的规矩：` : `Rules for ${files.join(", ")}:`;
    const lines = ordered.map((rule) => `- ${ruleLine(rule, locale)}`);
    const none = zh ? "没有相关的规矩。" : "No rules apply.";
    return { output: lines.length > 0 ? [title, ...lines].join("\n") : none, exitCode: 0 };
  }
  if (rest.length === 0) {
    throw new Error("rule show needs ids or --for <path>: planlens rule show REQ-001");
  }
  const found = rest.map((name) => {
    const rule = findRule(rules, name);
    if (!rule) {
      const known = rules.filter(isInForce).map((item) => item.label);
      throw new RuleProblem("unknown", `${name} (${known.join(", ")})`);
    }
    return rule;
  });
  return {
    output: flags.json
      ? found.map(viewRule)
      : found.map((rule) => describeRule(call, rule)).join("\n\n"),
    exitCode: 0,
  };
}

function listRules(call: RuleCall): CommandResult {
  const { root, locale, flags } = call;
  const zh = locale === "zh";
  const { rules, warnings, readError } = loadRules(root, call);
  const waiting = rules.filter((rule) => isWaiting(rules, rule));
  const active = rules.filter(isInForce);
  const own = active.filter((rule) => !rule.cameWithRepository);
  const brought = active.filter((rule) => rule.cameWithRepository);
  const shown = flags.all ? rules : [...active, ...waiting];
  const exitCode = readError ? 1 : 0;
  if (flags.json) return { output: shown.map(viewRule), exitCode };
  const section = (title: string, items: Rule[], line: (rule: Rule) => string) =>
    items.length > 0 ? [title, ...items.map((rule) => `- ${line(rule)}`)] : [];
  const marked = (rule: Rule) => {
    const isPlain = isInForce(rule) && !isUnsorted(rule) && listConflicts(rule).length === 0;
    return `${ruleIndexLine(rule, locale)}${isPlain ? "" : ` [${stateText(rule, zh)}]`}`;
  };
  const past = rules.filter((rule) => !shown.includes(rule) || !active.includes(rule));
  const lines = [
    ...[...warnings, ...(readError ? [readError] : [])].map((item) =>
      zh ? `读不出来，下面可能不全：${item}` : `Cannot be read, so this may be incomplete: ${item}`,
    ),
    ...section(zh ? `规矩（${own.length} 条）` : `Rules (${own.length})`, own, marked),
    ...section(BROUGHT_HEADING[locale], brought, marked),
    ...section(
      zh
        ? "负责人说过、还没记成规矩的话（以后都要遵守的才记）"
        : "Said by the owner, not a rule yet (only what holds from now on should become one)",
      waiting,
      (rule) =>
        `${safeId(rule.label)}${zh ? "：" : ": "}${quoteMemoryText(rule.current.text, 240)}`,
    ),
    ...(flags.all
      ? section(
          zh ? "不再生效的" : "No longer in force",
          past.filter((rule) => !waiting.includes(rule)),
          marked,
        )
      : []),
  ];
  return { output: lines.join("\n") || (zh ? "还没有规矩。" : "No rules yet."), exitCode };
}

function requireOne(call: RuleCall, usage: string): string {
  const [first, ...more] = call.rest;
  if (first?.trim() && more.length === 0) return first;
  throw new Error(
    call.locale === "zh"
      ? `写法：planlens ${usage}。文字要用引号括起来。`
      : `Usage: planlens ${usage}. Put texts in quotes.`,
  );
}

/** Commands an agent runs, so what they write is marked as written down by an agent. */
export function runRuleCommand(call: RuleCall): CommandResult {
  const { root, typedIn, locale, subcommand, flags } = call;
  const zh = locale === "zh";
  try {
    switch (subcommand) {
      case "set": {
        if (call.rest.length > 0 || !flags.id) requireOne(call, 'rule set "<text>"');
        const change = setRule(
          root,
          {
            source: "agent",
            text: call.rest[0],
            id: flags.id,
            base: flags.base,
            title: flags.title,
            notFor: flags["not-for"],
            forbid: flags.forbid,
            quote: flags.quote,
            from: flags.from?.flatMap((item) => item.split(",")).map((item) => item.trim()),
            ...(flags.path ? { paths: toProjectFiles(flags.path, typedIn, root) } : {}),
          },
          call,
        );
        return { output: changeText(call, change), exitCode: 0 };
      }
      case "show":
        return showRules(call);
      case "list":
        return listRules(call);
      case "retire": {
        const id = requireOne(call, "rule retire <id> --base <version>");
        if (findRule(loadRules(root, call).rules, id)?.origin === "heard") {
          throw new Error(
            zh
              ? "这是负责人的原话，只有负责人能在网页上去掉。只管那一次的，不用处理。"
              : "These are the owner's words; only the owner can remove them, in the workbench. If they were meant for once, leave them.",
          );
        }
        const target = { id, base: flags.base, reason: flags.reason, source: "agent" as const };
        const { rule } = retireRule(root, target, call);
        const label = safeId(rule.label);
        const undo = changeCommand(call, rule, "undo");
        return {
          output: zh
            ? `已作废 ${label}，不再发给后面的会话：${fullText(rule.current.text)}\n改错了就运行 \`${undo}\``
            : `Retired ${label}, later sessions no longer get it: ${fullText(rule.current.text)}\nTo take it back: \`${undo}\``,
          exitCode: 0,
        };
      }
      case "undo": {
        const id = requireOne(call, "rule undo <id> --base <version>");
        const { rule } = undoRule(root, { id, base: flags.base, source: "agent" }, call);
        return {
          output: `${zh ? "已撤回最近一次改动，现在是：" : "Took back the last change. It now says:"}\n${describeRule(call, rule)}`,
          exitCode: 0,
        };
      }
      default:
        throw new Error(
          `Unknown rule subcommand: "${subcommand ?? ""}". Expected "set", "show", "list", "retire", or "undo".`,
        );
    }
  } catch (error) {
    if (error instanceof RuleProblem) return { output: problemText(call, error), exitCode: 1 };
    throw error;
  }
}
