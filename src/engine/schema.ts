import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export type RiskLevel = "low" | "medium" | "high";

export interface OptionImpact {
  option: string;
  summary: string;
  behaviorBefore?: string;
  behaviorAfter: string;
  affectedNodeIds?: string[];
  pros?: string[];
  cons?: string[];
  extraFiles?: string[];
}

export interface Assumption {
  id: string;
  statement: string;
  risk: RiskLevel;
  options?: string[];
  recommended?: string;
  optionDetails?: OptionImpact[];
}

export interface ConcreteExample {
  input: string;
  output: string;
}

export interface BehaviorProof {
  label: string;
  kind: "io" | "command" | "config" | "preview";
  before?: string;
  after: string;
  source?: string;
  evidenceRunId?: string;
}

export interface TryItPreset {
  label: string;
  input: string;
  expectedHint?: string;
}

export interface TryItSpec {
  label: string;
  description?: string;
  cmd: string;
  presets?: TryItPreset[];
  inputPlaceholder?: string;
}

export type NodeOriginKind = "goal" | "decision" | "requirement" | "dependency";

export interface NodeOrigin {
  kind: NodeOriginKind;
  reason: string;
  createdAt?: string;
  sourceRef?: string;
}

export interface BlueprintIteration {
  id: string;
  label: string;
  commitSha?: string;
  deliveredAt: string;
  nodeIds: string[];
  summary?: string;
}

export interface BlueprintNode {
  id: string;
  title: string;
  summary: string;
  iterationId?: string;
  /**
   * Only for parts of a map, see `projectMap.ts`. true: it was in use before the plan began, so
   * nobody has to accept it, but it must keep working. false: nobody can use it yet.
   */
  existing?: boolean;
  /** Only for a part nobody can use yet: what is still missing, or what it waits for. */
  missing?: string;
  origin?: NodeOrigin;
  concreteExample?: ConcreteExample;
  behaviorDeltas?: string[];
  behaviorProofs?: BehaviorProof[];
  tryIt?: TryItSpec;
  expectedFiles: string[];
  verifyCmd?: string;
  /** Only for what no command can tell: what the owner does to see it, and what should come out. */
  look?: string[];
  assumptions?: Assumption[];
}

export interface BlueprintEdge {
  from: string;
  to: string;
  label?: string;
  rationale?: string;
}

export interface Blueprint {
  version: string;
  title: string;
  goal?: string;
  baseRef?: string;
  createdAt?: string;
  source?: "blueprint-json" | "markdown-fallback" | "git-auto";
  sourcePath?: string;
  nodes: BlueprintNode[];
  edges: BlueprintEdge[];
  iterations?: BlueprintIteration[];
  /** When `planlens map` last stored what the project already has, and the commit it was read from. */
  mappedAt?: string;
  mappedRef?: string;
}

export type ReviewAction = "approve" | "override" | "reject";

export type NodeSignoffAction = "accepted" | "rework";

/** The code at one moment, so that anybody can tell later what changed since. */
export interface CodeMoment {
  /** The commit that was checked out. */
  commit: string;
  /** Git's id of the content of every file that differed from it, by path; empty when it was gone. */
  files: Record<string, string>;
}

export interface NodeSignoff {
  nodeId: string;
  action: NodeSignoffAction;
  note?: string;
  /** Whether the note keeps applying or was about this delivery only. */
  noteScope?: "standing" | "once";
  updatedAt: string;
  /**
   * Content of the milestone's changed files at that time, by path. For work that was sent back also
   * that of `.env` files: as long as all of it is the same, nothing was done about it.
   */
  files?: Record<string, string>;
  /** For work that was sent back: all of the code then. `files` only holds the `.env` files if so. */
  code?: CodeMoment;
  /** The project history holds this acceptance. Never read from the file, which anyone can edit. */
  isRecorded?: true;
}

export type ReviewOverallStatus = "pending_review" | "approved" | "changes_requested";

export interface ReviewDecision {
  assumptionId: string;
  nodeId: string;
  statementHash: string;
  action: ReviewAction;
  selectedOption?: string;
  note?: string;
  /** When this exact choice was first made; absent on files written by older versions. */
  decidedAt?: string;
  /** For a choice that asks for a change: what was there at that time, as in `NodeSignoff`. */
  files?: Record<string, string>;
  code?: CodeMoment;
}

export interface ReviewFile {
  blueprintVersion: string;
  reviewedAt: string;
  overallStatus: ReviewOverallStatus;
  decisions: ReviewDecision[];
  nodeSignoffs?: NodeSignoff[];
  generalNotes?: string;
}

export interface EvidenceRun {
  id: string;
  nodeId?: string;
  cmd: string;
  exitCode: number;
  durationMs: number;
  finishedAt: string;
  gitHead?: string;
  outputTail: string;
  /**
   * Content of the milestone's changed files that this result covers, by path. This and the two ids
   * below are dropped once other results speak for the milestone, see `pickResult`.
   */
  files?: Record<string, string>;
  /**
   * Content of all files of the milestone, kept when `files` names none. What was part of the base
   * then can change and become part of it again without ever being listed.
   */
  ownId?: string;
  /** `CodeState.id` of code that failed: any file can be the reason. */
  codeId?: string;
  /** Content of the whole repository, kept only when the command left it unchanged. */
  treeHash?: string;
  /** Passed only when it ran again right after a failure. */
  unstable?: true;
}

export interface EvidenceFile {
  runs: EvidenceRun[];
}

const ORIGIN_KINDS = new Set<NodeOriginKind>(["goal", "decision", "requirement", "dependency"]);

const RISK_LEVELS = new Set<RiskLevel>(["low", "medium", "high"]);
const REVIEW_ACTIONS = new Set<ReviewAction>(["approve", "override", "reject"]);
const REVIEW_STATUSES = new Set<ReviewOverallStatus>([
  "pending_review",
  "approved",
  "changes_requested",
]);
const BLUEPRINT_SOURCES = new Set<"blueprint-json" | "markdown-fallback" | "git-auto">([
  "blueprint-json",
  "markdown-fallback",
  "git-auto",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Invalid ${field}: expected non-empty string`);
  }
  return value;
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`Invalid ${field}: expected string`);
  }
  return value;
}

function assertOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  return assertString(value, field);
}

function assertStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    throw new Error(`Invalid ${field}: expected array of strings`);
  }
  return value.map((item, idx) => assertString(item, `${field}[${idx}]`));
}

export function hashStatement(text: string): string {
  const normalized = text.trim().replace(/\s+/g, " ").toLowerCase();
  return createHash("sha256").update(normalized, "utf8").digest("hex").slice(0, 8);
}

export function validateBlueprint(raw: unknown): Blueprint {
  if (!isRecord(raw)) {
    throw new Error("Invalid blueprint: expected object");
  }

  const version = assertNonEmptyString(raw.version, "version");
  const title = assertNonEmptyString(raw.title, "title");
  const goal = assertOptionalString(raw.goal, "goal");
  const baseRef = assertOptionalString(raw.baseRef, "baseRef");
  const createdAt = assertOptionalString(raw.createdAt, "createdAt");

  let source: Blueprint["source"];
  if (raw.source !== undefined) {
    if (
      typeof raw.source !== "string" ||
      !BLUEPRINT_SOURCES.has(raw.source as "blueprint-json" | "markdown-fallback" | "git-auto")
    ) {
      throw new Error(
        `Invalid source: expected "blueprint-json", "markdown-fallback", or "git-auto"`,
      );
    }
    source = raw.source as Blueprint["source"];
  }
  const sourcePath = assertOptionalString(raw.sourcePath, "sourcePath");
  const mappedAt = assertOptionalString(raw.mappedAt, "mappedAt");
  const mappedRef = assertOptionalString(raw.mappedRef, "mappedRef");

  if (!Array.isArray(raw.nodes)) {
    throw new Error("Invalid nodes: expected array");
  }

  const nodeIds = new Set<string>();
  const assumptionIds = new Set<string>();
  const nodes: BlueprintNode[] = raw.nodes.map((nodeRaw, index) => {
    if (!isRecord(nodeRaw)) {
      throw new Error(`Invalid nodes[${index}]: expected object`);
    }
    const id = assertNonEmptyString(nodeRaw.id, `nodes[${index}].id`);
    if (nodeIds.has(id)) {
      throw new Error(`Duplicate node id: "${id}"`);
    }
    nodeIds.add(id);

    const nodeTitle = assertNonEmptyString(nodeRaw.title, `nodes[${index}].title`);
    const summary = assertString(nodeRaw.summary, `nodes[${index}].summary`);
    const expectedFiles = assertStringArray(nodeRaw.expectedFiles, `nodes[${index}].expectedFiles`);
    const verifyCmd = assertOptionalString(nodeRaw.verifyCmd, `nodes[${index}].verifyCmd`);

    let concreteExample: ConcreteExample | undefined;
    if (nodeRaw.concreteExample !== undefined) {
      if (!isRecord(nodeRaw.concreteExample)) {
        throw new Error(`Invalid nodes[${index}].concreteExample: expected object`);
      }
      concreteExample = {
        input: assertString(nodeRaw.concreteExample.input, `nodes[${index}].concreteExample.input`),
        output: assertString(
          nodeRaw.concreteExample.output,
          `nodes[${index}].concreteExample.output`,
        ),
      };
    }

    let assumptions: Assumption[] | undefined;
    if (nodeRaw.assumptions !== undefined) {
      if (!Array.isArray(nodeRaw.assumptions)) {
        throw new Error(`Invalid nodes[${index}].assumptions: expected array`);
      }
      assumptions = nodeRaw.assumptions.map((aRaw, aIdx) => {
        if (!isRecord(aRaw)) {
          throw new Error(`Invalid nodes[${index}].assumptions[${aIdx}]: expected object`);
        }
        const aId = assertNonEmptyString(aRaw.id, `nodes[${index}].assumptions[${aIdx}].id`);
        if (assumptionIds.has(aId)) {
          throw new Error(`Duplicate assumption id: "${aId}"`);
        }
        assumptionIds.add(aId);

        const statement = assertNonEmptyString(
          aRaw.statement,
          `nodes[${index}].assumptions[${aIdx}].statement`,
        );
        if (typeof aRaw.risk !== "string" || !RISK_LEVELS.has(aRaw.risk as RiskLevel)) {
          throw new Error(
            `Invalid nodes[${index}].assumptions[${aIdx}].risk: expected "low", "medium", or "high"`,
          );
        }
        const options =
          aRaw.options === undefined
            ? undefined
            : assertStringArray(aRaw.options, `nodes[${index}].assumptions[${aIdx}].options`);
        const recommended = assertOptionalString(
          aRaw.recommended,
          `nodes[${index}].assumptions[${aIdx}].recommended`,
        );

        let optionDetails: OptionImpact[] | undefined;
        if (aRaw.optionDetails !== undefined) {
          if (!Array.isArray(aRaw.optionDetails)) {
            throw new Error(
              `Invalid nodes[${index}].assumptions[${aIdx}].optionDetails: expected array`,
            );
          }
          optionDetails = aRaw.optionDetails.map((odRaw, odIdx) => {
            if (!isRecord(odRaw)) {
              throw new Error(
                `Invalid nodes[${index}].assumptions[${aIdx}].optionDetails[${odIdx}]: expected object`,
              );
            }
            const field = `nodes[${index}].assumptions[${aIdx}].optionDetails[${odIdx}]`;
            const od: OptionImpact = {
              option: assertNonEmptyString(odRaw.option, `${field}.option`),
              summary: assertString(odRaw.summary, `${field}.summary`),
              behaviorAfter: assertString(odRaw.behaviorAfter, `${field}.behaviorAfter`),
            };
            const before = assertOptionalString(odRaw.behaviorBefore, `${field}.behaviorBefore`);
            if (before !== undefined) od.behaviorBefore = before;
            if (odRaw.affectedNodeIds !== undefined) {
              od.affectedNodeIds = assertStringArray(
                odRaw.affectedNodeIds,
                `${field}.affectedNodeIds`,
              );
            }
            if (odRaw.pros !== undefined) {
              od.pros = assertStringArray(odRaw.pros, `${field}.pros`);
            }
            if (odRaw.cons !== undefined) {
              od.cons = assertStringArray(odRaw.cons, `${field}.cons`);
            }
            if (odRaw.extraFiles !== undefined) {
              od.extraFiles = assertStringArray(odRaw.extraFiles, `${field}.extraFiles`);
            }
            return od;
          });
        }

        const assumption: Assumption = {
          id: aId,
          statement,
          risk: aRaw.risk as RiskLevel,
        };
        if (options !== undefined) assumption.options = options;
        if (recommended !== undefined) assumption.recommended = recommended;
        if (optionDetails !== undefined) assumption.optionDetails = optionDetails;
        return assumption;
      });
    }

    const behaviorDeltas =
      nodeRaw.behaviorDeltas === undefined
        ? undefined
        : assertStringArray(nodeRaw.behaviorDeltas, `nodes[${index}].behaviorDeltas`);

    let behaviorProofs: BehaviorProof[] | undefined;
    if (nodeRaw.behaviorProofs !== undefined) {
      if (!Array.isArray(nodeRaw.behaviorProofs)) {
        throw new Error(`Invalid nodes[${index}].behaviorProofs: expected array`);
      }
      behaviorProofs = nodeRaw.behaviorProofs.map((pRaw, pIdx) => {
        if (!isRecord(pRaw)) {
          throw new Error(`Invalid nodes[${index}].behaviorProofs[${pIdx}]: expected object`);
        }
        const field = `nodes[${index}].behaviorProofs[${pIdx}]`;
        const kindRaw = pRaw.kind;
        if (
          kindRaw !== "io" &&
          kindRaw !== "command" &&
          kindRaw !== "config" &&
          kindRaw !== "preview"
        ) {
          throw new Error(
            `Invalid ${field}.kind: expected "io", "command", "config", or "preview"`,
          );
        }
        const proof: BehaviorProof = {
          label: assertNonEmptyString(pRaw.label, `${field}.label`),
          kind: kindRaw,
          after: assertString(pRaw.after, `${field}.after`),
        };
        const before = assertOptionalString(pRaw.before, `${field}.before`);
        if (before !== undefined) proof.before = before;
        const src = assertOptionalString(pRaw.source, `${field}.source`);
        if (src !== undefined) proof.source = src;
        const evidenceRunId = assertOptionalString(pRaw.evidenceRunId, `${field}.evidenceRunId`);
        if (evidenceRunId !== undefined) proof.evidenceRunId = evidenceRunId;
        return proof;
      });
    }

    let tryIt: TryItSpec | undefined;
    if (nodeRaw.tryIt !== undefined) {
      if (!isRecord(nodeRaw.tryIt)) {
        throw new Error(`Invalid nodes[${index}].tryIt: expected object`);
      }
      const tField = `nodes[${index}].tryIt`;
      const parsedTryIt: TryItSpec = {
        label: assertNonEmptyString(nodeRaw.tryIt.label, `${tField}.label`),
        cmd: assertNonEmptyString(nodeRaw.tryIt.cmd, `${tField}.cmd`),
      };
      const description = assertOptionalString(nodeRaw.tryIt.description, `${tField}.description`);
      if (description !== undefined) parsedTryIt.description = description;
      const inputPlaceholder = assertOptionalString(
        nodeRaw.tryIt.inputPlaceholder,
        `${tField}.inputPlaceholder`,
      );
      if (inputPlaceholder !== undefined) {
        parsedTryIt.inputPlaceholder = inputPlaceholder;
      }
      if (nodeRaw.tryIt.presets !== undefined) {
        if (!Array.isArray(nodeRaw.tryIt.presets)) {
          throw new Error(`Invalid ${tField}.presets: expected array`);
        }
        parsedTryIt.presets = nodeRaw.tryIt.presets.map((pr, pIdx) => {
          if (!isRecord(pr)) {
            throw new Error(`Invalid ${tField}.presets[${pIdx}]: expected object`);
          }
          const preset: TryItPreset = {
            label: assertNonEmptyString(pr.label, `${tField}.presets[${pIdx}].label`),
            input: assertString(pr.input, `${tField}.presets[${pIdx}].input`),
          };
          const expectedHint = assertOptionalString(
            pr.expectedHint,
            `${tField}.presets[${pIdx}].expectedHint`,
          );
          if (expectedHint !== undefined) preset.expectedHint = expectedHint;
          return preset;
        });
      }
      tryIt = parsedTryIt;
    }

    let origin: NodeOrigin | undefined;
    if (nodeRaw.origin !== undefined) {
      if (!isRecord(nodeRaw.origin)) {
        throw new Error(`Invalid nodes[${index}].origin: expected object`);
      }
      const oField = `nodes[${index}].origin`;
      const oKind = nodeRaw.origin.kind;
      if (typeof oKind !== "string" || !ORIGIN_KINDS.has(oKind as NodeOriginKind)) {
        throw new Error(
          `Invalid ${oField}.kind: expected "goal", "decision", "requirement", or "dependency"`,
        );
      }
      origin = {
        kind: oKind as NodeOriginKind,
        reason: assertNonEmptyString(nodeRaw.origin.reason, `${oField}.reason`),
      };
      const createdAt = assertOptionalString(nodeRaw.origin.createdAt, `${oField}.createdAt`);
      if (createdAt !== undefined) origin.createdAt = createdAt;
      const sourceRef = assertOptionalString(nodeRaw.origin.sourceRef, `${oField}.sourceRef`);
      if (sourceRef !== undefined) origin.sourceRef = sourceRef;
    }

    const iterationId = assertOptionalString(nodeRaw.iterationId, `nodes[${index}].iterationId`);
    const { existing } = nodeRaw;
    if (existing !== undefined && typeof existing !== "boolean") {
      throw new Error(`Invalid nodes[${index}].existing: expected true or false`);
    }
    const missing = assertOptionalString(nodeRaw.missing, `nodes[${index}].missing`)?.trim();
    const look =
      nodeRaw.look === undefined
        ? undefined
        : assertStringArray(nodeRaw.look, `nodes[${index}].look`).filter((step) => step.trim());

    const node: BlueprintNode = {
      id,
      title: nodeTitle,
      summary,
      expectedFiles,
    };
    if (iterationId !== undefined) node.iterationId = iterationId;
    if (existing !== undefined) node.existing = existing;
    if (missing) node.missing = missing;
    if (origin !== undefined) node.origin = origin;
    if (concreteExample !== undefined) node.concreteExample = concreteExample;
    if (behaviorDeltas !== undefined) node.behaviorDeltas = behaviorDeltas;
    if (behaviorProofs !== undefined) node.behaviorProofs = behaviorProofs;
    if (tryIt !== undefined) node.tryIt = tryIt;
    if (verifyCmd !== undefined) node.verifyCmd = verifyCmd;
    if (look?.length) node.look = look;
    if (assumptions !== undefined) node.assumptions = assumptions;
    return node;
  });

  const rawEdges = raw.edges === undefined ? [] : raw.edges;
  if (!Array.isArray(rawEdges)) {
    throw new Error("Invalid edges: expected array");
  }
  const edges: BlueprintEdge[] = rawEdges.map((edgeRaw, index) => {
    if (!isRecord(edgeRaw)) {
      throw new Error(`Invalid edges[${index}]: expected object`);
    }
    const from = assertNonEmptyString(edgeRaw.from, `edges[${index}].from`);
    const to = assertNonEmptyString(edgeRaw.to, `edges[${index}].to`);
    if (!nodeIds.has(from)) {
      throw new Error(`Invalid edges[${index}].from: unknown node "${from}"`);
    }
    if (!nodeIds.has(to)) {
      throw new Error(`Invalid edges[${index}].to: unknown node "${to}"`);
    }
    const label = assertOptionalString(edgeRaw.label, `edges[${index}].label`);
    const rationale = assertOptionalString(edgeRaw.rationale, `edges[${index}].rationale`);
    const edge: BlueprintEdge = { from, to };
    if (label !== undefined) edge.label = label;
    if (rationale !== undefined) edge.rationale = rationale;
    return edge;
  });

  let iterations: BlueprintIteration[] | undefined;
  if (raw.iterations !== undefined) {
    if (!Array.isArray(raw.iterations)) {
      throw new Error("Invalid iterations: expected array");
    }
    iterations = raw.iterations.map((itRaw, iIdx) => {
      if (!isRecord(itRaw)) {
        throw new Error(`Invalid iterations[${iIdx}]: expected object`);
      }
      const field = `iterations[${iIdx}]`;
      const id = assertNonEmptyString(itRaw.id, `${field}.id`);
      const label = assertNonEmptyString(itRaw.label, `${field}.label`);
      const deliveredAt = assertNonEmptyString(itRaw.deliveredAt, `${field}.deliveredAt`);
      if (!Array.isArray(itRaw.nodeIds)) {
        throw new Error(`Invalid ${field}.nodeIds: expected array`);
      }
      const nodeIds = itRaw.nodeIds.map((nid, nIdx) =>
        assertNonEmptyString(nid, `${field}.nodeIds[${nIdx}]`),
      );
      const entry: BlueprintIteration = { id, label, deliveredAt, nodeIds };
      const commitSha = assertOptionalString(itRaw.commitSha, `${field}.commitSha`);
      if (commitSha !== undefined) entry.commitSha = commitSha;
      const summary = assertOptionalString(itRaw.summary, `${field}.summary`);
      if (summary !== undefined) entry.summary = summary;
      return entry;
    });
  }

  const blueprint: Blueprint = {
    version,
    title,
    nodes,
    edges,
  };
  if (goal !== undefined) blueprint.goal = goal;
  if (baseRef !== undefined) blueprint.baseRef = baseRef;
  if (createdAt !== undefined) blueprint.createdAt = createdAt;
  if (source !== undefined) blueprint.source = source;
  if (sourcePath !== undefined) blueprint.sourcePath = sourcePath;
  if (iterations !== undefined) blueprint.iterations = iterations;
  if (mappedAt !== undefined) blueprint.mappedAt = mappedAt;
  if (mappedRef !== undefined && COMMIT_RE.test(mappedRef)) blueprint.mappedRef = mappedRef;
  return blueprint;
}

function stringValues(record: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(record).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/** The commit is passed on to git, and the file can come from somebody else: it could be an option. */
const COMMIT_RE = /^[0-9a-f]{40,64}$/;

function readMoment(raw: unknown): CodeMoment | undefined {
  if (!isRecord(raw) || !isRecord(raw.files) || typeof raw.commit !== "string") return undefined;
  if (!COMMIT_RE.test(raw.commit)) return undefined;
  return { commit: raw.commit, files: stringValues(raw.files) };
}

export function validateReview(raw: unknown): ReviewFile {
  if (!isRecord(raw)) {
    throw new Error("Invalid review: expected object");
  }

  const blueprintVersion = assertNonEmptyString(raw.blueprintVersion, "blueprintVersion");
  const reviewedAt = assertNonEmptyString(raw.reviewedAt, "reviewedAt");
  if (
    typeof raw.overallStatus !== "string" ||
    !REVIEW_STATUSES.has(raw.overallStatus as ReviewOverallStatus)
  ) {
    throw new Error(
      `Invalid overallStatus: expected "pending_review", "approved", or "changes_requested"`,
    );
  }
  if (!Array.isArray(raw.decisions)) {
    throw new Error("Invalid decisions: expected array");
  }

  const decisions: ReviewDecision[] = raw.decisions.map((dRaw, index) => {
    if (!isRecord(dRaw)) {
      throw new Error(`Invalid decisions[${index}]: expected object`);
    }
    const assumptionId = assertNonEmptyString(
      dRaw.assumptionId,
      `decisions[${index}].assumptionId`,
    );
    const nodeId = assertNonEmptyString(dRaw.nodeId, `decisions[${index}].nodeId`);
    const statementHash = assertNonEmptyString(
      dRaw.statementHash,
      `decisions[${index}].statementHash`,
    );
    if (typeof dRaw.action !== "string" || !REVIEW_ACTIONS.has(dRaw.action as ReviewAction)) {
      throw new Error(
        `Invalid decisions[${index}].action: expected "approve", "override", or "reject"`,
      );
    }
    const selectedOption = assertOptionalString(
      dRaw.selectedOption,
      `decisions[${index}].selectedOption`,
    );
    const note = assertOptionalString(dRaw.note, `decisions[${index}].note`);
    const decidedAt = assertOptionalString(dRaw.decidedAt, `decisions[${index}].decidedAt`);

    const decision: ReviewDecision = {
      assumptionId,
      nodeId,
      statementHash,
      action: dRaw.action as ReviewAction,
    };
    if (selectedOption !== undefined) decision.selectedOption = selectedOption;
    if (note !== undefined) decision.note = note;
    if (decidedAt !== undefined) decision.decidedAt = decidedAt;
    if (isRecord(dRaw.files)) decision.files = stringValues(dRaw.files);
    const code = readMoment(dRaw.code);
    if (code) decision.code = code;
    return decision;
  });

  let nodeSignoffs: NodeSignoff[] | undefined;
  if (raw.nodeSignoffs !== undefined) {
    if (!Array.isArray(raw.nodeSignoffs)) {
      throw new Error("Invalid nodeSignoffs: expected array");
    }
    nodeSignoffs = raw.nodeSignoffs.map((sRaw, sIdx) => {
      if (!isRecord(sRaw)) {
        throw new Error(`Invalid nodeSignoffs[${sIdx}]: expected object`);
      }
      const action = sRaw.action;
      if (action !== "accepted" && action !== "rework") {
        throw new Error(`Invalid nodeSignoffs[${sIdx}].action: expected "accepted" or "rework"`);
      }
      const signoff: NodeSignoff = {
        nodeId: assertNonEmptyString(sRaw.nodeId, `nodeSignoffs[${sIdx}].nodeId`),
        action,
        updatedAt: assertNonEmptyString(sRaw.updatedAt, `nodeSignoffs[${sIdx}].updatedAt`),
      };
      const note = assertOptionalString(sRaw.note, `nodeSignoffs[${sIdx}].note`);
      if (note !== undefined) signoff.note = note;
      if (sRaw.noteScope === "standing" || sRaw.noteScope === "once") {
        signoff.noteScope = sRaw.noteScope;
      }
      if (isRecord(sRaw.files)) signoff.files = stringValues(sRaw.files);
      const code = readMoment(sRaw.code);
      if (code) signoff.code = code;
      return signoff;
    });
  }

  const generalNotes = assertOptionalString(raw.generalNotes, "generalNotes");
  const review: ReviewFile = {
    blueprintVersion,
    reviewedAt,
    overallStatus: raw.overallStatus as ReviewOverallStatus,
    decisions,
  };
  if (nodeSignoffs !== undefined) review.nodeSignoffs = nodeSignoffs;
  if (generalNotes !== undefined) review.generalNotes = generalNotes;
  return review;
}

export function validateEvidence(raw: unknown): EvidenceFile {
  if (!isRecord(raw)) {
    throw new Error("Invalid evidence: expected object");
  }
  if (!Array.isArray(raw.runs)) {
    throw new Error("Invalid runs: expected array");
  }

  const runs: EvidenceRun[] = raw.runs.map((rRaw, index) => {
    if (!isRecord(rRaw)) {
      throw new Error(`Invalid runs[${index}]: expected object`);
    }
    const id = assertNonEmptyString(rRaw.id, `runs[${index}].id`);
    const nodeId = assertOptionalString(rRaw.nodeId, `runs[${index}].nodeId`);
    const cmd = assertNonEmptyString(rRaw.cmd, `runs[${index}].cmd`);
    if (typeof rRaw.exitCode !== "number" || !Number.isFinite(rRaw.exitCode)) {
      throw new Error(`Invalid runs[${index}].exitCode: expected finite number`);
    }
    if (typeof rRaw.durationMs !== "number" || !Number.isFinite(rRaw.durationMs)) {
      throw new Error(`Invalid runs[${index}].durationMs: expected finite number`);
    }
    const finishedAt = assertNonEmptyString(rRaw.finishedAt, `runs[${index}].finishedAt`);
    const gitHead = assertOptionalString(rRaw.gitHead, `runs[${index}].gitHead`);
    const outputTail = assertString(rRaw.outputTail, `runs[${index}].outputTail`);

    const run: EvidenceRun = {
      id,
      cmd,
      exitCode: rRaw.exitCode,
      durationMs: rRaw.durationMs,
      finishedAt,
      outputTail,
    };
    if (nodeId !== undefined) run.nodeId = nodeId;
    if (gitHead !== undefined) run.gitHead = gitHead;
    if (isRecord(rRaw.files)) run.files = stringValues(rRaw.files);
    if (typeof rRaw.ownId === "string") run.ownId = rRaw.ownId;
    if (typeof rRaw.codeId === "string") run.codeId = rRaw.codeId;
    if (typeof rRaw.treeHash === "string") run.treeHash = rRaw.treeHash;
    if (rRaw.unstable === true) run.unstable = true;
    return run;
  });

  return { runs };
}

function buildAssumptionMap(blueprint: Blueprint): Map<string, { nodeId: string; hash: string }> {
  const currentAssumptions = new Map<string, { nodeId: string; hash: string }>();
  for (const node of blueprint.nodes) {
    for (const assumption of node.assumptions ?? []) {
      currentAssumptions.set(assumption.id, {
        nodeId: node.id,
        hash: hashStatement(assumption.statement),
      });
    }
  }
  return currentAssumptions;
}

export function computeOverallReviewStatus(
  blueprint: Blueprint,
  decisions: ReviewDecision[],
  nodeSignoffs?: NodeSignoff[],
): ReviewOverallStatus {
  const validNodeIds = new Set(blueprint.nodes.map((n) => n.id));
  if (nodeSignoffs?.some((s) => validNodeIds.has(s.nodeId) && s.action === "rework")) {
    return "changes_requested";
  }

  const currentAssumptions = buildAssumptionMap(blueprint);
  const matchingDecisionById = new Map<string, ReviewDecision>();

  for (const decision of decisions) {
    const current = currentAssumptions.get(decision.assumptionId);
    if (current && current.hash === decision.statementHash) {
      matchingDecisionById.set(decision.assumptionId, decision);
    }
  }

  for (const decision of matchingDecisionById.values()) {
    if (decision.action === "override" || decision.action === "reject") {
      return "changes_requested";
    }
  }

  for (const assumptionId of currentAssumptions.keys()) {
    if (!matchingDecisionById.has(assumptionId)) {
      return "pending_review";
    }
  }

  return "approved";
}

export function reconcileReviewDecisions(
  blueprint: Blueprint,
  prior: ReviewFile | null,
): {
  decisions: ReviewDecision[];
  staleCount: number;
  overallStatus: ReviewOverallStatus;
} {
  if (!prior) {
    return {
      decisions: [],
      staleCount: 0,
      overallStatus: computeOverallReviewStatus(blueprint, []),
    };
  }

  const currentAssumptions = buildAssumptionMap(blueprint);

  const keptById = new Map<string, ReviewDecision>();
  let staleCount = 0;

  for (const decision of prior.decisions) {
    const current = currentAssumptions.get(decision.assumptionId);
    if (current && current.hash === decision.statementHash) {
      keptById.set(decision.assumptionId, {
        ...decision,
        nodeId: current.nodeId,
      });
    } else {
      staleCount += 1;
    }
  }

  const decisions = Array.from(keptById.values());
  return {
    decisions,
    staleCount,
    overallStatus: computeOverallReviewStatus(blueprint, decisions, prior.nodeSignoffs),
  };
}

export function atomicWriteText(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    // PlanLens's own records are private to their owner; other files keep the permissions they had.
    const isRecord = path.resolve(filePath).split(path.sep).includes(".planlens");
    const before = isRecord ? undefined : statSync(filePath, { throwIfNoEntry: false });
    writeFileSync(tmpPath, content, { encoding: "utf8", mode: isRecord || before ? 0o600 : 0o666 });
    if (before) chmodSync(tmpPath, before.mode & 0o777);
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors if tmp file was not created or already moved
    }
    throw err;
  }
}

export function atomicWriteJson(filePath: string, data: unknown): void {
  atomicWriteText(filePath, `${JSON.stringify(data, null, 2)}\n`);
}
