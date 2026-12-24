import { listFiles } from "./baseline.js";
import { matcherOf } from "./glob.js";
import type { JournalEntry } from "./journal.js";
import { listSinceMap } from "./mapGap.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { isFinished, type WorkbenchSnapshot } from "./reconciler.js";
import type { Blueprint, BlueprintEdge, BlueprintIteration } from "./schema.js";
import { projectCommand } from "./selfCommand.js";

export interface Milestone {
  id: string;
  title: string;
  /** Handed over as part of an iteration, in this plan or on another branch, or there before it. */
  delivered: boolean;
  deliveredAt?: string;
  /** False when only the journal knows it: built on another branch, or since removed from the plan. */
  inPlan: boolean;
  /** The journal record it was read from, when it is not in the plan. */
  recordId?: string;
  /** Where the plan says that it is. */
  files?: string[];
  /** For a part of the map: what it does in one sentence, and the parts it builds on, by id. */
  part?: { summary: string; needs: string[] };
  /** Compared with the code just now. Without that, an agent is told no more than the name. */
  isChecked?: true;
  /** None of its files is here. */
  isMissing?: true;
  /** The code of a part is not what the map was drawn from. */
  isChanged?: true;
}

/** Every milestone this repository knows about, newest first, whichever branch it was built on. */
export function listMilestones(
  plan: {
    nodes: Array<{
      id: string;
      title: string;
      summary?: string;
      iterationId?: string;
      existing?: boolean;
      expectedFiles?: string[];
    }>;
    edges?: BlueprintEdge[];
    iterations?: BlueprintIteration[];
  },
  entries: JournalEntry[],
): Milestone[] {
  const deliveredAt = new Map((plan.iterations ?? []).map((it) => [it.id, it.deliveredAt]));
  const byId = new Map<string, Milestone>();
  for (const node of [...plan.nodes].reverse()) {
    const at = node.iterationId ? deliveredAt.get(node.iterationId) : undefined;
    const needs = (plan.edges ?? []).filter(({ to }) => to === node.id).map(({ from }) => from);
    // What a milestone was once meant to do is history, and nobody brings that up to date.
    const part = node.existing && { summary: node.summary ?? "", needs };
    byId.set(node.id, {
      id: node.id,
      title: node.title,
      delivered: node.iterationId !== undefined || node.existing === true,
      ...(at ? { deliveredAt: at } : {}),
      inPlan: true,
      ...(node.expectedFiles?.length ? { files: node.expectedFiles } : {}),
      ...(part ? { part } : {}),
    });
  }
  for (const { event, retracted } of [...entries].reverse()) {
    if (event.kind !== "milestone" || retracted) continue;
    for (const id of [...event.nodeIds].reverse()) {
      if (byId.has(id)) continue;
      byId.set(id, {
        id,
        title: event.titles?.[id] ?? id,
        delivered: true,
        deliveredAt: event.at,
        inPlan: false,
        recordId: event.id,
      });
    }
  }
  const age = (item: Milestone) => (item.delivered ? (item.deliveredAt ?? "") : "9999");
  return [...byId.values()].sort((a, b) => age(b).localeCompare(age(a)));
}

/**
 * What new work can repeat: everything handed over or there before, plus milestones of the current
 * plan that are done but were not archived with an iteration yet.
 */
export function listBuiltMilestones(
  snapshot: Pick<WorkbenchSnapshot, "nodes" | "blueprint">,
  entries: JournalEntry[],
  exceptId?: string,
): Milestone[] {
  const built = new Set(
    snapshot.nodes
      .filter((node) => isFinished(node) || node.status === "verified")
      .map((node) => node.id),
  );
  return listMilestones(snapshot.blueprint, entries).filter(
    (item) => item.id !== exceptId && (item.delivered || built.has(item.id)),
  );
}

/**
 * Compares what the plan says with the project as it is right now: a wrong hint is worse than none.
 * Without git there is nothing to compare with.
 */
export async function checkMilestones(
  root: string,
  items: Milestone[],
  { blueprint, git }: Pick<WorkbenchSnapshot, "blueprint" | "git">,
): Promise<Milestone[]> {
  const since = await listSinceMap(root, blueprint);
  const all = [...(await listFiles(root))];
  if (!git.isGitRepo || !since || all.length === 0) return items;
  const here = new Set(all);
  const folders = new Set<string>();
  for (const file of all) {
    for (let end = file.lastIndexOf("/"); end > 0; end = file.lastIndexOf("/", end - 1)) {
      const folder = file.slice(0, end);
      if (folders.has(folder)) break;
      folders.add(folder);
    }
  }
  const isThere = (pattern: string): boolean => {
    const path = pattern.replace(/^\.\/|\/+$/g, "");
    if (here.has(path) || folders.has(path)) return true;
    const fixed = /^[^*?]*/.exec(path)![0];
    const inside = fixed.slice(0, fixed.lastIndexOf("/") + 1);
    if (fixed === path || (inside && !folders.has(inside.slice(0, -1)))) return false;
    const covers = matcherOf([path]);
    return all.some((file) => file.startsWith(inside) && covers(file));
  };

  return items.map((item) => {
    const files = item.files?.filter(isThere);
    const isMissing = files?.length === 0;
    const isChanged = item.part && !isMissing && since.some(matcherOf(item.files ?? []));
    return {
      ...item,
      isChecked: true,
      ...(files ? { files } : {}),
      ...(isMissing ? { isMissing } : {}),
      ...(isChanged ? { isChanged } : {}),
    };
  });
}

const MAX_LISTED = 150;
const MAX_FILES = 3;
/** With what each part does, where it is and what it builds on, the list shows the architecture. */
const MAX_DETAILED_CHARS = 5_000;

function describePlace({ files = [], part, isMissing, isChanged }: Milestone, zh: boolean): string {
  const list = (items: string[]) => items.join(zh ? "、" : ", ");
  const needs = list((part?.needs ?? []).map(safeId));
  const paths = list(files.slice(0, MAX_FILES).map((file) => quoteMemoryText(file, 80)));
  const isCut = files.length > MAX_FILES;
  const facts = zh
    ? [
        needs && `建在 ${needs} 上`,
        paths && `代码：${paths}${isCut ? ` 等 ${files.length} 处` : ""}`,
        isMissing && "这里没有它的代码",
        isChanged && "之后改过",
      ]
    : [
        needs && `builds on ${needs}`,
        paths && `code: ${paths}${isCut ? ` and ${files.length - MAX_FILES} more` : ""}`,
        isMissing && "its code is not here",
        isChanged && "changed since",
      ];
  const text = facts.filter(Boolean).join(zh ? "；" : "; ");
  return text && (zh ? `（${text}）` : ` (${text})`);
}

/**
 * The list an agent checks a new task against, judging by meaning what word matching misses: what
 * the project consists of, as far as somebody has mapped it, and what was delivered over time.
 * Worded as facts: tools treat orders inside injected context as a possible attack.
 */
export function renderMilestoneIndex(
  items: Milestone[],
  opts: {
    projectRoot: string;
    locale: "zh" | "en";
    maxChars?: number;
    /** When the map was last compared with all of the code. */
    mappedAt?: Blueprint["mappedAt"];
  },
): string {
  if (items.length === 0) return "";
  const { projectRoot, locale, maxChars = Number.POSITIVE_INFINITY, mappedAt = "" } = opts;
  const zh = locale === "zh";
  const day = mappedAt.slice(0, 10);
  // In the order in which they were drawn: what others build on comes first.
  const parts = items.filter(({ part }) => part).reverse();
  const built = items.filter(({ part }) => !part);

  const nameOf = (item: Milestone) => {
    const title =
      item.title === item.id ? "" : `${zh ? "：" : ": "}${quoteMemoryText(item.title, 60)}`;
    const elsewhere = item.inPlan ? "" : zh ? "（不在当前蓝图里）" : " (not in the current plan)";
    return `> - ${safeId(item.id)}${title}${elsewhere}`;
  };
  const withPlace = (item: Milestone) => nameOf(item) + describePlace(item, zh);
  const withAll = (item: Milestone) => {
    const summary = quoteMemoryText(item.part?.summary ?? "", 100);
    return `${nameOf(item)}${summary && `${zh ? "。" : ". "}${summary}`}${describePlace(item, zh)}`;
  };

  const command = projectCommand("memory milestones", projectRoot);
  const more = (count: number) =>
    zh
      ? `> - 另有 ${count} 项更早的，运行 \`${command}\` 可看全部`
      : `> - ${count} older one(s); \`${command}\` lists them all`;
  const lines = [
    zh ? "## 已经做好的" : "## What Is Already Built",
    zh
      ? "开工前要先和这份清单核对。和其中某项重复的需求，做法是在它的基础上扩展，不另做一套，并在收尾说明里写明是哪一项。"
      : "New work is checked against this list first. A task that repeats one of these extends it instead of building a second version, and the closing summary names it.",
  ];
  const roomLeft = () => maxChars - lines.join("\n").length - more(items.length).length - 2;
  /** As much about each one as there is room for, and no more than was compared with the code. */
  const describeAll = (
    list: Milestone[],
    forms: Array<{ note: string; form: (item: Milestone) => string }>,
  ): string[] | undefined => {
    if (!list.every(({ isChecked }) => isChecked)) return undefined;
    const texts = forms.map(({ note, form }) => [note, ...list.map(form)]);
    const limit = Math.min(roomLeft(), MAX_DETAILED_CHARS);
    return texts.find((text) => text.join("\n").length < limit);
  };
  const add = (list: Milestone[]) => {
    for (const [i, item] of list.entries()) {
      const line = nameOf(item);
      if (i === MAX_LISTED || line.length + 1 > roomLeft()) {
        lines.push(more(list.length - i));
        return;
      }
      lines.push(line);
    }
  };
  if (roomLeft() < 0) return "";

  if (parts.length > 0) {
    const note = zh
      ? `项目由这几块组成。代码位置刚核对过；说明和依赖写于 ${day}，标着“之后改过”的，以代码为准。`
      : `The parts of the project. Where their code is was checked just now. What they do and what they build on was written on ${day}: where it says “changed since”, go by the code.`;
    const forms = [withAll, withPlace].map((form) => ({ note, form }));
    const detailed = day && describeAll(parts, forms);
    if (detailed) lines.push(...detailed);
    else add(parts);
  }
  if (built.length > 0) {
    const old = zh
      ? "以前做完的里程碑，新的在前。名字是当时起的，现在什么样看上面这几块和代码。"
      : "Milestones finished over time, newest first. The names are from then; the parts above and the code say what it is now.";
    const note = zh
      ? "新的在前。名字是当时起的，代码位置刚核对过。"
      : "Newest first. The names are from then; where the code is was checked just now.";
    const listed = built.slice(0, MAX_LISTED);
    const detailed = parts.length === 0 && describeAll(listed, [{ note, form: withPlace }]);
    if (detailed) {
      lines.push(...detailed);
      if (built.length > listed.length) lines.push(more(built.length - listed.length));
    } else {
      if (parts.length > 0 && old.length < roomLeft()) lines.push(old);
      add(built);
    }
  }
  return lines.join("\n");
}
