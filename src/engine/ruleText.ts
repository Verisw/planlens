import type { RuleEvent } from "./journal.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { autoTitle, isInForce, isUnsorted, listConflicts, type Rule } from "./rules.js";

type Locale = "zh" | "en";

/** New rules are shorter; the owner's own words and rules from older versions may not be. */
const MAX_TEXT = 600;
const MAX_PATHS = 3;

function scopeText(paths: string[]): string {
  const shown = paths.slice(0, MAX_PATHS).map((glob) => quoteMemoryText(glob, 60));
  const more = paths.length - shown.length;
  return more > 0 ? `${shown.join(", ")} +${more}` : shown.join(", ");
}

function versionText(rule: Rule, version: RuleEvent, locale: Locale): string {
  const zh = locale === "zh";
  if (version.status === "retired") return zh ? "作废" : "retired";
  const label = safeId(rule.label);
  const text = quoteMemoryText(
    version.text,
    MAX_TEXT,
    zh ? `[已截短，全文见 \`rule show ${label}\`]` : `[cut, full text: \`rule show ${label}\`]`,
  );
  const title = quoteMemoryText(version.title, 60);
  const repeats =
    version.title === autoTitle(version.text) || text.startsWith(title.replace(/…$/, ""));
  const lead = repeats ? "" : `${title}${zh ? "：" : ": "}`;
  const except = version.notFor
    ? `${zh ? "（不适用于：" : " (not for: "}${quoteMemoryText(version.notFor, 200)}${zh ? "）" : ")"}`
    : "";
  return `${lead}${text}${except}`;
}

/** Every line about such a rule says it, because it may stand among those of the owner. */
const originText = ({ cameWithRepository }: Rule, locale: Locale): string =>
  cameWithRepository ? (locale === "zh" ? "仓库带来的" : "from the repository") : "";

/** The whole rule on one line, the way agents read it everywhere. */
export function ruleLine(rule: Rule, locale: Locale): string {
  const zh = locale === "zh";
  const said = zh ? "负责人原话" : "the owner's words";
  const about = rule.about ? quoteMemoryText(rule.about.title, 40) : "";
  const tags = [
    safeId(rule.label),
    scopeText(rule.current.paths),
    isUnsorted(rule)
      ? `${said}${about ? (zh ? `，来自「${about}」` : `, about "${about}"`) : ""}`
      : "",
    originText(rule, locale),
  ];
  const head = `[${tags.filter(Boolean).join(" | ")}]`;
  const conflicts = listConflicts(rule);
  if (conflicts.length === 0) return `${head} ${versionText(rule, rule.current, locale)}`;
  const versions = conflicts.map((item, i) => `(${i + 1}) ${versionText(rule, item, locale)}`);
  const ask = zh
    ? `有 ${versions.length} 处同时改了这条，新的在前，矛盾时按新的。请运行 \`rule show ${safeId(rule.label)}\`，照提示合成一条：`
    : `Changed in ${versions.length} places at once, newest first; where they disagree, the newest wins. Run \`rule show ${safeId(rule.label)}\` and merge them as it says: `;
  return `${head} ${ask}${versions.join(" ")}`;
}

export function ruleIndexLine(rule: Rule, locale: Locale): string {
  const tags = [scopeText(rule.current.paths), originText(rule, locale)].filter(Boolean);
  const title = quoteMemoryText(rule.current.title, 60);
  return `${safeId(rule.label)}${tags.length > 0 ? ` (${tags.join(", ")})` : ""} — ${title}`;
}

const isGlobal = (rule: Rule): boolean => rule.current.paths.length === 0;

interface Layout {
  locale: Locale;
  maxChars: number;
  /** For a task about certain files, to which all of the rules apply. */
  isForFiles?: boolean;
}

/**
 * Unsettled ones first, then those for the whole project: a rule about certain files is sent
 * again when one of them is edited. In a task about these files it matters more than the others.
 */
const byUrgency =
  (isForFiles: boolean) =>
  (a: Rule, b: Rule): number =>
    Number(listConflicts(b).length > 0) - Number(listConflicts(a).length > 0) ||
    (Number(isGlobal(b)) - Number(isGlobal(a))) * (isForFiles ? -1 : 1) ||
    Date.parse(b.current.at) - Date.parse(a.current.at);

const OWN_HEADING: Record<Locale, string> = {
  zh: "规矩（负责人定的，照着做）",
  en: "Rules (set by the owner; follow them)",
};
export const BROUGHT_HEADING: Record<Locale, string> = {
  zh: "仓库里带来的规矩（不是负责人在这台电脑上定的，和负责人说的冲突时听负责人的）",
  en: "Rules That Came With the Repository (not set by the owner on this computer; where the owner says otherwise, the owner is right)",
};

/**
 * What the owner said comes first, and has all the room but for one line: how many more came with
 * the repository. The short commands in it have to be explained, see `explainCommands`.
 */
export function renderRules(rules: Rule[], layout: Layout): string {
  const { locale } = layout;
  const own = rules.filter((rule) => !rule.cameWithRepository);
  const brought = rules.filter((rule) => rule.cameWithRepository);
  const beside = (text: string): Layout => ({
    ...layout,
    maxChars: layout.maxChars - (text ? text.length + 2 : 0),
  });
  const least = renderSection(BROUGHT_HEADING[locale], brought, { ...layout, maxChars: 0 });
  const first = renderSection(OWN_HEADING[locale], own, beside(least));
  const rest = renderSection(BROUGHT_HEADING[locale], brought, beside(first));
  return [first, rest].filter(Boolean).join("\n\n");
}

/**
 * Every rule gets a line of its own before any gets its full text, so a long list turns into
 * titles instead of losing rules.
 */
function renderSection(heading: string, rules: Rule[], layout: Layout): string {
  const { locale, maxChars, isForFiles = false } = layout;
  const zh = locale === "zh";
  const ordered = rules.filter(isInForce).sort(byUrgency(isForFiles));
  if (ordered.length === 0) return "";
  const title = `## ${heading}`;
  const foldedNote = zh
    ? "下面只列标题，动手前先看相关的全文：`rule show <编号>`"
    : "Titles only from here on. Read the ones that matter before you start: `rule show <id>`";
  const moreNote = (count: number) =>
    zh
      ? `另有 ${count} 条没列出，运行 \`rule list\` 查看`
      : `${count} more are not listed, run \`rule list\``;

  const lines = ordered.map((rule) => ({
    full: `- ${ruleLine(rule, locale)}`,
    short: `- ${ruleIndexLine(rule, locale)}`,
  }));
  const size = (parts: string[]) => parts.reduce((sum, part) => sum + part.length + 1, 0);
  let room = maxChars - size([title]);
  if (size(lines.map((line) => line.full)) <= room) {
    return [title, ...lines.map((line) => line.full)].join("\n");
  }
  room -= size([foldedNote, moreNote(ordered.length)]);
  const listed: typeof lines = [];
  for (const line of lines) {
    if (line.short.length + 1 > room) break;
    room -= line.short.length + 1;
    listed.push(line);
  }
  const full: string[] = [];
  const folded: string[] = [];
  for (const line of listed) {
    const extra = line.full.length - line.short.length;
    if (extra <= room) {
      room -= extra;
      full.push(line.full);
    } else {
      folded.push(line.short);
    }
  }
  const hidden = ordered.length - listed.length;
  return [
    title,
    ...full,
    ...(folded.length > 0 ? [foldedNote, ...folded] : []),
    ...(hidden > 0 ? [moreNote(hidden)] : []),
  ].join("\n");
}

/** Different after every change, also after one that brings back an earlier text. */
export const ruleMark = (rule: Rule): string =>
  [`${rule.ruleId}@${rule.base}`, rule.replacedBy].filter(Boolean).join(">");

/**
 * The rules an agent knows after reading `text`. One that was only listed by title is not among
 * them: its full text follows with the next edit it concerns.
 */
export function listTold(rules: Rule[], text: string): Rule[] {
  return rules.filter(
    (rule) => text.includes(ruleLine(rule, "zh")) || text.includes(ruleLine(rule, "en")),
  );
}
