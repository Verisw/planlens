import React, { useEffect, useMemo, useState } from "react";
import {
  getDemoEdgeLabel,
  getDemoNodeTitle,
  getHumanStateLabel,
  type Locale,
  MESSAGES,
} from "../i18n";
import {
  type BlueprintEdge,
  type BlueprintIteration,
  type ChangedFileInfo,
  HUMAN_STATE_META,
  type HumanNodeState,
  loadPreferredRunnerModel,
  type NodeSignoff,
  type ReconciledNode,
  type RequirementRequest,
  type RequirementStatus,
  type ReviewDecision,
  type ReworkDetail,
  type RunnerInfo,
  savePreferredRunnerModel,
} from "../types";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LayersIcon,
  MaximizeIcon,
  PlayIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "./Icons";

export interface BlueprintGraphProps {
  nodes: ReconciledNode[];
  edges: BlueprintEdge[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  highlightedImpactNodeIds: Set<string>;
  draftDecisions: Record<string, ReviewDecision>;
  draftSignoffs: Record<string, NodeSignoff | undefined>;
  scopeDriftFiles?: ChangedFileInfo[];
  onOpenScopeDrift?: () => void;
  attentionCount?: number;
  goal?: string;
  requests?: RequirementRequest[];
  blueprintSource?: "blueprint-json" | "markdown-fallback" | "git-auto";
  blueprintSourcePath?: string;
  apiBase?: string;
  readonlyMode?: boolean;
  onSynthesizeTriggered?: (runnerLabel: string) => void;
  onOpenDelivery?: () => void;
  onOpenContext?: () => void;
  contextHealth?: {
    score: number;
    status: "synced" | "attention" | "drifted";
    issueCount: number;
  } | null;
  onOpenNewRequest?: () => void;
  iterations?: BlueprintIteration[];
  onArchiveIteration?: () => Promise<void> | void;
  locale: Locale;
  isDemo: boolean;
}

interface PositionedNode {
  node: ReconciledNode;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PositionedEdge {
  key: string;
  edge: BlueprintEdge;
  path: string;
  labelX: number;
  labelY: number;
  isBackEdge: boolean;
  isSkipEdge: boolean;
}

interface LayerMeta {
  layer: number;
  centerY: number;
}

const AXIS_LEFT = 84;
const NODE_WIDTH = 256;
const NODE_HEIGHT = 128;
const H_GAP = 36;
const V_GAP = 64;
const PAD_X = 32;
const PAD_Y = 32;
const MIN_ZOOM = 0.65;
const MAX_ZOOM = 1.4;

function getLifecycleSegments(state: HumanNodeState, hasImpl: boolean): [string, string, string] {
  if (state === "waiting") {
    return ["var(--pl-seg-idle)", "var(--pl-seg-idle)", "var(--pl-seg-idle)"];
  }
  if (state === "needs_decision" && !hasImpl) {
    return ["var(--pl-seg-info)", "var(--pl-seg-idle)", "var(--pl-seg-idle)"];
  }
  if (state === "in_progress") {
    return ["var(--pl-seg-complete)", "var(--pl-seg-info)", "var(--pl-seg-idle)"];
  }
  if (state === "needs_rework") {
    return ["var(--pl-seg-complete)", "var(--pl-seg-danger)", "var(--pl-seg-idle)"];
  }
  if (state === "blocked_upstream") {
    return ["var(--pl-seg-complete)", "var(--pl-seg-warn)", "var(--pl-seg-idle)"];
  }
  if (state === "ready_for_review" || (state === "needs_decision" && hasImpl)) {
    return ["var(--pl-seg-complete)", "var(--pl-seg-complete)", "var(--pl-seg-warn)"];
  }
  return ["var(--pl-seg-success)", "var(--pl-seg-success)", "var(--pl-seg-success)"];
}

function computeGraphLayout(nodes: ReconciledNode[], edges: BlueprintEdge[]) {
  if (nodes.length === 0) {
    return {
      positionedNodes: [] as PositionedNode[],
      positionedEdges: [] as PositionedEdge[],
      layersMeta: [] as LayerMeta[],
      width: 560,
      height: 180,
    };
  }

  const nodeMap = new Map<string, ReconciledNode>();
  const orderIndex = new Map<string, number>();
  nodes.forEach((node, idx) => {
    nodeMap.set(node.id, node);
    orderIndex.set(node.id, idx);
  });

  const validEdges = edges.filter((e) => nodeMap.has(e.from) && nodeMap.has(e.to));

  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const layerById = new Map<string, number>();

  for (const node of nodes) {
    inDegree.set(node.id, 0);
    outgoing.set(node.id, []);
    layerById.set(node.id, 0);
  }

  for (const edge of validEdges) {
    if (edge.from === edge.to) continue;
    outgoing.get(edge.from)!.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const node of nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
    }
  }

  const placed = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    placed.add(current);
    const currentLayer = layerById.get(current) ?? 0;

    for (const next of outgoing.get(current) ?? []) {
      const nextLayer = Math.max(layerById.get(next) ?? 0, currentLayer + 1);
      layerById.set(next, nextLayer);
      const deg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, deg);
      if (deg === 0) {
        queue.push(next);
      }
    }
  }

  if (placed.size < nodes.length) {
    let maxLayer = 0;
    for (const id of placed) {
      maxLayer = Math.max(maxLayer, layerById.get(id) ?? 0);
    }
    const remaining = nodes.filter((n) => !placed.has(n.id));
    remaining.forEach((node, idx) => {
      const assignedLayer = maxLayer + (placed.size > 0 ? 1 : 0) + idx;
      layerById.set(node.id, assignedLayer);
    });
  }

  const layersMap = new Map<number, ReconciledNode[]>();
  let highestLayer = 0;
  for (const node of nodes) {
    const layer = layerById.get(node.id) ?? 0;
    highestLayer = Math.max(highestLayer, layer);
    const bucket = layersMap.get(layer);
    if (bucket) {
      bucket.push(node);
    } else {
      layersMap.set(layer, [node]);
    }
  }

  let maxRowWidth = 0;
  for (let l = 0; l <= highestLayer; l += 1) {
    const bucket = layersMap.get(l) ?? [];
    bucket.sort((a, b) => (orderIndex.get(a.id) ?? 0) - (orderIndex.get(b.id) ?? 0));
    const rowWidth = bucket.length * NODE_WIDTH + Math.max(0, bucket.length - 1) * H_GAP;
    maxRowWidth = Math.max(maxRowWidth, rowWidth);
  }

  const contentWidth = Math.max(460, maxRowWidth + PAD_X * 2);
  const totalWidth = AXIS_LEFT + contentWidth;
  const totalHeight = (highestLayer + 1) * NODE_HEIGHT + highestLayer * V_GAP + PAD_Y * 2;

  const positionedById = new Map<string, PositionedNode>();
  const positionedNodes: PositionedNode[] = [];
  const layersMeta: LayerMeta[] = [];

  for (let l = 0; l <= highestLayer; l += 1) {
    const bucket = layersMap.get(l) ?? [];
    if (bucket.length === 0) continue;
    const rowWidth = bucket.length * NODE_WIDTH + Math.max(0, bucket.length - 1) * H_GAP;
    const startX = AXIS_LEFT + (contentWidth - rowWidth) / 2;
    const y = PAD_Y + l * (NODE_HEIGHT + V_GAP);
    layersMeta.push({ layer: l, centerY: y + NODE_HEIGHT / 2 });

    bucket.forEach((node, colIdx) => {
      const positioned: PositionedNode = {
        node,
        layer: l,
        x: startX + colIdx * (NODE_WIDTH + H_GAP),
        y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      };
      positionedNodes.push(positioned);
      positionedById.set(node.id, positioned);
    });
  }

  const maxNodeRight = Math.max(...positionedNodes.map((n) => n.x + n.width));
  let skipCount = 0;
  let maxChannelX = maxNodeRight;

  const positionedEdges: PositionedEdge[] = validEdges.map((edge, idx) => {
    const from = positionedById.get(edge.from)!;
    const to = positionedById.get(edge.to)!;

    if (edge.from === edge.to) {
      const x = from.x + from.width;
      const y1 = from.y + 28;
      const y2 = from.y + from.height - 28;
      const loopX = x + 34;
      maxChannelX = Math.max(maxChannelX, loopX);
      return {
        key: `${edge.from}->${edge.to}-${idx}`,
        edge,
        path: `M ${x} ${y1} C ${loopX} ${y1}, ${loopX} ${y2}, ${x} ${y2}`,
        labelX: loopX + 4,
        labelY: from.y + from.height / 2,
        isBackEdge: true,
        isSkipEdge: false,
      };
    }

    const isBackEdge = from.layer >= to.layer;
    if (isBackEdge) {
      const x1 = from.x + from.width;
      const y1 = from.y + from.height / 2;
      const x2 = to.x + to.width;
      const y2 = to.y + to.height / 2;
      const arcX = Math.max(x1, x2) + 46;
      maxChannelX = Math.max(maxChannelX, arcX);
      return {
        key: `${edge.from}->${edge.to}-${idx}`,
        edge,
        path: `M ${x1} ${y1} C ${arcX} ${y1}, ${arcX} ${y2}, ${x2} ${y2}`,
        labelX: arcX - 4,
        labelY: (y1 + y2) / 2,
        isBackEdge: true,
        isSkipEdge: false,
      };
    }

    const isSkipEdge = to.layer - from.layer > 1;
    if (isSkipEdge) {
      const channelX = maxNodeRight + 28 + skipCount * 22;
      skipCount += 1;
      maxChannelX = Math.max(maxChannelX, channelX);
      const x1 = from.x + from.width;
      const y1 = from.y + from.height * 0.5;
      const x2 = to.x + to.width;
      const y2 = to.y + to.height * 0.5;
      return {
        key: `${edge.from}->${edge.to}-${idx}`,
        edge,
        path: `M ${x1} ${y1} C ${channelX} ${y1}, ${channelX} ${y2}, ${x2} ${y2}`,
        labelX: channelX,
        labelY: (y1 + y2) / 2,
        isBackEdge: false,
        isSkipEdge: true,
      };
    }

    const x1 = from.x + from.width / 2;
    const y1 = from.y + from.height;
    const x2 = to.x + to.width / 2;
    const y2 = to.y;
    const midY = y1 + (y2 - y1) / 2;
    const dy = Math.max(24, (y2 - y1) * 0.5);

    const path = `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
    const labelX = (x1 + x2) / 2;
    const labelY = midY;

    return {
      key: `${edge.from}->${edge.to}-${idx}`,
      edge,
      path,
      labelX,
      labelY,
      isBackEdge: false,
      isSkipEdge: false,
    };
  });

  const hasOuterEdge = positionedEdges.some((e) => e.isBackEdge || e.isSkipEdge);
  const finalWidth = hasOuterEdge ? Math.max(totalWidth, maxChannelX + 68) : totalWidth;

  // Stagger overlapping edge labels cleanly so no two labels collide
  const placedLabels: Array<{ x: number; y: number }> = [];
  for (const pe of positionedEdges) {
    if (!pe.edge.label) continue;
    let lx = pe.labelX;
    let ly = pe.labelY;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const collides = placedLabels.some(
        (p) => Math.abs(p.x - lx) < 164 && Math.abs(p.y - ly) < 24,
      );
      if (!collides) break;
      ly += attempt % 2 === 0 ? 22 : -22 * Math.ceil((attempt + 1) / 2);
      if (attempt >= 4) {
        lx += attempt % 2 === 0 ? 44 : -44;
      }
    }
    if (pe.isSkipEdge) {
      lx = Math.max(lx, maxNodeRight + 24);
    }
    pe.labelX = lx;
    pe.labelY = Math.max(12, Math.min(totalHeight - 12, ly));
    placedLabels.push({ x: pe.labelX, y: pe.labelY });
  }

  return {
    positionedNodes,
    positionedEdges,
    layersMeta,
    width: finalWidth,
    height: totalHeight,
  };
}

export function computeEffectiveReworkDetails(
  nodes: ReconciledNode[],
  draftDecisions: Record<string, ReviewDecision>,
  draftSignoffs: Record<string, NodeSignoff | undefined>,
): {
  states: Map<string, HumanNodeState>;
  reworkDetailsByNode: Map<string, ReworkDetail[]>;
  originNodeIds: Set<string>;
} {
  const reworkDetailsByNode = new Map<string, ReworkDetail[]>();
  const originNodeIds = new Set<string>();

  const pushDetail = (nodeId: string, detail: ReworkDetail) => {
    const list = reworkDetailsByNode.get(nodeId);
    const dup = list?.some(
      (d) =>
        d.kind === detail.kind &&
        d.sourceNodeId === detail.sourceNodeId &&
        d.assumptionId === detail.assumptionId &&
        d.note === detail.note,
    );
    if (dup) return;
    if (list) list.push(detail);
    else reworkDetailsByNode.set(nodeId, [detail]);
  };

  for (const node of nodes) {
    const hasImplementation = node.matchedFiles.length > 0 || node.latestEvidence !== null;
    const activeSignoff = node.id in draftSignoffs ? draftSignoffs[node.id] : node.humanSignoff;
    const directDetails: ReworkDetail[] = [];

    if (activeSignoff?.action === "rework") {
      // If server already healed this exact persisted signoff, keep healed
      const isSamePersisted =
        !(node.id in draftSignoffs) &&
        node.previousReworkNote !== undefined &&
        node.reworkReasons.length === 0;
      if (!isSamePersisted) {
        directDetails.push({
          kind: "signoff",
          sourceNodeId: node.id,
          sourceNodeTitle: node.title,
          ...(activeSignoff.note?.trim() ? { note: activeSignoff.note.trim() } : {}),
        });
      }
    }

    for (const a of node.assumptionStates) {
      const activeDecision = draftDecisions[a.id] ?? a.decision;
      if (activeDecision?.action === "override") {
        // Pre-implementation overrides don't turn unstarted nodes red
        if (!hasImplementation) continue;
        // Persisted healed override stays healed
        const isPersistedAndHealed = !(a.id in draftDecisions) && node.reworkReasons.length === 0;
        if (isPersistedAndHealed) continue;
        directDetails.push({
          kind: "override",
          sourceNodeId: node.id,
          sourceNodeTitle: node.title,
          assumptionId: a.id,
          ...(activeDecision.selectedOption
            ? { selectedOption: activeDecision.selectedOption }
            : {}),
          ...(activeDecision.note?.trim() ? { note: activeDecision.note.trim() } : {}),
        });
      } else if (activeDecision?.action === "reject") {
        directDetails.push({
          kind: "reject",
          sourceNodeId: node.id,
          sourceNodeTitle: node.title,
          assumptionId: a.id,
          ...(activeDecision.note?.trim() ? { note: activeDecision.note.trim() } : {}),
        });
      }
    }

    if (directDetails.length > 0) {
      originNodeIds.add(node.id);
      for (const detail of directDetails) {
        pushDetail(node.id, detail);
      }
      const primaryNote = directDetails.find((d) => d.note)?.note;
      for (const downId of node.downstreamNodeIds) {
        pushDetail(downId, {
          kind: "upstream",
          sourceNodeId: node.id,
          sourceNodeTitle: node.title,
          ...(primaryNote ? { note: primaryNote } : {}),
        });
      }
    }
  }

  const states = new Map<string, HumanNodeState>();
  for (const node of nodes) {
    const activeSignoff = node.id in draftSignoffs ? draftSignoffs[node.id] : node.humanSignoff;
    const hasPending = node.assumptionStates.some((a) => {
      const activeDecision = draftDecisions[a.id] ?? a.decision;
      return !activeDecision;
    });
    const isDeliveredMilestone =
      Boolean(node.iterationId) &&
      node.humanState === "human_accepted" &&
      !(node.id in draftSignoffs);
    const hasImplementation =
      isDeliveredMilestone || node.matchedFiles.length > 0 || node.latestEvidence !== null;
    const allDeleted =
      node.matchedFiles.length > 0 && node.matchedFiles.every((f) => f.status === "deleted");
    const details = reworkDetailsByNode.get(node.id) ?? [];

    const canDraftAccept =
      node.status !== "drift_or_failed" &&
      node.findings.length === 0 &&
      !(node.evidenceStale && node.latestEvidence !== null);
    const draftAccepted =
      canDraftAccept && node.id in draftSignoffs && draftSignoffs[node.id]?.action === "accepted";
    const persistedAcceptedFresh =
      isDeliveredMilestone ||
      (!(node.id in draftSignoffs) &&
        activeSignoff?.action === "accepted" &&
        !node.signoffStale &&
        node.status !== "drift_or_failed" &&
        node.findings.length === 0 &&
        (!node.evidenceStale || node.humanState === "human_accepted"));

    if (details.length > 0) {
      states.set(node.id, hasImplementation ? "needs_rework" : "blocked_upstream");
    } else if (hasPending) {
      states.set(node.id, "needs_decision");
    } else if (hasImplementation && (draftAccepted || persistedAcceptedFresh)) {
      states.set(node.id, "human_accepted");
    } else if (!hasImplementation) {
      states.set(node.id, "waiting");
    } else if (node.previousReworkNote !== undefined && node.status === "verified") {
      states.set(node.id, "ready_for_review");
    } else if (
      (node.unmatchedExpectedGlobs.length > 0 && node.latestEvidence === null) ||
      node.findings.length > 0 ||
      node.status === "drift_or_failed" ||
      allDeleted
    ) {
      states.set(node.id, "in_progress");
    } else {
      states.set(node.id, "ready_for_review");
    }
  }

  return { states, reworkDetailsByNode, originNodeIds };
}

export function computeEffectiveHumanStates(
  nodes: ReconciledNode[],
  draftDecisions: Record<string, ReviewDecision>,
  draftSignoffs: Record<string, NodeSignoff | undefined>,
): Map<string, HumanNodeState> {
  return computeEffectiveReworkDetails(nodes, draftDecisions, draftSignoffs).states;
}

const ITER_CAPSULE_PREFIX = "__iter__:";

interface IterationCapsuleInfo {
  iteration: BlueprintIteration;
  childNodes: ReconciledNode[];
}

function projectIterationGraph(
  nodes: ReconciledNode[],
  edges: BlueprintEdge[],
  iterations: BlueprintIteration[],
  expandedIds: Set<string>,
): {
  displayNodes: ReconciledNode[];
  displayEdges: BlueprintEdge[];
  capsuleById: Map<string, IterationCapsuleInfo>;
  nodeToCapsuleId: Map<string, string>;
} {
  if (iterations.length === 0) {
    return {
      displayNodes: nodes,
      displayEdges: edges,
      capsuleById: new Map(),
      nodeToCapsuleId: new Map(),
    };
  }

  const iterById = new Map(iterations.map((it) => [it.id, it]));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const capsuleById = new Map<string, IterationCapsuleInfo>();
  const nodeToCapsuleId = new Map<string, string>();

  const displayNodes: ReconciledNode[] = [];
  const emittedCapsules = new Set<string>();

  for (const node of nodes) {
    const iterId = node.iterationId;
    const iter = iterId ? iterById.get(iterId) : undefined;
    if (!iter || expandedIds.has(iter.id)) {
      displayNodes.push(node);
      continue;
    }

    const capsuleId = `${ITER_CAPSULE_PREFIX}${iter.id}`;
    nodeToCapsuleId.set(node.id, capsuleId);
    if (emittedCapsules.has(capsuleId)) continue;
    emittedCapsules.add(capsuleId);

    const childNodes = iter.nodeIds
      .map((cid) => nodeById.get(cid))
      .filter((n): n is ReconciledNode => Boolean(n));
    if (childNodes.length === 0) childNodes.push(node);
    capsuleById.set(capsuleId, { iteration: iter, childNodes });

    displayNodes.push({
      id: capsuleId,
      title: iter.label,
      summary: iter.summary || childNodes.map((c) => c.title).join("、"),
      expectedFiles: [],
      status: childNodes.every((c) => c.status === "verified")
        ? "verified"
        : "implemented_unverified",
      humanState: childNodes.every((c) => c.humanState === "human_accepted")
        ? "human_accepted"
        : "ready_for_review",
      reworkReasons: [],
      downstreamNodeIds: [],
      matchedFiles: [],
      findings: [],
      latestEvidence: null,
      evidenceStale: false,
      unmatchedExpectedGlobs: [],
      assumptionStates: [],
    });
  }

  const edgeMap = new Map<string, { edge: BlueprintEdge; labels: string[] }>();
  for (const edge of edges) {
    const from = nodeToCapsuleId.get(edge.from) ?? edge.from;
    const to = nodeToCapsuleId.get(edge.to) ?? edge.to;
    if (from === to) continue;
    const key = `${from}->${to}`;
    const existing = edgeMap.get(key);
    if (existing) {
      if (edge.label && !existing.labels.includes(edge.label)) {
        existing.labels.push(edge.label);
      }
    } else {
      edgeMap.set(key, {
        edge: { ...edge, from, to },
        labels: edge.label ? [edge.label] : [],
      });
    }
  }

  const displayEdges: BlueprintEdge[] = Array.from(edgeMap.values()).map(({ edge, labels }) => ({
    ...edge,
    ...(labels.length > 0 ? { label: labels.slice(0, 2).join(" / ") } : {}),
  }));

  return { displayNodes, displayEdges, capsuleById, nodeToCapsuleId };
}

export const BlueprintGraph: React.FC<BlueprintGraphProps> = ({
  nodes,
  edges,
  selectedNodeId,
  onSelectNode,
  highlightedImpactNodeIds,
  draftDecisions,
  draftSignoffs,
  scopeDriftFiles,
  onOpenScopeDrift,
  attentionCount,
  goal,
  requests,
  blueprintSource,
  blueprintSourcePath,
  apiBase = "",
  readonlyMode = false,
  onSynthesizeTriggered,
  onOpenDelivery,
  onOpenContext,
  contextHealth,
  onOpenNewRequest,
  iterations = [],
  onArchiveIteration,
  locale,
  isDemo,
}) => {
  const t = MESSAGES[locale];
  const [requestsOpen, setRequestsOpen] = useState(false);
  const [expandedReqId, setExpandedReqId] = useState<string | null>(null);
  const [expandedIterationIds, setExpandedIterationIds] = useState<Set<string>>(() => new Set());
  const [archiving, setArchiving] = useState(false);
  const [synthRunners, setSynthRunners] = useState<RunnerInfo[]>([]);
  const [selectedSynthRunner, setSelectedSynthRunner] = useState<string>("");
  const [selectedSynthModel, setSelectedSynthModel] = useState<string>("");
  const [synthesizing, setSynthesizing] = useState(false);
  const [synthError, setSynthError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [isPanning, setIsPanning] = useState(false);
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const panStateRef = React.useRef<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  }>({ active: false, startX: 0, startY: 0, scrollLeft: 0, scrollTop: 0 });

  const showRoughBanner =
    !isDemo &&
    !readonlyMode &&
    (blueprintSource === "markdown-fallback" ||
      blueprintSource === "git-auto" ||
      nodes.length === 0);

  useEffect(() => {
    if (!showRoughBanner) return;
    let cancelled = false;
    fetch(`${apiBase}/api/runners?lang=${locale}`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { runners?: RunnerInfo[] };
      })
      .then((data) => {
        if (cancelled || !data?.runners) return;
        const available = data.runners.filter((r) => r.available);
        setSynthRunners(available);
        const preferredOrder = [
          "attached-terminal",
          "orca-claude",
          "orca-codex",
          "orca-antigravity",
          "claude",
          "codex",
          "agy",
          "inbox-only",
        ];
        let best = available[0]?.id ?? "";
        for (const pref of preferredOrder) {
          if (available.some((r) => r.id === pref)) {
            best = pref;
            break;
          }
        }
        setSelectedSynthRunner((prev) =>
          prev && available.some((r) => r.id === prev) ? prev : best,
        );
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [showRoughBanner, apiBase]);

  const selectedSynthRunnerInfo = synthRunners.find((r) => r.id === selectedSynthRunner);

  useEffect(() => {
    if (!selectedSynthRunnerInfo?.supportsModelSelection) {
      setSelectedSynthModel("");
      return;
    }
    setSelectedSynthModel(loadPreferredRunnerModel(selectedSynthRunnerInfo.id));
  }, [selectedSynthRunnerInfo]);

  const handleSynthesize = async () => {
    if (synthesizing || !selectedSynthRunner) return;
    setSynthesizing(true);
    setSynthError(null);
    const effectiveModel = selectedSynthRunnerInfo?.supportsModelSelection
      ? selectedSynthModel.trim()
      : "";
    try {
      const res = await fetch(`${apiBase}/api/blueprint/synthesize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          runnerId: selectedSynthRunner,
          ...(effectiveModel ? { model: effectiveModel } : {}),
          locale,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      if (selectedSynthRunnerInfo?.supportsModelSelection) {
        savePreferredRunnerModel(selectedSynthRunner, effectiveModel);
      }
      const label =
        synthRunners.find((r) => r.id === selectedSynthRunner)?.label ?? selectedSynthRunner;
      onSynthesizeTriggered?.(`${label}${effectiveModel ? ` (${effectiveModel})` : ""}`);
    } catch (err: unknown) {
      setSynthError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setSynthesizing(false);
    }
  };

  const getReqStatusMeta = (status: RequirementStatus) => {
    switch (status) {
      case "queued":
        return {
          label: t.requestStatusQueued,
          dotColor: "var(--pl-badge-neutral-dot)",
        };
      case "dispatched":
        return {
          label: t.requestStatusDispatched,
          dotColor: "var(--pl-badge-info-dot)",
        };
      case "running":
        return {
          label: t.requestStatusRunning,
          dotColor: "var(--pl-badge-warn-dot)",
        };
      case "done":
        return {
          label: t.requestStatusDone,
          dotColor: "var(--pl-badge-success-dot)",
        };
      case "failed":
        return {
          label: t.requestStatusFailed,
          dotColor: "var(--pl-badge-danger-dot)",
        };
    }
  };

  const { displayNodes, displayEdges, capsuleById, nodeToCapsuleId } = useMemo(
    () => projectIterationGraph(nodes, edges, iterations, expandedIterationIds),
    [nodes, edges, iterations, expandedIterationIds],
  );
  const effectiveSelectedNodeId = useMemo(
    () => (selectedNodeId ? (nodeToCapsuleId.get(selectedNodeId) ?? selectedNodeId) : null),
    [selectedNodeId, nodeToCapsuleId],
  );

  const layout = useMemo(
    () => computeGraphLayout(displayNodes, displayEdges),
    [displayNodes, displayEdges],
  );
  const { states: effectiveStates, originNodeIds } = useMemo(
    () => computeEffectiveReworkDetails(nodes, draftDecisions, draftSignoffs),
    [nodes, draftDecisions, draftSignoffs],
  );

  const iterationById = useMemo(() => new Map(iterations.map((it) => [it.id, it])), [iterations]);
  const unarchivedAcceptedCount = useMemo(
    () =>
      nodes.filter(
        (n) => !n.iterationId && (effectiveStates.get(n.id) ?? n.humanState) === "human_accepted",
      ).length,
    [nodes, effectiveStates],
  );

  const { hasIncomingSet, hasOutgoingSet, nodeOrderMap } = useMemo(() => {
    const inc = new Set<string>();
    const out = new Set<string>();
    for (const edge of displayEdges) {
      out.add(edge.from);
      inc.add(edge.to);
    }
    const order = new Map<string, number>();
    displayNodes.forEach((n, idx) => {
      order.set(n.id, idx + 1);
    });
    return { hasIncomingSet: inc, hasOutgoingSet: out, nodeOrderMap: order };
  }, [displayEdges, displayNodes]);

  const handleFitToView = () => {
    const vp = viewportRef.current;
    if (!vp || layout.width <= 0 || layout.height <= 0) {
      setZoom(1);
      return;
    }
    const availW = Math.max(240, vp.clientWidth - 40);
    const availH = Math.max(200, vp.clientHeight - 40);
    const fit = Math.min(availW / layout.width, availH / layout.height, 1.05);
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(fit * 20) / 20));
    setZoom(clamped);
  };

  const handleCanvasPointerDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("a") || target.closest("select")) {
      return;
    }
    const vp = viewportRef.current;
    if (!vp) return;
    panStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
    setIsPanning(true);
  };

  const handleCanvasPointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const st = panStateRef.current;
    const vp = viewportRef.current;
    if (!st.active || !vp) return;
    vp.scrollLeft = st.scrollLeft - (e.clientX - st.startX);
    vp.scrollTop = st.scrollTop - (e.clientY - st.startY);
  };

  const handleCanvasPointerEnd = () => {
    if (!panStateRef.current.active) return;
    panStateRef.current.active = false;
    setIsPanning(false);
  };

  const handleCanvasWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.08 : -0.08;
    setZoom((prev) =>
      Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round((prev + delta) * 100) / 100)),
    );
  };

  // Full causal lineage sets (all ancestors & descendants of selectedNodeId)
  const { ancestorIds, descendantIds } = useMemo(() => {
    const ancestors = new Set<string>();
    const descendants = new Set<string>();
    if (!effectiveSelectedNodeId) {
      return { ancestorIds: ancestors, descendantIds: descendants };
    }

    const incomingMap = new Map<string, string[]>();
    const outgoingMap = new Map<string, string[]>();
    for (const edge of displayEdges) {
      const inc = incomingMap.get(edge.to);
      if (inc) inc.push(edge.from);
      else incomingMap.set(edge.to, [edge.from]);

      const out = outgoingMap.get(edge.from);
      if (out) out.push(edge.to);
      else outgoingMap.set(edge.from, [edge.to]);
    }

    const upQueue = [...(incomingMap.get(effectiveSelectedNodeId) ?? [])];
    while (upQueue.length > 0) {
      const curr = upQueue.shift()!;
      if (curr === effectiveSelectedNodeId || ancestors.has(curr)) continue;
      ancestors.add(curr);
      for (const prev of incomingMap.get(curr) ?? []) {
        if (!ancestors.has(prev)) upQueue.push(prev);
      }
    }

    const downQueue = [...(outgoingMap.get(effectiveSelectedNodeId) ?? [])];
    while (downQueue.length > 0) {
      const curr = downQueue.shift()!;
      if (curr === effectiveSelectedNodeId || descendants.has(curr)) continue;
      descendants.add(curr);
      for (const next of outgoingMap.get(curr) ?? []) {
        if (!descendants.has(next)) downQueue.push(next);
      }
    }

    return { ancestorIds: ancestors, descendantIds: descendants };
  }, [displayEdges, effectiveSelectedNodeId]);

  const hasSelection = effectiveSelectedNodeId !== null && highlightedImpactNodeIds.size === 0;

  const stageBuckets = useMemo(() => {
    const plan: ReconciledNode[] = [];
    const build: ReconciledNode[] = [];
    const verify: ReconciledNode[] = [];
    const done: ReconciledNode[] = [];
    const waiting: ReconciledNode[] = [];
    for (const node of nodes) {
      const st = effectiveStates.get(node.id) ?? node.humanState;
      const hasImpl = node.matchedFiles.length > 0 || node.latestEvidence !== null;
      if (st === "needs_decision" && !hasImpl) {
        plan.push(node);
      } else if (st === "in_progress" || st === "needs_rework" || st === "blocked_upstream") {
        build.push(node);
      } else if (st === "ready_for_review" || (st === "needs_decision" && hasImpl)) {
        verify.push(node);
      } else if (st === "human_accepted") {
        done.push(node);
      } else {
        waiting.push(node);
      }
    }
    return { plan, build, verify, done, waiting };
  }, [nodes, effectiveStates]);

  const cycleStageNode = (bucket: ReconciledNode[]) => {
    if (bucket.length === 0) return;
    const idx = bucket.findIndex((n) => n.id === selectedNodeId);
    const next = bucket[(idx + 1) % bucket.length]!;
    onSelectNode(next.id);
  };

  const completionPct = nodes.length > 0 ? stageBuckets.done.length / nodes.length : 0;
  const ringRadius = 9;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - completionPct);

  return (
    <div className="studio-card flex h-full min-h-[320px] flex-col overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--pl-border)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-2">
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              className="shrink-0 -rotate-90"
              aria-hidden="true"
            >
              <circle
                cx="12"
                cy="12"
                r={ringRadius}
                fill="none"
                stroke="var(--pl-border-strong)"
                strokeWidth="2.5"
              />
              <circle
                cx="12"
                cy="12"
                r={ringRadius}
                fill="none"
                stroke={
                  nodes.length > 0 && stageBuckets.done.length === nodes.length
                    ? "var(--pl-badge-success-dot)"
                    : "var(--pl-accent)"
                }
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
                style={{
                  transition: "stroke-dashoffset 500ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              />
            </svg>
            <h2 className="title-4 shrink-0 whitespace-nowrap font-semibold text-[var(--pl-text-primary)]">
              {t.mapTitle}
            </h2>
          </div>
          {typeof attentionCount === "number" &&
            (attentionCount > 0 ? (
              <span className="caption-3 shrink-0 whitespace-nowrap rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 text-[var(--pl-badge-warn-text)] tabular-nums">
                {attentionCount} {t.fleetNeedsAttentionSuffix}
              </span>
            ) : (
              <span className="caption-4 shrink-0 whitespace-nowrap rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-2 py-0.5 text-[var(--pl-badge-success-text)]">
                {t.attentionAllClear}
              </span>
            ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {scopeDriftFiles && scopeDriftFiles.length > 0 && onOpenScopeDrift && (
            <button
              type="button"
              onClick={onOpenScopeDrift}
              className="motion-surface caption-4 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2.5 py-0.5 text-[var(--pl-badge-warn-text)] hover:border-[var(--pl-badge-warn-dot)] active:scale-[0.98]"
            >
              <AlertTriangleIcon className="h-3 w-3 shrink-0" />
              <span className="tabular-nums">
                {scopeDriftFiles.length} {t.focusDriftNotice}
              </span>
              <span className="font-semibold">{t.focusDriftInspectBtn}</span>
            </button>
          )}
          {onOpenContext && (
            <button
              type="button"
              onClick={onOpenContext}
              className={`motion-surface caption-4 inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-medium tabular-nums ${
                contextHealth?.status === "drifted"
                  ? "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)] hover:border-[var(--pl-badge-danger-dot)]"
                  : contextHealth?.status === "attention"
                    ? "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)] hover:border-[var(--pl-badge-warn-dot)]"
                    : "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)] hover:border-[var(--pl-badge-success-dot)]"
              }`}
            >
              <LayersIcon className="h-3 w-3 shrink-0" />
              <span>{t.contextOpenBtn}</span>
              {contextHealth && <span>{contextHealth.score}</span>}
            </button>
          )}
          {onOpenDelivery && nodes.length > 0 && (
            <button
              type="button"
              onClick={onOpenDelivery}
              className={`motion-surface caption-4 shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-medium ${
                stageBuckets.done.length === nodes.length
                  ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)] hover:border-[var(--pl-badge-success-dot)]"
                  : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
              }`}
            >
              {t.deliveryOpenBtn}
            </button>
          )}
          <span className="caption-4 shrink-0 whitespace-nowrap rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-muted)] tabular-nums">
            {stageBuckets.done.length}/{nodes.length}
          </span>
        </div>
      </div>

      {/* Rough Cold-Start Preview Banner with 1-Click AI Synthesis */}
      {showRoughBanner && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="caption-3 flex flex-wrap items-center gap-1.5 text-[var(--pl-badge-warn-text)]">
              <span>{t.roughPreviewBannerTitle}</span>
              {blueprintSourcePath && (
                <span className="caption-5 truncate rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface-elevated)] px-2 py-0 font-mono text-[var(--pl-badge-warn-text)]">
                  {blueprintSourcePath}
                </span>
              )}
            </div>
            <p className="caption-5 mt-0.5 text-[var(--pl-badge-warn-text)] opacity-90">
              {t.roughPreviewBannerDesc}
            </p>
            {synthError && (
              <p className="caption-4 mt-0.5 text-[var(--pl-badge-danger-text)]">{synthError}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {synthRunners.length > 0 && (
              <select
                value={selectedSynthRunner}
                onChange={(e) => setSelectedSynthRunner(e.target.value)}
                aria-label={t.newRequestRunnerLabel}
                className="caption-4 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface-elevated)] px-2 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                {synthRunners.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            )}
            {selectedSynthRunnerInfo?.supportsModelSelection &&
              (selectedSynthRunnerInfo.models?.length ?? 0) > 0 && (
                <select
                  value={selectedSynthModel}
                  onChange={(e) => {
                    setSelectedSynthModel(e.target.value);
                    savePreferredRunnerModel(selectedSynthRunner, e.target.value);
                  }}
                  aria-label={t.runnerModelLabel}
                  className="caption-4 max-w-[180px] rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface-elevated)] px-2 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                >
                  <option value="">{t.runnerModelDefaultOption}</option>
                  {(selectedSynthRunnerInfo.models ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  {selectedSynthModel &&
                    !(selectedSynthRunnerInfo.models ?? []).some(
                      (m) => m.id === selectedSynthModel,
                    ) && <option value={selectedSynthModel}>{selectedSynthModel}</option>}
                </select>
              )}
            <button
              type="button"
              disabled={synthesizing || !selectedSynthRunner}
              onClick={() => void handleSynthesize()}
              className="motion-surface button-xsm shrink-0 whitespace-nowrap rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-1.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {synthesizing ? t.roughPreviewSynthesizingBtn : t.roughPreviewSynthesizeBtn}
            </button>
          </div>
        </div>
      )}

      {/* Goal Anchor Bar */}
      {goal && goal.trim().length > 0 && (
        <div
          className="caption-5 truncate border-b border-[var(--pl-border-subtle)] bg-[var(--pl-surface-elevated)] px-4 py-2 text-[var(--pl-text-muted)]"
          title={goal}
        >
          <span className="font-semibold text-[var(--pl-text-primary)]">
            {t.blueprintGoalPrefix}
          </span>{" "}
          {goal}
        </div>
      )}

      {/* 1-Line Lifecycle Pipeline Strip */}
      <div className="caption-4 flex flex-wrap items-center gap-1.5 border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-4 py-2">
        {(
          [
            {
              key: "plan",
              label: t.lifecycleStagePlan,
              bucket: stageBuckets.plan,
              activeClass:
                "border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] text-[var(--pl-badge-info-text)] hover:border-[var(--pl-badge-info-dot)]",
            },
            {
              key: "build",
              label: t.lifecycleStageBuild,
              bucket: stageBuckets.build,
              activeClass:
                "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)] hover:border-[var(--pl-badge-danger-dot)]",
            },
            {
              key: "verify",
              label: t.lifecycleStageVerify,
              bucket: stageBuckets.verify,
              activeClass:
                "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)] hover:border-[var(--pl-badge-warn-dot)]",
            },
            {
              key: "done",
              label: t.lifecycleStageDone,
              bucket: stageBuckets.done,
              activeClass:
                "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)] hover:border-[var(--pl-badge-success-dot)]",
            },
          ] as const
        ).map((stage, idx) => (
          <React.Fragment key={stage.key}>
            {idx > 0 && (
              <span className="select-none text-[var(--pl-text-faint)]" aria-hidden="true">
                →
              </span>
            )}
            <button
              type="button"
              disabled={stage.bucket.length === 0}
              onClick={() => cycleStageNode(stage.bucket)}
              className={`motion-surface caption-4 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                stage.bucket.length > 0
                  ? `${stage.activeClass} active:scale-[0.98]`
                  : "cursor-default border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-faint)]"
              }`}
            >
              <span>{stage.label}</span>
              <span className="font-mono">{stage.bucket.length}</span>
            </button>
          </React.Fragment>
        ))}
        {onOpenDelivery && (
          <>
            <span className="select-none text-[var(--pl-text-faint)]" aria-hidden="true">
              →
            </span>
            <button
              type="button"
              onClick={onOpenDelivery}
              className={`motion-surface caption-4 inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                nodes.length > 0 && stageBuckets.done.length === nodes.length
                  ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] font-medium text-[var(--pl-badge-success-text)] hover:border-[var(--pl-badge-success-dot)]"
                  : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
              }`}
            >
              {t.deliveryStageLabel}
            </button>
          </>
        )}
        {stageBuckets.waiting.length > 0 && (
          <>
            <span className="select-none text-[var(--pl-border-strong)]" aria-hidden="true">
              ·
            </span>
            <button
              type="button"
              onClick={() => cycleStageNode(stageBuckets.waiting)}
              className="motion-surface caption-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-0.5 text-[var(--pl-text-muted)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            >
              <span>{t.lifecycleStageWaiting}</span>
              <span className="font-mono">{stageBuckets.waiting.length}</span>
            </button>
          </>
        )}
        {expandedIterationIds.size > 0 && (
          <button
            type="button"
            onClick={() => setExpandedIterationIds(new Set())}
            className="motion-surface caption-4 ml-auto inline-flex items-center gap-1 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-2.5 py-0.5 text-[var(--pl-badge-success-text)] hover:border-[var(--pl-badge-success-dot)] active:scale-[0.98]"
          >
            {t.iterationFoldAllBtn}
          </button>
        )}
        {!isDemo && !readonlyMode && onArchiveIteration && unarchivedAcceptedCount > 0 && (
          <button
            type="button"
            disabled={archiving}
            onClick={async () => {
              setArchiving(true);
              try {
                await onArchiveIteration();
              } finally {
                setArchiving(false);
              }
            }}
            className={`motion-surface caption-4 inline-flex items-center gap-1 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-0.5 text-[var(--pl-text-secondary)] hover:border-[var(--pl-badge-success-dot)] hover:text-[var(--pl-badge-success-text)] active:scale-[0.98] disabled:opacity-50 ${
              expandedIterationIds.size === 0 ? "ml-auto" : ""
            }`}
          >
            <span>{archiving ? t.iterationArchivingBtn : t.iterationArchiveBtn}</span>
            <span className="font-mono tabular-nums">{unarchivedAcceptedCount}</span>
          </button>
        )}
      </div>

      {/* Spatial Canvas Viewport with Floating Studio HUD */}
      <div className="relative min-h-0 flex-1 bg-[var(--pl-surface-inset)]">
        <div
          ref={viewportRef}
          onMouseDown={handleCanvasPointerDown}
          onMouseMove={handleCanvasPointerMove}
          onMouseUp={handleCanvasPointerEnd}
          onMouseLeave={handleCanvasPointerEnd}
          onWheel={handleCanvasWheel}
          className={`workbench-scroll h-full w-full overflow-auto p-5 ${
            isPanning ? "cursor-grabbing select-none" : "cursor-grab"
          }`}
        >
          {nodes.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] px-6 text-center">
              <p className="title-4 font-semibold text-[var(--pl-text-primary)]">
                {!isDemo && !readonlyMode ? t.emptyDagTitle : t.noBlueprintNodesTitle}
              </p>
              <p className="caption-5 mt-1.5 max-w-sm text-[var(--pl-text-muted)]">
                {!isDemo && !readonlyMode ? (
                  t.emptyDagDesc
                ) : (
                  <>
                    {t.noBlueprintNodesDescBefore}
                    <code className="rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 text-[var(--pl-text-primary)]">
                      .planlens/blueprint.json
                    </code>
                    {t.noBlueprintNodesDescMiddle}
                    <code className="rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 text-[var(--pl-text-primary)]">
                      --demo
                    </code>
                    {t.noBlueprintNodesDescAfter}
                  </>
                )}
              </p>
              {!isDemo && !readonlyMode && onOpenNewRequest && (
                <button
                  type="button"
                  onClick={onOpenNewRequest}
                  className="motion-surface button-xsm mt-4 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3.5 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)]"
                >
                  {t.emptyDagNewReqBtn}
                </button>
              )}
            </div>
          ) : (
            <div className="flex min-w-full justify-center pb-12">
              <div
                className="relative shrink-0"
                style={{
                  width: layout.width * zoom,
                  height: layout.height * zoom,
                }}
              >
                <div
                  className="relative origin-top-left"
                  style={{
                    width: layout.width,
                    height: layout.height,
                    transform: `scale(${zoom})`,
                    transition: isPanning
                      ? "none"
                      : "transform 280ms cubic-bezier(0.22, 1, 0.36, 1)",
                  }}
                >
                  <svg
                    width={layout.width}
                    height={layout.height}
                    className="pointer-events-none absolute inset-0"
                    aria-hidden="true"
                  >
                    <defs>
                      <pattern
                        id="blueprint-dot-grid"
                        width="20"
                        height="20"
                        patternUnits="userSpaceOnUse"
                      >
                        <circle cx="1" cy="1" r="0.95" fill="var(--pl-grid-dot)" />
                      </pattern>
                      <pattern
                        id="blueprint-major-grid"
                        width="100"
                        height="100"
                        patternUnits="userSpaceOnUse"
                      >
                        <path
                          d="M 100 0 L 0 0 0 100"
                          fill="none"
                          stroke="var(--pl-grid-major)"
                          strokeWidth="1"
                        />
                        <path
                          d="M -3 0 L 3 0 M 0 -3 L 0 3"
                          fill="none"
                          stroke="var(--pl-grid-dot)"
                          strokeWidth="1"
                        />
                      </pattern>
                      <marker
                        id="arrow-default"
                        viewBox="0 0 10 10"
                        refX="8.5"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path
                          d="M 1 1.5 L 8.5 5 L 1 8.5"
                          fill="none"
                          stroke="var(--pl-edge-default)"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </marker>
                      <marker
                        id="arrow-active"
                        viewBox="0 0 10 10"
                        refX="8.5"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path
                          d="M 1 1.5 L 8.5 5 L 1 8.5"
                          fill="none"
                          stroke="var(--pl-edge-active)"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </marker>
                      <marker
                        id="arrow-impact"
                        viewBox="0 0 10 10"
                        refX="8.5"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path
                          d="M 1 1.5 L 8.5 5 L 1 8.5"
                          fill="none"
                          stroke="var(--pl-edge-impact)"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </marker>
                      <marker
                        id="arrow-upstream"
                        viewBox="0 0 10 10"
                        refX="8.5"
                        refY="5"
                        markerWidth="6"
                        markerHeight="6"
                        orient="auto-start-reverse"
                      >
                        <path
                          d="M 1 1.5 L 8.5 5 L 1 8.5"
                          fill="none"
                          stroke="var(--pl-edge-upstream)"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </marker>
                    </defs>

                    <rect width="100%" height="100%" fill="url(#blueprint-dot-grid)" />
                    <rect width="100%" height="100%" fill="url(#blueprint-major-grid)" />

                    {layout.layersMeta.length > 1 && (
                      <line
                        x1={38}
                        y1={layout.layersMeta[0]!.centerY}
                        x2={38}
                        y2={layout.layersMeta[layout.layersMeta.length - 1]!.centerY}
                        stroke="var(--pl-axis-line)"
                        strokeWidth={1.5}
                        strokeDasharray="3 4"
                      />
                    )}

                    {/* Base causal wires */}
                    {layout.positionedEdges.map((item) => {
                      const isImpactEdge =
                        highlightedImpactNodeIds.has(item.edge.from) &&
                        highlightedImpactNodeIds.has(item.edge.to);
                      const isUpstreamEdge =
                        hasSelection &&
                        ancestorIds.has(item.edge.from) &&
                        (item.edge.to === selectedNodeId || ancestorIds.has(item.edge.to));
                      const isDownstreamEdge =
                        hasSelection &&
                        descendantIds.has(item.edge.to) &&
                        (item.edge.from === selectedNodeId || descendantIds.has(item.edge.from));
                      const isHighlighted = isImpactEdge || isUpstreamEdge || isDownstreamEdge;
                      const strokeColor = isImpactEdge
                        ? "var(--pl-edge-impact)"
                        : isUpstreamEdge
                          ? "var(--pl-edge-upstream)"
                          : isDownstreamEdge
                            ? "var(--pl-edge-active)"
                            : hasSelection
                              ? "var(--pl-edge-dim)"
                              : "var(--pl-edge-default)";
                      const markerId = isImpactEdge
                        ? "url(#arrow-impact)"
                        : isUpstreamEdge
                          ? "url(#arrow-upstream)"
                          : isDownstreamEdge
                            ? "url(#arrow-active)"
                            : "url(#arrow-default)";
                      return (
                        <g key={item.key}>
                          <path
                            d={item.path}
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth={
                              isImpactEdge
                                ? 2.2
                                : isUpstreamEdge || isDownstreamEdge
                                  ? 1.9
                                  : hasSelection
                                    ? 1.2
                                    : 1.5
                            }
                            opacity={
                              hasSelection && !isHighlighted ? 0.55 : isHighlighted ? 0.45 : 1
                            }
                            strokeDasharray={item.isBackEdge ? "4 3" : undefined}
                            markerEnd={markerId}
                          />
                          {isHighlighted && (
                            <path
                              d={item.path}
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth={isImpactEdge ? 2.2 : 1.9}
                              strokeLinecap="round"
                              className="edge-flow-active"
                              markerEnd={markerId}
                            />
                          )}
                        </g>
                      );
                    })}

                    {/* Node Port Sockets */}
                    {layout.positionedNodes.map(({ node, x, y, width, height }) => {
                      const hasIn = hasIncomingSet.has(node.id);
                      const hasOut = hasOutgoingSet.has(node.id);
                      const isNodeSelected = node.id === selectedNodeId;
                      const isNodeImpacted = highlightedImpactNodeIds.has(node.id);
                      const isNodeAnc = hasSelection && ancestorIds.has(node.id);
                      const isNodeDesc = hasSelection && descendantIds.has(node.id);
                      const portStroke = isNodeImpacted
                        ? "var(--pl-edge-impact)"
                        : isNodeAnc
                          ? "var(--pl-edge-upstream)"
                          : isNodeSelected || isNodeDesc
                            ? "var(--pl-edge-active)"
                            : "var(--pl-port-stroke)";
                      return (
                        <g key={`ports-${node.id}`}>
                          {hasIn && (
                            <circle
                              cx={x + width / 2}
                              cy={y}
                              r={3.5}
                              fill="var(--pl-port-fill)"
                              stroke={portStroke}
                              strokeWidth={1.6}
                            />
                          )}
                          {hasOut && (
                            <circle
                              cx={x + width / 2}
                              cy={y + height}
                              r={3.5}
                              fill="var(--pl-port-fill)"
                              stroke={portStroke}
                              strokeWidth={1.6}
                            />
                          )}
                        </g>
                      );
                    })}
                  </svg>

                  {layout.positionedEdges.map((item) => {
                    if (!item.edge.label) return null;
                    const isImpactEdge =
                      highlightedImpactNodeIds.has(item.edge.from) &&
                      highlightedImpactNodeIds.has(item.edge.to);
                    const isUpstreamEdge =
                      hasSelection &&
                      ancestorIds.has(item.edge.from) &&
                      (item.edge.to === effectiveSelectedNodeId || ancestorIds.has(item.edge.to));
                    const isDownstreamEdge =
                      hasSelection &&
                      descendantIds.has(item.edge.to) &&
                      (item.edge.from === effectiveSelectedNodeId ||
                        descendantIds.has(item.edge.from));
                    return (
                      <div
                        key={`${item.key}-label`}
                        className={`caption-4 pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border px-2.5 py-0.5 whitespace-nowrap shadow-[var(--pl-shadow-card)] ${
                          isImpactEdge
                            ? "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]"
                            : isUpstreamEdge
                              ? "border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] text-[var(--pl-badge-info-text)]"
                              : isDownstreamEdge
                                ? "border-[var(--pl-border-selected)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-primary)]"
                                : hasSelection
                                  ? "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-faint)] opacity-60"
                                  : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)]"
                        }`}
                        style={{ left: item.labelX, top: item.labelY }}
                      >
                        {getDemoEdgeLabel(item.edge.label, isDemo, locale)}
                      </div>
                    );
                  })}

                  {layout.layersMeta.map((lm) => (
                    <div
                      key={`layer-axis-${lm.layer}`}
                      className="caption-4 pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0.5 font-mono text-[var(--pl-text-muted)] whitespace-nowrap shadow-[var(--pl-shadow-card)] tabular-nums"
                      style={{ left: 38, top: lm.centerY }}
                    >
                      {t.lifecycleLayerLabel} {lm.layer + 1}
                    </div>
                  ))}

                  {layout.positionedNodes.map(({ node, x, y, width, height }) => {
                    const capsule = capsuleById.get(node.id);
                    if (capsule) {
                      const isCapsuleSelected = node.id === effectiveSelectedNodeId;
                      const isCapsuleAnc = hasSelection && ancestorIds.has(node.id);
                      const isCapsuleDesc = hasSelection && descendantIds.has(node.id);
                      const isCapsuleUnrelated =
                        hasSelection && !isCapsuleSelected && !isCapsuleAnc && !isCapsuleDesc;
                      const shortSha = capsule.iteration.commitSha?.slice(0, 7);
                      return (
                        <div
                          key={node.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => {
                            const firstChild = capsule.childNodes[0];
                            if (firstChild) onSelectNode(firstChild.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              const firstChild = capsule.childNodes[0];
                              if (firstChild) onSelectNode(firstChild.id);
                            }
                          }}
                          className={`motion-surface absolute flex cursor-pointer flex-col justify-between rounded-xl border border-dashed p-3.5 text-left active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                            isCapsuleSelected
                              ? "border-[var(--pl-badge-success-dot)] bg-[var(--pl-badge-success-bg)] shadow-[var(--pl-shadow-selected)]"
                              : isCapsuleUnrelated
                                ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-surface)] opacity-50 hover:opacity-100"
                                : "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] shadow-[var(--pl-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--pl-badge-success-dot)]"
                          }`}
                          style={{ left: x, top: y, width, height }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="caption-4 inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-surface-elevated)] px-2 py-0.5 text-[var(--pl-badge-success-text)]">
                              <span
                                className="inline-block h-1.5 w-1.5 rounded-full"
                                style={{
                                  backgroundColor: "var(--pl-badge-success-dot)",
                                }}
                              />
                              {t.iterationDeliveredBadge}
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedIterationIds((prev) => {
                                  const next = new Set(prev);
                                  next.add(capsule.iteration.id);
                                  return next;
                                });
                              }}
                              className="motion-surface caption-5 rounded-md border border-[var(--pl-badge-success-border)] bg-[var(--pl-surface-elevated)] px-2 py-0.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-badge-success-dot)]"
                            >
                              {t.iterationExpandBtn}
                            </button>
                          </div>

                          <div className="title-4 line-clamp-2 font-semibold text-[var(--pl-text-primary)]">
                            {capsule.iteration.label}
                          </div>

                          <div className="flex items-center justify-between gap-2">
                            <span className="caption-5 truncate text-[var(--pl-text-secondary)]">
                              {capsule.childNodes.length}
                              {t.iterationNodesCountSuffix}
                            </span>
                            {shortSha && (
                              <span className="caption-5 shrink-0 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-1.5 py-0 font-mono text-[var(--pl-text-muted)] tabular-nums">
                                {shortSha}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    }

                    const humanState = effectiveStates.get(node.id) ?? node.humanState;
                    const hasImplementation =
                      node.matchedFiles.length > 0 || node.latestEvidence !== null;
                    const segments = getLifecycleSegments(humanState, hasImplementation);
                    const meta = HUMAN_STATE_META[humanState];
                    const isSelected = node.id === selectedNodeId;
                    const isImpacted = highlightedImpactNodeIds.has(node.id);
                    const isAncestor = hasSelection && ancestorIds.has(node.id);
                    const isDescendant = hasSelection && descendantIds.has(node.id);
                    const isUnrelated = hasSelection && !isSelected && !isAncestor && !isDescendant;
                    const needsAttention =
                      humanState === "needs_rework" ||
                      humanState === "needs_decision" ||
                      humanState === "ready_for_review";
                    const localizedTitle = getDemoNodeTitle(node.id, node.title, isDemo, locale);
                    const stepNum = String(nodeOrderMap.get(node.id) ?? 0).padStart(2, "0");
                    const openAssumptions = node.assumptionStates.filter(
                      (a) => !(draftDecisions[a.id] ?? a.decision),
                    ).length;

                    const cardStyle: React.CSSProperties = {
                      left: x,
                      top: y,
                      width,
                      height,
                      boxShadow: isImpacted
                        ? "0 0 0 2px var(--pl-badge-warn-dot), var(--pl-shadow-card-hover)"
                        : isSelected
                          ? "var(--pl-shadow-selected)"
                          : undefined,
                    };

                    const cardBorderClass = isImpacted
                      ? "border-[var(--pl-badge-warn-dot)] bg-[var(--pl-badge-warn-bg)]"
                      : isSelected
                        ? "border-[var(--pl-border-selected)] bg-[var(--pl-surface-elevated)]"
                        : isUnrelated
                          ? "border-[var(--pl-border)] bg-[var(--pl-surface)] opacity-45 hover:-translate-y-0.5 hover:border-[var(--pl-border-strong)] hover:opacity-100 hover:shadow-[var(--pl-shadow-card-hover)]"
                          : needsAttention
                            ? "border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--pl-text-muted)] hover:shadow-[var(--pl-shadow-card-hover)]"
                            : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--pl-border-strong)] hover:shadow-[var(--pl-shadow-card-hover)]";

                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => onSelectNode(node.id)}
                        aria-pressed={isSelected}
                        className={`motion-surface absolute flex cursor-pointer flex-col justify-between rounded-xl border p-3.5 text-left active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--pl-surface-inset)] ${cardBorderClass}`}
                        style={cardStyle}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="caption-4 inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5"
                            style={{
                              backgroundColor: meta.badgeBg,
                              borderColor: meta.badgeBorder,
                              color: meta.badgeText,
                            }}
                          >
                            <span
                              className="inline-block h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: meta.dotColor }}
                            />
                            {getHumanStateLabel(humanState, locale, hasImplementation)}
                          </span>
                          {isImpacted ? (
                            <span
                              className={`caption-3 rounded-full border px-2 py-0 ${
                                originNodeIds.has(node.id)
                                  ? "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]"
                                  : "border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-badge-warn-text)]"
                              }`}
                            >
                              {originNodeIds.has(node.id) ? t.reworkSourceBadge : t.impactedBadge}
                            </span>
                          ) : isAncestor ? (
                            <span className="caption-4 shrink-0 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0 text-[var(--pl-badge-info-text)]">
                              {t.dagUpstreamBadge}
                            </span>
                          ) : isDescendant ? (
                            <span className="caption-4 shrink-0 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 text-[var(--pl-text-secondary)]">
                              {t.dagDownstreamBadge}
                            </span>
                          ) : node.iterationId && iterationById.has(node.iterationId) ? (
                            <span className="caption-5 shrink-0 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-1.5 py-0 font-mono text-[var(--pl-badge-success-text)]">
                              {node.iterationId}
                            </span>
                          ) : (
                            <span className="caption-5 shrink-0 font-mono text-[var(--pl-text-faint)] tabular-nums">
                              {stepNum}
                            </span>
                          )}
                        </div>

                        <div className="title-4 line-clamp-2 font-semibold text-[var(--pl-text-primary)]">
                          {localizedTitle}
                        </div>

                        <div className="space-y-1.5">
                          <div className="caption-5 flex items-center justify-between gap-2 text-[var(--pl-text-faint)]">
                            <div className="flex min-w-0 items-center gap-1.5">
                              {node.activeExecution &&
                              (node.activeExecution.status === "running" ||
                                node.activeExecution.status === "dispatched" ||
                                node.activeExecution.status === "failed") ? (
                                node.activeExecution.status === "failed" ? (
                                  <span className="truncate rounded-full border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-1.5 py-0 font-medium text-[var(--pl-badge-danger-text)]">
                                    {t.requestStatusFailed}
                                  </span>
                                ) : (
                                  <span className="inline-flex max-w-full items-center gap-1 truncate rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-1.5 py-0 text-[var(--pl-badge-info-text)]">
                                    <span className="inline-block h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--pl-badge-info-dot)]" />
                                    <span className="truncate">
                                      {node.activeExecution.runnerLabel}
                                    </span>
                                  </span>
                                )
                              ) : (
                                <>
                                  {node.matchedFiles.length > 0 && (
                                    <span className="font-mono tabular-nums">
                                      {node.matchedFiles.length} {t.canvasFilesChipSuffix}
                                    </span>
                                  )}
                                  {openAssumptions > 0 && (
                                    <span className="rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-1.5 py-0 text-[var(--pl-badge-info-text)] tabular-nums">
                                      {openAssumptions} {t.canvasPendingChipSuffix}
                                    </span>
                                  )}
                                </>
                              )}
                            </div>
                            {node.tryIt && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0 text-[var(--pl-text-secondary)]">
                                <PlayIcon className="h-2.5 w-2.5" />
                                <span>{t.canvasTryItChip}</span>
                              </span>
                            )}
                          </div>

                          <div
                            className="flex items-center gap-1.5"
                            title={t.lifecycleBarTooltip}
                            aria-hidden="true"
                          >
                            {segments.map((color, segIdx) => (
                              <span
                                key={segIdx}
                                className="h-1 flex-1 rounded-full"
                                style={{ backgroundColor: color }}
                              />
                            ))}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Floating Bottom-Left Causal Legend */}
        {nodes.length > 0 && (selectedNodeId || highlightedImpactNodeIds.size > 0) && (
          <div className="studio-hud caption-5 pointer-events-none absolute bottom-3 left-3 hidden items-center gap-3 rounded-full px-3 py-1.5 text-[var(--pl-text-muted)] sm:inline-flex">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-1.5 w-3 rounded-full bg-[var(--pl-edge-upstream)]" />
              {t.canvasLegendUpstream}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-1.5 w-3 rounded-full bg-[var(--pl-edge-active)]" />
              {t.canvasLegendDownstream}
            </span>
            {highlightedImpactNodeIds.size > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-1.5 w-3 rounded-full bg-[var(--pl-edge-impact)]" />
                {t.canvasLegendImpact}
              </span>
            )}
          </div>
        )}

        {/* Floating Bottom-Right Studio Zoom HUD */}
        {nodes.length > 0 && (
          <div className="studio-hud absolute right-3 bottom-3 inline-flex items-center gap-0.5 rounded-full p-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - 0.1) * 100) / 100))}
              title={t.canvasZoomOut}
              aria-label={t.canvasZoomOut}
              className="motion-surface inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] active:scale-95"
            >
              <ZoomOutIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              title={t.canvasResetZoom}
              className="motion-surface caption-5 min-w-12 rounded-full px-1.5 py-1 font-mono text-[var(--pl-text-secondary)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] tabular-nums"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + 0.1) * 100) / 100))}
              title={t.canvasZoomIn}
              aria-label={t.canvasZoomIn}
              className="motion-surface inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] active:scale-95"
            >
              <ZoomInIcon className="h-3.5 w-3.5" />
            </button>
            <span className="mx-0.5 h-3.5 w-px bg-[var(--pl-border)]" aria-hidden="true" />
            <button
              type="button"
              onClick={handleFitToView}
              title={t.canvasFitView}
              aria-label={t.canvasFitView}
              className="motion-surface inline-flex h-7 w-7 items-center justify-center rounded-full text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] active:scale-95"
            >
              <MaximizeIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Compact Collapsible Requirements Queue Footer (hidden when empty) */}
      {requests && requests.length > 0 && (
        <div className="shrink-0 border-t border-[var(--pl-border)] bg-[var(--pl-surface-elevated)]">
          <button
            type="button"
            aria-expanded={requestsOpen}
            onClick={() => setRequestsOpen((prev) => !prev)}
            className="motion-surface caption-4 flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-[var(--pl-surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--pl-ring-focus)]"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--pl-text-primary)]">
              {requestsOpen ? (
                <ChevronDownIcon className="h-3.5 w-3.5 text-[var(--pl-text-muted)]" />
              ) : (
                <ChevronRightIcon className="h-3.5 w-3.5 text-[var(--pl-text-muted)]" />
              )}
              {t.requestsStripTitle}
              <span className="caption-4 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 font-mono text-[var(--pl-text-muted)] tabular-nums">
                {requests.length}
              </span>
            </span>
            <span className="caption-5 truncate text-[var(--pl-text-muted)]">
              {requests[0]?.title}
            </span>
          </button>
          {requestsOpen && (
            <div className="workbench-scroll max-h-44 divide-y divide-[var(--pl-border-subtle)] overflow-y-auto border-t border-[var(--pl-border)] bg-[var(--pl-surface)]">
              {requests.map((reqItem) => {
                const sm = getReqStatusMeta(reqItem.status);
                const isExp = expandedReqId === reqItem.id;
                return (
                  <div key={reqItem.id} className="caption-5 px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => setExpandedReqId(isExp ? null : reqItem.id)}
                      className="flex w-full items-center justify-between gap-2 text-left"
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <span
                          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: sm.dotColor }}
                        />
                        <span className="truncate font-medium text-[var(--pl-text-primary)]">
                          {reqItem.title}
                        </span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0 text-[var(--pl-text-muted)]">
                          {reqItem.runnerLabel}
                        </span>
                        <span className="caption-4 text-[var(--pl-text-secondary)]">
                          {sm.label}
                        </span>
                      </span>
                    </button>
                    {isExp && (
                      <div className="mt-2 space-y-1.5 pl-3.5 text-[var(--pl-text-secondary)]">
                        <p>{reqItem.expectedOutcome}</p>
                        {reqItem.outputTail && (
                          <pre className="workbench-scroll max-h-24 overflow-auto rounded-lg border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)] p-2.5 font-mono text-xs text-[#F5F5F5] whitespace-pre-wrap">
                            {reqItem.outputTail}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
