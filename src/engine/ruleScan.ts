import vm from "node:vm";
import type { AddedLine } from "./gitInspector.js";
import { matchGlob } from "./glob.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { quoteMemoryText } from "./memoryText.js";
import { isInForce, type Rule } from "./rules.js";

/** A newly added line that contains something a project rule forbids. A hint only: it never changes a status. */
export interface RuleViolation {
  ruleId: string;
  title: string;
  path: string;
  line: number;
  /** What the rule forbids, as written in the rule. */
  forbidden: string;
  snippet: string;
  /** The pattern was too slow to finish on this file, so nothing is known about it. */
  unchecked?: true;
}

interface ScanRule {
  id: string;
  title: string;
  forbid?: string[];
}

const PATTERN_RE = /^\/(.+)\/([imsu]*)$/;
const DOC_FILE_RE = /\.(?:md|mdx|txt|rst)$/i;
const MAX_LINE = 2_000;
const MAX_SNIPPET = 160;
const MAX_PER_RULE = 20;
const PATTERN_TIMEOUT_MS = 250;

function parsePattern(forbidden: string): { source: string; flags: string } | undefined {
  const match = PATTERN_RE.exec(forbidden);
  return match ? { source: match[1]!, flags: match[2]! } : undefined;
}

/** Trims and de-duplicates a rule's `forbid` list. Throws when a pattern is not a valid one. */
export function cleanForbidden(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    throw new Error("expected an array of strings");
  }
  const items = [...new Set((raw as string[]).map((item) => item.trim()).filter(Boolean))];
  for (const item of items) {
    const pattern = parsePattern(item);
    if (pattern) new RegExp(pattern.source, pattern.flags);
  }
  return items;
}

/** Whole words only: forbidding `moment` must not catch `momentum`. */
function wordPattern(word: string): RegExp {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const before = /^[\w$]/.test(word) ? "(?<![\\w$])" : "";
  const after = /[\w$]$/.test(word) ? "(?![\\w$])" : "";
  return new RegExp(`${before}${escaped}${after}`);
}

/** Indexes of the lines that match, or undefined when a hand-written pattern ran out of time. */
function matchLines(forbidden: string, lines: string[]): number[] | undefined {
  const pattern = parsePattern(forbidden);
  if (!pattern) {
    const word = wordPattern(forbidden);
    return lines.flatMap((text, index) => (word.test(text) ? [index] : []));
  }
  try {
    // A pattern can take forever on an unlucky line; only a vm timeout can stop it.
    const found = vm.runInNewContext(
      "const re = new RegExp(source, flags); JSON.stringify(lines.flatMap((text, i) => re.test(text) ? [i] : []))",
      { lines, ...pattern },
      { timeout: PATTERN_TIMEOUT_MS },
    ) as string;
    return JSON.parse(found) as number[];
  } catch {
    return undefined;
  }
}

/** One line of text for a violation, the same wherever it is shown. */
export function describeViolation(item: RuleViolation, zh: boolean): string {
  const rule = quoteMemoryText(item.title, 80);
  if (item.unchecked) {
    return zh
      ? `${item.path}：规矩「${rule}」的写法 ${item.forbidden} 太慢，没查完`
      : `${item.path}: pattern ${item.forbidden} of rule "${rule}" was too slow, not checked`;
  }
  return zh
    ? `${item.path}:${item.line} 出现了规矩「${rule}」不许用的 ${item.forbidden}：${quoteMemoryText(item.snippet)}`
    : `${item.path}:${item.line} has ${item.forbidden}, which rule "${rule}" forbids: ${quoteMemoryText(item.snippet)}`;
}

export function scanLines(rule: ScanRule, path: string, added: AddedLine[]): RuleViolation[] {
  const lines = added.map(({ text }) => text.slice(0, MAX_LINE));
  return (rule.forbid ?? []).flatMap((forbidden): RuleViolation[] => {
    const base = { ruleId: rule.id, title: rule.title, path, forbidden };
    const found = matchLines(forbidden, lines);
    if (!found) return [{ ...base, line: added[0]?.line ?? 1, snippet: "", unchecked: true }];
    return found.map((index) => ({
      ...base,
      line: added[index]!.line,
      snippet: lines[index]!.trim(),
    }));
  });
}

export function scanRules(
  root: string,
  rules: Rule[],
  added: ReadonlyMap<string, AddedLine[]>,
): RuleViolation[] {
  const active = rules.filter(isInForce).flatMap(({ label, current: { title }, heads }) => {
    // Until versions that disagree are settled, each of them holds.
    const strict = heads.filter((head) => head.status === "active" && head.forbid?.length);
    return strict.length > 0 ? [{ id: label, title, heads: strict }] : [];
  });
  if (active.length === 0) return [];
  const violations: RuleViolation[] = [];
  const counts = new Map<string, number>();
  for (const [file, lines] of added) {
    if (/^\.planlens(?:\/|$)/.test(file)) continue;
    // A document may well name what is forbidden, so it is only checked when a rule asks for it.
    const applies = ({ paths }: { paths: string[] }): boolean =>
      paths.length > 0
        ? paths.some((pattern) => matchGlob(pattern, file))
        : !DOC_FILE_RE.test(file);
    const applying = active.flatMap(({ id, title, heads }) => {
      const forbid = new Set(heads.filter(applies).flatMap((head) => head.forbid ?? []));
      return forbid.size > 0 ? [{ id, title, forbid: Array.from(forbid) }] : [];
    });
    for (const rule of applying) {
      const room = MAX_PER_RULE - (counts.get(rule.id) ?? 0);
      const found = scanLines(rule, file, lines).slice(0, Math.max(0, room));
      counts.set(rule.id, (counts.get(rule.id) ?? 0) + found.length);
      violations.push(
        ...found.map((item) => ({
          ...item,
          snippet: maskKnownSecrets(root, item.snippet).slice(0, MAX_SNIPPET),
        })),
      );
    }
  }
  return violations;
}
