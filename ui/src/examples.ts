import { matcherOf } from "../../src/engine/glob.js";
import type { Messages } from "./i18n";
import type { StatusLine } from "./statusLines";
import type {
  ExampleCheck,
  ExampleVersionView,
  ExampleView,
  HttpCheck,
  ReconciledNode,
} from "./types";

/** What the page says about examples, and which ones it offers to confirm. Nothing here draws. */

export const isService = (check: ExampleCheck): check is HttpCheck => "serve" in check;

export function describeExample(
  t: Messages,
  example: ExampleVersionView & Partial<Pick<ExampleView, "counts" | "madeIn" | "advice">>,
): StatusLine {
  if (example.counts === false) {
    const text = t.exElsewhere.replace("{name}", example.madeIn ?? t.exOtherWorktree);
    return { text, tone: "neutral" };
  }
  switch (example.state) {
    case "passed":
      if (example.isUnstable) return { text: t.exUnstable, tone: "warn" };
      return {
        text: example.isEarlier ? `${t.exPassed}${t.checksEarlier}` : t.exPassed,
        tone: "success",
      };
    case "failed": {
      // Red is for what broke. Here the owner asked for something else since.
      const isAsked = example.advice === "sent-back" || example.advice === "wording-waits";
      return { text: t.checksFailed, tone: isAsked ? "warn" : "danger" };
    }
    case "cannot-run":
      return { text: t.checksCannotRun, tone: "warn" };
    case "changed":
      return {
        text: example.lastFailed ? t.checksChangedFailed : t.checksChanged,
        tone: "neutral",
      };
    case "not-run":
      return { text: t.exNotRun, tone: "neutral" };
  }
}

export interface CheckText {
  /** `$ npm run export`, or `GET /api/orders`. */
  run: string;
  /** The command that starts the service. */
  start?: string;
  /** What should come out, with its line breaks. */
  output?: string;
  /** In place of an output: that there is none, or that nobody looks at it. */
  remark?: string;
  has: string[];
  hasNot: string[];
  errorHas: string[];
  /** The code it should end or answer with, when that is not the usual one. */
  code?: string;
}

export function describeCheck(t: Messages, check: ExampleCheck): CheckText {
  const { equals, json, contains = [], excludes = [], stderr = [] } = check.expect;
  const { exitCode = 0, status = 200 } = check.expect;
  const code = isService(check)
    ? status !== 200 && t.exStatusCode.replace("{n}", String(status))
    : exitCode !== 0 && t.exExitCode.replace("{n}", String(exitCode));
  // White space at the end does not count, so text without anything else means: nothing.
  const text = equals?.trimEnd();
  const output = text || (json === undefined ? undefined : JSON.stringify(json, null, 2));
  const isBlank = !output && !code && [...contains, ...excludes, ...stderr].length === 0;
  const remark =
    text === "" ? t.exNothing : isBlank && (isService(check) ? t.exOnlyAnswers : t.exOnlyRuns);
  return {
    run: isService(check) ? `${check.request.method} ${check.request.path}` : `$ ${check.run}`,
    ...(isService(check) ? { start: check.serve } : {}),
    ...(output ? { output } : {}),
    ...(remark ? { remark } : {}),
    has: contains,
    hasNot: excludes,
    errorHas: stderr,
    ...(code ? { code } : {}),
  };
}

/** What to make of an example that broke. A waiting wording is shown next to the present one. */
export function describeAdvice(
  t: Messages,
  { advice, rules, said = "" }: ExampleView,
): string | undefined {
  switch (advice) {
    case "fix":
      return t.exAdviceFix;
    case "sent-back":
      return said ? t.exAdviceAsked.replace("{said}", said) : t.exAdviceSentBack;
    case "rule-changed": {
      const changed = rules.filter(({ hasChanged }) => hasChanged).map(({ label }) => label);
      return t.exAdviceRule.replace("{rules}", changed.join(", "));
    }
    case "unconfirmed":
      return t.exAdviceUnconfirmed;
    default:
      return undefined;
  }
}

/** Why it does not run by itself, unless all it takes is that the owner confirms it. */
export function describeWhyNot(t: Messages, example: ExampleView): string | undefined {
  const files = (example.files ?? []).join(", ");
  switch (example.whyNot) {
    case "unconfirmed":
      return example.kind === "http" ? t.exWhyService : undefined;
    case "manual":
      return t.exWhyManual;
    case "touches":
      return t.exWhyTouches.replace("{files}", files);
    case "writes":
      return t.exWhyWrites.replace("{files}", files);
    case "not-repeatable":
      return t.exWhyNotRepeatable;
    case "never-asked":
      return t.exWhyNeverAsked;
    case "no-git":
      return t.exWhyNoGit;
    default:
      return undefined;
  }
}

/** What the owner has to do something about comes first, what does not count here last. */
export function orderExamples(examples: ExampleView[]): ExampleView[] {
  const rank = ({ counts, state, isConfirmed, proposal }: ExampleView) => {
    if (!counts) return 3;
    if (state === "failed") return 0;
    return isConfirmed && !proposal ? 2 : 1;
  };
  return [...examples].sort((a, b) => rank(a) - rank(b));
}

/** New proposals that proved themselves: they failed before the fix and pass now. */
export const listFixed = (examples: ExampleView[]): ExampleView[] =>
  examples.filter(
    ({ isConfirmed, caught, state, isEarlier, isUnstable }) =>
      !isConfirmed && caught && state === "passed" && !isEarlier && !isUnstable,
  );

type Milestone = Pick<ReconciledNode, "id" | "title" | "expectedFiles" | "matchedFiles">;

/** An id can be given to another milestone later, so the title has to fit as well. */
const isMadeFor = ({ about }: ExampleView, { id, title }: Milestone): boolean =>
  about?.nodeId === id && about.title === title;

/** Both name files or patterns, so either one may cover the other. */
const touches = ({ paths }: ExampleView, { expectedFiles, matchedFiles }: Milestone): boolean =>
  [...expectedFiles, ...matchedFiles.map(({ path }) => path)].some(matcherOf(paths)) ||
  paths.some(matcherOf(expectedFiles));

/** Examples made for a milestone, and the others that also cover some of its files. */
export function splitExamples(
  examples: ExampleView[],
  milestone: Milestone,
): { own: ExampleView[]; touching: ExampleView[] } {
  const own = examples.filter((example) => isMadeFor(example, milestone));
  const touching = examples.filter(
    (example) => !own.includes(example) && touches(example, milestone),
  );
  return { own, touching };
}

/** Which examples accepting a milestone confirms. */
export interface ExampleChoice {
  /** What the owner ticked, or took the tick off, by example. */
  ticks: Record<string, boolean>;
  /** The version of each ticked one that was on the page when the owner accepted. */
  seen?: Record<string, string>;
}

/**
 * Examples of a milestone that accepting it confirms as well. Not a new wording of a confirmed one:
 * that would quietly take the place of what the owner agreed to.
 */
export const listWaiting = (examples: ExampleView[], milestone: Milestone): ExampleView[] =>
  examples.filter(
    (example) => isMadeFor(example, milestone) && example.counts && !example.isConfirmed,
  );

/** It did not pass the last time it ran. */
const isInTrouble = ({ state, lastFailed }: ExampleView): boolean =>
  state === "failed" || state === "cannot-run" || lastFailed === true;

/** What waits is ticked, except what is in trouble, and what came in after the owner accepted. */
export const isTicked = (example: ExampleView, choice: ExampleChoice | undefined): boolean =>
  choice?.ticks[example.exampleId] ??
  (choice?.seen ? Object.hasOwn(choice.seen, example.exampleId) : !isInTrouble(example));

export const setTick = (
  choice: ExampleChoice | undefined,
  { exampleId, base }: ExampleView,
  isOn: boolean,
): ExampleChoice => ({
  ticks: { ...choice?.ticks, [exampleId]: isOn },
  ...(choice?.seen ? { seen: isOn ? { ...choice.seen, [exampleId]: base } : choice.seen } : {}),
});

/** Remembers what was on the page when the owner accepted. Doing it again changes nothing. */
export const markSeen = (
  choice: ExampleChoice | undefined,
  waiting: ExampleView[],
): ExampleChoice => ({
  ticks: {},
  seen: Object.fromEntries(
    waiting
      .filter((example) => isTicked(example, choice))
      .map(({ exampleId, base }) => [exampleId, base]),
  ),
  ...choice,
});

/** A version that only differs by a setting of the owner: it says what they have seen. */
export interface OwnChange {
  id: string;
  from: string;
  to: string;
}

export const followOwnChange = (
  choice: ExampleChoice,
  { id, from, to }: OwnChange,
): ExampleChoice =>
  choice.seen?.[id] === from ? { ...choice, seen: { ...choice.seen, [id]: to } } : choice;

/** What to send. A version nobody looked at is refused by the server instead of confirmed. */
export const toConfirm = (
  waiting: ExampleView[],
  choice: ExampleChoice | undefined,
): Array<{ id: string; base: string }> =>
  waiting
    .filter((example) => isTicked(example, choice))
    .map(({ exampleId, base }) => ({ id: exampleId, base: choice?.seen?.[exampleId] ?? base }));

/** What the owner has not seen of the examples just sent: changed since, or taken back. */
export const listMoved = (
  t: Messages,
  sent: Array<{ id: string; base: string }>,
  { shown, latest }: { shown: ExampleView[]; latest: ExampleView[] },
): string[] =>
  sent.flatMap(({ id, base }) => {
    const now = latest.find(({ exampleId }) => exampleId === id);
    const known = now ?? shown.find(({ exampleId }) => exampleId === id);
    if (now?.base === base || !known) return [];
    return `${known.label} ${known.title}${now ? "" : t.exGone}`;
  });

/** Goes by the versions that are there now, for after the owner was told what changed. */
export const updateSeen = (choice: ExampleChoice, latest: ExampleView[]): ExampleChoice => ({
  ...choice,
  seen: Object.fromEntries(
    latest
      .filter(({ exampleId }) => Object.hasOwn(choice.seen ?? {}, exampleId))
      .map(({ exampleId, base }) => [exampleId, base]),
  ),
});
