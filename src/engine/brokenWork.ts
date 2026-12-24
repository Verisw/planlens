import { groupFailing } from "./attention.js";
import { pickResult } from "./attribution.js";
import { asStored } from "./evidenceStore.js";
import { describeLack, isStuck, loadResults, resultKey } from "./exampleResults.js";
import type { ExampleView } from "./exampleViews.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { failsOwnCheck, whyNotPassed } from "./milestoneChecks.js";
import { readMisses } from "./passNotes.js";
import type { WorkbenchSnapshot } from "./reconciler.js";
import { loadBlueprintFromDisk, loadEvidenceFromDisk, loadReviewFromDisk } from "./workspace.js";

/** Finished milestones whose own check fails now, or an example that needs somebody. */
export interface BrokenItem {
  /** What `planlens verify` takes: the id of a milestone or the label of an example. */
  id: string;
  title: string;
  /** More milestones that fail for the same command. */
  others?: Array<{ nodeId: string; title: string }>;
  /** The command that fails, or what differs from the example. */
  detail: string;
  /** Only for examples. */
  advice?: ExampleView["advice"];
  /** The version of the example, which a new wording has to name. */
  base?: string;
  /** What the owner said since they confirmed the example. */
  quote?: string;
  /** Labels of its rules that say something else by now. */
  changedRules?: string[];
  /** Where to find its result among those of `listFailures`. */
  ref: string;
  /** Stands for all checks that wait for something to be installed or copied here, and has no id. */
  setup?: Setup;
}

interface Setup {
  /** What is missing. */
  names: string[];
  /** Milestones and examples that cannot run without it. */
  checks: string[];
}

type Known = Pick<WorkbenchSnapshot, "nodes" | "examples">;

const SETUP_REF = "setup";

function findSetup({ nodes, examples = [] }: Known): Setup | undefined {
  const waiting = [
    ...nodes.map(({ id, lacks = [] }) => ({ check: id, lacks })),
    ...examples
      .filter(({ counts }) => counts)
      .map(({ label, lacks = [] }) => ({ check: label, lacks })),
  ].filter(({ lacks }) => lacks.length > 0);
  if (waiting.length === 0) return undefined;
  return {
    names: [...new Set(waiting.flatMap(({ lacks }) => lacks))],
    checks: waiting.map(({ check }) => check),
  };
}

const setupText = ({ names, checks }: Setup, zh: boolean): string =>
  describeLack(
    names.map((name) => quoteMemoryText(name, 80)),
    zh,
    checks.map(safeId),
  );

/** One sentence about what is not installed or copied here yet, however many checks wait for it. */
export function describeSetup(known: Known, locale: "zh" | "en"): string | undefined {
  const setup = findSetup(known);
  return setup && setupText(setup, locale === "zh");
}

function toItem(example: ExampleView): BrokenItem {
  const { label, title, base, advice, proposal, said, rules } = example;
  const quote = advice === "sent-back" ? said : proposal?.quote;
  const changedRules = rules.filter(({ hasChanged }) => hasChanged).map((rule) => rule.label);
  return {
    id: label,
    title,
    detail: whyNotPassed(example),
    advice,
    base,
    ...(quote ? { quote } : {}),
    ...(changedRules.length > 0 ? { changedRules } : {}),
    ref: resultKey(example),
  };
}

/** Milestones first, then examples, those the owner agreed to before the others. */
export function listBroken({ nodes, examples = [] }: Known): BrokenItem[] {
  const setup = findSetup({ nodes, examples });
  const broken = examples
    .filter(({ advice }) => advice && advice !== "wording-waits")
    .sort((a, b) => Number(b.isConfirmed) - Number(a.isConfirmed));
  return [
    ...groupFailing(nodes.filter(failsOwnCheck)).map(({ nodes: [first, ...others] }) => ({
      id: first!.id,
      title: first!.title,
      ...(others.length > 0
        ? { others: others.map(({ id, title }) => ({ nodeId: id, title })) }
        : {}),
      detail: first!.latestEvidence?.cmd ?? "",
      ref: first!.id,
    })),
    ...broken.map(toItem),
    ...(setup ? [{ id: "", title: "", detail: "", ref: SETUP_REF, setup }] : []),
  ];
}

/** A confirmed example that does not show whether anything is broken. */
export const isIdle = ({ advice }: Pick<BrokenItem, "advice">): boolean =>
  advice === "cannot-run" || advice === "unchecked";

/** Under a heading each: what fails now, and examples that do not show whether it does. */
export function groupBroken(
  items: BrokenItem[],
  locale: "zh" | "en",
): Array<{ title: string; items: BrokenItem[] }> {
  const zh = locale === "zh";
  return [
    {
      title: zh ? "做好的东西现在没过检查" : "Finished Work That Fails Now",
      items: items.filter((item) => !isIdle(item) && !item.setup),
    },
    {
      title: zh ? "确认过的例子现在看不出好坏" : "Confirmed Examples That Show Nothing Now",
      items: items.filter(isIdle),
    },
    {
      title: zh ? "这个工作区还没装好" : "This Worktree Is Not Set Up Yet",
      items: items.filter(({ setup }) => setup),
    },
  ].filter((group) => group.items.length > 0);
}

/** Examples where the owner has to choose a wording. Until then there is nothing to repair. */
export const listChoices = ({ examples = [] }: Pick<Known, "examples">): BrokenItem[] =>
  examples.filter(({ advice }) => advice === "wording-waits").map(toItem);

/** Without it an agent bends the example, or brings back what the owner no longer wants. */
function adviceText(item: BrokenItem, zh: boolean): string {
  const { id, advice, base = "", quote = "", changedRules = [] } = item;
  const words = quoteMemoryText(quote);
  const change = (said: string) => `\`example set ${safeId(id)} --base ${base} --quote "${said}"\``;
  switch (advice) {
    case "wording-waits":
      return zh
        ? `负责人说过“${words}”，新写法在等负责人确认，不要把代码改回去。`
        : `The owner said "${words}", and a new wording waits for the owner. Do not change the code back.`;
    case "sent-back": {
      const command = change(zh ? "<负责人原话>" : "<the owner's words>");
      const asked = zh
        ? `负责人确认它以后又${words ? `说过“${words}”` : "打回过这个里程碑"}，照新说的做。`
        : `After confirming it the owner ${words ? `asked for "${words}"` : "sent this milestone back"}. Do that.`;
      return zh
        ? `${asked}例子写的是旧要求，就用 ${command} 提新写法，不要把代码改回去；和这个要求无关，才是代码坏了，要修。`
        : `${asked} If the example shows the old requirement, propose a new wording with ${command}; do not change the code back. If it is about something else, the code is broken and needs fixing.`;
    }
    case "rule-changed": {
      const labels = changedRules.map(safeId).join(zh ? "、" : ", ");
      return zh
        ? `关联的规矩 ${labels} 改过，先看清是代码错了还是例子旧了。`
        : `Its rule ${labels} has changed, so first find out whether the code is wrong or the example is out of date.`;
    }
    case "unconfirmed":
      return zh
        ? "负责人还没确认过它，也可能是例子错了。"
        : "The owner has not confirmed it, so the example may be what is wrong.";
    case "cannot-run":
      return zh
        ? "负责人确认过它，但它在这里一次都没跑起来，等于没人看着。先让它能跑。"
        : "The owner confirmed it, but it never ran here, so it guards nothing. Make it run first.";
    case "unchecked":
      return zh
        ? "这是上次的结果。之后代码改过，它又不会自己再跑，运行一次才知道好了没有。"
        : "That was the last result. The code changed since and it does not run again by itself, so run it to find out.";
    default: {
      const command = change(zh ? "<原话>" : "<their words>");
      return zh
        ? `修代码，不要改例子来凑。负责人改了要求，才用 ${command} 提新写法。`
        : `Fix the code; do not change the example to make it pass. Only if the owner changed the requirement, propose a new wording with ${command}.`;
    }
  }
}

/** What to do about an example that fails. Empty while it does its job. */
export const describeAdvice = (view: ExampleView, locale: "zh" | "en"): string =>
  view.advice ? adviceText(toItem(view), locale === "zh") : "";

/** One line, the same wherever an agent reads it. */
export function describeBroken(item: BrokenItem, locale: "zh" | "en"): string {
  const zh = locale === "zh";
  const { id, title, others = [], detail, advice } = item;
  if (item.setup) return setupText(item.setup, zh);
  const colon = zh ? "：" : ": ";
  if (!advice) {
    const name = `${quoteMemoryText(title)} (${safeId(id)})`;
    const n = others.length;
    const more = n === 0 ? "" : zh ? ` 等 ${n + 1} 个` : ` and ${n} more`;
    return `${name}${more}${colon}${quoteMemoryText(detail, 300)}`;
  }
  // Nothing is wrong with the code there, so what differs would only mislead.
  const why = advice === "wording-waits" ? "" : quoteMemoryText(detail, 240);
  // What a command printed last ends without a full stop.
  const stop = why && !/[。.…]$/.test(why) ? (zh ? "。" : ".") : "";
  const text = [`${why}${stop}`, adviceText(item, zh)].filter(Boolean);
  return `${safeId(id)} ${quoteMemoryText(title)}${colon}${text.join(zh ? "" : " ")}`;
}

export interface Failure {
  at: string;
  /**
   * Stays the same as long as it is the same failure: until it breaks again after a pass, or still
   * fails after its own files changed.
   */
  key: string;
}

/**
 * What failed when it last ran, by `ref`. Read from the stored results alone, because asking git
 * whether that is still the code takes too long for every message.
 */
export function listFailures(root: string, planPath?: string): Map<string, Failure> {
  const failures = new Map<string, Failure>();
  const note = (ref: string, at: string, ...what: unknown[]) =>
    failures.set(ref, { at, key: JSON.stringify([ref, ...what]) });
  for (const [ref, record] of loadResults(root)) {
    const { last, lastPass, blocked } = record;
    if (last && last.outcome !== "passed") note(ref, last.at, lastPass?.at, last.ownId);
    if (blocked && isStuck(record)) note(ref, blocked.at, blocked.trouble);
    const { names } = blocked?.trouble ?? {};
    if (blocked && names) note(SETUP_REF, blocked.at, names);
  }
  for (const { at, names } of Object.values(readMisses(root))) {
    if (names) note(SETUP_REF, at, names);
  }
  try {
    const { runs } = loadEvidenceFromDisk(root);
    const signoffs = loadReviewFromDisk(root)?.nodeSignoffs ?? [];
    for (const node of loadBlueprintFromDisk(root, planPath).nodes) {
      const { id, iterationId, existing, verifyCmd } = node;
      const isAccepted = signoffs.some((item) => item.nodeId === id && item.action === "accepted");
      if (!iterationId && !existing && !isAccepted) continue;
      const check = asStored(root, verifyCmd ?? "");
      const own = runs.filter(({ nodeId }) => nodeId === id);
      const last = pickResult(own, check);
      if (!last || last.exitCode === 0) continue;
      const pass = pickResult(
        own.filter(({ exitCode }) => exitCode === 0),
        check,
      );
      note(id, last.finishedAt, pass?.finishedAt, last.files, last.ownId);
    }
  } catch {
    // The brief names files that cannot be read.
  }
  return failures;
}
