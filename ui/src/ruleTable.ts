import { useEffect, useMemo, useRef, useState } from "react";
import { useKeptDraft } from "./drafts";
import { type Locale, MESSAGES, type Messages } from "./i18n";
import { oneAtATime } from "./oneAtATime";
import { ask, reasonOf, ServiceError } from "./service";
import { splitLines, splitPaths } from "./typedLists";
import type { RuleTable, RuleVersion } from "./types";

export interface RuleFields {
  text: string;
  paths: string;
  notFor: string;
  forbid: string;
}

/** A rule while the owner writes it. */
export interface RuleDraft {
  /** Where on the page the editor is open. */
  key: string;
  /** The rule being changed; missing when a new one is made. */
  id?: string;
  base?: string;
  from?: string[];
  lessonId?: string;
  /** Send every field, not only the changed ones. */
  whole: boolean;
  start: RuleFields;
  now: RuleFields;
  error?: string;
}

/** The rules of a project and everything the owner can do with them. */
export interface RuleDesk {
  table: RuleTable | null;
  loadError: string | null;
  isBusy: boolean;
  draft: RuleDraft | null;
  hasTyped: boolean;
  open: (draft: Omit<RuleDraft, "now">) => void;
  type: (fields: Partial<RuleFields>) => void;
  close: () => void;
  save: () => Promise<void>;
  /** Sends one change, also of dead ends and areas. When it did not work, a message says why. */
  act: (route: string, body: object) => Promise<boolean>;
  reload: () => void;
}

const ERRORS: Record<string, keyof Messages> = {
  empty: "rulesErrEmpty",
  "too-long": "rulesErrTooLong",
  "not-for-too-long": "rulesNotForTooLong",
  "bad-path": "rulesErrBadPath",
  "bad-forbid": "rulesErrBadForbid",
  unknown: "rulesErrUnknown",
  "needs-base": "rulesErrStale",
  "stale-base": "rulesErrStale",
  replaced: "rulesErrReplaced",
  unchanged: "rulesErrUnchanged",
  conflict: "rulesErrConflict",
  "no-previous": "rulesErrNoPrevious",
  unreadable: "rulesErrUnreadable",
  busy: "rulesErrBusy",
  secret: "rulesErrSecret",
};

/** These answer with the whole table, the others with something of their own. */
const TABLE_ROUTES = new Set(["/api/rules", "/api/deadends"]);

export const fieldsFrom = (version?: Partial<RuleVersion>): RuleFields => ({
  text: version?.text ?? "",
  paths: version?.paths?.join(", ") ?? "",
  notFor: version?.notFor ?? "",
  forbid: version?.forbid?.join("\n") ?? "",
});

const isDirty = ({ start, now }: RuleDraft): boolean =>
  (Object.keys(now) as (keyof RuleFields)[]).some((name) => now[name] !== start[name]);

function toRequest({ id, base, from, lessonId, whole, start, now }: RuleDraft) {
  const changed = (name: keyof RuleFields) => whole || now[name] !== start[name];
  return {
    action: "set",
    ...(id ? { id, base } : {}),
    ...(from ? { from } : {}),
    ...(lessonId ? { lessonId } : {}),
    ...(changed("text") ? { text: now.text } : {}),
    ...(changed("paths") ? { paths: splitPaths(now.paths) } : {}),
    ...(changed("notFor") ? { notFor: now.notFor } : {}),
    ...(changed("forbid") ? { forbid: splitLines(now.forbid) } : {}),
  };
}

/** Loads the rule table and changes it. A new `refreshKey` means the project changed. */
export function useRuleTable(options: {
  apiBase: string;
  locale: Locale;
  refreshKey: unknown;
  onToast: (kind: "success" | "error", text: string) => void;
  onChanged: () => void;
}): RuleDesk {
  const { apiBase, locale, refreshKey, onToast, onChanged } = options;
  const t = MESSAGES[locale];
  const [table, setTable] = useState<RuleTable | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useKeptDraft(`${apiBase}:rule`, isDirty);
  const [isBusy, setIsBusy] = useState(false);
  /** An answer that arrives after a newer request was made is dropped. */
  const latest = useRef(0);

  const load = useMemo(
    () =>
      oneAtATime(async (): Promise<RuleTable | null> => {
        latest.current += 1;
        const ticket = latest.current;
        try {
          const next = await ask<RuleTable>({ apiBase, locale }, "/api/rules");
          if (ticket !== latest.current) return null;
          setTable(next);
          setLoadError(null);
          return next;
        } catch (err: unknown) {
          if (ticket === latest.current) setLoadError(reasonOf(err));
          return null;
        }
      }),
    [apiBase, locale],
  );

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // Changes made outside this folder do not reach the live updates.
  useEffect(() => {
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  /** Returns what to tell the owner when it did not work, otherwise nothing. */
  const send = async (route: string, body: object): Promise<string | undefined> => {
    setIsBusy(true);
    latest.current += 1;
    try {
      const answer = await ask<RuleTable>({ apiBase, locale }, route, body);
      if (TABLE_ROUTES.has(route)) setTable(answer);
      else await load();
      onToast("success", t.rulesDoneToast);
      onChanged();
      return undefined;
    } catch (err: unknown) {
      const { code } = err instanceof ServiceError ? err.answer : {};
      const key = code ? ERRORS[code] : undefined;
      let message = key ? t[key] : `${t.saveFailedPrefix}${reasonOf(err)}`;
      if (key === "rulesErrStale" || code === "replaced" || code === "unknown") {
        const next = await load();
        const { id } = body as { id?: string };
        if (key === "rulesErrStale" && next?.rules.find((r) => r.label === id)?.conflicts.length) {
          message = t.rulesErrConflict;
        }
        // The owner has now been told to look, so the next save builds on what is there.
        setDraft((open) => {
          const base = next?.rules.find((rule) => rule.label === open?.id)?.base;
          return open && base ? { ...open, base } : open;
        });
      }
      return message;
    } finally {
      setIsBusy(false);
    }
  };

  return {
    table,
    loadError,
    isBusy,
    draft,
    hasTyped: draft !== null && isDirty(draft),
    open: (next) => setDraft({ ...next, now: next.start }),
    type: (fields) => setDraft((open) => open && { ...open, now: { ...open.now, ...fields } }),
    close: () => setDraft(null),
    save: async () => {
      if (!draft) return;
      const error = await send("/api/rules", toRequest(draft));
      setDraft((open) => (open && error ? { ...open, error } : null));
    },
    act: async (route, body) => {
      const error = await send(route, body);
      if (error) onToast("error", error);
      return !error;
    },
    reload: () => void load(),
  };
}
