import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { listFilesAt } from "./baseline.js";
import { askGit } from "./codeHash.js";
import { listGoals } from "./doing.js";
import { matcherOf } from "./glob.js";
import { isFeatureCode } from "./mapGap.js";
import { isText } from "./mapUse.js";
import { quoteMemoryText } from "./memoryText.js";
import { findPlanElsewhere } from "./planElsewhere.js";
import { checkoutRoot, toProjectPath } from "./projectRoot.js";
import { loadBlueprintFromDisk } from "./workspace.js";

/**
 * Agents build things a second time: they do not know what there is, or find it and still begin
 * anew. So one that has just begun a source file is told what the project has that is most like it,
 * and asked to decide.
 *
 * It goes by words alone and can be wrong. Measured on 24 files that an AI began for the need behind
 * an existing file without knowing that file: it was among the first six every time.
 */
export interface Alike {
  /** The new file. */
  begun: string;
  files: Array<{ file: string; about: string; part?: string; isGone?: true }>;
  /** Where the documents speak of something like it. */
  sections: Array<{ file: string; line: number; title: string }>;
}

/** A file is new for that long: the command that began it may have gone on to run the tests. */
const NEW_MS = 30 * 60 * 1000;
const MAX_FILES = 6;
const MAX_SECTIONS = 2;
/** With less in it nobody can tell what it is going to be. */
const MIN_LINES = 10;
/** In a project that has only just begun there is nothing to repeat. */
const MIN_CODE_FILES = 10;
const MAX_NAMED = 200;
/** So many of the new ones git is asked about. */
const MAX_ASKED = 5;
/** Nobody writes a file of that size. */
const MAX_BYTES = 2 * 1024 * 1024;
/** Of all documents together. */
const MAX_TOTAL_CHARS = 16 * 1024 * 1024;
/** What a file or a section is about, its beginning tells. More of it finds no more. */
const MAX_CHARS = 8_000;
const MAX_INTRO_CHARS = 3_000;
/** The nearest ones, in a project that is larger. */
const MAX_COMPARED = 2_000;
const AT_ONCE = 32;
/** It is only a hint, and somebody waits for it. */
const LIMIT_MS = 10_000;

/** Written by a program or by somebody else. */
const FOREIGN_RE =
  /(?:_pb2(?:_grpc)?\.py|\.min\.[cm]?js|\.d\.[cm]?ts|\.pb\.go|\.g\.dart)$|(?:^|\/)(?:generated|vendor|third_party|node_modules)\//;
/** Meant to be written anew each time. */
const ASIDE_RE = /(?:^|\/)migrations?\/|^(?:scripts?|te?mp|scratch|benchmarks?|examples?)\//;
/** Old plans, and texts that come with the tools, say nothing about the project as it is. */
const OLD_TEXT_RE =
  /(?:^|\/)(?:\.[^/]+|archived?|node_modules|vendor)\/|(?:^|\/)(?:changelog|licen[cs]e|requirements)[^/]*$/i;

const isOwnCode = (file: string): boolean => isFeatureCode(file) && !FOREIGN_RE.test(file);
const isPart = (file: string): boolean => isOwnCode(file) && !ASIDE_RE.test(file);
/** By its last part alone: the project can lie in a folder that is called `test`. */
const isCodeName = (name: string): boolean => isFeatureCode(name.split(/[\\/]/).at(-1) ?? "");
const stemOf = (file: string): string => path.posix.basename(file).replace(/\..*$/, "");

const PATCH_ADDS_RE = /^\*\*\* Add File: (.+)$/gm;
/** What stands between the names in a command. */
const BETWEEN_RE = /[\s"'`;|&<>()[\]{}=:,]+/;
const MAX_NAME_CHARS = 300;

/** Names of files that a tool call may have begun, as the call has them. */
export function listNamed(payload: Record<string, unknown>, command: string): string[] {
  const input = (payload.tool_input ?? {}) as Record<string, unknown>;
  const answer = (payload.tool_response ?? {}) as Record<string, unknown>;
  switch (payload.tool_name) {
    case "Write":
    case "write_file": {
      const file = input.file_path ?? input.path;
      return typeof file === "string" && answer.type !== "update" ? [file] : [];
    }
    case "apply_patch":
      return [...String(input.command ?? "").matchAll(PATCH_ADDS_RE)].map(([, name = ""]) => name);
    default: {
      const words = command.split(BETWEEN_RE).filter((word) => word.length <= MAX_NAME_CHARS);
      return [...new Set(words.filter(isCodeName))].slice(0, MAX_NAMED);
    }
  }
}

/**
 * Those of the named files that hold source code nobody had a while ago, as seen from the project.
 * `isIts`: whether a file that came into being at that time can be from this very tool call. Whether
 * it only came with a branch, or belongs to nobody, git has to tell.
 */
export function listBegun(
  root: string,
  named: string[],
  {
    command = "",
    cwd = root,
    isIts = () => true,
  }: { command?: string; cwd?: string; isIts?: (bornMs: number) => boolean } = {},
): string[] {
  const code = named.filter(isCodeName);
  if (code.length === 0) return [];
  const folders = [cwd, ...listGoals(command, cwd), root];
  const checkout = checkoutRoot(root);
  const isNew = (file: string): boolean => {
    const place = path.join(root, file);
    try {
      const at = statSync(place);
      if (!at.isFile() || at.size > MAX_BYTES) return false;
      const bornMs = at.birthtimeMs || at.mtimeMs;
      if (Date.now() - bornMs > NEW_MS || !isIts(bornMs)) return false;
      // Another worktree can lie inside of the project.
      if (checkoutRoot(path.dirname(place)) !== checkout) return false;
      const lines = readFileSync(place, "utf8").split("\n");
      return lines.filter((line) => line.trim()).length >= MIN_LINES;
    } catch {
      // Not there, not readable, or no name of a file at all.
      return false;
    }
  };
  const found = code.flatMap((name) => {
    const full = name.replace(/^~(?=\/)/, os.homedir());
    return folders.flatMap((folder) => toProjectPath(full, folder, root) ?? []);
  });
  return [...new Set(found)].filter((file) => isPart(file) && isNew(file));
}

const STOP_WORDS = new Set(
  "the and for with that this from are was not but its has have which into when what who one all any can may out how than then them they their only also does did been being were will would should could each other more most some such own over under after before".split(
    " ",
  ),
);
const WORD_RE = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}][\p{L}\p{N}]*/gu;
/** `orderList` and `OrderList` are about orders and lists. */
const HUMP_RE = /(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;
/** Written without spaces, so nobody can tell where a word ends. Two characters each do as well. */
const UNSPACED_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;

function* wordsIn(text: string): Generator<string> {
  for (const [word] of text.matchAll(WORD_RE)) {
    const humps = word.split(HUMP_RE);
    for (const part of humps.length > 1 ? [word, ...humps] : humps) {
      const lower = part.toLowerCase();
      if (lower.length > 2 && !STOP_WORDS.has(lower)) yield lower;
    }
  }
  for (const [run] of text.matchAll(UNSPACED_RE)) {
    for (let i = 0; i + 1 < run.length; i += 1) yield run.slice(i, i + 2);
  }
}

type Words = Map<string, number>;

function count(texts: Array<[text: string, weight: number]>): Words {
  const words: Words = new Map();
  for (const [text, weight] of texts) {
    for (const word of wordsIn(text)) words.set(word, (words.get(word) ?? 0) + weight);
  }
  return words;
}

const COMMENT_RE =
  /("""|''')([\s\S]*?)\1|\/\*+([\s\S]*?)\*\/|<!--([\s\S]*?)-->|((?:^[ \t]*(?:#(?!!)|\/\/|--)[^\n]*(?:\n|$))+)|\s(?:#|\/\/)[ \t]([^\n]{4,})/gm;
const MARGIN_RE = /^[ \t]*(?:#+|\/\/+|\*+|--+)[ \t]?/gm;
/** Such a comment is for a tool or a lawyer. */
const FORMAL_RE = /licen[cs]e|copyright|eslint|biome-|prettier|@ts-|noqa|coding[:=]|-ignore/i;
const DEFINES_RE =
  /\b(?:def|class|function|const|fn|func|struct|enum|interface|type|trait|record)\s+([\p{L}_][\p{L}\p{N}_]*)/gu;
/** Such as ISO4217, `price_list` or PostgreSQL. */
const NAME_RE =
  /(?<![\p{L}\p{N}_])(?=[\p{L}\p{N}_]*(?:_|\p{N}|\p{Lu}[\p{L}\p{N}_]*\p{Lu}))\p{L}[\p{L}\p{N}_]{3,}/gu;

interface Source {
  words: Words;
  /** What it says about itself, first of all. */
  intro: string;
  defines: string[];
}

const NOTHING: Source = { words: new Map(), intro: "", defines: [] };

/** Its name says most, then what it says about itself, then the names in it. */
function readSource(file: string, whole: string): Source {
  const text = whole.slice(0, MAX_CHARS);
  const comments = [...text.matchAll(COMMENT_RE)].map((match) =>
    (match.slice(2).find(Boolean) ?? "").replace(MARGIN_RE, "").trim(),
  );
  const isIntro = (comment: string) => comment.length >= 12 && !FORMAL_RE.test(comment);
  const intro = (comments.find(isIntro) ?? "").slice(0, MAX_INTRO_CHARS);
  const defines = [...new Set([...text.matchAll(DEFINES_RE)].map(([, name = ""]) => name))];
  const words = count([
    [stemOf(file), 6],
    [intro, 3],
    [defines.join(" "), 2],
    [comments.join("\n"), 1],
    [text, 0.5],
  ]);
  return { words, intro, defines };
}

/**
 * Those most like the new file first; what few of them speak of counts most. Up to `first` others
 * come before them that use a name from its intro which hardly any other uses: they are about the
 * same thing, however little else they share.
 */
function sortByLikeness<T extends { words: Words; text: string }>(
  { words: wanted, intro }: Pick<Source, "words" | "intro">,
  items: T[],
  first: number,
): T[] {
  const holders = new Map<string, number>();
  for (const { words } of items) {
    for (const word of words.keys()) holders.set(word, (holders.get(word) ?? 0) + 1);
  }
  const weigh = (word: string, times: number): number => {
    const known = holders.get(word) ?? 0;
    const rarity = Math.log(1 + (items.length - known + 0.5) / (known + 0.5));
    return (1 + Math.log(Math.max(times, 1))) * rarity;
  };
  const own = new Map([...wanted].map(([word, times]) => [word, weigh(word, times)]));
  const scored = items.map((item) => {
    let shared = 0;
    let size = 0;
    for (const [word, times] of item.words) {
      const weight = weigh(word, times);
      shared += weight * (own.get(word) ?? 0);
      size += weight * weight;
    }
    return { item, score: size > 0 ? shared / Math.sqrt(size) : 0 };
  });
  const sorted = scored
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ item }) => item);

  const names = new Set([...intro.matchAll(NAME_RE)].map(([name]) => name.toLowerCase()));
  const few = Math.max(3, items.length / 100);
  const users = [...names]
    .map((name) => sorted.filter(({ text }) => text.toLowerCase().includes(name)))
    .filter((found) => found.length <= few)
    .sort((a, b) => a.length - b.length);
  return [...new Set([...[...new Set(users.flat())].slice(0, first), ...sorted])];
}

/** What a file is for, in its own words, or what is in it. */
function describe(file: string, { intro, defines }: Source): string {
  const flat = intro.replace(/\s+/g, " ");
  // Many begin with their own name.
  const lead = /^([\w./-]+)\s*(?:[-—–:：]+)\s*/.exec(flat);
  const text = lead && stemOf(lead[1]!) === stemOf(file) ? flat.slice(lead[0].length) : flat;
  const [sentence = text] = /^.{12,}?(?:[。！？]|[.!?](?=\s|$))/.exec(text) ?? [];
  return quoteMemoryText(sentence || defines.slice(0, 5).join(", "), 90);
}

/** A document in parts, each below its own heading. */
function splitText(file: string, content: string) {
  const sections = [{ file, line: 1, title: "", text: "" }];
  let isInCode = false;
  for (const [i, line] of content.split("\n").entries()) {
    if (/^\s*(?:```|~~~)/.test(line)) isInCode = !isInCode;
    const title = isInCode ? undefined : /^#{1,6} +(.+)$/.exec(line)?.[1];
    const last = sections.at(-1)!;
    if (title) sections.push({ file, line: i + 1, title, text: "" });
    else if (last.text.length < MAX_CHARS) last.text += `${line.slice(0, MAX_CHARS)}\n`;
  }
  return sections.filter(({ text }) => text.trim().length > 60);
}

/** `cut`: what is needed of a text. */
async function readAll<T>(
  root: string,
  files: string[],
  { untilMs, cut }: { untilMs: number; cut: (file: string, text: string) => T },
): Promise<T[]> {
  const parts: T[] = [];
  let chars = 0;
  for (let i = 0; i < files.length && chars < MAX_TOTAL_CHARS; i += AT_ONCE) {
    if (Date.now() >= untilMs) break;
    const some = files.slice(i, i + AT_ONCE).map(async (file) => {
      const place = path.join(root, file);
      const { size } = await stat(place).catch(() => ({ size: 0 }));
      const isRead = size > 0 && size <= MAX_BYTES;
      return { file, text: isRead ? await readFile(place, "utf8").catch(() => "") : "" };
    });
    for (const { file, text } of await Promise.all(some)) {
      chars += text.length;
      parts.push(cut(file, text));
    }
  }
  return parts;
}

/** The first that nobody committed before. A rebase makes old commits anew, and only the author's date stays. */
async function findNew(root: string, before: string, files: string[]): Promise<string | undefined> {
  if (files.length === 0) return undefined;
  // What git ignores is made by a tool, or belongs to somebody else.
  const listed = await askGit(root, [
    ...["--literal-pathspecs", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    ...["--", ...files],
  ]);
  const seen = new Set(listed.stdout.split("\0"));
  for (const file of files.filter((name) => seen.has(name)).slice(0, MAX_ASKED)) {
    const { stdout } = await askGit(root, [
      ...["--literal-pathspecs", "log", "--no-show-signature", "--diff-filter=A", "--format=%at"],
      ...[`${before}..HEAD`, "--", file],
    ]);
    const times = stdout
      .split("\n")
      .filter(Boolean)
      .map((seconds) => Number(seconds) * 1000);
    if (times.every((at) => Date.now() - at < NEW_MS)) return file;
  }
  return undefined;
}

const MAX_CHANGED = 20;

/** What there was in the files that were changed or deleted since. */
async function readBefore(root: string, before: string, code: string[]) {
  const options = ["--name-only", "--no-renames", "--relative", "-z"];
  const { stdout } = await askGit(root, ["diff", ...options, before]);
  const changed = new Set(stdout.split("\0"));
  const some = code.filter((file) => changed.has(file)).slice(0, MAX_CHANGED);
  const texts = some.map(async (file) => {
    const { stdout: text } = await askGit(root, ["show", `${before}:./${file}`]);
    return { file, text };
  });
  return Promise.all(texts);
}

/** Whether most of a file only comes from another place. A bracket or a blank line is no sign. */
function isMoved(text: string, before: Array<{ text: string }>): boolean {
  const linesOf = (from: string) =>
    from.split("\n").flatMap((line) => (line.trim().length >= 12 ? line.trim() : []));
  const known = new Set(before.flatMap((it) => linesOf(it.text)));
  const own = linesOf(text);
  return own.filter((line) => known.has(line)).length * 2 > own.length;
}

/** How many folders two files have in common, from the top. */
function countShared(a: string, b: string): number {
  const [one, other] = [a.split("/").slice(0, -1), b.split("/").slice(0, -1)];
  const at = one.findIndex((name, i) => name !== other[i]);
  return at < 0 ? one.length : at;
}

/** What the map calls the part that a file belongs to. */
async function readParts(root: string): Promise<(file: string) => string | undefined> {
  try {
    const own = loadBlueprintFromDisk(root);
    const plan = own.mappedRef ? own : (await findPlanElsewhere(root))?.plan;
    const parts = (plan?.nodes ?? [])
      .filter(({ existing, expectedFiles }) => existing !== undefined && expectedFiles.length > 0)
      .map(({ title, expectedFiles }) => ({ title, covers: matcherOf(expectedFiles) }));
    return (file) => parts.find(({ covers }) => covers(file))?.title;
  } catch {
    return () => undefined;
  }
}

/**
 * For the first of `begun` that is new. Undefined when none is, or when there is nothing yet that it
 * could repeat. Names no files when the computer is too busy to compare them in time.
 */
export async function findAlike(
  root: string,
  begun: string[],
  limitMs = LIMIT_MS,
): Promise<Alike | undefined> {
  const untilMs = Date.now() + limitMs;
  const isLate = () => Date.now() >= untilMs;
  // It can be committed by now, so it is compared with what there was before: on this branch, for
  // one that was merged since has other files.
  const since = new Date(Date.now() - NEW_MS).toISOString();
  const { stdout } = await askGit(root, [
    ...["rev-list", "-1", "--first-parent", `--before=${since}`, "HEAD"],
  ]);
  const before = stdout.trim();
  if (!before) return undefined;
  const all = await listFilesAt(root, before);
  const unknown = begun.filter((name) => !all.has(name));
  const code = [...all].filter(isOwnCode);
  if (unknown.length === 0 || code.length < MIN_CODE_FILES) return undefined;
  const file = await findNew(root, before, unknown);
  if (!file) return undefined;
  const [text, changed] = await Promise.all([
    readFile(path.join(root, file), "utf8").catch(() => ""),
    readBefore(root, before, code),
  ]);
  if (isMoved(text, changed)) return undefined;

  const wanted = readSource(file, text);
  const cutCode = (name: string, content: string) => ({
    ...{ file: name, text: content.slice(0, MAX_CHARS) },
    ...(isLate() ? NOTHING : readSource(name, content)),
  });
  const isThere = (name: string) => existsSync(path.join(root, name));
  const near = code
    .filter(isThere)
    .sort((a, b) => countShared(b, file) - countShared(a, file))
    .slice(0, MAX_COMPARED);
  const sources = await readAll(root, near, { untilMs, cut: cutCode });
  // Somebody may have thrown away what was there to write their own.
  const gone = changed.filter((it) => !isThere(it.file)).map((it) => cutCode(it.file, it.text));
  if (isLate()) return { begun: file, files: [], sections: [] };
  const partOf = await readParts(root);
  const files = sortByLikeness(wanted, [...sources, ...gone], 2)
    .slice(0, MAX_FILES)
    .map((it) => {
      const part = partOf(it.file);
      return {
        ...{ file: it.file, about: describe(it.file, it) },
        ...(part ? { part } : {}),
        ...(gone.includes(it) ? { isGone: true as const } : {}),
      };
    });

  const documents = [...all].filter((name) => isText(name) && !OLD_TEXT_RE.test(name));
  const cutText = (name: string, content: string) =>
    splitText(name, content).map((it) => {
      const texts: Array<[string, number]> = [
        [it.title, 4],
        [it.text, 1],
      ];
      return { ...it, words: isLate() ? NOTHING.words : count(texts) };
    });
  const sections = (await readAll(root, documents, { untilMs, cut: cutText })).flat();
  const found = isLate() ? [] : sortByLikeness(wanted, sections, 1).slice(0, MAX_SECTIONS);
  return {
    begun: file,
    files,
    sections: found.map(({ file: name, line, title }) => ({ file: name, line, title })),
  };
}

/** Asks for a decision and for a word to the owner: to find something is not enough. */
export function renderAlike({ begun, files, sections }: Alike, locale: "zh" | "en"): string {
  const zh = locale === "zh";
  const q = quoteMemoryText;
  const lines = [
    zh
      ? `# 刚新建了 ${q(begun, 120)}：先确认不是重复造一份`
      : `# ${q(begun, 120)} Is New: First Make Sure That It Is Not a Second Version`,
    zh
      ? "用几种说法（同义词、英文名也算）在代码和文档里搜一遍：这件事是不是已经有一份在做，或者方案已经定过。"
      : "Search the code and the documents for it in several wordings: does something here do this already, or is it settled how it is to be done?",
  ];
  if (files.length > 0) {
    lines.push(
      zh
        ? "程序按字面比对，最像的是这几个，不一定相关，也可能漏了："
        : "These are most like it. A program compared the words, so some may have nothing to do with it and others may be missing:",
      ...files.map(({ file, about, part, isGone }) => {
        const facts = [part && q(part, 40), isGone && (zh ? "现在没有了" : "no longer there")];
        const known = facts.filter(Boolean).join(zh ? "，" : ", ");
        const where = known && (zh ? `（${known}）` : ` (${known})`);
        return `- ${q(file, 120)}${where}${about && `${zh ? "：" : ": "}${about}`}`;
      }),
    );
  }
  if (sections.length > 0) {
    lines.push(
      zh ? "文档里讲到相近内容的：" : "Where the documents speak of something like it:",
      ...sections.map(({ file, line, title }) => {
        const name = title && (zh ? `“${q(title, 60)}”` : ` "${q(title, 60)}"`);
        return `- ${q(file, 120)}:${line}${name}`;
      }),
    );
  }
  lines.push(
    zh
      ? "已经有的，在原来那份上接着做，把新文件并回去。方案定过的，照方案做，想换做法先问负责人。确实要另写一份，就在回复里用一两句写明：和最接近的那份差在哪，为什么不接着用。后面再新建文件也这样。"
      : "If there is one, go on with that one and fold the new file into it. If it is settled how, do it that way, and ask the owner before you do it any other way. If a second one is really needed, say in your reply in a sentence or two how it differs from the closest one and why that one cannot be built on. The same goes for the next new files.",
  );
  return lines.join("\n");
}
