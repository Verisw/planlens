import { readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type Attention, listAttention } from "./attention.js";
import { guardKeyOf } from "./attribution.js";
import { listFiles, listFilesAt } from "./baseline.js";
import { type CardsView, needsFileList, viewCards } from "./cards.js";
import { type CodeState, hashCovered, hashFile, identifySetup, readCode } from "./codeHash.js";
import { listChangedSince, listOpenMoments } from "./codeMoment.js";
import { loadProjectContextConfig } from "./contextManager.js";
import { deadEndsAmong } from "./deadEnds.js";
import { isSetUpAnew } from "./exampleResults.js";
import { loadExampleViews } from "./exampleViews.js";
import { withFileLock } from "./fileStore.js";
import {
  type GitSnapshot,
  getBranchMergeBase,
  inspectGit,
  readAddedLines,
} from "./gitInspector.js";
import { matcherOf, matchGlob } from "./glob.js";
import { scanChangedFiles } from "./honestyScanner.js";
import { isFromRepository, ownRecords, readJournal } from "./journal.js";
import { hasRunHere, mayRunUnattended } from "./knownCommands.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { findOpenCode, listSinceMap } from "./mapGap.js";
import { parseMarkdownPlan } from "./markdownFallback.js";
import { findElsewhere } from "./milestoneBranches.js";
import { type Brought, checkOwnerRecords, NOTHING_BROUGHT, splitReview } from "./ownerVerdicts.js";
import { readKept, readMisses } from "./passNotes.js";
import { reconcileState, type WorkbenchSnapshot } from "./reconciler.js";
import { scanRules } from "./ruleScan.js";
import { deriveRules } from "./rules.js";
import { loadOwnRequests, loadRequests } from "./runners.js";
import {
  atomicWriteJson,
  type Blueprint,
  type BlueprintNode,
  type EvidenceFile,
  type EvidenceRun,
  type ReviewFile,
  validateBlueprint,
  validateEvidence,
  validateReview,
} from "./schema.js";
import { redactSecrets } from "./secretPatterns.js";

/** The only plan in Markdown that counts by itself. Any other has to be named, see `cli.ts`. */
const OWN_MARKDOWN_PLAN = ".planlens/plan.md";

export class WorkspaceFileError extends Error {
  readonly code: "ENOENT" | "INVALID";
  readonly filePath: string;

  constructor(code: "ENOENT" | "INVALID", filePath: string, message: string) {
    super(message);
    this.name = "WorkspaceFileError";
    this.code = code;
    this.filePath = filePath;
  }
}

function readTextIfPresent(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

function parseAndValidate<T>(
  raw: string,
  displayPath: string,
  validator: (value: unknown) => T,
): T {
  try {
    const parsed: unknown = JSON.parse(raw);
    return validator(parsed);
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new WorkspaceFileError("INVALID", displayPath, `Invalid ${displayPath}: ${detail}`);
  }
}

/** What `planlens init` used to put into every new plan. */
const STARTER: BlueprintNode = {
  id: "initial-task",
  title: "Initial Task",
  summary: "Replace this starter node with your real implementation steps",
  expectedFiles: ["src/**"],
  assumptions: [
    {
      id: "a-scope",
      statement: "Keep changes strictly within expectedFiles listed above",
      risk: "medium",
      options: ["Keep strict scope boundary", "Allow related refactors if needed"],
      recommended: "Keep strict scope boundary",
    },
  ],
};

/** As long as nobody touched that milestone, nobody planned it: it would claim all of `src/`. */
export function withoutStarter(plan: Blueprint): Blueprint {
  const nodes = plan.nodes.filter((node) => !isDeepStrictEqual(node, STARTER));
  if (nodes.length === plan.nodes.length) return plan;
  const edges = plan.edges.filter(({ from, to }) => from !== STARTER.id && to !== STARTER.id);
  return { ...plan, nodes, edges };
}

/** Where the work began, as far as the project's own plan says so. */
function findBaseRef(cwd: string): string | undefined {
  try {
    return findBlueprint(cwd)?.baseRef;
  } catch {
    // Another plan was named, so that this one cannot be read says nothing about it.
    return undefined;
  }
}

function findBlueprint(cwd: string, planPath?: string): Blueprint | undefined {
  if (planPath !== undefined && planPath.trim().length > 0) {
    const resolved = path.isAbsolute(planPath) ? planPath : path.resolve(cwd, planPath);
    const raw = readTextIfPresent(resolved);
    if (raw === null) {
      throw new WorkspaceFileError("ENOENT", planPath, `Plan file not found: ${planPath}`);
    }
    if (resolved.endsWith(".json")) {
      const bp = withoutStarter(parseAndValidate(raw, planPath, validateBlueprint));
      return {
        ...bp,
        source: bp.source ?? "blueprint-json",
        sourcePath: bp.sourcePath ?? planPath,
      };
    }
    return parseMarkdownPlan(raw, { sourcePath: planPath, baseRef: findBaseRef(cwd) });
  }

  const blueprintJsonPath = path.join(cwd, ".planlens", "blueprint.json");
  const blueprintRaw = readTextIfPresent(blueprintJsonPath);
  if (blueprintRaw !== null) {
    const bp = withoutStarter(
      parseAndValidate(blueprintRaw, ".planlens/blueprint.json", validateBlueprint),
    );
    return {
      ...bp,
      source: bp.source ?? "blueprint-json",
      sourcePath: bp.sourcePath ?? ".planlens/blueprint.json",
    };
  }

  const ownPlan = readTextIfPresent(path.join(cwd, OWN_MARKDOWN_PLAN));
  if (ownPlan === null) return undefined;
  return parseMarkdownPlan(ownPlan, { sourcePath: OWN_MARKDOWN_PLAN });
}

/** The plan in force: the one that is named, or the project's own. Without any, an empty one. */
export function loadBlueprintFromDisk(cwd: string, planPath?: string): Blueprint {
  return (
    findBlueprint(cwd, planPath) ?? {
      version: "1",
      title: path.basename(cwd) || "Project",
      source: "markdown-fallback",
      nodes: [],
      edges: [],
    }
  );
}

/** The same for work that needs one. */
export function loadStrictBlueprint(cwd: string, planPath?: string): Blueprint {
  const plan = findBlueprint(cwd, planPath);
  if (plan) return plan;
  throw new WorkspaceFileError(
    "ENOENT",
    ".planlens/blueprint.json",
    'No .planlens/blueprint.json found. Run "planlens init" first.',
  );
}

type Fields = Record<string, unknown>;

/** `stored` with what differs between `before` and `after`; everything else stays as stored. */
function applyChanges(stored: object, before: object, after: object): Fields {
  const result: Fields = { ...stored };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const value = (after as Fields)[key];
    if (isDeepStrictEqual((before as Fields)[key], value)) continue;
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  return result;
}

/** Changes the plan file. What `change` leaves alone stays as the file has it, known or not. */
export function updateBlueprintFile(
  cwd: string,
  change: (current: Blueprint) => Blueprint,
  fallback?: Blueprint,
): Blueprint {
  const file = path.join(cwd, ".planlens", "blueprint.json");
  return withFileLock(file, () => {
    const raw = readTextIfPresent(file);
    if (raw === null) {
      const next = validateBlueprint(change(structuredClone(fallback ?? loadStrictBlueprint(cwd))));
      atomicWriteJson(file, next);
      return next;
    }
    const current = parseAndValidate(raw, ".planlens/blueprint.json", validateBlueprint);
    const next = change(structuredClone(current));
    const stored = JSON.parse(raw) as Fields & { nodes: object[] };
    const merged = applyChanges(stored, current, next);
    if (!isDeepStrictEqual(current.nodes, next.nodes)) {
      // Validation keeps the order, so a milestone and its stored form share an index.
      const known = new Map(
        current.nodes.map((node, i) => [node.id, { node, asStored: stored.nodes[i] as object }]),
      );
      merged.nodes = next.nodes.map((node) => {
        const old = known.get(node.id);
        return old ? applyChanges(old.asStored, old.node, node) : node;
      });
    }
    const valid = validateBlueprint(merged);
    atomicWriteJson(file, merged);
    return valid;
  });
}

/** What the owner answered and accepted, as far as the file can speak for them, and the rest. */
export function readReviewFile(cwd: string): { review: ReviewFile | null; brought: Brought } {
  const reviewPath = path.join(cwd, ".planlens", "review.json");
  const raw = readTextIfPresent(reviewPath);
  if (raw === null) return { review: null, brought: NOTHING_BROUGHT };
  const review = parseAndValidate(raw, ".planlens/review.json", validateReview);
  return isFromRepository(cwd, reviewPath)
    ? splitReview(review, readJournal(cwd).events)
    : { review, brought: NOTHING_BROUGHT };
}

export const loadReviewFromDisk = (cwd: string): ReviewFile | null => readReviewFile(cwd).review;

/** Whether a result can have come from this computer: its command ran here, and not tomorrow. */
function ranHere(cwd: string): (run: EvidenceRun) => boolean {
  const known = new Map<string, boolean>();
  const now = Date.now();
  return ({ cmd, finishedAt }) => {
    if (!known.has(cmd)) known.set(cmd, hasRunHere(cwd, cmd));
    return known.get(cmd) === true && Date.parse(finishedAt) <= now;
  };
}

/** `foreign`: results that came with the repository and say nothing here. They stay in the file. */
export function loadEvidenceFromDisk(cwd: string): EvidenceFile & { foreign: EvidenceRun[] } {
  const evidencePath = path.join(cwd, ".planlens", "evidence.json");
  const raw = readTextIfPresent(evidencePath);
  if (raw === null) {
    return { runs: [], foreign: [] };
  }
  const { runs } = parseAndValidate(raw, ".planlens/evidence.json", validateEvidence);
  const counts = isFromRepository(cwd, evidencePath) ? ranHere(cwd) : () => true;
  return { runs: runs.filter(counts), foreign: runs.filter((run) => !counts(run)) };
}

/** Examples as they stand, and the code if anything has to be compared with it: reading it is slow. */
async function readExamples(
  cwd: string,
  options: { locale: "zh" | "en"; planPath?: string; isReadonly: boolean; code?: CodeState },
  isCodeNeeded: boolean,
) {
  const { views, code = options.code, gap } = await loadExampleViews(cwd, options);
  const read = () => (isCodeNeeded ? readCode(cwd) : undefined);
  return { examples: views, code: code ?? (await read()), gap };
}

/**
 * What was there when the map was drawn, by id: parts in use, and open ones with code of their own.
 * Anybody can write into the plan that something exists, and new work would never be looked at.
 */
export async function findParts(
  cwd: string,
  { nodes, mappedRef }: Blueprint,
  { isGitRepo, baseRef }: Pick<GitSnapshot, "isGitRepo" | "baseRef">,
): Promise<{ existing: ReadonlySet<string>; begun: ReadonlySet<string> }> {
  const claimed = nodes.filter(({ existing }) => existing);
  const open = nodes.filter(({ existing }) => existing === false);
  if (claimed.length + open.length === 0) return { existing: new Set(), begun: new Set() };
  // Without git, or without that commit, nobody can tell.
  const drawnFrom = mappedRef ?? baseRef;
  const files = isGitRepo ? await listFilesAt(cwd, drawnFrom).catch(() => undefined) : undefined;
  const isThere = ({ expectedFiles }: BlueprintNode) =>
    !files || [...files].some(matcherOf(expectedFiles));
  const hasCode = findOpenCode(nodes, files ?? (await listFiles(cwd)));
  const isBelieved = ({ missing, expectedFiles }: BlueprintNode) =>
    !isGitRepo && missing !== undefined && expectedFiles.length > 0;
  return {
    existing: new Set(claimed.filter(isThere).map(({ id }) => id)),
    begun: new Set(open.filter((it) => hasCode(it) || isBelieved(it)).map(({ id }) => id)),
  };
}

/** A project as it stands, with what follows from all of it together. */
export interface ProjectSnapshot extends WorkbenchSnapshot {
  attention: Attention;
  cards: CardsView;
}

export async function loadWorkspaceSnapshot(
  cwd: string,
  opts: {
    planPath?: string;
    readonly?: boolean;
    /** The explanations of examples are texts, and so are decisions that count as rules. */
    locale?: "zh" | "en";
    /** From a caller that has just read it. */
    code?: CodeState;
    /** For a brief, which tells nothing of what was written into finished parts: that can be a lot. */
    isBrief?: boolean;
  } = {},
): Promise<ProjectSnapshot> {
  const { planPath, readonly = false, locale = "zh", isBrief = false } = opts;
  const blueprint = loadBlueprintFromDisk(cwd, planPath);
  const evidence = loadEvidenceFromDisk(cwd);
  const planned = new Set<string | undefined>(blueprint.nodes.map(({ id }) => id));
  const misses = readMisses(cwd);
  const isCompared = ({ nodeId, ownId, codeId }: EvidenceRun) =>
    (ownId ?? codeId) !== undefined && planned.has(nodeId);
  const { events, entries } = readJournal(cwd);
  const { review, brought } = readReviewFile(cwd);
  const records = checkOwnerRecords(cwd, { blueprint, review, runs: evidence.runs }, events);
  const git = await inspectGit(cwd, blueprint.baseRef ?? (await getBranchMergeBase(cwd)));
  const { existing, begun } = await findParts(cwd, blueprint, git);
  // The plan can have begun long before the map was drawn.
  const { mappedRef } = blueprint;
  const isDrawnLater = existing.size > 0 && mappedRef !== undefined && mappedRef !== git.baseRef;
  const sinceMap = isDrawnLater ? await listSinceMap(cwd, blueprint) : undefined;
  const hasChanges = ({ expectedFiles }: BlueprintNode) =>
    git.files.some(({ path: file }) => expectedFiles.some((it) => matchGlob(it, file)));
  const hasRun = ({ id }: BlueprintNode) => evidence.runs.some(({ nodeId }) => nodeId === id);
  const moments = listOpenMoments(records, (node) => hasRun(node) || hasChanges(node));

  const isCodeNeeded =
    Object.keys(misses).length + moments.length > 0 || evidence.runs.some(isCompared);
  const options = { locale, planPath, isReadonly: readonly, code: opts.code };
  const { examples, code, gap } = await readExamples(cwd, options, isCodeNeeded);
  const sentBack = new Set(
    (review?.nodeSignoffs ?? []).flatMap((it) => (it.action === "rework" ? it.nodeId : [])),
  );
  const isOfOpenPart = matcherOf(
    blueprint.nodes
      .filter((it) => sentBack.has(it.id) || !(it.existing || it.iterationId))
      .flatMap(({ expectedFiles }) => expectedFiles),
  );
  const toRead = isBrief ? git.files.filter((file) => isOfOpenPart(file.path)) : git.files;
  const added = git.isGitRepo ? await readAddedLines(cwd, toRead, git.baseRef) : new Map();
  const findings = await scanChangedFiles(cwd, added);

  const changes = await Promise.all(
    moments.map((then) => code && listChangedSince(cwd, then, code)),
  );
  const changedSince = new Map(moments.map((then, i) => [then, changes[i]]));

  const ofFile = (file: string) => hashFile(cwd, file);
  const ofCovered = code && ((patterns: string[]) => hashCovered(code, patterns));
  const elsewhere = await findElsewhere(cwd, records, {
    runs: evidence.runs,
    hasChanges,
    readCode: async () => code ?? readCode(cwd),
    mayNote: !readonly,
  });
  const isSetUpHere = Object.values(misses).some(({ setupId }) => setupId !== undefined);
  const setupId = code && isSetUpHere ? identifySetup(code) : undefined;
  const missOf = ({ id, expectedFiles }: BlueprintNode) => {
    const { codeId, ownId, names, ...miss } = misses[guardKeyOf(id)] ?? {};
    const isTried = Boolean(ownId) && ownId === ofCovered?.(expectedFiles);
    if (elsewhere.has(id)) return { isTried };
    if (isSetUpAnew(miss, setupId)) return { isSetUpAnew: true };
    return codeId !== undefined && codeId === code?.id ? { lacks: names } : {};
  };

  const isKept = await readKept(cwd);
  const snapshot = reconcileState({
    ...records,
    brought: brought.nodeSignoffs,
    wasThere: ({ id }) => existing.has(id),
    hadCode: ({ id }) => begun.has(id),
    ...(sinceMap ? { sinceMap: new Set(sinceMap) } : {}),
    isKept: ({ id, expectedFiles }) => isKept(guardKeyOf(id), expectedFiles),
    elsewhere,
    missOf,
    evidence,
    git,
    findings,
    requests: loadRequests(cwd),
    mode: { demo: false, readonly },
    examples,
    mayRunByItself: (cmd) => mayRunUnattended(cwd, cmd),
    hashFile: ofFile,
    hashCovered: ofCovered,
    codeId: code?.id,
    changedSince: (then) => changedSince.get(then),
    asStored: (cmd) => redactSecrets(maskKnownSecrets(cwd, cmd)),
  });

  const rules = deriveRules({
    events,
    ownEvents: ownRecords(cwd, events),
    invariants: loadProjectContextConfig(cwd).invariants,
    blueprint: records.blueprint,
    review: records.review,
    locale,
  });
  const violations = git.isGitRepo ? scanRules(cwd, rules, added) : [];
  if (violations.length > 0) snapshot.ruleViolations = violations;
  for (const node of snapshot.nodes) {
    const own = violations.filter((item) =>
      node.matchedFiles.some((file) => file.path === item.path),
    );
    if (own.length > 0) node.ruleViolations = own;
  }

  const deadEnds = deadEndsAmong(entries);
  const known = { ...snapshot, rules, events, deadEnds, requests: loadOwnRequests(cwd) };
  const listAll = async () => (code ? [...code.files.keys()] : [...(await listFiles(cwd))]);
  return {
    ...snapshot,
    ...(gap ? { codeGap: gap } : {}),
    attention: listAttention(known),
    cards: viewCards(known, needsFileList(known) ? await listAll() : []),
  };
}
