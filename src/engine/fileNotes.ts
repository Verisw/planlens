import { coversFile } from "./glob.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { recordLines } from "./resume.js";
import { loadRules } from "./ruleStore.js";
import { finalRule, isInForce, isOwnerLesson, ownFirst, type Rule } from "./rules.js";
import { listTold, ruleLine, ruleMark } from "./ruleText.js";

export interface FileNote {
  /** Changes whenever the record does, so a session hears about each change once. */
  key: string;
  text: string;
  /** Stays the same when the rule changes. */
  ruleId?: string;
}

interface NoteOptions {
  locale: "zh" | "en";
  planPath?: string;
}

/**
 * What the project recorded about these files, most binding first, one line each. Runs after
 * every edit, so it only reads small files and never asks git what changed.
 *
 * `isKnown`: whether the session was told an earlier version of this rule. It then has to hear
 * what became of it, whatever file it edits.
 */
export function listFileNotes(
  root: string,
  files: string[],
  opts: NoteOptions & { isKnown?: (ruleId: string) => boolean },
): FileNote[] {
  const covers = (patterns: string[]) => files.some((file) => coversFile(patterns, file));
  return collectNotes(root, covers, opts).notes;
}

/** The notes an agent has already read in `text`, whatever files they are about. */
export function listToldNotes(root: string, text: string, opts: NoteOptions): FileNote[] {
  const { rules, notes } = collectNotes(root, () => true, opts);
  return [
    ...listTold(rules, text).map((rule) => ruleNote(rules, rule, opts.locale)),
    ...notes.filter((note) => note.ruleId === undefined && text.includes(note.key)),
  ];
}

function ruleNote(rules: Rule[], rule: Rule, locale: "zh" | "en"): FileNote {
  const zh = locale === "zh";
  const label = safeId(rule.label);
  const title = quoteMemoryText(rule.current.title, 60);
  const now = safeId(finalRule(rules, rule).label);
  const text = isInForce(rule)
    ? `${zh ? "规矩：" : "Rule: "}${ruleLine(rule, locale)}`
    : rule.replacedBy !== undefined
      ? `${zh ? `规矩 ${label} 已并入 ${now}` : `Rule ${label} is now part of ${now}`}`
      : zh
        ? `规矩 ${label} 已作废，不用再照做：${title}`
        : `Rule ${label} was retired, no longer follow it: ${title}`;
  return { key: ruleMark(rule), text, ruleId: rule.ruleId };
}

function collectNotes(
  root: string,
  covers: (patterns: string[]) => boolean,
  opts: NoteOptions & { isKnown?: (ruleId: string) => boolean },
): { rules: Rule[]; notes: FileNote[] } {
  const { locale, isKnown } = opts;
  const zh = locale === "zh";
  const record = recordLines(locale);
  // The resume brief already reports damaged files.
  const { rules, entries, events, blueprint, review } = loadRules(root, opts);
  const nodes = new Map(
    (blueprint?.nodes ?? [])
      .filter((node) => covers(node.expectedFiles))
      .map((node) => [node.id, node]),
  );

  /** The key is the part that reads the same in a brief. */
  const plain = (lead: string, text: string): FileNote => ({ key: text, text: `${lead}${text}` });

  const sentBack = (review?.nodeSignoffs ?? []).flatMap((signoff) => {
    const { nodeId, action, note, noteScope, updatedAt } = signoff;
    const node = nodes.get(nodeId);
    // A note that holds from now on is one of the rules.
    if (!node || action !== "rework" || noteScope === "standing" || !note?.trim()) return [];
    const title = `${quoteMemoryText(node.title, 60)} (${record.day(updatedAt)}, ${safeId(node.id)})`;
    return [
      plain(
        zh ? "负责人打回了" : "The owner sent back ",
        `${title}${zh ? "：" : ": "}${quoteMemoryText(note, 240)}`,
      ),
    ];
  });

  // Nobody looks at every milestone, so one that nothing checks would stay open for good.
  const isSettled = (id: string) =>
    review?.nodeSignoffs?.some(({ nodeId, action }) => nodeId === id && action === "accepted") ||
    events.some((event) => event.kind === "example" && event.about?.nodeId === id);
  const unchecked = [...nodes.values()]
    .filter(({ verifyCmd, look, iterationId, existing }) => {
      return !verifyCmd?.trim() && !look?.length && !iterationId && !existing;
    })
    .filter(({ id }) => !isSettled(id))
    .map(({ id, title }) =>
      plain(
        zh ? "还没有检查的里程碑：" : "A milestone nothing checks: ",
        zh
          ? `${quoteMemoryText(title, 60)} (${safeId(id)})。检查通过才算做完，没人会逐个看：在计划里补 verifyCmd，或存一条例子；命令查不了的写 look`
          : `${quoteMemoryText(title, 60)} (${safeId(id)}). It counts as done once a check passes, and nobody looks at every one: add a verifyCmd to the plan or store an example, or write look for what no command can tell`,
      ),
    );

  // Without paths a rule holds for every file, so one made during the session arrives here too.
  const isAboutFiles = (rule: Rule) =>
    rule.heads.some(
      (head) => head.status === "active" && (head.paths.length === 0 || covers(head.paths)),
    );
  const known = new Set(
    rules
      .filter((rule) => isKnown?.(rule.ruleId))
      .flatMap((rule) => [rule, finalRule(rules, rule)]),
  );
  const news = [...known].map((rule) => ruleNote(rules, rule, locale));
  const ruleNotes = rules
    .filter((rule) => !known.has(rule) && isInForce(rule) && isAboutFiles(rule))
    .sort(
      (a, b) =>
        // Not everything may fit, and the owner's word comes before the repository's.
        ownFirst(a, b) ||
        Number(b.current.paths.length > 0) - Number(a.current.paths.length > 0) ||
        Date.parse(b.current.at) - Date.parse(a.current.at),
    )
    .map((rule) => ruleNote(rules, rule, locale));

  const newestFirst = entries
    .filter(
      ({ event, retracted, resolvedBy }) =>
        !retracted &&
        !resolvedBy &&
        (event.kind === "attempt" || event.kind === "lesson") &&
        (covers(event.files) || (event.nodeId !== undefined && nodes.has(event.nodeId))),
    )
    .map((entry) => entry.event)
    .reverse();
  const failed = newestFirst.flatMap((event) =>
    event.kind === "attempt" && event.result !== "worked"
      ? [
          plain(
            event.unconfirmed
              ? zh
                ? "可能试过没成（程序发现，未确认）："
                : "Possibly tried and failed (noticed by the program, not confirmed): "
              : zh
                ? "试过没成："
                : "Tried and failed: ",
            record.failed(event),
          ),
        ]
      : [],
  );
  const lessons = newestFirst.flatMap((event) =>
    event.kind === "lesson" && !isOwnerLesson(event)
      ? [plain(zh ? "经验：" : "Lesson: ", record.lesson(event))]
      : [],
  );

  return {
    rules,
    notes: [...news, ...sentBack, ...ruleNotes, ...failed, ...lessons, ...unchecked],
  };
}
