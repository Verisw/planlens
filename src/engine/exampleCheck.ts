import { createHash } from "node:crypto";
import type { Example } from "./examples.js";
import { cleanPaths } from "./journal.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { quoteMemoryText } from "./memoryText.js";
import { holdsCredential, redactSecrets } from "./secretPatterns.js";
import { hidesExitCode, isVerificationCommand } from "./testCommand.js";

/**
 * An example says "run it like this, this should come out". Here is what one can say, when a run
 * counts as passed, and how to tell people and agents about it. Nothing in this file runs anything.
 */

type Locale = "zh" | "en";

export interface Expectation {
  /** Commands; 0 unless given. */
  exitCode?: number;
  /** HTTP; 200 unless given. */
  status?: number;
  /** The whole output, trailing white space aside. "" means: prints nothing. */
  equals?: string;
  contains?: string[];
  excludes?: string[];
  /** Objects may have more fields than named here; lists have to match in length and order. */
  json?: unknown;
  /** What has to be on the error output (commands). */
  stderr?: string[];
}

export interface CommandCheck {
  run: string;
  prepare?: string;
  input?: string;
  timeoutSec?: number;
  expect: Expectation;
}

export interface HttpRequest {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface HttpCheck {
  serve: string;
  prepare?: string;
  port?: number;
  request: HttpRequest;
  timeoutSec?: number;
  expect: Expectation;
}

export type ExampleCheck = CommandCheck | HttpCheck;

export interface ExampleInput {
  title: string;
  check: ExampleCheck;
  paths?: string[];
  /** Labels of the rules it shows at work. */
  rules?: string[];
}

export const DEFAULT_TIMEOUT_SEC = 60;
const MAX_TITLE = 120;
const MAX_COMMAND = 4_000;
/** For the input, the body and everything that is expected together. */
const MAX_TEXTS = 20_000;

export type ExampleProblemCode =
  | "bad-value"
  | "unknown-field"
  | "run-or-serve"
  | "wrong-kind"
  | "bad-request-path"
  | "says-nothing"
  | "too-long"
  | "bad-path"
  | "secret"
  | "unknown"
  | "unknown-rule"
  | "needs-base"
  | "stale-base"
  | "unchanged"
  | "confirmed"
  | "hidden"
  | "unreadable"
  | "busy";

/** An example or a change to one that was refused. Nothing was written. */
export class ExampleProblem extends Error {
  constructor(
    readonly code: ExampleProblemCode,
    readonly detail = "",
    /** The example as it stands, for telling what to do instead. */
    readonly example?: Example,
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "ExampleProblem";
  }
}

const isService = (check: ExampleCheck): check is HttpCheck => "serve" in check;

type Fields = Record<string, unknown>;

const isString = (value: unknown): value is string => typeof value === "string";
const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): boolean => isString(value) && value.trim() !== "";
/** Nothing can be started with a NUL character in it. */
const isCommand = (value: unknown): boolean => isText(value) && !(value as string).includes("\0");
const isList = (value: unknown): boolean => Array.isArray(value) && value.every(isString);
const isBetween =
  (min: number, max: number) =>
  (value: unknown): boolean =>
    Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const isHeaders = (value: unknown): boolean =>
  isObject(value) &&
  Object.entries(value).every(
    ([name, text]) => /^[\w-]+$/.test(name) && isString(text) && !/[\r\n]/.test(text),
  );

/** The fields a part may have: how to write each one, and whether a value is written that way. */
type Shapes = Record<string, [writtenAs: string, isRight: (value: unknown) => boolean]>;

const ITEM: Shapes = {
  title: ['"…"', isText],
  run: ['"…" (no \\u0000)', isCommand],
  serve: ['"…" (no \\u0000)', isCommand],
  prepare: ['"…" (no \\u0000)', isCommand],
  input: ['"…"', isString],
  request: ['{"path": "/…"}', isObject],
  port: ["1–65535", isBetween(1, 65_535)],
  timeoutSec: ["1–600", isBetween(1, 600)],
  expect: ['{"equals": "…"}', isObject],
  paths: ['["src/…"]', isList],
  rules: ['["REQ-001"]', isList],
};
const REQUEST: Shapes = {
  method: ['"GET"', (value) => isString(value) && /^[A-Z]+$/.test(value)],
  path: ['"/…"', isString],
  headers: ['{"Accept": "…"}', isHeaders],
  body: ["…", () => true],
};
const EXPECT: Shapes = {
  equals: ['"…"', isString],
  json: ["…", () => true],
  contains: ['["…"]', isList],
  excludes: ['["…"]', isList],
  stderr: ['["…"]', isList],
  exitCode: ["0–255", isBetween(0, 255)],
  status: ["100–599", isBetween(100, 599)],
};
const ONLY_FOR_SERVICES = ["request", "port", "expect.status"];
const ONLY_FOR_COMMANDS = ["input", "expect.exitCode", "expect.stderr"];

/** Names the field that is wrong, so that whoever wrote it can put it right from that alone. */
function readFields<T>(raw: Fields, shapes: Shapes, at = "", needed: string[] = []): T {
  const given = Object.entries(raw).filter(([, value]) => value !== undefined);
  const badValue = (name: string) =>
    new ExampleProblem("bad-value", `${at}${name}: ${shapes[name]![0]}`);
  for (const [name, value] of given) {
    if (!Object.hasOwn(shapes, name)) {
      const known = Object.keys(shapes).join(", ");
      throw new ExampleProblem("unknown-field", `${at}${name} (${known})`);
    }
    if (!shapes[name]![1](value)) throw badValue(name);
  }
  const missing = needed.find((name) => raw[name] === undefined);
  if (missing) throw badValue(missing);
  return Object.fromEntries(given) as T;
}

/** Neither a host, which `//` and `/\` would start, nor anything that ends the request line. */
const PLAIN_PATH = /^\/(?![/\\])[^\s\\#]*$/;

interface RawItem {
  title: string;
  run?: string;
  serve?: string;
  prepare?: string;
  input?: string;
  request?: Fields;
  port?: number;
  timeoutSec?: number;
  expect?: Fields;
  paths?: string[];
  rules?: string[];
}

/** One item of the JSON an agent or the page sends. */
export function readExampleInput(cwd: string, raw: unknown): ExampleInput {
  if (!isObject(raw)) throw new ExampleProblem("bad-value", '{"title": "…", "run": "…"}');
  const item = readFields<RawItem>(raw, ITEM, "", ["title"]);
  const { title, paths, rules, request: rawRequest, expect: rawExpect = {}, ...command } = item;
  const isForService = command.serve !== undefined;
  if (isForService === (command.run !== undefined)) throw new ExampleProblem("run-or-serve");

  const expect = readFields<Expectation>(rawExpect, EXPECT, "expect.");
  const given = [...Object.keys(item), ...Object.keys(expect).map((name) => `expect.${name}`)];
  const misplaced = isForService ? ONLY_FOR_COMMANDS : ONLY_FOR_SERVICES;
  const wrong = given.find((field) => misplaced.includes(field));
  if (wrong) throw new ExampleProblem("wrong-kind", wrong);
  refuseEmpty(expect);

  const request = isForService ? readRequest(rawRequest) : undefined;
  refuseLong(item, request, expect);
  const secret = findSecret(cwd, item);
  if (secret) throw new ExampleProblem("secret", redactSecrets(maskKnownSecrets(cwd, secret)));
  return {
    title: title.trim(),
    check: { ...command, ...(request ? { request } : {}), expect } as ExampleCheck,
    ...(paths ? { paths: readPaths(paths) } : {}),
    ...(rules ? { rules } : {}),
  };
}

function readRequest(raw: Fields | undefined): HttpRequest {
  if (!raw) throw new ExampleProblem("bad-value", `request: ${ITEM.request![0]}`);
  const request = readFields<Omit<HttpRequest, "method">>(raw, REQUEST, "request.", ["path"]);
  if (!PLAIN_PATH.test(request.path)) throw new ExampleProblem("bad-request-path");
  return { method: "GET", ...request };
}

function readPaths(raw: string[]): string[] {
  try {
    return cleanPaths(raw);
  } catch (error) {
    throw new ExampleProblem("bad-path", error instanceof Error ? error.message : String(error));
  }
}

/** An expectation that anything meets looks like a check and is none. */
function refuseEmpty(expect: Expectation): void {
  const isBlank = (text: string) => plain(text).trim() === "";
  for (const field of ["contains", "excludes", "stderr"] as const) {
    const texts = expect[field];
    if (texts && (texts.length === 0 || texts.some(isBlank))) {
      throw new ExampleProblem("says-nothing", `expect.${field}`);
    }
  }
  const { json } = expect;
  if (typeof json === "object" && json !== null && Object.keys(json).length === 0) {
    throw new ExampleProblem("says-nothing", "expect.json");
  }
}

/** Characters in a value, without the signs JSON adds. */
function lengthOf(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "object" || value === null) return String(value).length;
  return Object.entries(value).reduce(
    (sum, [key, item]) => sum + (Array.isArray(value) ? 0 : key.length) + lengthOf(item),
    0,
  );
}

function refuseLong(
  { title, run, serve, prepare, input }: RawItem,
  request: HttpRequest | undefined,
  expect: Expectation,
): void {
  const limits: Array<[field: string, length: number, max: number]> = [
    ["title", lengthOf(title), MAX_TITLE],
    ["run", lengthOf(run), MAX_COMMAND],
    ["serve", lengthOf(serve), MAX_COMMAND],
    ["prepare", lengthOf(prepare), MAX_COMMAND],
    ["request.path", lengthOf(request?.path), MAX_COMMAND],
    ["request.headers", lengthOf(request?.headers), MAX_COMMAND],
    [
      "input + request.body + expect",
      lengthOf([input, request?.body, ...Object.values(expect)]),
      MAX_TEXTS,
    ],
  ];
  const long = limits.find(([, length, max]) => length > max);
  if (long) throw new ExampleProblem("too-long", `${long[0]}: ${long[1]} > ${long[2]}`);
}

const isSecret = (cwd: string, text: string): boolean =>
  maskKnownSecrets(cwd, text) !== text || holdsCredential(text);

/** The first field that holds a secret, in its value or in its name. */
function findSecret(cwd: string, value: object, at = ""): string | undefined {
  for (const [name, item] of Object.entries(value)) {
    // Together, because a header is only recognised by its name.
    if (isSecret(cwd, isString(item) ? `${name}: ${item}` : name)) return at + name;
    const isNested = typeof item === "object" && item !== null;
    const found = isNested ? findSecret(cwd, item, `${at}${name}.`) : undefined;
    if (found) return found;
  }
  return undefined;
}

/** The same text whatever order the fields were written in. */
const sortedJson = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    isObject(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );

/** The same for two checks that do the same, also when one of them spells a default out. */
export function contentOf(check: ExampleCheck): string {
  const usual: Expectation = isService(check) ? { status: 200 } : { exitCode: 0 };
  return sortedJson({
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    ...check,
    expect: { ...usual, ...check.expect },
  });
}

export const contentIdOf = (check: ExampleCheck): string =>
  createHash("sha256").update(contentOf(check)).digest("hex").slice(0, 12);

const runsTests = (check: ExampleCheck): boolean =>
  !isService(check) && isVerificationCommand(check.run);

/** Whether passing means more than "it ran". An agent's own tests only say that they passed. */
export function showsResult(check: ExampleCheck): boolean {
  const { equals, contains, json, stderr, status } = check.expect;
  return (
    !runsTests(check) &&
    [equals, contains, json, stderr, status].some((expected) => expected !== undefined)
  );
}

/** Set for every run. */
const OWN_VARIABLES = new Set(["PLANLENS_TMP", "PORT"]);
/** `$NAME`, `${NAME}` and `${NAME:-default}`, as a shell reads them. */
const SHELL_VARIABLE =
  /\$(?:(_*[A-Z][A-Z0-9_]*)(?![A-Za-z0-9_])|\{(_*[A-Z][A-Z0-9_]*)([:=-]?)[^}]*\})/g;

/** What the commands take from the environment, unless they set it themselves. */
export function listVariables(check: ExampleCheck): Array<{ name: string; hasDefault: boolean }> {
  const commands = [check.prepare ?? "", isService(check) ? check.serve : check.run]
    .join("\n")
    // Not read by the shell there: `awk '{print $NF}'`.
    .replace(/'[^']*'/g, "");
  const isSet = (name: string) =>
    new RegExp(`\\b${name}=|\\b(?:read|for)\\s[^;&|]*\\b${name}\\b`).test(commands);
  return Array.from(commands.matchAll(SHELL_VARIABLE), ([, plain, braced, sign]) => ({
    name: plain ?? braced!,
    hasDefault: Boolean(sign),
  })).filter(({ name }) => !OWN_VARIABLES.has(name) && !isSet(name));
}

export interface Hint {
  code:
    | "no-prepare"
    | "indirect"
    | "prints-command"
    | "hides-exit-code"
    | "crash-passes"
    | "unset-variable"
    | "runs-tests"
    | "shows-nothing";
  /** The folder of generated files, the exit code, or the names without a value. */
  detail?: string;
}

/** Longer ones are scripts, which the owner cannot judge at a glance. */
const MAX_PLAIN_COMMAND = 200;
const INLINE_CODE =
  /\b(?:(?:node|tsx|bun|ruby)(?:\s+-\S+)*\s+(?:-e|-p|-pe|--eval|--print)|python[\d.]*(?:\s+-\S+)*\s+-c|php(?:\s+-\S+)*\s+-r)(?=[\s"'=]|$)/;
const RUNS_SCRIPT = /(?:^|[\s({])(?:(?:npm|pnpm)\s(?:.*\s)?run(?:-script)?|yarn)\s/;
const IS_SILENT = /\s(?:-s|--silent)(?:\s|$)/;

/** Script runners print the command line first, so a text that is only in there would be found. */
const printsCommand = (cmd: string): boolean =>
  cmd.split(/[;&|\n]/).some((part) => {
    // What follows belongs to the script.
    const own = part.split(/\s--\s/, 1)[0]!;
    return RUNS_SCRIPT.test(own) && !IS_SILENT.test(own);
  });

/** Advice for whoever wrote the example. */
export function listHints(
  check: ExampleCheck,
  {
    buildFolder,
    unset = [],
  }: {
    /** One the project has and git ignores. */
    buildFolder?: string | undefined;
    /** Variables the commands name and nobody gives a value. */
    unset?: string[];
  },
): Hint[] {
  const cmd = isService(check) ? check.serve : check.run;
  const { exitCode = 0, stderr } = check.expect;
  const hints: Hint[] = [];
  if (buildFolder && !check.prepare) hints.push({ code: "no-prepare", detail: buildFolder });
  if (unset.length > 0) {
    hints.push({ code: "unset-variable", detail: unset.map((name) => `$${name}`).join(", ") });
  }
  if (cmd.length > MAX_PLAIN_COMMAND || INLINE_CODE.test(cmd)) hints.push({ code: "indirect" });
  // Nobody looks at what a service prints or how it ends.
  if (!isService(check)) {
    if (printsCommand(cmd)) hints.push({ code: "prints-command" });
    if (hidesExitCode(cmd)) hints.push({ code: "hides-exit-code" });
    if (exitCode !== 0 && !stderr) hints.push({ code: "crash-passes", detail: String(exitCode) });
  }
  if (!showsResult(check)) hints.push({ code: runsTests(check) ? "runs-tests" : "shows-nothing" });
  return hints;
}

/** Where a run departs from what was expected. A side that has nothing there is left out. */
export type Difference =
  | { kind: "status" | "exitCode"; expected: number; actual?: number }
  /** The first line that differs, counted from 1. */
  | { kind: "equals"; line: number; expected?: string; actual?: string }
  /** `path` is like `orders[0].total`, or empty for the whole; both sides are JSON text. */
  | { kind: "json"; path: string; expected?: string; actual?: string }
  | { kind: "json-length"; path: string; expected: number; actual: number }
  | { kind: "not-json"; actual: string }
  /** `actual` is all there was, or the line where the text is only a part of a longer number. */
  | { kind: "contains" | "stderr"; expected: string; actual: string }
  /** `expected` is the text that must not be there, `actual` the line that has it. */
  | { kind: "excludes"; expected: string; actual: string };

// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal colours start with ESC.
const COLOURS = /\u001b\[[0-9;:?]*[A-Za-z]/g;
export const plain = (text: string): string => text.replace(COLOURS, "").replace(/\r\n/g, "\n");

/**
 * A number has to stand alone: `100` is not in `10000`, `4100` or `100.50`. A comma proves nothing,
 * because it also separates the fields of a list.
 */
function holds(text: string, wanted: string): boolean {
  const isDigit = (char: string | undefined) => char !== undefined && /\d/.test(char);
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    const end = at + wanted.length;
    const continues = (inside: number, next: number, afterNext: number) =>
      isDigit(text[inside]) &&
      (isDigit(text[next]) || (text[next] === "." && isDigit(text[afterNext])));
    if (!continues(at, at - 1, at - 2) && !continues(end - 1, end, end + 1)) return true;
  }
  return false;
}

const MAX_SHOWN = 200;
const SHOWN_BEFORE = 40;

/** Leaves out most of what both have in common at the start, or two long lines look the same. */
function bothSides(expected?: string, actual?: string): { expected?: string; actual?: string } {
  if (expected === undefined) return actual === undefined ? {} : { actual };
  if (actual === undefined) return { expected };
  let same = 0;
  while (same < expected.length && expected[same] === actual[same]) same += 1;
  const start = same - SHOWN_BEFORE;
  return start > 0 && Math.max(expected.length, actual.length) > MAX_SHOWN
    ? { expected: `…${expected.slice(start)}`, actual: `…${actual.slice(start)}` }
    : { expected, actual };
}

const compareNumber = (
  kind: "status" | "exitCode",
  expected: number,
  actual: number | undefined,
): Difference | null =>
  expected === actual ? null : { kind, expected, ...(actual === undefined ? {} : { actual }) };

function compareWhole(wanted: string, output: string): Difference | null {
  const linesOf = (text: string) => (text === "" ? [] : text.split("\n"));
  const expected = linesOf(plain(wanted).trimEnd());
  const actual = linesOf(output.trimEnd());
  for (let i = 0; i < Math.max(expected.length, actual.length); i += 1) {
    if (expected[i] === actual[i]) continue;
    return { kind: "equals", line: i + 1, ...bothSides(expected[i], actual[i]) };
  }
  return null;
}

function compareData(expected: unknown, actual: unknown, path: string): Difference | null {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) {
      return { kind: "json-length", path, expected: expected.length, actual: actual.length };
    }
    return firstOf(expected.keys(), (i) => compareData(expected[i], actual[i], `${path}[${i}]`));
  }
  if (isObject(expected) && isObject(actual)) {
    return firstOf(Object.keys(expected), (name) => {
      const value = Object.hasOwn(actual, name) ? actual[name] : undefined;
      return compareData(expected[name], value, path ? `${path}.${name}` : name);
    });
  }
  const isSame =
    isString(expected) && isString(actual)
      ? plain(expected) === plain(actual)
      : expected === actual;
  if (isSame) return null;
  return { kind: "json", path, ...bothSides(JSON.stringify(expected), JSON.stringify(actual)) };
}

function firstOf<T>(
  items: Iterable<T>,
  compareOne: (item: T) => Difference | null,
): Difference | null {
  for (const item of items) {
    const difference = compareOne(item);
    if (difference) return difference;
  }
  return null;
}

function compareJson(expected: unknown, output: string): Difference | null {
  let actual: unknown;
  try {
    actual = JSON.parse(output);
  } catch {
    return { kind: "not-json", actual: output };
  }
  return compareData(expected, actual, "");
}

const compareTexts = (
  kind: "contains" | "stderr",
  wanted: string[] | undefined,
  text: string,
): Difference | null =>
  firstOf(wanted ?? [], (expected) => {
    if (holds(text, plain(expected))) return null;
    const near = text.split("\n").find((line) => line.includes(plain(expected)));
    return { kind, expected, actual: near ?? text };
  });

const compareUnwanted = (unwanted: string[] | undefined, text: string): Difference | null =>
  firstOf(unwanted ?? [], (expected) => {
    if (!holds(text, plain(expected))) return null;
    const line = text.split("\n").find((item) => holds(item, plain(expected)));
    return { kind: "excludes", expected, actual: line ?? text };
  });

/** What a run left behind. `output` is the standard output, or the body of the answer. */
export interface Seen {
  exitCode?: number;
  status?: number;
  output: string;
  stderr?: string;
}

/** The first thing that differs; what came out says more than the exit code that came with it. */
export function compare(check: ExampleCheck, seen: Seen): Difference | null {
  const { expect } = check;
  const output = plain(seen.output);
  return (
    (isService(check) ? compareNumber("status", expect.status ?? 200, seen.status) : null) ??
    (expect.equals === undefined ? null : compareWhole(expect.equals, output)) ??
    (expect.json === undefined ? null : compareJson(expect.json, output)) ??
    compareTexts("contains", expect.contains, output) ??
    compareUnwanted(expect.excludes, output) ??
    compareTexts("stderr", expect.stderr, plain(seen.stderr ?? "")) ??
    (isService(check) ? null : compareNumber("exitCode", expect.exitCode ?? 0, seen.exitCode))
  );
}

/** The lines of a stack trace push the reason out of the end of an output. */
export const withoutStack = (text: string): string =>
  text.replace(/^[ \t]+at .*:\d+\)?(?: \{)?$/gm, "").trim();

/** `SyntaxError: …` at the start of a line, as most languages name what ended a program. */
const NAMED_ERROR =
  /^(?:Uncaught |Caused by: |Exception in thread \S+ )?(?:[\w$]+[.:])*[\w$]*(?:Error|Exception)\b/;
const ERROR_WORD =
  /\b(?:error|exception|panic(?:ked)?|fatal|failed|undefined|not found|no such|cannot|denied)\b/i;
/** What tools add after the reason. */
const NO_REASON = /^(?:npm (?:err!|error|warn|notice)\b|node\.js v\d|\^+$)/i;

/** The line that tells best why a program ended: in its error output, or else in the other one. */
export function findReason(errors: string, output: string): string | undefined {
  const linesOf = (text: string) =>
    plain(text)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !NO_REASON.test(line));
  const tellingOf = (lines: string[]) =>
    // Errors that caused others are printed first.
    lines.filter((line) => NAMED_ERROR.test(line)).at(-1) ??
    lines.find((line) => ERROR_WORD.test(line));
  const lines = linesOf(errors);
  return tellingOf(lines) ?? tellingOf(linesOf(output)) ?? lines.at(-1);
}

const shorten = (text: string): string =>
  text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text;

/** One sentence from what `findReason` found. */
export const describeCrash = (reason: string, locale: Locale): string =>
  quoteMemoryText(
    locale === "zh"
      ? `程序出错退出：${shorten(reason)}。`
      : `The program ended with an error: ${shorten(reason)}.`,
    Number.POSITIVE_INFINITY,
  );

/** White space that looks like a plain space is spelled out: two in a row, the one in "1 234". */
const spellOut = (text: string): string =>
  text.replace(/ {2,}|[^\S ]/g, (space) =>
    space.startsWith(" ")
      ? "␣".repeat(space.length)
      : `\\u${space.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
const quoted = (text: string): string => spellOut(JSON.stringify(shorten(text)));

function differenceText(difference: Difference, zh: boolean): string {
  switch (difference.kind) {
    case "status":
    case "exitCode": {
      const { kind, expected } = difference;
      const actual = difference.actual ?? (zh ? "没有" : "missing");
      if (zh) {
        return `${kind === "status" ? "状态码" : "退出码"}应该是 ${expected}，实际是 ${actual}。`;
      }
      return `The ${kind === "status" ? "status" : "exit code"} should be ${expected} but is ${actual}.`;
    }
    case "equals": {
      const { line, expected, actual } = difference;
      if (expected === undefined) {
        return zh
          ? `第 ${line} 行不该有，实际是 ${quoted(actual ?? "")}。`
          : `There should be no line ${line}, but there is: ${quoted(actual ?? "")}.`;
      }
      if (actual === undefined) {
        return zh
          ? `第 ${line} 行应该是 ${quoted(expected)}，实际没有这一行。`
          : `Line ${line} should be ${quoted(expected)} but is missing.`;
      }
      return zh
        ? `第 ${line} 行应该是 ${quoted(expected)}，实际是 ${quoted(actual)}。`
        : `Line ${line} should be ${quoted(expected)} but is ${quoted(actual)}.`;
    }
    case "json": {
      const { path, actual } = difference;
      const name = path ? `\`${path}\`` : zh ? "内容" : "The content";
      const expected = spellOut(shorten(difference.expected ?? ""));
      const is = actual === undefined ? undefined : spellOut(shorten(actual));
      return zh
        ? `${name} 应该是 ${expected}，实际${is === undefined ? "没有" : `是 ${is}`}。`
        : `${name} should be ${expected} but is ${is ?? "missing"}.`;
    }
    case "json-length": {
      const { path, expected, actual } = difference;
      const name = path ? `\`${path}\`` : zh ? "列表" : "The list";
      return zh
        ? `${name} 应该有 ${expected} 项，实际有 ${actual} 项。`
        : `${name} should have length ${expected} but has length ${actual}.`;
    }
    case "not-json":
      return zh
        ? `应该是 JSON，实际是 ${quoted(difference.actual)}。`
        : `It should be JSON but is ${quoted(difference.actual)}.`;
    case "contains":
    case "stderr": {
      const { kind, expected, actual } = difference;
      const where = kind === "contains" ? (zh ? "" : "It") : zh ? "错误输出里" : "The error output";
      const [wanted, is] = [quoted(expected), quoted(actual)];
      if (plain(actual).includes(plain(expected))) {
        return zh
          ? `${where}应该有 ${wanted}，数字要整个对上，实际只有 ${is}。`
          : `${where} should contain ${wanted} as a whole number, but there is only ${is}.`;
      }
      return zh
        ? `${where}应该有 ${wanted}，实际没有。实际内容是 ${is}。`
        : `${where} should contain ${wanted} but does not. It is ${is}.`;
    }
    case "excludes": {
      const { expected, actual } = difference;
      return zh
        ? `不该有 ${quoted(expected)}，实际有：${quoted(actual)}。`
        : `It should not contain ${quoted(expected)}, but does: ${quoted(actual)}.`;
    }
  }
}

/** One or two sentences on a single line, safe to replay to an agent like any recorded text. */
export const describeDifference = (difference: Difference, locale: Locale): string =>
  quoteMemoryText(differenceText(difference, locale === "zh"), Number.POSITIVE_INFINITY);

export function describeHint({ code, detail }: Hint, locale: Locale): string {
  const zh = locale === "zh";
  return {
    "no-prepare": zh
      ? `${detail}/ 是编译出来的，不进 git。没写 prepare，跑的可能是旧的那份。需要先编译就写上，并且先清掉旧的，比如 "prepare": "rm -rf ${detail} && npm run build"。`
      : `${detail}/ is generated and not in git. Without prepare, an old build may be what runs. If it has to be built first, say so, and remove the old one before: "prepare": "rm -rf ${detail} && npm run build".`,
    "crash-passes": zh
      ? `程序崩溃时退出码往往也是 ${detail}，那样也会算通过。在 stderr 里写上这时该有的一句话。`
      : `A crash often ends with ${detail} as well, and would pass. Add to stderr a text that has to be there.`,
    "unset-variable": zh
      ? `${detail} 现在没有值，环境变量和 .env 文件里都没有，命令里会变成空的。`
      : `${detail} has no value, neither in the environment nor in a .env file, and is empty in the command.`,
    indirect: zh
      ? "命令太长，或者直接调用了内部代码。换成负责人真正会用的命令，确认时才看得懂。"
      : "The command is very long or calls into the code directly. Use one the owner would really type, so that the owner can judge it.",
    "prints-command": zh
      ? "npm run、yarn 这类会先把命令本身打印出来，要找的字可能只是命令里的。加上 -s。"
      : "npm run, yarn and the like print the command line first, so a text may be found in there. Add -s.",
    "hides-exit-code": zh
      ? "管道或分号会盖住退出码，程序出错了也看不出来。"
      : "A pipe or a semicolon hides the exit code, so a failure may go unnoticed.",
    "runs-tests": zh
      ? "命令里跑的是测试或编译，只算自测，不算例子。编译写到 prepare 里，run 直接用做好的功能。"
      : "This runs tests or a build, which only counts as a self-test. Put a build into prepare and let run use the finished feature itself.",
    "shows-nothing": zh
      ? "没写应该看到什么，只算自测，不算例子。写上 equals（最好）、contains 或 json；接口也可以写 status。"
      : "It does not say what should come out, so it only counts as a self-test. Add equals (best), contains or json, or a status for a service.",
  }[code];
}

/** Why it was refused and what to write instead, without what only one caller can know. */
export function describeProblem({ code, detail }: ExampleProblem, locale: Locale): string {
  const zh = locale === "zh";
  return {
    "bad-value": zh ? `没写或者写法不对，应该是：${detail}` : `Missing or wrong, write: ${detail}`,
    "unknown-field": zh ? `没有这个字段：${detail}` : `No such field: ${detail}`,
    "run-or-serve": zh
      ? "run 和 serve 要写一个，也只能写一个：命令写 run，接口写 serve 和 request。"
      : "Write either run or serve, not both: run for a command, serve and request for a service.",
    "wrong-kind": zh
      ? `这里用不到 ${detail}。只给命令（run）用的：${ONLY_FOR_COMMANDS.join("、")}；只给接口（serve）用的：${ONLY_FOR_SERVICES.join("、")}。`
      : `${detail} has no meaning here. Only for commands (run): ${ONLY_FOR_COMMANDS.join(", ")}; only for services (serve): ${ONLY_FOR_SERVICES.join(", ")}.`,
    "bad-request-path": zh
      ? "request.path 只写服务自己的路径，以一个 / 开头，不带网址、空格和换行，比如 /api/orders?page=2。"
      : "request.path is a path on the service itself: it starts with a single / and has no address, space or line break, for example /api/orders?page=2.",
    "says-nothing": zh
      ? `${detail} 是空的，什么都能通过。写上应该看到的内容；应该什么都不打印就写 "equals": ""，应该是空列表就写 "equals": "[]"。`
      : `${detail} is empty, so anything would pass. Write what should come out; if nothing should be printed, write "equals": "", and for an empty list "equals": "[]".`,
    "too-long": zh
      ? `太长了，不会替你截断：${detail}`
      : `Too long, and it is never cut for you: ${detail}`,
    "bad-path": zh
      ? `路径用不了：${detail}。要写项目里的路径，可以用 *、**、?；不支持 {a,b}，要分开写；最多 30 个。`
      : `Cannot use this path: ${detail}. Use paths inside the project with *, ** or ?. Write {a,b} as separate paths. At most 30.`,
    secret: zh
      ? `${detail} 里有密码或密钥，不能存进例子。命令和请求里改成 $NAME 这样的变量名，运行时从环境变量里取；期望里就不要写它。`
      : `${detail} holds a password or key, which must not be stored. In a command or request write $NAME instead, which is read from the environment when it runs; leave it out of what is expected.`,
    unknown: zh ? `没有这个编号：${detail}` : `No such id: ${detail}`,
    "unknown-rule": zh ? `没有这条规矩：${detail}` : `No such rule: ${detail}`,
    "needs-base": zh
      ? "要先看过它现在的内容，再带上版本号 base，免得盖掉别人的修改。"
      : "Read what it says now first, then pass its version as base, so nobody's change gets lost.",
    "stale-base": zh
      ? `它在你看过之后又改过了（你带的版本是 ${detail}）。以现在的内容为准再来一次。`
      : `It was changed after you read it (you passed version ${detail}). Start again from what it says now.`,
    unchanged: zh ? `${detail} 已经是这样了。` : `${detail} already is that way.`,
    confirmed: zh
      ? `${detail} 是负责人确认过的，只有负责人能去掉。觉得它不对，就提一个新写法，等负责人确认。`
      : `The owner confirmed ${detail}, so only the owner can remove it. If it is wrong, propose a new wording and wait for the owner.`,
    hidden: zh
      ? `${detail} 里有个值现在是密钥了，原来写的什么已经看不到。把用到它的字段重新写全，密钥写成 $NAME。`
      : `A value in ${detail} is a secret by now, so nobody can read what it said. Write the fields that hold it again, with $NAME in place of the secret.`,
    unreadable: zh
      ? `记录读不出来，为了不丢内容，先修好再改：${detail}`
      : `The records cannot be read. Repair this first, so that nothing gets lost: ${detail}`,
    busy: zh
      ? "别的进程正在写，过几秒再试。"
      : "Someone else is writing. Try again in a few seconds.",
  }[code];
}
