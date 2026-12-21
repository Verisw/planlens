import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { buildGitAutoBlueprint } from "./gitAutoBlueprint.js";
import { getBranchMergeBase, inspectGit } from "./gitInspector.js";
import { scanChangedFiles } from "./honestyScanner.js";
import { parseMarkdownPlan } from "./markdownFallback.js";
import { type ProofVerification, reconcileState, type WorkbenchSnapshot } from "./reconciler.js";
import { loadRequests } from "./runners.js";
import {
  type Blueprint,
  type EvidenceFile,
  type ReviewFile,
  validateBlueprint,
  validateEvidence,
  validateReview,
} from "./schema.js";

export const FALLBACK_PLAN_CANDIDATES = [
  "docs/plan.md",
  "PLAN.md",
  "plan.md",
  "docs/PLAN.md",
  ".planlens/plan.md",
];

const AUTO_PLAN_DIRS = ["docs/superpowers/plans", "docs/plans"];
const AUTO_SPEC_DIRS = ["docs/superpowers/specs", "docs/specs"];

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

function findNewestMarkdownPlan(
  cwd: string,
  dirs: readonly string[] = AUTO_PLAN_DIRS,
): { fullPath: string; relPath: string } | null {
  let best: { fullPath: string; relPath: string; mtimeMs: number } | null = null;

  for (const relDir of dirs) {
    const dirPath = path.join(cwd, relDir);
    let entries: string[];
    try {
      entries = readdirSync(dirPath);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.toLowerCase().endsWith(".md")) continue;
      const fullPath = path.join(dirPath, entry);
      try {
        const stats = statSync(fullPath);
        if (!stats.isFile()) continue;
        if (!best || stats.mtimeMs > best.mtimeMs) {
          best = {
            fullPath,
            relPath: path.posix.join(relDir, entry),
            mtimeMs: stats.mtimeMs,
          };
        }
      } catch {
        // Skip unreadable entry
      }
    }
  }

  return best ? { fullPath: best.fullPath, relPath: best.relPath } : null;
}

function stripLineAnchor(source: string): string {
  return source
    .trim()
    .replace(/#L\d+(?:-L?\d+)?$/i, "")
    .replace(/:\d+(?:[-:]\d+)?$/, "");
}

function verifyProofProvenance(
  cwd: string,
  blueprint: Blueprint,
  evidence: EvidenceFile,
): Map<string, ProofVerification[]> {
  const result = new Map<string, ProofVerification[]>();
  const passingRunsById = new Map(
    evidence.runs.filter((r) => r.exitCode === 0).map((r) => [r.id, r]),
  );
  const root = path.resolve(cwd);

  for (const node of blueprint.nodes) {
    if (!node.behaviorProofs || node.behaviorProofs.length === 0) continue;
    const verifications: ProofVerification[] = node.behaviorProofs.map((proof) => {
      if (proof.evidenceRunId && passingRunsById.has(proof.evidenceRunId)) {
        return {
          status: "verified_evidence",
          matchedEvidenceId: proof.evidenceRunId,
          ...(proof.source ? { resolvedSource: proof.source } : {}),
        };
      }
      if (proof.source && proof.source.trim().length > 0) {
        const rel = stripLineAnchor(proof.source);
        const resolved = path.resolve(root, rel);
        const inside =
          resolved === root ||
          (!path.relative(root, resolved).startsWith("..") &&
            !path.isAbsolute(path.relative(root, resolved)));
        if (inside && rel.length > 0 && existsSync(resolved)) {
          return {
            status: "source_exists",
            resolvedSource: proof.source,
          };
        }
      }
      return {
        status: "unverified_claim",
        ...(proof.source ? { resolvedSource: proof.source } : {}),
      };
    });
    result.set(node.id, verifications);
  }
  return result;
}

export function loadBlueprintFromDisk(cwd: string, planPath?: string): Blueprint {
  if (planPath !== undefined && planPath.trim().length > 0) {
    const resolved = path.isAbsolute(planPath) ? planPath : path.resolve(cwd, planPath);
    const raw = readTextIfPresent(resolved);
    if (raw === null) {
      throw new WorkspaceFileError("ENOENT", planPath, `Plan file not found: ${planPath}`);
    }
    if (resolved.endsWith(".json")) {
      const bp = parseAndValidate(raw, planPath, validateBlueprint);
      return {
        ...bp,
        source: bp.source ?? "blueprint-json",
        sourcePath: bp.sourcePath ?? planPath,
      };
    }
    return parseMarkdownPlan(raw, { sourcePath: planPath });
  }

  const blueprintJsonPath = path.join(cwd, ".planlens", "blueprint.json");
  const blueprintRaw = readTextIfPresent(blueprintJsonPath);
  if (blueprintRaw !== null) {
    const bp = parseAndValidate(blueprintRaw, ".planlens/blueprint.json", validateBlueprint);
    return {
      ...bp,
      source: bp.source ?? "blueprint-json",
      sourcePath: bp.sourcePath ?? ".planlens/blueprint.json",
    };
  }

  const newestPlan = findNewestMarkdownPlan(cwd, AUTO_PLAN_DIRS);
  if (newestPlan) {
    const raw = readTextIfPresent(newestPlan.fullPath);
    if (raw !== null) {
      return parseMarkdownPlan(raw, { sourcePath: newestPlan.relPath });
    }
  }

  for (const candidate of FALLBACK_PLAN_CANDIDATES) {
    const fullPath = path.join(cwd, candidate);
    const raw = readTextIfPresent(fullPath);
    if (raw !== null) {
      return parseMarkdownPlan(raw, { sourcePath: candidate });
    }
  }

  const newestSpec = findNewestMarkdownPlan(cwd, AUTO_SPEC_DIRS);
  if (newestSpec) {
    const raw = readTextIfPresent(newestSpec.fullPath);
    if (raw !== null) {
      return parseMarkdownPlan(raw, { sourcePath: newestSpec.relPath });
    }
  }

  return {
    version: "1",
    title: path.basename(cwd) || "Project",
    source: "markdown-fallback",
    nodes: [],
    edges: [],
  };
}

export function loadStrictBlueprint(cwd: string): Blueprint {
  const blueprintJsonPath = path.join(cwd, ".planlens", "blueprint.json");
  const raw = readTextIfPresent(blueprintJsonPath);
  if (raw === null) {
    throw new WorkspaceFileError(
      "ENOENT",
      ".planlens/blueprint.json",
      'No .planlens/blueprint.json found. Run "planlens init" first.',
    );
  }
  return parseAndValidate(raw, ".planlens/blueprint.json", validateBlueprint);
}

export function loadReviewFromDisk(cwd: string): ReviewFile | null {
  const reviewPath = path.join(cwd, ".planlens", "review.json");
  const raw = readTextIfPresent(reviewPath);
  if (raw === null) {
    return null;
  }
  return parseAndValidate(raw, ".planlens/review.json", validateReview);
}

export function loadEvidenceFromDisk(cwd: string): EvidenceFile {
  const evidencePath = path.join(cwd, ".planlens", "evidence.json");
  const raw = readTextIfPresent(evidencePath);
  if (raw === null) {
    return { runs: [] };
  }
  return parseAndValidate(raw, ".planlens/evidence.json", validateEvidence);
}

export async function loadEffectiveBlueprint(cwd: string, planPath?: string): Promise<Blueprint> {
  let blueprint = loadBlueprintFromDisk(cwd, planPath);
  if (blueprint.nodes.length > 0) {
    return blueprint;
  }
  const effectiveBaseRef = blueprint.baseRef ?? (await getBranchMergeBase(cwd));
  const git = await inspectGit(cwd, effectiveBaseRef);
  const nonInternalFiles = git.files.filter((f) => {
    const norm = f.path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
    return norm !== ".planlens" && !norm.startsWith(".planlens/");
  });
  if (nonInternalFiles.length > 0) {
    blueprint = buildGitAutoBlueprint(git, cwd);
  }
  return blueprint;
}

export async function loadWorkspaceSnapshot(
  cwd: string,
  opts?: { planPath?: string; readonly?: boolean },
): Promise<WorkbenchSnapshot> {
  let blueprint = loadBlueprintFromDisk(cwd, opts?.planPath);
  const effectiveBaseRef = blueprint.baseRef ?? (await getBranchMergeBase(cwd));
  const git = await inspectGit(cwd, effectiveBaseRef);
  const findings = git.isGitRepo ? await scanChangedFiles(cwd, git.files, git.baseRef) : [];

  const nonInternalFiles = git.files.filter((f) => {
    const norm = f.path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
    return norm !== ".planlens" && !norm.startsWith(".planlens/");
  });
  if (blueprint.nodes.length === 0 && nonInternalFiles.length > 0) {
    blueprint = buildGitAutoBlueprint(git, cwd);
  }

  const review = loadReviewFromDisk(cwd);
  const evidence = loadEvidenceFromDisk(cwd);
  const requests = loadRequests(cwd);

  const snapshot = reconcileState({
    blueprint,
    review,
    evidence,
    git,
    findings,
    requests,
    mode: { demo: false, readonly: opts?.readonly ?? false },
  });

  const proofMap = verifyProofProvenance(cwd, blueprint, evidence);
  for (const node of snapshot.nodes) {
    const verifications = proofMap.get(node.id);
    if (verifications) {
      node.proofVerifications = verifications;
    }
  }

  return snapshot;
}
