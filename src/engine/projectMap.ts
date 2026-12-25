import path from "node:path";
import { listFiles, listFilesAt } from "./baseline.js";
import { asStored } from "./evidenceStore.js";
import { readPipedJson } from "./exampleCommands.js";
import { getHeadSha } from "./gitInspector.js";
import { matcherOf } from "./glob.js";
import { hasRunHere } from "./knownCommands.js";
import { findMapGap, findOpenCode, isFeatureCode, type OpenCode } from "./mapGap.js";
import { listUnused } from "./mapUse.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { tellPlanElsewhere } from "./planElsewhere.js";
import type { ReconciledNode } from "./reconciler.js";
import type { CommandResult } from "./ruleCommands.js";
import {
  type Blueprint,
  type BlueprintEdge,
  type BlueprintNode,
  validateBlueprint,
} from "./schema.js";
import { projectCommand } from "./selfCommand.js";
import { loadReviewFromDisk, loadWorkspaceSnapshot, updateBlueprintFile } from "./workspace.js";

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
    { "id": "refund", "title": "退款", "summary": "选中订单就能退。", "existing": false,
      "missing": "接口写好了，还没接到订单页；在等财务给退款账号",
      "expectedFiles": ["src/refund/**"] } ],
  "edges": [{ "from": "orders", "to": "refund", "label": "退款要先找到订单" }] }
JSON

- 先看代码和提交记录，再看文档。计划里的勾、文档开头的“状态”常常没人更新，不算数。
- existing：负责人现在就用得上才写 true：代码已经提交，平常跑起来会走到它，开关默认开着，也真的跑成过。
  光有代码不算：只有测试在用的、默认关着的、从没真正跑成过的、在等机器等别人等上一步的，都写 false。
  不影响使用的小遗留不算没做完。
- missing：写 false 的，用一句大白话说还差什么、在等什么，会原样给负责人看。
  已经写了一部分的，expectedFiles 里要写明代码在哪，不然会显示成“未开始”；一行代码都没有的可以不写。
- 一块里有能用的也有卡住的，就拆成两块，不然能用的那半会盖住没做完的。
  文档里“待…后、未验证、默认关、搁置、留到二期”这类话，逐条对到图上。
- 一块是负责人叫得出名字的一项能力，不是一个文件夹。按项目大小分成 5 到 15 块，标题十个字以内，摘要一句大白话。
- expectedFiles：真实路径，可以用通配符。合起来要盖住主要的代码，同一个文件尽量只归一块。还没做的可以不写。
- edges：从被依赖的指向依赖它的，照代码里真正的调用写，不要连成一条线。
- verifyCmd：只写现成的测试命令，两分钟内能跑完，不联网，不改文件，写之前自己先跑通。没有就不写。
- 要改就整张再存一次，新的换掉旧的：先 planlens map show > .planlens/map.json 取出现在的图，改好再 planlens map set < .planlens/map.json。
  编号不要换，检查结果和规矩都挂在编号上。已经开工的里程碑，还有负责人看过的，不会动。
  没做完的现在用得上了，就把 existing 改成 true、去掉 missing；算不算做完，由它的检查说了算。`,
  en: `Draws what the project already does as a map: which parts there are, and what builds on what. From then on
the owner sees on the page which part was changed and which one broke.

planlens map set <<'JSON'
{ "title": "Order desk",
  "goal": "Shop managers look up orders and refund them on their own",
  "nodes": [
    { "id": "orders", "title": "Find orders", "summary": "Finds orders by date and shop, and exports them.", "existing": true,
      "expectedFiles": ["src/orders/**"], "verifyCmd": "npm test -- orders",
      "origin": { "kind": "goal", "reason": "Managers balance the till every day", "sourceRef": "docs/orders-design.md" } },
    { "id": "refund", "title": "Refunds", "summary": "Refunds an order you picked.", "existing": false,
      "missing": "The service is written, but no page calls it yet; waiting for the refund account",
      "expectedFiles": ["src/refund/**"] } ],
  "edges": [{ "from": "orders", "to": "refund", "label": "a refund needs the order" }] }
JSON

- Look at the code and the commits first, then at the documents. Ticks in a plan and the "status" at the top of a document are often out of date and prove nothing.
- existing: true only for what the owner can use today: it is committed, the program gets to it when it runs as usual, it is switched on by default, and it has worked for real.
  Code alone is not enough: false for what only tests use, what is off by default, what never worked for real, and what waits for a machine, for somebody or for an earlier step.
  Small leftovers that keep nobody from using it do not count.
- missing: for those with false, one plain sentence on what is still missing or what it waits for. The owner reads it as it is.
  Where some of it is written, expectedFiles has to name that code, or the part shows as not started. missing can stay out when there is no code at all.
- Split a part that holds both, or the half that works hides the one that does not.
  Go through what the documents call pending, unverified, off by default, postponed or left for later, and find its place on the map.
- A part is something the owner has a name for, not a folder. 5 to 15 of them, depending on the project, with a short title and one plain sentence each.
- expectedFiles: real paths, globs allowed. Together they should cover the main code, each file in one part if possible. What is still to be built may leave them out.
- edges: from what is needed to what needs it, as the code really calls it, not one long line.
- verifyCmd: only a test command that exists, takes less than two minutes, needs no network and changes no files. Run it yourself first. Leave it out when there is none.
- To correct it, store the whole map again: planlens map show > .planlens/map.json, change that, then planlens map set < .planlens/map.json. The new one replaces the old one.
  Keep the ids: results and rules hang on them. Milestones that somebody has begun, and what the owner looked at, stay as they are.
  When an open part can be used now, write existing: true and leave out missing. Whether it is done is for its checks to say.`,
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
        `${name}没有写 existing：现在就用得上写 true，否则写 false。`,
        `${name} does not say existing: true when it can be used today, false otherwise.`,
      );
    }
    if (node.existing && node.missing) {
      throw say(
        `${name}写了 missing，就是还用不上：把 existing 写成 false。其实已经能用，就去掉 missing。`,
        `${name} has something missing, so it cannot be used yet: write existing: false. Leave out missing when it can.`,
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

/** Without a word on it, the owner would take what has code for something nobody has begun. */
function checkOpenParts(nodes: BlueprintNode[], isOpenCode: OpenCode, locale: Locale): void {
  const silent = nodes.filter((node) => !node.missing && isOpenCode(node));
  if (silent.length === 0) return;
  const names = silent.map(({ title }) => quote(title));
  throw new MapProblem(
    locale === "zh"
      ? `这些块写着还没做，代码却已经在提交里了：${names.join("、")}。现在用得上就把 existing 写成 true；用不上就加一句 missing，说还差什么、在等什么。`
      : `These parts are said to be open, but their code is committed: ${names.join(", ")}. Write existing: true for what can be used today. For the rest, say in missing what is still missing or what it waits for.`,
  );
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

interface Standing {
  /** What the owner said something about. */
  judged: ReadonlySet<string>;
  /** These, and parts of an earlier map that somebody has begun since. */
  taken: ReadonlySet<string>;
  /** Parts that were half finished on it. */
  halfDone: ReadonlySet<string>;
}

/**
 * Work somebody did under this plan is no part the project had before: that it can be used now is
 * what an agent says, and whether it is done is for its checks to say, as with any milestone.
 */
const asWork = (node: BlueprintNode): BlueprintNode => {
  const { missing: _, ...work } = node;
  return { ...work, existing: false };
};

/** An open part that somebody works on, with what the map says about it now. */
function bringUpToDate(node: BlueprintNode, now: BlueprintNode, isJudged: boolean): BlueprintNode {
  const { summary, expectedFiles, verifyCmd, look, missing } = now;
  const work = asWork({
    ...node,
    // Its title stays: examples go by it. So does all of what the owner has judged.
    ...(isJudged ? {} : { summary }),
    ...(isJudged || expectedFiles.length === 0 ? {} : { expectedFiles }),
    ...(isJudged || !verifyCmd ? {} : { verifyCmd }),
    ...(isJudged || !look ? {} : { look }),
  });
  // The same words as before are about the day when nobody had begun.
  return missing && missing !== node.missing ? { ...work, missing } : work;
}

/** The plan with this map in it. `kept`: what the map could not change. */
function merge(
  current: Blueprint,
  map: Blueprint,
  { judged, taken, halfDone }: Standing,
  { base, head }: { base?: string; head?: string },
) {
  const drawnAs = new Map(map.nodes.map((node) => [node.id, node]));
  const kept = current.nodes
    .filter(({ id, existing }) => existing === undefined || taken.has(id))
    .map((node) => {
      const now = drawnAs.get(node.id);
      const isOpenPart = node.existing === false && now !== undefined;
      return isOpenPart ? bringUpToDate(node, now, judged.has(node.id)) : node;
    });
  const keptIds = new Set(kept.map(({ id }) => id));
  const added = map.nodes
    .filter(({ id }) => !keptIds.has(id))
    .map((node) => (halfDone.has(node.id) && !node.missing ? asWork(node) : node));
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
  const isFixed = ({ id, existing }: BlueprintNode) => existing === undefined || judged.has(id);
  const fixed = new Set(kept.filter(isFixed).map(({ id }) => id));
  return {
    kept: map.nodes.filter(({ id }) => fixed.has(id)),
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

/** What the agent that has stored a map should know, and what it should put right. */
async function describeStored(
  call: MapCall,
  stored: {
    map: Blueprint;
    plan: Blueprint;
    /** What stays as it was, by id. */
    kept: string[];
    /** Open parts that can be used now, by id. */
    finished: ReadonlySet<string>;
    mappedRef?: string;
    head?: string;
  },
): Promise<string[]> {
  const { map, plan, kept, finished, mappedRef, head } = stored;
  const { root, locale } = call;
  const zh = locale === "zh";
  const files = await listFiles(root);
  const inUse = map.nodes.filter(({ existing }) => existing);
  const hasOwnCode = findOpenCode(map.nodes, files);
  const gaps = listGaps(files, plan.nodes);
  const { files: newer = [] } =
    (await findMapGap(root, { mappedRef, nodes: plan.nodes }, head ?? "")) ?? {};
  const folders = gaps.folders
    .map(([folder, n]) => (zh ? `${folder || "根目录"}（${n} 个）` : `${folder || "top"} (${n})`))
    .join(zh ? "、" : ", ");
  const unrun = plan.nodes.filter((node) => {
    const { existing, verifyCmd = "" } = node;
    const isBuilt = existing || hasOwnCode(node);
    return isBuilt && verifyCmd && !hasRunHere(root, asStored(root, verifyCmd));
  });
  const verify = projectCommand(
    `verify ${unrun.map(({ id }) => safeId(id)).join(" ")}`,
    root,
    locale,
  );
  // Whoever splits a part easily leaves the files of the open half with the other one.
  const bare = map.nodes
    .filter((node) => node.missing && !hasOwnCode(node))
    .map(({ title }) => quote(title));
  const code = [...files].filter(isFeatureCode);
  const unused = (await listUnused(root, inUse, { files, code })).map(({ title }) => quote(title));
  const drawn = new Set(map.nodes.map(({ id }) => id));
  const kinds = plan.nodes.filter(({ id }) => drawn.has(id));
  const there = kinds.filter(({ existing }) => existing).length;
  const done = kinds.filter(({ id }) => finished.has(id));
  const open = kinds.length - there - done.length;
  const lines = [
    zh
      ? `存好了：已有 ${there} 块，没做完的 ${open} 块，依赖 ${map.edges.length} 条。`
      : `Stored: ${there} part(s) in use, ${open} not finished, ${map.edges.length} edge(s).`,
    done.length > 0 &&
      (zh
        ? `另外 ${done.length} 块是接着做完的：${done.map(({ title }) => quote(title)).join("、")}。算不算做完由检查说了算，检查要查得到刚补上的那截；没有检查的，补上 verifyCmd 或存一条例子。`
        : `${done.length} more were finished since the last map: ${done.map(({ title }) => quote(title)).join(", ")}. Whether they are done is for their checks to say, and these have to cover what was added. Give those without one a verifyCmd or an example.`),
    bare.length > 0 &&
      (zh
        ? `这几块写了还差什么，程序却没找到它自己的代码，会显示成“未开始”：${bare.join("、")}。已经写了一部分的，在 expectedFiles 里写明在哪；那些文件归在已有的块里的，先从那块拿出来，再存一次。还没动手的不用管。`
        : `These parts say what is missing, but no code of their own was found, so they show as not started: ${bare.join(", ")}. Where some of it is written, name it in expectedFiles, take it out of the part in use that holds it, and store the map again. Those nobody has begun are fine.`),
    unused.length > 0 &&
      (zh
        ? `写成已有的这几块，除了测试没有别的代码提到：${unused.join("、")}。本来就是单独打开的命令、脚本、页面，不用管；不是的话就是还没接上，把 existing 改成 false、写上 missing，再存一次。`
        : `Nothing but tests mentions these parts, although they are said to be in use: ${unused.join(", ")}. That is fine for commands, scripts and pages people open on their own. Anything else was never connected: write existing: false and what is missing, and store the map again.`),
    kept.length > 0 &&
      (zh
        ? `这些没有动，因为计划里已经有了：${kept.map(safeId).join("、")}。`
        : `Left alone, because the plan has them already: ${kept.map(safeId).join(", ")}.`),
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
  return lines.filter((line) => line !== false);
}

/** Somebody has begun with it, so that its checks tell how far it is, and no map does any more. */
const isInHand = ({ humanState, status, workState, missing, isHalfDone }: ReconciledNode) =>
  humanState !== "existing" &&
  missing === undefined &&
  !isHalfDone &&
  (status !== "not_started" || workState !== "waiting");

async function setMap(call: MapCall): Promise<CommandResult> {
  const { root, locale, planPath } = call;
  const raw = await readPipedJson(call);
  if (raw === undefined) return { output: HOW_TO[locale], exitCode: 0 };
  const { blueprint: before, nodes: known } = await loadWorkspaceSnapshot(root, {
    planPath,
    readonly: true,
  });
  const map = readMap(raw, before.nodes, locale);
  const signoffs = loadReviewFromDisk(root)?.nodeSignoffs ?? [];
  const judged = new Set(signoffs.map(({ nodeId }) => nodeId));
  const halfDone = known.filter(({ isHalfDone }) => isHalfDone);
  const standing: Standing = {
    judged,
    taken: new Set([...known.filter(isInHand).map(({ id }) => id), ...judged]),
    halfDone: new Set(halfDone.map(({ id }) => id)),
  };
  const { taken } = standing;

  const head = (await getHeadSha(root).catch(() => "")) || undefined;
  // Without anything in work nothing gets lost when the changes are counted from now.
  const isFree =
    before.nodes.every(({ id, existing }) => existing !== undefined && !taken.has(id)) &&
    halfDone.every(({ matchedFiles }) => matchedFiles.length === 0);
  const pinned = before.baseRef && before.baseRef !== "HEAD" ? before.baseRef : undefined;
  const base = isFree || !pinned ? head : pinned;
  if (head) {
    const committed = await listFilesAt(root, head);
    checkFiles(map.nodes, committed, head, locale);
    const open = map.nodes.filter(({ id }) => !taken.has(id) && !standing.halfDone.has(id));
    checkOpenParts(open, findOpenCode(map.nodes, committed), locale);
  }

  const commits = { base, head };
  const draft = merge(before, map, standing, commits);
  checkEdges(draft.plan.edges, draft.ids, locale);
  const isUnnamed = before.title === path.basename(root) || before.nodes.length === 0;
  const names = {
    ...(isUnnamed && map.title !== UNNAMED ? { title: map.title } : {}),
    ...(before.goal ? {} : { goal: map.goal }),
  };
  const plan = updateBlueprintFile(
    root,
    (current) => ({ ...merge(current, map, standing, commits).plan, ...names }),
    { ...before, source: "blueprint-json", sourcePath: ".planlens/blueprint.json" },
  );

  // Of what the map calls usable, that which it could not simply store as there.
  const wasOpen = new Set(
    before.nodes.filter(({ existing }) => existing === false).map(({ id }) => id),
  );
  const finished = new Set(
    map.nodes
      .filter(({ id, existing, missing }) => {
        const isClaimed = existing || (standing.halfDone.has(id) && !missing);
        return isClaimed && wasOpen.has(id) && (taken.has(id) || standing.halfDone.has(id));
      })
      .map(({ id }) => id),
  );
  const kept = draft.kept.map(({ id }) => id).filter((id) => !finished.has(id));
  const { mappedRef } = before;
  const lines = await describeStored(call, { map, plan, kept, finished, mappedRef, head });
  return { output: lines.join("\n"), exitCode: 0 };
}

/** The map as it is, in the form in which it is stored again. */
async function showMap({ root, locale, planPath }: MapCall): Promise<CommandResult> {
  const snapshot = await loadWorkspaceSnapshot(root, { planPath, readonly: true });
  const { title, goal, nodes, edges } = snapshot.blueprint;
  const inHand = new Set(snapshot.nodes.filter(isInHand).map(({ id }) => id));
  const drawn = nodes
    .filter(({ existing, iterationId }) => existing !== undefined && !iterationId)
    .map((node) => {
      // What was missing before somebody began is no longer true.
      const { missing: _, ...work } = node;
      return inHand.has(node.id) ? work : node;
    });
  if (drawn.length === 0) {
    const text = await tellPlanElsewhere(root, locale, { command: "map show", isMapOnly: true });
    if (text) throw new MapProblem(text);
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
