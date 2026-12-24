import { type CodeState, contentOf, listDifferent, readCode, readCommitted } from "./codeHash.js";
import { getHeadSha } from "./gitInspector.js";
import type { OwnerRecords } from "./ownerVerdicts.js";
import type { BlueprintNode, CodeMoment } from "./schema.js";

/** More than anybody changes before the owner looks at it. */
const MAX_FILES = 300;

type Files = ReadonlyMap<string, string>;

/** What a commit holds in the project folder, in the form of `CodeState.files`. */
async function readProject(root: string, commit: string, { prefix }: CodeState): Promise<Files> {
  const files = await readCommitted(root, commit);
  if (prefix === "") return files;
  const own = [...files].filter(([file]) => file.startsWith(prefix));
  return new Map(own.map(([file, id]) => [file.slice(prefix.length), id]));
}

/** The code as it is now. Undefined without any commit, or where too much differs from it. */
export async function noteMoment(root: string): Promise<CodeMoment | undefined> {
  try {
    const commit = await getHeadSha(root);
    const code = await readCode(root);
    if (!code) return undefined;
    const files = listDifferent(await readProject(root, commit, code), code.files);
    return Object.keys(files).length > MAX_FILES ? undefined : { commit, files };
  } catch {
    return undefined;
  }
}

/**
 * The files that are not what they were then, wherever that came from: a commit, a stash, another
 * branch. Once git has thrown the commit away, only those that were stored can tell.
 */
export async function listChangedSince(
  root: string,
  { commit, files }: CodeMoment,
  code: CodeState,
): Promise<string[]> {
  const stored = Object.entries(files);
  const committed = await readProject(root, commit, code).catch(() => undefined);
  if (committed) {
    return Object.keys(listDifferent(new Map([...committed, ...stored]), code.files));
  }
  return stored.flatMap(([file, id]) => (contentOf(code.files, file) === id ? [] : [file]));
}

/**
 * Those that somebody has to look back to: of what the owner sent back, and of answers they changed.
 * Not once they accepted the work since, and not as long as nobody has begun it.
 */
export function listOpenMoments(
  { blueprint, review, openAnswers }: OwnerRecords,
  hasWork: (node: BlueprintNode) => boolean,
): CodeMoment[] {
  const { nodeSignoffs = [], decisions = [] } = review ?? {};
  const nodes = new Map(blueprint.nodes.map((node) => [node.id, node]));
  const verdicts = new Map(nodeSignoffs.map((item) => [item.nodeId, item]));
  const isOpen = (nodeId: string, at = "") => {
    const [node, verdict] = [nodes.get(nodeId), verdicts.get(nodeId)];
    if (verdict?.action === "accepted") return !(Date.parse(verdict.updatedAt) > Date.parse(at));
    return node !== undefined && Boolean(verdict ?? node.iterationId ?? hasWork(node));
  };
  const answers = [...decisions.map((item) => ({ ...item, at: item.decidedAt })), ...openAnswers];
  const open = answers.filter(({ code, nodeId, at }) => code && isOpen(nodeId, at));
  return [...new Set([...nodeSignoffs, ...open].flatMap(({ code }) => code ?? []))];
}
