import type { Messages } from "./i18n";
import type { AssumptionState, ReviewConflict, ReviewDecision, WorkbenchSnapshot } from "./types";
import type { Drafts, SetAside } from "./unsaved";

type Answers = Record<string, ReviewDecision>;

/** Something the owner wrote about a question or milestone that has left the plan since. */
export interface HomelessDraft {
  /**
   * As in the drafts of the page: `d:` and a question, or a milestone after `s:` for a verdict, `a:`
   * for what was written with the other one, and `x:` for what the AI is to be told in addition.
   */
  key: string;
  name: string;
  text: string;
}

const joinParts = (parts: Array<string | undefined>) => parts.filter(Boolean).join(" - ");

const findQuestion = (
  snapshot: WorkbenchSnapshot,
  id: string | undefined,
): AssumptionState | undefined =>
  snapshot.nodes.flatMap((node) => node.assumptionStates).find((asked) => asked.id === id);

/** What the owner has to know about one conflict before they save again. */
export function explainConflict(
  t: Messages,
  { kind, id, title }: ReviewConflict,
  {
    shown,
    latest,
    answer,
  }: {
    /** What the page showed while the owner was writing. */
    shown: WorkbenchSnapshot;
    latest: WorkbenchSnapshot;
    /** What the owner wrote, for a decision. */
    answer?: ReviewDecision | undefined;
  },
): string {
  if (kind === "notes") {
    return `${t.conflictNotes}${latest.review?.generalNotes || t.conflictEmpty}`;
  }
  const findMilestone = (snapshot: WorkbenchSnapshot) =>
    snapshot.nodes.find((node) => node.id === id);
  const lastKnown =
    kind === "signoff" ? findMilestone(shown)?.title : findQuestion(shown, id)?.statement;
  const name = [id, title ?? lastKnown].filter(Boolean).join(" ");
  if (kind === "signoff") {
    const milestone = findMilestone(latest);
    if (!milestone) return `${name}${t.conflictGone}`;
    const now = milestone.humanSignoff;
    const verdict = now?.action === "accepted" ? t.signoffAcceptedBtn : t.signoffReworkBtn;
    return `${name}${t.conflictNow}${joinParts([now ? verdict : t.conflictNoVerdict, now?.note])}`;
  }
  const asked = findQuestion(latest, id);
  if (!asked) return `${name}${t.conflictGone}`;
  if (answer && answer.statementHash !== asked.statementHash) return `${name}${t.conflictReworded}`;
  const now = asked.decision;
  const choice = now?.selectedOption ?? (now ? t.conflictKept : t.conflictNoVerdict);
  return `${name}${t.conflictNow}${joinParts([choice, now?.note])}`;
}

/** The unsaved answers, the one to `id` for the wording that is in the plan now. */
export function rebaseAnswer(answers: Answers, id: string, latest: WorkbenchSnapshot): Answers {
  const mine = answers[id];
  const asked = findQuestion(latest, id);
  return mine && asked
    ? { ...answers, [id]: { ...mine, statementHash: asked.statementHash } }
    : answers;
}

/** Saving cannot store these, so the page has to show them until the owner takes the text along. */
export function listHomeless(
  t: Messages,
  snapshot: WorkbenchSnapshot,
  drafts: {
    answers: Answers;
    signoffs: Drafts["verdicts"];
    aside?: Record<string, SetAside>;
    extras?: Record<string, string>;
  },
  /** What the question or milestone was called, by key. */
  names: ReadonlyMap<string, string>,
): HomelessDraft[] {
  const milestones = new Set(snapshot.nodes.map((node) => node.id));
  const answers = Object.values(drafts.answers)
    .filter(({ assumptionId }) => !findQuestion(snapshot, assumptionId))
    .map(({ assumptionId: id, selectedOption, note }) => ({
      key: `d:${id}`,
      id,
      text: joinParts([selectedOption, note]),
    }));
  const verdicts = Object.values(drafts.signoffs)
    .filter((verdict) => verdict !== null)
    .filter(({ nodeId }) => !milestones.has(nodeId))
    .map(({ nodeId: id, action, note }) => ({
      key: `s:${id}`,
      id,
      text: action === "rework" ? joinParts([t.signoffReworkBtn, note]) : (note ?? ""),
    }));
  const listOthers = <T>(kind: string, texts: Record<string, T> = {}, textOf: (it: T) => string) =>
    Object.entries(texts)
      .filter(([id]) => !milestones.has(id))
      .map(([id, it]) => ({ key: `${kind}:${id}`, id, text: textOf(it) }));
  const extras = listOthers("x", drafts.extras, (text) => text.trim());
  const aside = listOthers("a", drafts.aside, ({ accepted, rework }) =>
    [accepted?.note, rework?.note].filter(Boolean).join("\n"),
  );
  // An approval without a word loses nothing with its question.
  return [...answers, ...verdicts, ...extras, ...aside]
    .filter(({ text }) => text !== "")
    .map(({ key, id, text }) => ({
      key,
      name: names.get(key) ?? names.get(`s:${id}`) ?? id,
      text,
    }));
}
