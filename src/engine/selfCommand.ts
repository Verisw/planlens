import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Runs this exact installation. Contains a machine path, so only use it in local, uncommitted files. */
export function planlensCommand(): string {
  return `node "${path.join(PACKAGE_ROOT, "dist", "cli.js")}"`;
}

export function isOnPath(bin: string): boolean {
  const names =
    process.platform === "win32" ? [".cmd", ".exe", ".bat", ""].map((ext) => bin + ext) : [bin];
  return (process.env.PATH ?? "")
    .split(path.delimiter)
    .some((dir) => dir.length > 0 && names.some((name) => existsSync(path.join(dir, name))));
}

export function isPlanlensOnPath(): boolean {
  return isOnPath("planlens");
}

/** Splits a command into argv, keeping double-quoted parts (paths with spaces) together. */
export function splitCommand(command: string): string[] {
  return (command.match(/"[^"]*"|\S+/g) ?? []).map((part) => part.replace(/^"(.*)"$/, "$1"));
}

/** One shell argument. Double quotes, because Windows' cmd.exe knows no other kind. */
export function quoteArg(value: string): string {
  return `"${process.platform === "win32" ? value : value.replace(/[\\"$`]/g, "\\$&")}"`;
}

/** A command that works from any folder, for texts an agent reads. Commands answer in Chinese by default. */
export function projectCommand(args: string, projectRoot: string, locale?: "zh" | "en"): string {
  const lang = locale === "en" ? " --lang en" : "";
  return `${planlensCommand()} ${args}${lang} --project ${quoteArg(projectRoot)}`;
}

const SHORT_COMMAND_RE =
  /`(?:rule (?:show|list|set)|deadend (?:list|add)|example (?:add|set)|map show|verify|memory list|resume --json)\b[^`]*`/;

/**
 * Says once how to run the short commands in `text`; spelled out, each one takes 200 characters.
 * It comes on top of every limit on a text: it holds two folders, and where PlanLens or the project
 * lies deep in the disk, that must not cost a rule.
 */
export function explainCommands(text: string, projectRoot: string, locale: "zh" | "en"): string {
  if (!SHORT_COMMAND_RE.test(text)) return "";
  const zh = locale === "zh";
  const command = projectCommand(zh ? "<命令>" : "<command>", projectRoot, locale);
  return zh
    ? `反引号里的短命令这样运行：\`${command}\``
    : `Run the short commands in backticks like this: \`${command}\``;
}

/** How an agent keeps what the next session has to know, one sentence each. */
export function recordHints(locale: "zh" | "en", projectRoot: string): string[] {
  return recordHintsFor(locale, (args) => projectCommand(args, projectRoot, locale));
}

/** The same sentences for a file that is committed, where `projectCommand` would leave a machine path. */
export function recordHintsFor(locale: "zh" | "en", command: (args: string) => string): string[] {
  return locale === "zh"
    ? [
        `负责人提出以后都要遵守的要求时，马上运行 \`${command('rule set "<一句话写清要求>" --quote "<负责人原话>"')}\` 记成规矩；只管某些文件时加 \`--path "<路径>"\`。只管这一次的要求不要记。`,
        `放弃某种做法时，运行 \`${command('deadend add "<做法>" --reason "<原因>" --path "<相关文件>"')}\` 记下来，避免以后重复试。`,
        `修 bug 时，先运行 \`${command("example add")}\` 存一条能重现它的例子（这时应该没过），修好后再跑一次。不给内容就会打印写法；属于某个里程碑的加 \`--node <编号>\`。做新功能最多存两条，用负责人真正会用的命令或接口，写全应有的输出；跑测试的命令不算。`,
      ]
    : [
        `When the owner asks for something that holds from now on, record it at once with \`${command('rule set "<the requirement in one sentence>" --quote "<the owner\'s words>"')}\`; add \`--path "<path>"\` if it only concerns some files. Do not record what is meant for this once.`,
        `When you abandon an approach, record it with \`${command('deadend add "<approach>" --reason "<why>" --path "<related file>"')}\` so nobody repeats it.`,
        `When you fix a bug, first store an example that shows it with \`${command("example add")}\` (it should fail now), then fix it and run it again. Without input the command prints how to write one; add \`--node <id>\` if it belongs to a milestone. For a new feature store at most two, with the command or request the owner would really use and the complete expected output. Test commands do not count.`,
      ];
}
