import {
  appendJournalEvents,
  type JournalEntry,
  type JournalEvent,
  readJournal,
} from "./journal.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { toProjectFiles } from "./projectRoot.js";
import type { CommandResult } from "./ruleCommands.js";
import { projectCommand } from "./selfCommand.js";

type Locale = "zh" | "en";
type Attempt = Extract<JournalEvent, { kind: "attempt" }>;

const MAX_TEXT = 1_000;

/** Approaches that did not work, newest first. Those of a delivered milestone are settled. */
export function deadEndsAmong(entries: JournalEntry[], includeSettled = false): Attempt[] {
  return entries
    .flatMap(({ event, retracted, resolvedBy }) =>
      event.kind === "attempt" &&
      event.result !== "worked" &&
      (includeSettled || (!retracted && !resolvedBy))
        ? [event]
        : [],
    )
    .reverse();
}

export const listDeadEnds = (root: string, includeSettled = false): Attempt[] =>
  deadEndsAmong(readJournal(root).entries, includeSettled);

const sameWords = (a: string, b: string): boolean =>
  a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();

/** Keeps an approach nobody should try again. Returns the record that is there already, if any. */
export function addDeadEnd(
  root: string,
  draft: { text: string; reason: string; files: string[]; source: "agent" | "human" },
): { event: Attempt; isNew: boolean } {
  const known = listDeadEnds(root).find(
    (event) => !event.unconfirmed && sameWords(event.text, draft.text),
  );
  if (known) return { event: known, isNew: false };
  const [event] = appendJournalEvents(root, [{ ...draft, kind: "attempt", result: "failed" }]);
  return { event: event as Attempt, isNew: true };
}

function findAttempt(root: string, id: string, locale: Locale): Attempt {
  const event = listDeadEnds(root, true).find((item) => item.id === id);
  if (event) return event;
  throw new Error(locale === "zh" ? `没有编号为 ${id} 的死胡同。` : `No dead end with id ${id}.`);
}

/**
 * Turns something the program noticed into a dead end. The new record names no milestone, because
 * records of a milestone are no longer sent once it is delivered.
 */
export function confirmDeadEnd(
  root: string,
  target: { id: string; reason?: string; source: "agent" | "human" },
  locale: Locale,
): Attempt {
  const { id, source } = target;
  const event = findAttempt(root, id, locale);
  if (!event.unconfirmed) return event;
  const reason = target.reason?.trim() || event.reason;
  // The same id every time, so that two confirmations make one record. Once that record was
  // withdrawn its id stays withdrawn, and the next confirmation needs one of its own.
  const confirmedId = `${id}-confirmed`;
  const isWithdrawn = readJournal(root).entries.some(
    (entry) => entry.event.id === confirmedId && entry.retracted,
  );
  const [confirmed] = appendJournalEvents(root, [
    {
      kind: "attempt",
      ...(isWithdrawn ? {} : { id: confirmedId }),
      source,
      result: "failed",
      text: event.text,
      files: event.files,
      ...(reason ? { reason } : {}),
    },
    { kind: "retract", source, targetId: id },
  ]);
  return confirmed as Attempt;
}

export function retractDeadEnd(
  root: string,
  target: { id: string; reason?: string; source: "agent" | "human" },
  locale: Locale,
): Attempt {
  const { id, reason, source } = target;
  const event = findAttempt(root, id, locale);
  appendJournalEvents(root, [
    { kind: "retract", source, targetId: id, ...(reason ? { reason } : {}) },
  ]);
  return event;
}

/** After a passed check: code that failed before and was taken out again may be a dead end. */
export function droppedText(found: Attempt[], root: string, locale: Locale): string {
  if (found.length === 0) return "";
  const zh = locale === "zh";
  const id = zh ? "<编号>" : "<id>";
  const confirm = projectCommand(
    `deadend confirm ${id} --reason "${zh ? "<原因>" : "<why>"}"`,
    root,
    locale,
  );
  const retract = projectCommand(`deadend retract ${id}`, root, locale);
  return [
    zh
      ? "检查通过了。程序发现下面的写法在检查失败后被撤掉："
      : "The check passed. This was taken out after an earlier check failed:",
    ...found.map(
      (event) => `- ${safeId(event.id)}${zh ? "：" : ": "}${quoteMemoryText(event.text, 200)}`,
    ),
    zh
      ? `确实行不通的，补上原因，以后不会再有人重复试：\`${confirm}\`；不是的，去掉它：\`${retract}\`。`
      : `If it is a dead end, add the reason so nobody tries it again: \`${confirm}\`. If not, remove it: \`${retract}\`.`,
  ].join("\n");
}

function deadEndLine(event: Attempt, locale: Locale): string {
  const tags = [safeId(event.id), event.files.map((file) => quoteMemoryText(file, 80)).join(", ")];
  const reason = event.reason
    ? `${locale === "zh" ? "；原因：" : "; why: "}${quoteMemoryText(event.reason, MAX_TEXT)}`
    : "";
  return `- [${tags.filter(Boolean).join(" | ")}] ${quoteMemoryText(event.text, MAX_TEXT)}${reason}`;
}

export interface DeadEndCall {
  root: string;
  /** Where the command was typed; paths are read from there. */
  typedIn: string;
  locale: Locale;
  subcommand?: string;
  rest: string[];
  flags: { reason?: string; path?: string[]; all?: boolean; json?: boolean };
}

export function runDeadEndCommand(call: DeadEndCall): CommandResult {
  const { root, typedIn, locale, subcommand, rest, flags } = call;
  const zh = locale === "zh";
  const first = rest[0]?.trim() ?? "";
  if (subcommand !== "list" && (first === "" || rest.length > 1)) {
    throw new Error(
      zh
        ? '写法：planlens deadend add "<做法>" --reason "<原因>"，或 planlens deadend confirm|retract <编号>。文字要用引号括起来。'
        : 'Usage: planlens deadend add "<approach>" --reason "<why>", or planlens deadend confirm|retract <id>. Put texts in quotes.',
    );
  }
  switch (subcommand) {
    case "add": {
      const reason = flags.reason?.trim();
      if (!reason) {
        throw new Error(
          zh
            ? '要写清为什么行不通：--reason "<原因>"。没有原因，后面的人没法判断情况变了没有。'
            : 'Say why it does not work: --reason "<why>". Without it nobody can tell later whether that still holds.',
        );
      }
      const files = toProjectFiles(flags.path ?? [], typedIn, root);
      const { event, isNew } = addDeadEnd(root, { text: first, reason, files, source: "agent" });
      const lead = isNew ? (zh ? "已记下：" : "Recorded:") : zh ? "已经记过了：" : "Already there:";
      return { output: `${lead}\n${deadEndLine(event, locale)}`, exitCode: 0 };
    }
    case "list": {
      const found = listDeadEnds(root, flags.all);
      if (flags.json) return { output: found, exitCode: 0 };
      const section = (title: string, events: Attempt[]) =>
        events.length > 0 ? [title, ...events.map((event) => deadEndLine(event, locale))] : [];
      const lines = [
        ...section(
          zh ? "试过、行不通的做法（新的在前）" : "Tried, does not work (newest first)",
          found.filter((event) => !event.unconfirmed),
        ),
        ...section(
          zh ? "程序发现的，还没人确认" : "Noticed by the program, not confirmed yet",
          found.filter((event) => event.unconfirmed),
        ),
      ];
      return {
        output: lines.join("\n") || (zh ? "还没有死胡同。" : "No dead ends yet."),
        exitCode: 0,
      };
    }
    case "confirm": {
      const target = { id: first, reason: flags.reason, source: "agent" as const };
      const event = confirmDeadEnd(root, target, locale);
      return {
        output: `${zh ? "已确认：" : "Confirmed:"}\n${deadEndLine(event, locale)}`,
        exitCode: 0,
      };
    }
    case "retract": {
      const target = { id: first, reason: flags.reason, source: "agent" as const };
      const event = retractDeadEnd(root, target, locale);
      return {
        output: `${zh ? "已去掉：" : "Removed:"}\n${deadEndLine(event, locale)}`,
        exitCode: 0,
      };
    }
    default:
      throw new Error(
        `Unknown deadend subcommand: "${subcommand ?? ""}". Expected "add", "list", "confirm", or "retract".`,
      );
  }
}
