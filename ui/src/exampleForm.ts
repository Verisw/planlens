import { isService } from "./examples";
import type { HomelessDraft } from "./reviewConflicts";
import { splitLines, splitPaths } from "./typedLists";
import type { ExampleCheck, ExampleView, HttpCheck } from "./types";

/** Between an example and the boxes of its editor, where every part of it is text. */

interface Format {
  toText: (value: unknown) => string;
  toValue: (text: string) => unknown;
}

const asJson = (value: unknown): string => JSON.stringify(value, null, 2);

const TEXT: Format = { toText: String, toValue: (text) => text };
/** What is no number is left to the server, which names the box and what goes in it. */
const NUMBER: Format = { toText: String, toValue: Number };
const LINES: Format = {
  toText: (value) => (value as string[]).join("\n"),
  toValue: splitLines,
};
const JSON_TEXT: Format = { toText: asJson, toValue: (text) => JSON.parse(text) };
/** Something that is written like a JSON object is sent as one, everything else as it is. */
const BODY: Format = {
  toText: (value) => (typeof value === "string" ? value : asJson(value)),
  toValue: (text) => {
    try {
      const value: unknown = JSON.parse(text);
      return typeof value === "object" && value !== null ? value : text;
    } catch {
      return text;
    }
  },
};
const HEADERS: Format = {
  toText: (value) =>
    Object.entries(value as Record<string, string>)
      .map(([name, text]) => `${name}: ${text}`)
      .join("\n"),
  toValue: (text) =>
    Object.fromEntries(
      splitLines(text).map((line) => {
        const [name = "", ...rest] = line.split(":");
        return [name.trim(), rest.join(":").trim()];
      }),
    ),
};

type Kind = "command" | "http";
type Part = "check" | "request" | "expect";

const FIELDS = {
  run: { part: "check", format: TEXT, only: "command" },
  serve: { part: "check", format: TEXT, only: "http" },
  prepare: { part: "check", format: TEXT },
  input: { part: "check", format: TEXT, only: "command" },
  port: { part: "check", format: NUMBER, only: "http" },
  timeoutSec: { part: "check", format: NUMBER },
  headers: { part: "request", format: HEADERS, only: "http" },
  body: { part: "request", format: BODY, only: "http" },
  equals: { part: "expect", format: TEXT },
  contains: { part: "expect", format: LINES },
  excludes: { part: "expect", format: LINES },
  json: { part: "expect", format: JSON_TEXT },
  stderr: { part: "expect", format: LINES, only: "command" },
  exitCode: { part: "expect", format: NUMBER, only: "command" },
  status: { part: "expect", format: NUMBER, only: "http" },
} satisfies Record<string, { part: Part; format: Format; only?: Kind }>;

export type ExampleField = keyof typeof FIELDS;
const NAMES = Object.keys(FIELDS) as ExampleField[];

export interface ExampleForm extends Record<ExampleField, string> {
  kind: Kind;
  title: string;
  /** Such as `GET /api/orders`. */
  request: string;
  /** Nothing should come out, which an empty box could not say. */
  isSilent: boolean;
  paths: string;
}

export interface ExampleContent {
  title: string;
  check: ExampleCheck;
  paths: string[];
}

function valuesOf(check: ExampleCheck): Partial<Record<ExampleField, unknown>> {
  const { request, expect, ...command } = check as HttpCheck;
  return { ...command, ...request, ...expect };
}

/** `paths` are the files a new example is about, unless the owner says otherwise. */
export function formOf(content?: ExampleContent, paths: string[] = []): ExampleForm {
  const check = content?.check ?? { run: "", expect: {} };
  const values = valuesOf(check);
  const texts = NAMES.map((name) => {
    const value = values[name];
    return [name, value === undefined ? "" : FIELDS[name].format.toText(value)];
  });
  return {
    ...(Object.fromEntries(texts) as Record<ExampleField, string>),
    kind: isService(check) ? "http" : "command",
    title: content?.title ?? "",
    request: isService(check) ? `${check.request.method} ${check.request.path}` : "",
    isSilent: check.expect.equals?.trim() === "",
    paths: (content?.paths ?? paths).join(", "),
  };
}

/**
 * What the server takes. A box that was not touched gives back exactly what it was filled from.
 * Throws a SyntaxError when the JSON that should come out is not written correctly.
 */
export function toRequest(form: ExampleForm, before?: ExampleContent) {
  const known = before ? valuesOf(before.check) : {};
  const shown = formOf(before);
  const parts: Record<Part, Record<string, unknown>> = { check: {}, request: {}, expect: {} };
  for (const name of NAMES) {
    const { part, format, only }: { part: Part; format: Format; only?: Kind } = FIELDS[name];
    const text = form[name];
    if (text.trim() === "" || (only && only !== form.kind)) continue;
    if (form.isSilent && (name === "equals" || name === "contains")) continue;
    const isUntouched = before !== undefined && text === shown[name];
    parts[part][name] = isUntouched ? known[name] : format.toValue(text);
  }
  if (form.isSilent) parts.expect.equals = "";
  const [, method = "GET", path] = /^(?:([a-z]+)\s+)?(.*)$/i.exec(form.request.trim()) ?? [];
  return {
    title: form.title.trim(),
    ...parts.check,
    ...(form.kind === "http"
      ? { request: { method: method.toUpperCase(), path, ...parts.request } }
      : {}),
    expect: parts.expect,
    paths: before && form.paths === shown.paths ? before.paths : splitPaths(form.paths),
  };
}

/** A milestone, another part of the project, or all of it. */
export interface CardRef {
  id: string;
  name: string;
}

/** An example while the owner writes it. */
export interface ExampleDraft {
  /** The one that is rewritten; missing for a new example. */
  example?: Pick<ExampleView, "exampleId" | "label">;
  before?: ExampleContent;
  /** The version the owner looked at. */
  base?: string;
  /** What a new one is written for. */
  card?: CardRef;
  start: ExampleForm;
  now: ExampleForm;
}

/** `paths` are the files a new example is about, unless the owner says otherwise. */
export function openDraft(example?: ExampleView, paths?: string[], card?: CardRef): ExampleDraft {
  const before = example && { title: example.title, check: example.check, paths: example.paths };
  const start = formOf(before, paths);
  const about = example ? { example, before, base: example.base } : { card };
  return { ...about, start, now: start };
}

export const isDraftDirty = ({ start, now }: ExampleDraft): boolean =>
  (Object.keys(now) as Array<keyof ExampleForm>).some((name) => now[name] !== start[name]);

/** What was typed about examples or cards that are gone by now, for the owner to take along. */
export const listHomelessExamples = (
  drafts: ReadonlyMap<string, unknown>,
  examples: ExampleView[],
  /** Their ids. */
  cards: ReadonlySet<string>,
): HomelessDraft[] =>
  ([...drafts] as Array<[string, ExampleDraft]>).flatMap(
    ([key, { example, before, card, now }]) => {
      const isThere = example
        ? examples.some(({ exampleId }) => exampleId === example.exampleId)
        : !card || cards.has(card.id);
      if (isThere) return [];
      const { title, kind, request, run, equals, contains, json } = now;
      const parts = [title, kind === "http" ? request : run, equals || contains || json];
      return {
        key,
        name: example ? `${example.label} ${before?.title ?? ""}` : (card?.name ?? ""),
        text: parts.filter(Boolean).join("\n"),
      };
    },
  );
