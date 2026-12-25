import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { askGit } from "./codeHash.js";
import { matcherOf } from "./glob.js";
import { isTestFile } from "./honestyScanner.js";
import type { BlueprintNode } from "./schema.js";

/**
 * Whether other code uses a part of the map. Tests and texts do not count: the program never gets
 * to them. It goes by names, so a part that is used may be taken for one that is not, when people
 * open it on their own or when it is only named in data.
 */

export const isText = (file: string): boolean => /\.(?:md|mdx|txt|rst|adoc)$/i.test(file);
const canUse = (file: string): boolean => !isTestFile(file) && !isText(file);

/** Nobody writes code of that size, and reading it takes long. */
const MAX_BYTES = 2 * 1024 * 1024;
const AT_ONCE = 32;
const FEW_NAMES = 50;
/** It is only a hint, and somebody waits for the answer. */
const LIMIT_MS = 10_000;

const foldersOf = (file: string): string[] => {
  const parts = file.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
};

/** With and without hyphens: `order-list` is a name, and so is `order`. */
const wordsIn = (text: string): Set<string> =>
  new Set([...(text.match(/[\p{L}\p{N}_-]+/gu) ?? []), ...(text.match(/[\p{L}\p{N}_]+/gu) ?? [])]);

/** Any project is full of these words, so they stand for no file in particular. */
const COMMON =
  /^(?:_*(?:index|main|mod|lib|init|app|core|base|common|shared|config|constants|types?|utils?|helpers?)_*)$/i;

/** What other code calls a file or folder: by its name, or by that of the class in it. */
const namesOf = (place: string): string[] => {
  const name = path.posix.basename(place).replace(/\..*$/, "");
  const asClass = name.replace(/(?:^|[_-])([a-z])/g, (_, letter: string) => letter.toUpperCase());
  return [name, asClass]
    .flatMap((word) => word.match(/[\p{L}\p{N}_-]+/gu) ?? [])
    .filter((word) => !COMMON.test(word));
};

/** `code`: all source files of the project. */
function listNames({ expectedFiles }: BlueprintNode, code: string[]): string[] {
  const covers = matcherOf(expectedFiles);
  const own = code.filter(covers);
  // A folder that holds other parts as well stands for none of them.
  const shared = new Set(code.filter((file) => !covers(file)).flatMap(foldersOf));
  const folders = own.flatMap(foldersOf).filter((folder) => !shared.has(folder));
  return [...new Set([...own, ...folders].flatMap(namesOf))];
}

async function readText(file: string): Promise<string> {
  try {
    return (await stat(file)).size > MAX_BYTES ? "" : await readFile(file, "utf8");
  } catch {
    return "";
  }
}

/**
 * Those of the parts that no file outside of them mentions, as the files are right now. None when
 * the project is too large to tell in time.
 */
export async function listUnused(
  root: string,
  parts: BlueprintNode[],
  {
    files,
    code,
    limitMs = LIMIT_MS,
  }: { files: Iterable<string>; code: string[]; limitMs?: number },
): Promise<BlueprintNode[]> {
  const open = new Map(
    parts.map((part) => {
      return [part, { names: listNames(part, code), covers: matcherOf(part.expectedFiles) }];
    }),
  );
  for (const [part, { names }] of open) if (names.length === 0) open.delete(part);
  const deadline = Date.now() + limitMs;
  const all = [...files].filter(canUse);
  for (let i = 0; i < all.length && open.size > 0; i += AT_ONCE) {
    if (Date.now() >= deadline) return [];
    const some = all.slice(i, i + AT_ONCE);
    const texts = await Promise.all(some.map((file) => readText(path.join(root, file))));
    for (const [at, file] of some.entries()) {
      const text = texts[at]!;
      const asked = [...open.values()].reduce((sum, { names }) => sum + names.length, 0);
      // Taking a text apart is slow. It pays while there is a lot to look for.
      let words = asked > FEW_NAMES ? wordsIn(text) : undefined;
      const isNamed = (name: string): boolean => {
        if (!words && !text.includes(name)) return false;
        words ??= wordsIn(text);
        return words.has(name);
      };
      for (const [part, { names, covers }] of open) {
        if (!covers(file) && names.some(isNamed)) open.delete(part);
      }
    }
  }
  return parts.filter((part) => open.has(part));
}

/** Beyond that the command line may be too long for the system, on Windows first of all. */
const MAX_ASKED = 200;
const MAX_CHARS = 16_000;

/**
 * Whether files that were changed between two commits have begun to mention the part. Not when one
 * of them did so before: then it was in use already. When there are too many of them, nobody can
 * tell what the change was about.
 */
export async function isNewlyUsed(
  root: string,
  part: BlueprintNode,
  { from, to, changed, code }: { from: string; to: string; changed: string[]; code: string[] },
): Promise<boolean> {
  const covers = matcherOf(part.expectedFiles);
  const outside = changed.filter((file) => canUse(file) && !covers(file));
  const names = listNames(part, code).slice(0, MAX_ASKED);
  const size = [...outside, ...names].reduce((sum, word) => sum + word.length + 4, 0);
  if (outside.length === 0 || names.length === 0) return false;
  if (outside.length > MAX_ASKED || size > MAX_CHARS) return false;
  const isMentioned = async (commit: string): Promise<boolean | undefined> => {
    const wanted = names.flatMap((name) => ["-e", name]);
    const options = ["--literal-pathspecs", "grep", "-qwFI", ...wanted, commit, "--", ...outside];
    const { exitCode } = await askGit(root, options);
    if (exitCode === 0) return true;
    return exitCode === 1 ? false : undefined;
  };
  const [before, now] = await Promise.all([from, to].map(isMentioned));
  return before === false && now === true;
}
