import { type Locale, MESSAGES, type Messages } from "./i18n";
import { ask, reasonOf, ServiceError } from "./service";
import type { ExampleView } from "./types";

/** Why the server did not do it, in the owner's words, and what it said itself. */
export interface Refusal {
  text: string;
  /** As the server names it. Missing when the text says already that nothing was done. */
  code?: string;
  detail?: string;
}

export type ExampleAnswer =
  | { examples: ExampleView[]; refusal?: undefined }
  | { refusal: Refusal; examples?: undefined };

const REFUSALS: Record<string, keyof Messages> = {
  "bad-value": "exErrShape",
  "unknown-field": "exErrShape",
  "run-or-serve": "exErrShape",
  "wrong-kind": "exErrShape",
  "bad-request-path": "exErrRequestPath",
  "says-nothing": "exErrSaysNothing",
  "too-long": "rulesErrTooLong",
  "bad-path": "rulesErrBadPath",
  secret: "exErrSecret",
  unknown: "rulesErrUnknown",
  "needs-base": "exErrStale",
  "stale-base": "exErrStale",
  unchanged: "exErrUnchanged",
  unreadable: "rulesErrUnreadable",
  busy: "rulesErrBusy",
};
/** The page shows something that is no longer so. */
const OUTDATED = new Set(["unknown", "needs-base", "stale-base", "unchanged"]);
export const isOutdated = ({ code = "" }: Refusal): boolean => OUTDATED.has(code);

/** Sends one thing the owner does with examples. Never throws. */
export async function changeExamples(
  { apiBase, locale }: { apiBase: string; locale: Locale },
  body: { action: "set" | "confirm" | "drop" | "run" | "manual-only"; [field: string]: unknown },
): Promise<ExampleAnswer> {
  const t = MESSAGES[locale];
  try {
    const { examples } = await ask<{ examples: ExampleView[] }>(
      { apiBase, locale },
      "/api/examples",
      body,
    );
    return { examples };
  } catch (err: unknown) {
    const { code = "", detail } = err instanceof ServiceError ? err.answer : {};
    const key = REFUSALS[code];
    if (!key) {
      const prefix = body.action === "run" ? t.checkNotRun : t.saveFailedPrefix;
      return { refusal: { text: `${prefix}${reasonOf(err)}` } };
    }
    // For the others the detail is an id or a version, which tells the owner nothing.
    const isHelpful = detail && !OUTDATED.has(code);
    return { refusal: { text: t[key], code, ...(isHelpful ? { detail } : {}) } };
  }
}
