import { hasFailed } from "./attribution.js";
import type { ExampleView } from "./exampleViews.js";
import type { ReconciledNode } from "./reconciler.js";

/**
 * What the checks of a milestone say: its own command, and the examples made for it. For another
 * part of the project, what the examples on its card say.
 */
export interface CheckLine {
  level:
    | "failed"
    | "cannot-run"
    | "changed"
    /** The owner agreed to an example that has never run in this worktree: nobody knows. */
    | "not-run"
    | "examples"
    | "self"
    /** Examples exist, nobody confirmed one, and there is nothing better to say. */
    | "unconfirmed"
    | "none"
    | "not-started"
    /** Made on another branch, `madeIn`: nothing here can keep to it or break it. */
    | "elsewhere";
  /** Confirmed examples made for it that show a result. */
  passed: number;
  total: number;
  madeIn?: string;
  /** changed: the result before the change was a failure. */
  lastFailed?: true;
  /** changed: it runs again by itself. */
  willRerun?: true;
  /** examples: other code changed since they ran. */
  isEarlier?: true;
  /** What failed or cannot run: labels of examples, or the milestone's own command. */
  culprits?: string[];
  /** cannot-run: what this worktree lacks, when nothing else is in the way. */
  lacks?: string[];
}

/** An id can be given to another milestone later, so the title has to fit as well. */
export const isMadeFor = (
  { about }: ExampleView,
  { id, title }: Pick<ReconciledNode, "id" | "title">,
): boolean => about?.nodeId === id && about.title === title;

/** It fails, but its new wording, with the owner's words, passes: theirs to choose, no failure. */
export const waitsForChoice = ({ isConfirmed, state, proposal }: ExampleView): boolean =>
  isConfirmed && state === "failed" && proposal?.state === "passed" && Boolean(proposal.quote);

/** Why it did not pass; without any result, what was in the way of one. */
export const whyNotPassed = ({ result, blocked }: ExampleView): string =>
  (result ?? blocked)?.explanation ?? "";

/** The same as part of a sentence, for an example that never had a result. */
export const whatIsInTheWay = (example: ExampleView): string =>
  example.result ? "" : whyNotPassed(example).replace(/[。.]$/, "");

/** The code already follows the wording that waits, which nobody confirmed yet. */
const asWanted = (example: ExampleView): ExampleView =>
  waitsForChoice(example)
    ? { ...example, ...example.proposal, isConfirmed: false, writtenAt: undefined }
    : example;

/** Those made for a milestone, as far as they guard this worktree, in the wording to go by. */
export const listMadeFor = (node: ReconciledNode, examples: ExampleView[]): ExampleView[] =>
  examples.filter((example) => example.counts && isMadeFor(example, node)).map(asWanted);

const labelsOf = (examples: ExampleView[]): string[] => examples.map(({ label }) => label);

/** Its own check failed for the code as it is now, whatever its examples say. */
export const failsOwnCheck = ({
  latestEvidence: run,
  evidenceStale,
}: Pick<ReconciledNode, "latestEvidence" | "evidenceStale">): boolean =>
  hasFailed(run) && !evidenceStale;

/** Also when the code changed since: until it passes, nobody knows that it was fixed. */
export const hasFailedLast = ({ level, lastFailed }: CheckLine): boolean =>
  level === "failed" || lastFailed === true;

/** Whether an example has ever shown that the work does something, on this code or before. */
export const hasShownResult = ({ level, passed }: CheckLine): boolean =>
  level === "examples" ||
  level === "self" ||
  level === "changed" ||
  (level === "not-run" && passed > 0);

type OwnCheck = Pick<
  ReconciledNode,
  "latestEvidence" | "evidenceStale" | "needsAutoReverify" | "status" | "lacks" | "verifyCmd"
>;

/** An area or the whole project has no check of its own, and never waits to be started. */
const NO_CHECK: OwnCheck = { latestEvidence: null, evidenceStale: false, status: "in_progress" };

export const checkLineOf = (node: ReconciledNode, examples: ExampleView[]): CheckLine =>
  lineOf(listMadeFor(node, examples), node);

/** For what is no milestone. */
export const checkLineOfExamples = (examples: ExampleView[]): CheckLine =>
  lineOf(examples.filter(({ counts }) => counts).map(asWanted), NO_CHECK);

/**
 * The first level that fits. What the owner agreed to decides, also while that has never run here;
 * the milestone's own check, tests that show no result and what nobody confirmed only count as long
 * as there is nothing better, except when one of those checks fails, or its own check did when it
 * last ran.
 */
function lineOf(made: ExampleView[], own: OwnCheck): CheckLine {
  const { latestEvidence: run, evidenceStale, needsAutoReverify } = own;
  const confirmed = made.filter(({ isConfirmed }) => isConfirmed);
  const agreed = confirmed.filter(({ showsResult }) => showsResult);
  const inState = (state: ExampleView["state"], among = confirmed) =>
    among.filter((example) => example.state === state);
  const passed = inState("passed", agreed);
  const line = (level: CheckLine["level"], facts: Partial<CheckLine> = {}): CheckLine => ({
    level,
    passed: passed.length,
    total: agreed.length,
    ...facts,
  });
  const changed = (lastFailed: boolean, willRerun: boolean) =>
    line("changed", {
      ...(lastFailed ? { lastFailed } : {}),
      ...(willRerun ? { willRerun } : {}),
    });
  /** `lacking` holds what each of them lacks. It only helps where nothing else is in the way. */
  const cannotRun = (culprits: string[], lacking: Array<string[] | undefined>) => {
    const lacks = lacking.every(Boolean)
      ? [...new Set(lacking.flatMap((names = []) => names))]
      : [];
    return line("cannot-run", { culprits, ...(lacks.length > 0 ? { lacks } : {}) });
  };
  const changedSince = (outdated: ExampleView[]) =>
    changed(
      outdated.some(({ lastFailed }) => lastFailed),
      // Where something was in the way of the new run, nobody knows whether another one comes.
      outdated.every(({ runsByItself, blocked }) => runsByItself && !blocked),
    );

  const culprits = labelsOf(inState("failed"));
  if (run && failsOwnCheck(own)) culprits.push(run.cmd);
  if (culprits.length > 0) return line("failed", { culprits });
  // Until its own check has passed again nobody knows that it was mended, whatever an example says.
  if (hasFailed(run)) return changed(true, needsAutoReverify === true);

  const stuck = inState("cannot-run");
  if (stuck.length > 0) {
    return cannotRun(
      labelsOf(stuck),
      stuck.map(({ lacks }) => lacks),
    );
  }

  const outdated = inState("changed", agreed);
  if (outdated.length > 0) return changedSince(outdated);
  if (agreed.length > 0 && passed.length === agreed.length) {
    return line("examples", passed.some(({ isEarlier }) => isEarlier) ? { isEarlier: true } : {});
  }

  if (own.lacks) return cannotRun([own.verifyCmd ?? ""], [own.lacks]);
  if (run && evidenceStale) return changed(false, needsAutoReverify === true);
  const outdatedTests = inState("changed");
  if (outdatedTests.length > 0) return changedSince(outdatedTests);
  if (inState("not-run").some(({ startsNow }) => !startsNow)) return line("not-run");
  if (run || made.some(({ state }) => state === "passed")) return line("self");
  if (own.status === "not_started") return line("not-started");
  // It has a check, which only never ran here.
  if (own.verifyCmd?.trim()) return line("not-run");
  return line(made.length > 0 && confirmed.length === 0 ? "unconfirmed" : "none");
}
