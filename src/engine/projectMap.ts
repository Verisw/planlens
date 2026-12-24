import path from "node:path";
import { listFiles, listFilesAt } from "./baseline.js";
import { asStored } from "./evidenceStore.js";
import { readPipedJson } from "./exampleCommands.js";
import { getHeadSha } from "./gitInspector.js";
import { matcherOf } from "./glob.js";
import { hasRunHere } from "./knownCommands.js";
import { findMapGap, isFeatureCode } from "./mapGap.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import type { CommandResult } from "./ruleCommands.js";
import {
  type Blueprint,
  type BlueprintEdge,
  type BlueprintNode,
  validateBlueprint,
} from "./schema.js";
import { projectCommand } from "./selfCommand.js";
import {
  loadBlueprintFromDisk,
  loadReviewFromDisk,
  loadWorkspaceSnapshot,
  updateBlueprintFile,
} from "./workspace.js";

/**
 * `planlens map`: what a project already consists of and what builds on what. An agent reads the
 * code and pipes it in, and what it says is only stored as far as the repository bears it out.
 */

type Locale = "zh" | "en";

export interface MapCall {
  root: string;
  locale: Locale;
  planPath?: string;
  subcommand?: string;
  /** What was piped in. */
  readInput: () => Promise<string>;
}

/** Stands for a title nobody gave. */
const UNNAMED = "-";
/** More than anybody takes in at a glance. */
const MAX_PARTS = 20;
const MAX_FOLDERS_NAMED = 5;
const MAX_FILES_NAMED = 12;

const HOW_TO: Record<Locale, string> = {
  zh: `把项目已经有的功能画成一张图：有哪几块，谁建在谁上面。之后改到哪块、哪块坏了，负责人在网页上一眼就能看到。

planlens map set <<'JSON'
{ "title": "订单后台",
  "goal": "让店长自己查单、退款",
  "nodes": [
    { "id": "orders", "title": "订单查询", "summary": "按日期和门店查订单，能导出表格。", "existing": true,
      "expectedFiles": ["src/orders/**"], "verifyCmd": "npm test -- orders",
      "origin": { "kind": "goal", "reason": "店长每天要对账", "sourceRef": "docs/orders-design.md" } },
    { "id": "refund", "title": "退款", "summary": "选中订单就能退，还没做。", "existing": false,
      "expectedFiles": ["src/refund/**"] } ],
  "edges": [{ "from": "orders", "to": "refund", "label": "退款要先找到订单" }] }
JSON

- 先看代码和提交记录，再看文档。计划文档里的勾不算数：代码已经在了，没打勾也是做好了。
- existing：代码已经在当前提交里就写 true；文档里写了、代码里没有的写 false。做了一半的，拆成做好的和没做的两块。
- 一块是负责人叫得出名字的一项能力，不是一个文件夹。按项目大小分成 5 到 15 块，标题十个字以内，摘要一句大白话。
- expectedFiles：真实路径，可以用通配符。合起来要盖住主要的代码，同一个文件尽量只归一块。还没做的可以不写。
- edges：从被依赖的指向依赖它的，照代码里真正的调用写，不要连成一条线。
- verifyCmd：只写现成的测试命令，两分钟内能跑完，不联网，不改文件，写之前自己先跑通。没有就不写。
- 要改就整张再存一次，新的换掉旧的：先 planlens map show > .planlens/map.json 取出现在的图，改好再 planlens map set < .planlens/map.json。
  编号不要换，检查结果和规矩都挂在编号上。已经开工的里程碑，还有负责人看过的，不会动。`,
  en: `Draws what the project already does as a map: which parts there are, and what builds on what. From then on
the owner sees on the page which part was changed and which one broke.

planlens map set <<'JSON'
{ "title": "Order desk",
  "goal": "Shop managers look up orders and refund them on their own",
  "nodes": [
    { "id": "orders", "title": "Find orders", "summary": "Finds orders by date and shop, and exports them.", "existing": true,
      "expectedFiles": ["src/orders/**"], "verifyCmd": "npm test -- orders",
      "origin": { "kind": "goal", "reason": "Managers balance the till every day", "sourceRef": "docs/orders-design.md" } },
    { "id": "refund", "title": "Refunds", "summary": "Refunds an order you picked. Not built yet.", "existing": false,
      "expectedFiles": ["src/refund/**"] } ],
  "edges": [{ "from": "orders", "to": "refund", "label": "a refund needs the order" }] }
JSON

- Look at the code and the commits first, then at the documents. Ticks in a plan prove nothing: what is in the code is built, ticked or not.
- existing: true when the code is in the current commit; false for what only the documents speak of. Split what is half done into a built part and an open one.
- A part is something the owner has a name for, not a folder. 5 to 15 of them, depending on the project, with a short title and one plain sentence each.
- expectedFiles: real paths, globs allowed. Together they should cover the main code, each file in one part if possible. What is still to be built may leave them out.
- edges: from what is needed to what needs it, as the code really calls it, not one long line.
- verifyCmd: only a test command that exists, takes less than two minutes, needs no network and changes no files. Run it yourself first. Leave it out when there is none.
- To correct it, store the whole map again: planlens map show > .planlens/map.json, change that, then planlens map set < .planlens/map.json. The new one replaces the old one.
  Keep the ids: results and rules hang on them. Milestones that somebody has begun, and what the owner looked at, stay as they are.`,
};

/** What was piped in cannot be stored, in words that say what to change. */
class MapProblem extends Error {}

const quote = (text: string): string => `“${quoteMemoryText(text, 60)}”`;

/** What is still to be built has no files yet. */
const withFiles = (node: unknown): unknown =>
  typeof node === "object" && node !== null && !("expectedFiles" in node)
    ? { ...node, expectedFiles: [] }
    : node;

/** `planned`: edges may point to these as well. */
function readMap(raw: unknown, planned: BlueprintNode[], locale: Locale): Blueprint {
  const zh = locale === "zh";
  const say = (inChinese: string, inEnglish: string) => new MapProblem(zh ? inChinese : inEnglish);
  const input = typeof raw === "object" && raw !== null ? raw : {};
  const written: unknown[] = "nodes" in input && Array.isArray(input.nodes) ? input.nodes : [];
  const drawn = new Set(written.map((node) => (node as { id?: unknown } | null)?.id));
  const others = planned.filter(({ id }) => !drawn.has(id));
  let map: Blueprint;
  try {
    // Whoever writes a map has no use for the version of the file format.
    map = validateBlueprint({
      version: "1",
      title: UNNAMED,
      ...input,
      nodes: [...written.map(withFiles), ...others],
    });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw say(`写法不对：${why}。`, `It is not written the right way: ${why}.`);
  }
  map.nodes = map.nodes.slice(0, written.length);
  if (map.nodes.length === 0) throw say("nodes 里一块都没有。", "There is nothing in nodes.");
  if (map.nodes.length > MAX_PARTS) {
    throw say(
      `有 ${map.nodes.length} 块，太多了，一眼看不过来。合并到 15 块以内。`,
      `${map.nodes.length} parts are more than anybody takes in at a glance. Put them together into 15 at most.`,
    );
  }
  for (const [i, node] of map.nodes.entries()) {
    const name = quote(node.title);
    if (typeof (written[i] as { existing?: unknown }).existing !== "boolean") {
      throw say(
        `${name}没有写 existing：代码已经有了写 true，还没做写 false。`,
        `${name} does not say existing: true when the code is there, false when it is still to be built.`,
      );
    }
    if (node.existing && node.expectedFiles.every((pattern) => pattern.trim() === "")) {
      throw say(
        `${name}已经做好了，要在 expectedFiles 里写它的代码在哪。`,
        `${name} is built, so expectedFiles has to say where its code is.`,
      );
    }
    if (node.existing && node.assumptions?.length) {
      throw say(
        `${name}已经做好了，不要再写 assumptions 让负责人拍板。`,
        `${name} is built, so leave out assumptions: there is nothing left for the owner to decide.`,
      );
    }
  }
  return map;
}

function checkEdges(edges: BlueprintEdge[], ids: Set<string>, locale: Locale): void {
  const zh = locale === "zh";
  for (const { from, to } of edges) {
    const unknown = [from, to].find((id) => !ids.has(id));
    if (unknown === undefined) continue;
    throw new MapProblem(
      zh
        ? `连线 ${from} → ${to} 里的 ${unknown} 不在图上。`
        : `The edge ${from} → ${to} names ${unknown}, which is not on the map.`,
    );
  }
  const next = new Map([...ids].map((id) => [id, [] as string[]]));
  for (const { from, to } of edges) next.get(from)!.push(to);
  const done = new Set<string>();
  const follow = (id: string, way: string[]): void => {
    if (way.includes(id)) {
      const circle = [...way.slice(way.indexOf(id)), id].join(" → ");
      throw new MapProblem(
        zh
          ? `连线绕成了圈：${circle}。去掉不是真依赖的那一条，或者把它们并成一块。`
          : `The edges run in a circle: ${circle}. Leave out the one that is no real dependency, or put these parts together.`,
      );
    }
    if (done.has(id)) return;
    for (const after of next.get(id)!) follow(after, [...way, id]);
    done.add(id);
  };
  for (const id of ids) follow(id, []);
}

/** Parts whose code is not in the commit the map is drawn from. */
function checkFiles(
  nodes: BlueprintNode[],
  files: ReadonlySet<string>,
  head: string,
  locale: Locale,
): void {
  const zh = locale === "zh";
  const all = [...files];
  const isThere = ({ expectedFiles }: BlueprintNode) => all.some(matcherOf(expectedFiles));
  const missing = nodes.filter((node) => node.existing && !isThere(node));
  if (missing.length === 0) return;
  const names = missing.map(({ title, expectedFiles }) => {
    const paths = expectedFiles.map((file) => quoteMemoryText(file, 80)).join(", ");
    return zh ? `${quote(title)}（${paths}）` : `${quote(title)} (${paths})`;
  });
  throw new MapProblem(
    zh
      ? `在提交 ${head.slice(0, 7)} 里找不到这些块的代码：${names.join("、")}。路径写错了就改对；代码还没提交，或者还没写，就把 existing 写成 false。`
      : `Commit ${head.slice(0, 7)} holds no code of ${names.join(", ")}. Correct the paths, or write existing: false when the code is not committed or not written yet.`,
  );
}

function nameFiles(files: string[], locale: Locale): string {
  const zh = locale === "zh";
  const names = files.slice(0, MAX_FILES_NAMED).map((file) => quoteMemoryText(file, 120));
  const more = files.length - names.length;
  const list = names.join(zh ? "、" : ", ");
  if (more <= 0) return list;
  return zh ? `${list}，还有 ${more} 个` : `${list} and ${more} more`;
}

/** Folders with source files that belong to no part, those with the most of them first. */
function listGaps(files: Iterable<string>, nodes: BlueprintNode[]) {
  const isCovered = matcherOf(nodes.flatMap(({ expectedFiles }) => expectedFiles));
  const source = [...files].filter(isFeatureCode);
  const loose = source.filter((file) => !isCovered(file));
  const byFolder = new Map<string, number>();
  for (const file of loose) {
    const folder = file.split("/").slice(0, -1).slice(0, 2).join("/");
    byFolder.set(folder, (byFolder.get(folder) ?? 0) + 1);
  }
  const folders = [...byFolder].sort(([, a], [, b]) => b - a).slice(0, MAX_FOLDERS_NAMED);
  return { total: source.length, loose: loose.length, folders };
}

const edgeKey = ({ from, to }: BlueprintEdge): string => `${from}\n${to}`;

/**
 * The plan with this map in it. `taken`: parts of an earlier map that somebody has begun, or that
 * the owner said something about. `kept`: what stays although it has the same id as a new part.
 */
function merge(
  current: Blueprint,
  map: Blueprint,
  taken: Set<string>,
  { base, head }: { base?: string; head?: string },
) {
  const kept = current.nodes.filter(({ id, existing }) => existing === undefined || taken.has(id));
  const keptIds = new Set(kept.map(({ id }) => id));
  const added = map.nodes.filter(({ id }) => !keptIds.has(id));
  const nodes = [...added, ...kept];
  const ids = new Set(nodes.map(({ id }) => id));
  const drawn = new Set(map.edges.map(edgeKey));
  const older = current.edges.filter(
    (edge) =>
      ids.has(edge.from) &&
      ids.has(edge.to) &&
      !drawn.has(edgeKey(edge)) &&
      // Between two parts that were there, only the new map counts.
      (keptIds.has(edge.from) || keptIds.has(edge.to)),
  );
  return {
    kept: map.nodes.filter(({ id }) => keptIds.has(id)),
    ids,
    plan: {
      ...current,
      nodes,
      edges: [...map.edges, ...older],
      ...(base ? { baseRef: base } : {}),
      mappedAt: new Date().toISOString(),
      ...(head ? { mappedRef: head } : {}),
    },
  };
}

async function setMap(call: MapCall): Promise<CommandResult> {
  const { root, locale, planPath } = call;
  const zh = locale === "zh";
  const raw = await readPipedJson(call);
  if (raw === undefined) return { output: HOW_TO[locale], exitCode: 0 };
  const { blueprint: before, nodes: known } = await loadWorkspaceSnapshot(root, {
    planPath,
    readonly: true,
  });
  const map = readMap(raw, before.nodes, locale);
  const begun = known.filter(
    ({ humanState, status, workState }) =>
      humanState !== "existing" && (status !== "not_started" || workState !== "waiting"),
  );
  const judged = loadReviewFromDisk(root)?.nodeSignoffs ?? [];
  const taken = new Set([...begun.map(({ id }) => id), ...judged.map(({ nodeId }) => nodeId)]);

  const head = (await getHeadSha(root).catch(() => "")) || undefined;
  // Without anything in work nothing gets lost when the changes are counted from now.
  const isFree = before.nodes.every(({ id, existing }) => existing !== undefined && !taken.has(id));
  const pinned = before.baseRef && before.baseRef !== "HEAD" ? before.baseRef : undefined;
  const base = isFree || !pinned ? head : pinned;
  if (head) checkFiles(map.nodes, await listFilesAt(root, head), head, locale);

  const commits = { base, head };
  const draft = merge(before, map, taken, commits);
  checkEdges(draft.plan.edges, draft.ids, locale);
  const isUnnamed = before.title === path.basename(root) || before.nodes.length === 0;
  const names = {
    ...(isUnnamed && map.title !== UNNAMED ? { title: map.title } : {}),
    ...(before.goal ? {} : { goal: map.goal }),
  };
  const plan = updateBlueprintFile(
    root,
    (current) => ({ ...merge(current, map, taken, commits).plan, ...names }),
    { ...before, source: "blueprint-json", sourcePath: ".planlens/blueprint.json" },
  );

  const built = map.nodes.filter(({ existing }) => existing).length;
  const open = map.nodes.length - built;
  const gaps = listGaps(await listFiles(root), plan.nodes);
  const { files: newer = [] } =
    (await findMapGap(root, { mappedRef: before.mappedRef, nodes: plan.nodes }, head ?? "")) ?? {};
  const folders = gaps.folders
    .map(([folder, n]) => (zh ? `${folder || "根目录"}（${n} 个）` : `${folder || "top"} (${n})`))
    .join(zh ? "、" : ", ");
  const unrun = plan.nodes.filter(
    ({ existing, verifyCmd = "" }) =>
      existing && verifyCmd && !hasRunHere(root, asStored(root, verifyCmd)),
  );
  const verify = projectCommand(
    `verify ${unrun.map(({ id }) => safeId(id)).join(" ")}`,
    root,
    locale,
  );
  const lines = [
    zh
      ? `存好了：做好的 ${built} 块，还没做的 ${open} 块，依赖 ${map.edges.length} 条。`
      : `Stored: ${built} part(s) built, ${open} still to build, ${map.edges.length} edge(s).`,
    draft.kept.length > 0 &&
      (zh
        ? `这些没有动，因为计划里已经有了：${draft.kept.map(({ id }) => safeId(id)).join("、")}。`
        : `Left alone, because the plan has them already: ${draft.kept.map(({ id }) => safeId(id)).join(", ")}.`),
    newer.length > 0 &&
      (zh
        ? `画上次那张图之后新加的，这张图里也没有：${nameFiles(newer, "zh")}。是功能就补进来再存一次；不是就不用管，以后不再提。`
        : `Newer than the last map, and not on this one either: ${nameFiles(newer, "en")}. Add what is part of a feature and store the map again. The rest can stay out and is not mentioned again.`),
    gaps.loose > 0 &&
      (zh
        ? `${gaps.total} 个代码文件里，有 ${gaps.loose} 个不在任何一块里，主要在 ${folders}。是功能的就补进来再存一次；工具脚本、生成的文件不用管。`
        : `${gaps.loose} of ${gaps.total} source files are in no part, most of them in ${folders}. Add what is part of a feature and store the map again; helper scripts and generated files can stay out.`),
    unrun.length > 0 &&
      (zh
        ? `有 ${unrun.length} 条检查还没在这里跑过。现在跑一遍：\`${verify}\`。没过的，说明命令写错了，或者那块本来就坏着：命令错了就改对再存一次，真坏了就告诉负责人。`
        : `${unrun.length} check(s) never ran here. Run them now: \`${verify}\`. When one fails, either its command is wrong, so correct it and store the map again, or that part is broken, so tell the owner.`),
  ];
  return { output: lines.filter(Boolean).join("\n"), exitCode: 0 };
}

/** The map as it is, in the form in which it is stored again. */
async function showMap({ root, locale, planPath }: MapCall): Promise<CommandResult> {
  const { title, goal, nodes, edges } = loadBlueprintFromDisk(root, planPath);
  const drawn = nodes.filter(({ existing, iterationId }) => existing !== undefined && !iterationId);
  if (drawn.length === 0) {
    throw new MapProblem(
      locale === "zh"
        ? "还没有图。运行 planlens map 看怎么画。"
        : "There is no map yet. planlens map prints how to draw one.",
    );
  }
  const ids = new Set(drawn.map(({ id }) => id));
  const own = edges.filter(({ from, to }) => ids.has(from) || ids.has(to));
  return { output: { title, goal, nodes: drawn, edges: own }, exitCode: 0 };
}

/** Commands an agent runs after it has read the project. */
export async function runMapCommand(call: MapCall): Promise<CommandResult> {
  const { subcommand, locale } = call;
  if (subcommand === undefined) return { output: HOW_TO[locale], exitCode: 0 };
  if (subcommand !== "set" && subcommand !== "show") {
    throw new Error(`Unknown map subcommand: "${subcommand}". Expected "show" or "set".`);
  }
  try {
    return await (subcommand === "show" ? showMap(call) : setMap(call));
  } catch (error) {
    if (!(error instanceof MapProblem)) throw error;
    const lead = locale === "zh" ? "没有写入。" : "Nothing was written. ";
    return { output: `${subcommand === "set" ? lead : ""}${error.message}`, exitCode: 1 };
  }
}
