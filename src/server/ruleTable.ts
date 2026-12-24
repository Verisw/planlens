import { addDeadEnd, confirmDeadEnd, listDeadEnds, retractDeadEnd } from "../engine/deadEnds.js";
import { appendJournalEvents, type JournalEntry, type LessonEvent } from "../engine/journal.js";
import { maskKnownSecretsDeep } from "../engine/knownSecrets.js";
import { type RuleView, viewRule } from "../engine/ruleCommands.js";
import {
  loadRules,
  MAX_RULE_CHARS,
  markSeen,
  type RuleOptions,
  RuleProblem,
  type RuleProblemCode,
  retireRule,
  setRule,
  undoRule,
} from "../engine/ruleStore.js";
import {
  isOwnerLesson,
  listForgotten,
  listRecentChanges,
  type RecentChange,
} from "../engine/rules.js";

export interface RuleTable {
  /** All of them, also those no longer in force. */
  rules: RuleView[];
  recent: RecentChange[];
  /** Said by the owner, but written down by nobody. */
  forgotten: { ruleId: string; label: string; text: string; at: string }[];
  deadEnds: ReturnType<typeof listDeadEnds>;
  /** Notes of older versions that nobody has sorted. */
  oldLessons: LessonEvent[];
  maxChars: number;
  /** Files that cannot be read, so the table may be incomplete. */
  warnings: string[];
}

export interface Answer {
  status: number;
  body: unknown;
}

export const EMPTY_TABLE: RuleTable = {
  rules: [],
  recent: [],
  forgotten: [],
  deadEnds: [],
  oldLessons: [],
  maxChars: MAX_RULE_CHARS,
  warnings: [],
};

const listOldLessons = (entries: JournalEntry[]): LessonEvent[] =>
  entries
    .flatMap(({ event, retracted }) =>
      event.kind === "lesson" && !retracted && !isOwnerLesson(event) ? [event] : [],
    )
    .reverse();

export function loadRuleTable(cwd: string, options: RuleOptions): RuleTable {
  const { rules, entries, events, warnings, readError } = loadRules(cwd, options);
  return {
    rules: rules.map(viewRule),
    recent: listRecentChanges(rules, events),
    forgotten: listForgotten(rules).map(({ ruleId, label, current: { text, at } }) => ({
      ruleId,
      label,
      text,
      at,
    })),
    deadEnds: listDeadEnds(cwd),
    oldLessons: listOldLessons(entries),
    maxChars: MAX_RULE_CHARS,
    warnings: [...warnings, ...(readError ? [readError] : [])],
  };
}

const STATUS: Partial<Record<RuleProblemCode, number>> = {
  unknown: 404,
  empty: 400,
  "too-long": 400,
  "not-for-too-long": 400,
  "bad-path": 400,
  "bad-forbid": 400,
  secret: 400,
};

export const refuse = (status: number, error: string, code?: string): Answer => ({
  status,
  body: { error, ...(code ? { code } : {}) },
});

export class BadField extends Error {}

/** Reads fields of a request. One of the wrong type is refused rather than read as missing. */
export function fieldsOf(body: unknown) {
  const isObject = typeof body === "object" && body !== null && !Array.isArray(body);
  if (!isObject) throw new BadField("Invalid request payload: expected object");
  const fields = body as Record<string, unknown>;
  return {
    text(name: string): string | undefined {
      const value = fields[name];
      if (value === undefined || typeof value === "string") return value;
      throw new BadField(`${name} must be a string`);
    },
    list(name: string): string[] | undefined {
      const value = fields[name];
      if (value === undefined) return undefined;
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value;
      throw new BadField(`${name} must be an array of strings`);
    },
    items(name: string): unknown[] {
      const value = fields[name];
      if (Array.isArray(value)) return value;
      throw new BadField(`${name} must be an array`);
    },
    isNull: (name: string) => fields[name] === null,
  };
}

function answer(work: () => Answer | undefined, table: () => RuleTable): Answer {
  try {
    return work() ?? { status: 200, body: table() };
  } catch (error) {
    if (error instanceof BadField) return refuse(400, error.message);
    if (!(error instanceof RuleProblem)) throw error;
    const { code, detail, message } = error;
    return { status: STATUS[code] ?? 409, body: { error: message, code, detail } };
  }
}

/** What the owner does with rules in the workbench. Refusals carry a `code` the page explains. */
export function changeRule(cwd: string, submitted: unknown, options: RuleOptions): Answer {
  const work = (): Answer | undefined => {
    const body = fieldsOf(maskKnownSecretsDeep(cwd, submitted));
    const id = body.text("id") ?? "";
    const base = body.text("base");
    const source = "human" as const;
    switch (body.text("action")) {
      case "set": {
        const lessonId = body.text("lessonId");
        const hasLesson = () =>
          listOldLessons(loadRules(cwd, options).entries).some((lesson) => lesson.id === lessonId);
        if (lessonId !== undefined && !hasLesson()) {
          return refuse(404, "Journal record not found", "unknown");
        }
        setRule(
          cwd,
          {
            source,
            base,
            // Masked above, so a secret among them is refused.
            forbid: body.list("forbid"),
            id: id || undefined,
            text: body.text("text"),
            title: body.text("title"),
            paths: body.list("paths"),
            notFor: body.text("notFor"),
            quote: body.text("quote"),
            from: body.list("from"),
          },
          options,
        );
        if (lessonId !== undefined) {
          appendJournalEvents(cwd, [{ kind: "retract", source, targetId: lessonId }]);
        }
        return undefined;
      }
      case "retire":
        retireRule(cwd, { id, base, reason: body.text("reason"), source }, options);
        return undefined;
      case "undo": {
        const to = body.isNull("to") ? null : body.text("to");
        undoRule(cwd, { id, base, to, source }, options);
        return undefined;
      }
      case "seen": {
        const known = new Set(
          loadRules(cwd, options).rules.flatMap((rule) => rule.versions.map((v) => v.id)),
        );
        markSeen(
          cwd,
          (body.list("versionIds") ?? []).filter((item) => known.has(item)),
        );
        return undefined;
      }
      default:
        return refuse(400, "action must be one of: set, retire, undo, seen");
    }
  };
  return answer(work, () => loadRuleTable(cwd, options));
}

export function changeDeadEnd(cwd: string, submitted: unknown, options: RuleOptions): Answer {
  const work = (): Answer | undefined => {
    const body = fieldsOf(maskKnownSecretsDeep(cwd, submitted));
    const reason = body.text("reason")?.trim() ?? "";
    const source = "human" as const;
    const action = body.text("action");
    if (action === "add") {
      const text = body.text("text")?.trim() ?? "";
      if (!text || !reason) return refuse(400, "text and reason are required", "empty");
      addDeadEnd(cwd, { text, reason, files: body.list("files") ?? [], source });
      return undefined;
    }
    if (action !== "confirm" && action !== "retract") {
      return refuse(400, "action must be one of: add, confirm, retract");
    }
    const id = body.text("id") ?? "";
    if (!listDeadEnds(cwd, true).some((event) => event.id === id)) {
      return refuse(404, "Journal record not found", "unknown");
    }
    const change = action === "confirm" ? confirmDeadEnd : retractDeadEnd;
    change(cwd, { id, source, ...(reason ? { reason } : {}) }, options.locale);
    return undefined;
  };
  return answer(work, () => loadRuleTable(cwd, options));
}
