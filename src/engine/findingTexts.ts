/**
 * What the health check finds, in the words of the page and of `planlens context`: what is wrong, and
 * what helps. `{n}` counts milestones, `{detail}` names files or a reason.
 */
export const FINDING_TEXTS = {
  en: {
    finished_failing: [
      "Finished milestones that fail now: {n}",
      "Have them repaired before something new is added.",
    ],
    stale_accepted: [
      "Accepted milestones that changed and were not checked again: {n}",
      "That does not happen by itself. Open one and run its check.",
    ],
    outdated_dispatch: [
      "Tasks under way that went out with older rules: {n}",
      "A rule or a decision has changed since. Tell the AI in its terminal, or send the task again.",
    ],
    rework_active: [
      "Milestones sent back, or held up by one that was: {n}",
      "Let the AI finish them before something new builds on them.",
    ],
    unfilled_node: [
      "Milestones that do not say which files they change: {n}",
      "Have the AI fill that in, or the files it changes count as unplanned.",
    ],
    file_overlap: [
      "Some files belong to several milestones",
      "When one of them changes, all of these have to be checked again: {detail}",
    ],
    scope_drift: [
      "Files were changed that are not in the plan",
      "Press “Inspect” on the Map to give them to a milestone, or have the AI undo them: {detail}",
    ],
    missing_verify: [
      "Milestones without a check of their own: {n}",
      "If no example watches over one, nobody notices when it breaks. Ask the AI to add an example.",
    ],
    budget_compacted: [
      "There was too much to send, so some milestones got one line or none",
      "To let the AI see more, raise the number of tokens under “Context”.",
    ],
    tier1_trimmed: [
      "There are too many rules, so some go out by title only",
      "Merge the ones that repeat, drop the old ones, or say which files they are for. Raising the number of tokens under “Context” helps too.",
    ],
    config_unreadable: [
      "The old rules file is damaged, so its rules are not in force",
      "Have an AI repair it: {detail}",
    ],
    journal_unreadable: [
      "Part of the project log cannot be read, so some rules may not be in force",
      "Have an AI find it with planlens memory list and repair it: {detail}",
    ],
    code_unreadable: [
      "Git cannot read some of the code, so nobody can tell whether it changed",
      "Put what is no code into .gitignore, and have an AI repair the rest: {detail}",
    ],
    rule_conflict: [
      "A rule has two versions that disagree",
      "Press “Compare” on Home and write down which one holds: {detail}",
    ],
    archive_missing: [
      "A delivered round has no archive",
      "Run planlens context --sync in the project folder to write it again: {detail}",
    ],
    state_backup: [
      "Damaged files left backups behind",
      "Take back what you need from them, then delete them: {detail}",
    ],
  },
  zh: {
    finished_failing: ["{n} 个做好的里程碑现在没过", "先修好它们，再加新需求。"],
    stale_accepted: [
      "{n} 个验收过的里程碑改过以后没重查",
      "它们不会自己重查，点开跑一次检查，就知道还好不好。",
    ],
    outdated_dispatch: [
      "{n} 件正在做的事，AI 拿到的是旧规矩",
      "派出去以后，规矩或决定变过。到终端里告诉它，或者重新派一次。",
    ],
    rework_active: ["{n} 个里程碑打回了，或者被打回的卡住了", "等 AI 改好，再在上面加新需求。"],
    unfilled_node: ["{n} 个里程碑还没写清楚要改哪些文件", "让 AI 补上，不然它改的文件都算计划外。"],
    file_overlap: ["有的文件同时归几个里程碑", "改了它，这几个都要重查：{detail}"],
    scope_drift: [
      "有计划外的文件改动",
      "在“依赖关系图”上点“查看”，把它们归到里程碑，或者让 AI 退回去：{detail}",
    ],
    missing_verify: [
      "{n} 个里程碑没有自己的检查",
      "没有例子看着的，坏了也没人知道。让 AI 补一条例子。",
    ],
    budget_compacted: [
      "内容太多，有的里程碑只带了一行，或者没带",
      "想让 AI 看到更多，在“上下文”里把“最多带多少 token”调大。",
    ],
    tier1_trimmed: [
      "规矩太多，有的只带了标题",
      "合并重复的，作废过时的，或者写清它只管哪些文件。在“上下文”里把“最多带多少 token”调大也行。",
    ],
    config_unreadable: ["旧规则文件坏了，里面的规矩没有生效", "让 AI 修好它：{detail}"],
    journal_unreadable: [
      "开发日志有读不出来的地方，有的规矩可能没生效",
      "让 AI 运行 planlens memory list 找到它，再修好：{detail}",
    ],
    code_unreadable: [
      "有代码 git 读不出来，看不出改没改",
      "和代码无关的写进 .gitignore，其余让 AI 修好：{detail}",
    ],
    rule_conflict: ["有规矩写了两版，对不上", "到“现状”点“看两版”，写清以哪个为准：{detail}"],
    archive_missing: [
      "有交付过的一轮没存档",
      "在项目文件夹里运行 planlens context --sync，会自动补上：{detail}",
    ],
    state_backup: ["有文件坏过，留下了备份", "从备份里找回要用的，没用就删掉：{detail}"],
  },
} satisfies Record<"en" | "zh", Record<string, [title: string, help: string]>>;

export type FindingKind = keyof (typeof FINDING_TEXTS)["en"];

export function describeFinding(
  kind: FindingKind,
  locale: "en" | "zh",
  { count, detail }: { count: number; detail: string },
): { title: string; help: string } {
  const say = (text: string) => text.replace("{n}", `${count}`).replace("{detail}", () => detail);
  const [title, help] = FINDING_TEXTS[locale][kind];
  return { title: say(title!), help: say(help!) };
}
