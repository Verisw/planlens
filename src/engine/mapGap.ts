import { listFilesAt } from "./baseline.js";
import { askGit } from "./codeHash.js";
import { findInHistory } from "./commitHistory.js";
import { matcherOf } from "./glob.js";
import { isTestFile } from "./honestyScanner.js";
import type { Blueprint, BlueprintNode } from "./schema.js";

const SOURCE_RE =
  /\.(?:[cm]?[jt]sx?|py|go|rs|java|kts?|rb|php|cs|cc?|cpp|hpp?|mm?|swift|scala|sh|sql|vue|svelte|exs?|dart|lua)$/i;

/** Files that make up what a project does. Texts, settings and tests belong to no part. */
export const isFeatureCode = (file: string): boolean => SOURCE_RE.test(file) && !isTestFile(file);

/** After so many changed lines, what the map says about a part has to be looked at again. */
const MANY_LINES = 300;

/** Where the map of a project is behind its code, see `projectMap.ts`. */
export interface MapGap {
  /** Code that was committed since it was drawn and belongs to no part. */
  files: string[];
  /** Parts that have no code any more, by id. */
  gone: string[];
  /** Parts so much of which was changed that their texts and edges may be wrong, by id. */
  changed: string[];
}

type Named = Pick<BlueprintNode, "id" | "title">;

/** The same for a text, with the names of the parts. */
export interface NamedGap {
  files: string[];
  gone: Named[];
  changed: Named[];
}

export function nameGap({ files, gone, changed }: MapGap, nodes: Named[]): NamedGap {
  const named = (ids: string[]) =>
    nodes.filter(({ id }) => ids.includes(id)).map(({ id, title }) => ({ id, title }));
  return { files, gone: named(gone), changed: named(changed) };
}

interface FileChange {
  file: string;
  /** As git calls it: A, M, D or T. */
  status: string;
  lines: number;
}

/** What lies between two commits, which never changes. Only the latest answer is asked for again. */
let compared: { key: string; changes: FileChange[] } | undefined;

/** Undefined when git gave no answer, for example because the history was rewritten. */
async function compare(root: string, from: string, to: string): Promise<FileChange[] | undefined> {
  const key = [root, from, to].join("\n");
  if (compared?.key === key) return compared.changes;
  const options = ["--raw", "--numstat", "--no-renames", "--relative", "-z"];
  const { stdout, exitCode } = await askGit(root, ["diff", ...options, from, to]);
  if (exitCode !== 0) return undefined;
  const parts = stdout.split("\0");
  const statusOf = new Map<string, string>();
  const changes: FileChange[] = [];
  for (const [i, part] of parts.entries()) {
    if (part.startsWith(":")) statusOf.set(parts[i + 1] ?? "", part.at(-1)!);
    const [, added, removed, file] = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(part) ?? [];
    if (file === undefined) continue;
    const lines = (Number(added) || 0) + (Number(removed) || 0);
    changes.push({ file, status: statusOf.get(file) ?? "M", lines });
  }
  compared = { key, changes };
  return changes;
}

/** Whether the map was drawn with work that is on another branch and not here yet. */
async function isDrawnElsewhere(root: string, mappedRef: string, head: string): Promise<boolean> {
  const { exitCode } = await askGit(root, ["merge-base", "--is-ancestor", mappedRef, head]);
  if (exitCode === 0) return false;
  // Squashed or rebased it is here as well.
  if ((await findInHistory(root, head, [mappedRef], { mayNote: false })).has(mappedRef))
    return false;
  const { stdout } = await askGit(root, [
    ...["for-each-ref", `--contains=${mappedRef}`, "--count=1", "--format=%(refname)"],
    ...["refs/heads", "refs/remotes"],
  ]);
  return stdout.trim() !== "";
}

type Mapped = Pick<Blueprint, "mappedRef" | "nodes">;

/**
 * What has come and gone since the map was stored. Undefined when it shows everything, and without
 * a map. What was left out of it then was left out on purpose.
 */
export async function findMapGap(
  root: string,
  { mappedRef, nodes }: Mapped,
  head: string,
): Promise<MapGap | undefined> {
  if (!mappedRef || !head || mappedRef === head) return undefined;
  const changes = await compare(root, mappedRef, head);
  if (!changes) return undefined;
  const isShown = matcherOf(nodes.flatMap(({ expectedFiles }) => expectedFiles));
  const files = changes
    .filter(({ file, status }) => status === "A" && isFeatureCode(file) && !isShown(file))
    .map(({ file }) => file);

  // What a branch without that work lacks is no change, and nobody should take it off the map.
  if (await isDrawnElsewhere(root, mappedRef, head)) {
    return files.length > 0 ? { files, gone: [], changed: [] } : undefined;
  }

  const parts = nodes
    .filter(({ existing }) => existing)
    .map(({ id, expectedFiles }) => {
      const covers = matcherOf(expectedFiles);
      return { id, covers, own: changes.filter(({ file }) => covers(file)) };
    });
  const hasLost = parts.filter(({ own }) => own.some(({ status }) => status === "D"));
  const left = hasLost.length > 0 ? [...(await listFilesAt(root, head))] : [];
  const gone = hasLost.filter(({ covers }) => !left.some(covers)).map(({ id }) => id);
  const changed = parts
    .filter(({ id, own }) => {
      return !gone.includes(id) && own.reduce((sum, { lines }) => sum + lines, 0) >= MANY_LINES;
    })
    .map(({ id }) => id);
  return files.length + gone.length + changed.length > 0 ? { files, gone, changed } : undefined;
}

/**
 * The files that are not what they were when the map was drawn, committed or not. Undefined when
 * nobody can tell.
 */
export async function listSinceMap(
  root: string,
  { mappedRef }: Pick<Blueprint, "mappedRef">,
): Promise<string[] | undefined> {
  if (!mappedRef) return [];
  const answers = await Promise.all([
    askGit(root, ["diff", "--name-only", "--no-renames", "--relative", "-z", mappedRef]),
    askGit(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  if (answers.some(({ exitCode }) => exitCode !== 0)) return undefined;
  return answers.flatMap(({ stdout }) => stdout.split("\0").filter(Boolean));
}
