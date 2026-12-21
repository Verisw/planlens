import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BlueprintGraph, computeEffectiveReworkDetails } from "./components/BlueprintGraph";
import { CommandPalette } from "./components/CommandPalette";
import { ContextModal } from "./components/ContextModal";
import { DeliveryModal } from "./components/DeliveryModal";
import { FleetOverview } from "./components/FleetOverview";
import { FocusList } from "./components/FocusList";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FileCodeIcon,
  GitBranchIcon,
  MoonIcon,
  PlanLensLogoIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SunIcon,
  XIcon,
} from "./components/Icons";
import { LaunchProjectModal } from "./components/LaunchProjectModal";
import { NewRequirementModal } from "./components/NewRequirementModal";
import { NodeInspector, UnifiedDiffView } from "./components/NodeInspector";
import {
  getDemoAssumptionStatement,
  getDemoBlueprintTitle,
  getDemoGeneralNotes,
  getDemoNodeTitle,
  getDemoOptionLabel,
  type Locale,
  loadInitialLocale,
  MESSAGES,
  persistLocale,
} from "./i18n";
import { applyTheme, loadInitialTheme, persistTheme, type StudioTheme } from "./theme";
import {
  type ActivityEvent,
  type FleetServerStatus,
  isDecisionEqual,
  isSignoffEqual,
  loadPreferredRunnerId,
  loadPreferredRunnerModel,
  type NodeSignoff,
  type ProjectContextSnapshot,
  type ReconciledNode,
  type ReviewDecision,
  type RunnerInfo,
  type ScopeDriftExplanation,
  type VerifyResponse,
  type WorkbenchSnapshot,
} from "./types";

const CONFIRMED_CMDS_STORAGE_KEY = "planlens:confirmed-verify-cmds";

type SseStatus = "connecting" | "live" | "reconnecting";

function loadConfirmedCommands(): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(CONFIRMED_CMDS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === "string"));
    }
  } catch {
    // Ignore storage errors (e.g., private browsing restrictions)
  }
  return new Set();
}

function persistConfirmedCommands(cmds: Set<string>): void {
  try {
    window.sessionStorage.setItem(CONFIRMED_CMDS_STORAGE_KEY, JSON.stringify(Array.from(cmds)));
  } catch {
    // Ignore storage errors
  }
}

function buildAgentPrompt(
  snapshot: WorkbenchSnapshot,
  effectiveDecisions: ReviewDecision[],
  effectiveSignoffs: NodeSignoff[],
  generalNotes: string,
  locale: Locale,
): string {
  const t = MESSAGES[locale];
  const isDemo = snapshot.mode.demo;
  const lines: string[] = [];
  const bpTitle = getDemoBlueprintTitle(snapshot.blueprint.title, isDemo, locale);
  lines.push(`${t.promptHeaderPrefix} ${bpTitle}`);
  lines.push("");
  lines.push(
    `- **${t.promptBlueprintVersion}** ${snapshot.blueprint.version} | **${t.promptOverallStatus}** ${snapshot.overallStatus}`,
  );
  if (snapshot.git.isGitRepo) {
    lines.push(
      `- **${t.promptBranch}** \`${snapshot.git.branch}\` | **${t.promptBaseRef}** \`${snapshot.git.baseRef}\` | **${t.promptHead}** \`${snapshot.git.headSha.slice(0, 7)}\``,
    );
  }
  if (snapshot.git.warning) {
    lines.push(`- **${t.promptGitWarning}** ${snapshot.git.warning}`);
  }
  lines.push(
    `- **${t.promptProgress}** ${snapshot.summary.verifiedCount}/${snapshot.summary.totalNodes} ${t.promptVerifiedWord}, ${snapshot.summary.failedOrDriftCount} ${t.promptFailedWord}, ${snapshot.summary.warningsCount} ${t.promptWarningsWord}, ${snapshot.summary.scopeDriftCount} ${t.promptScopeDriftWord}`,
  );
  lines.push("");

  const nodeTitleById = new Map(
    snapshot.nodes.map((n) => [n.id, getDemoNodeTitle(n.id, n.title, isDemo, locale)]),
  );
  const assumptionStatementById = new Map<string, string>();
  for (const node of snapshot.nodes) {
    for (const a of node.assumptionStates) {
      assumptionStatementById.set(
        a.id,
        getDemoAssumptionStatement(a.id, a.statement, isDemo, locale),
      );
    }
  }

  const overrides = effectiveDecisions.filter((d) => d.action === "override");
  const rejections = effectiveDecisions.filter((d) => d.action === "reject");
  const approvedCount = effectiveDecisions.filter((d) => d.action === "approve").length;

  lines.push(t.promptDecisionsTitle);
  if (overrides.length === 0 && rejections.length === 0) {
    lines.push(
      approvedCount > 0
        ? `${t.promptNoOverridesWithApprovedPrefix}${approvedCount}${t.promptNoOverridesWithApprovedSuffix}`
        : t.promptNoDecisionsYet,
    );
  } else {
    if (overrides.length > 0) {
      lines.push(t.promptOverridesTitle);
      for (const d of overrides) {
        const nodeLabel = nodeTitleById.get(d.nodeId) ?? d.nodeId;
        const stmt = assumptionStatementById.get(d.assumptionId);
        const choiceLabel = d.selectedOption
          ? getDemoOptionLabel(d.selectedOption, isDemo, locale)
          : "";
        const choice = choiceLabel ? ` -> **${choiceLabel}**` : "";
        const note = d.note ? ` — ${t.promptNotePrefix} ${d.note}` : "";
        lines.push(
          `- **[${nodeLabel}]** \`${d.assumptionId}\`${choice}${stmt ? ` ("${stmt}")` : ""}${note}`,
        );
      }
      lines.push("");
    }
    if (rejections.length > 0) {
      lines.push(t.promptRejectionsTitle);
      for (const d of rejections) {
        const nodeLabel = nodeTitleById.get(d.nodeId) ?? d.nodeId;
        const stmt = assumptionStatementById.get(d.assumptionId);
        const note = d.note ? ` — ${t.promptNotePrefix} ${d.note}` : "";
        lines.push(
          `- **[${nodeLabel}]** \`${d.assumptionId}\`${stmt ? ` ("${stmt}")` : ""}${note}`,
        );
      }
      lines.push("");
    }
    if (approvedCount > 0) {
      lines.push(`${t.promptOtherApprovedPrefix}${approvedCount}${t.promptOtherApprovedSuffix}`);
    }
  }
  lines.push("");

  const notesWithText = effectiveDecisions.filter(
    (d) => d.action === "approve" && d.note && d.note.trim().length > 0,
  );
  if (notesWithText.length > 0) {
    lines.push(t.promptNotesOnApprovedTitle);
    for (const d of notesWithText) {
      const nodeLabel = nodeTitleById.get(d.nodeId) ?? d.nodeId;
      lines.push(`- **[${nodeLabel}]** \`${d.assumptionId}\`: ${d.note}`);
    }
    lines.push("");
  }

  if (snapshot.scopeDriftFiles.length > 0) {
    lines.push(t.promptScopeDriftTitle);
    for (const file of snapshot.scopeDriftFiles) {
      lines.push(`- \`${file.path}\` (${file.status}, +${file.additions}/-${file.deletions})`);
    }
    lines.push(t.promptScopeDriftHint);
    lines.push("");
  }

  const nodesWithFindings = snapshot.nodes.filter((n) => n.findings.length > 0);
  if (nodesWithFindings.length > 0) {
    lines.push(t.promptHonestyWarningsTitle);
    for (const node of nodesWithFindings) {
      const nodeLabel = getDemoNodeTitle(node.id, node.title, isDemo, locale);
      lines.push(`- **${nodeLabel}** (\`${node.id}\`):`);
      for (const f of node.findings.slice(0, 10)) {
        lines.push(`  - \`${f.path}:${f.line}\` [${f.marker}] \`${f.snippet}\``);
      }
      if (node.findings.length > 10) {
        lines.push(
          `  - ${t.promptMoreFindingsPrefix}${node.findings.length - 10}${t.promptMoreFindingsSuffix}`,
        );
      }
    }
    lines.push("");
  }

  const failedNodes = snapshot.nodes.filter((n) => n.status === "drift_or_failed");
  if (failedNodes.length > 0) {
    lines.push(t.promptFailedNodesTitle);
    for (const node of failedNodes) {
      const nodeLabel = getDemoNodeTitle(node.id, node.title, isDemo, locale);
      const exitCode = node.latestEvidence?.exitCode ?? t.promptUnknownExit;
      lines.push(
        `- **${nodeLabel}** (\`${node.id}\`) — ${t.exitCodePrefix} ${exitCode}${node.verifyCmd ? ` (\`${node.verifyCmd}\`)` : ""}`,
      );
    }
    lines.push("");
  }

  const reworkSignoffs = effectiveSignoffs.filter((s) => s.action === "rework");
  const acceptedSignoffs = effectiveSignoffs.filter((s) => s.action === "accepted");
  if (reworkSignoffs.length > 0 || acceptedSignoffs.length > 0) {
    lines.push(
      locale === "zh" ? "## 节点人工验收与返工联动" : "## Human Node Sign-Offs & Rework Cascade",
    );
    for (const s of reworkSignoffs) {
      const nodeLabel = nodeTitleById.get(s.nodeId) ?? s.nodeId;
      const note = s.note ? ` — ${s.note}` : "";
      lines.push(`- [REWORK] **${nodeLabel}** (\`${s.nodeId}\`)${note}`);
    }
    if (acceptedSignoffs.length > 0) {
      lines.push(
        locale === "zh"
          ? `- 已验收通过：${acceptedSignoffs.map((s) => `\`${s.nodeId}\``).join("、")}`
          : `- Accepted: ${acceptedSignoffs.map((s) => `\`${s.nodeId}\``).join(", ")}`,
      );
    }
    lines.push("");
  }

  if (generalNotes.trim().length > 0) {
    lines.push(t.promptGeneralNotesTitle);
    lines.push(generalNotes.trim());
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

function collectEffectiveDecisions(
  snapshot: WorkbenchSnapshot,
  draftDecisions: Record<string, ReviewDecision>,
): ReviewDecision[] {
  const byId = new Map<string, ReviewDecision>();
  for (const node of snapshot.nodes) {
    for (const assumption of node.assumptionStates) {
      const draft = draftDecisions[assumption.id];
      const active = draft ?? assumption.decision;
      if (active) {
        byId.set(assumption.id, active);
      }
    }
  }
  return Array.from(byId.values());
}

export const App: React.FC = () => {
  const [locale, setLocale] = useState<Locale>(loadInitialLocale);
  const t = MESSAGES[locale];
  const [theme, setTheme] = useState<StudioTheme>(loadInitialTheme);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: StudioTheme = prev === "dark" ? "light" : "dark";
      applyTheme(next);
      persistTheme(next);
      return next;
    });
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const [snapshot, setSnapshot] = useState<WorkbenchSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"fleet" | "map" | "focus">("map");
  const userPickedTabRef = useRef(false);
  const pendingSelectNodeIdRef = useRef<string | null>(null);
  const [hostWorkspaceId, setHostWorkspaceId] = useState<string | null>(null);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [sseStatus, setSseStatus] = useState<SseStatus>("connecting");

  const apiBase = useMemo(() => {
    if (!activeWorkspaceId || !hostWorkspaceId || activeWorkspaceId === hostWorkspaceId) {
      return "";
    }
    return `/api/fleet/proxy/${encodeURIComponent(activeWorkspaceId)}`;
  }, [activeWorkspaceId, hostWorkspaceId]);

  const handleChangeLocale = useCallback((next: Locale) => {
    setLocale(next);
    persistLocale(next);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    document.title = t.pageTitle;
  }, [locale, t.pageTitle]);

  const [draftDecisions, setDraftDecisions] = useState<Record<string, ReviewDecision>>({});
  const [draftSignoffs, setDraftSignoffs] = useState<Record<string, NodeSignoff>>({});
  const [clearedSignoffNodeIds, setClearedSignoffNodeIds] = useState<Set<string>>(() => new Set());
  const [rawImpactNodeIds, setRawImpactNodeIds] = useState<string[]>([]);
  const [draftGeneralNotes, setDraftGeneralNotes] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveToast, setSaveToast] = useState<{
    kind: "success" | "error";
    text: string;
    showCopyAction?: boolean;
    showDispatchAction?: boolean;
  } | null>(null);

  const [verifyingNodeId, setVerifyingNodeId] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [pendingVerifyNode, setPendingVerifyNode] = useState<ReconciledNode | null>(null);
  const confirmedCmdsRef = useRef<Set<string>>(loadConfirmedCommands());

  const [driftModalFile, setDriftModalFile] = useState<string | null>(null);
  const [driftDiffState, setDriftDiffState] = useState<{
    loading: boolean;
    error: string | null;
    diff: string;
    explanation: ScopeDriftExplanation | null;
  }>({ loading: false, error: null, diff: "", explanation: null });
  const [driftTargetNodeId, setDriftTargetNodeId] = useState<string>("");
  const [driftRawDiffOpen, setDriftRawDiffOpen] = useState(true);

  const [copyFallbackText, setCopyFallbackText] = useState<string | null>(null);
  const fallbackTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [terminalWaiterCount, setTerminalWaiterCount] = useState(0);
  const [, setActivityFeed] = useState<ActivityEvent[]>([]);
  const [fleet, setFleet] = useState<FleetServerStatus[]>([]);
  const [fleetOpen, setFleetOpen] = useState(false);
  const fleetContainerRef = useRef<HTMLDivElement | null>(null);
  const [notifyEnabled, setNotifyEnabled] = useState(false);
  const [newReqModalOpen, setNewReqModalOpen] = useState(false);
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [deliveryModalOpen, setDeliveryModalOpen] = useState(false);
  const [contextModalOpen, setContextModalOpen] = useState(false);
  const [contextHealth, setContextHealth] = useState<{
    score: number;
    status: "synced" | "attention" | "drifted";
    issueCount: number;
  } | null>(null);
  const prevAttentionRef = useRef<number | null>(null);
  const [verifyStreamByNode, setVerifyStreamByNode] = useState<Record<string, string>>({});

  const mergeActivity = useCallback((incoming: ActivityEvent[]) => {
    setActivityFeed((prev) => {
      const seen = new Set<string>();
      const merged: ActivityEvent[] = [];
      for (const item of [...incoming, ...prev]) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        merged.push(item);
        if (merged.length >= 30) break;
      }
      return merged;
    });
  }, []);

  const showToast = useCallback((kind: "success" | "error", text: string) => {
    setSaveToast({ kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setSaveToast(null);
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    if (!snapshot) return;
    let cancelled = false;
    fetch(`${apiBase}/api/context?lang=${locale}`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as ProjectContextSnapshot;
      })
      .then((ctx) => {
        if (cancelled || !ctx) return;
        setContextHealth({
          score: ctx.health.score,
          status: ctx.health.status,
          issueCount: ctx.health.issues.length,
        });
      })
      .catch(() => {
        // Non-fatal: keep previous context health badge
      });
    return () => {
      cancelled = true;
    };
  }, [snapshot, apiBase, locale]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const fetchState = useCallback(
    async (isInitial = false) => {
      if (isInitial) {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const res = await fetch(`${apiBase}/api/state`, { cache: "no-store" });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const next = (await res.json()) as WorkbenchSnapshot;
        setSnapshot(next);
        if (apiBase === "" && next.workspace?.id) {
          setHostWorkspaceId((prev) => prev ?? next.workspace!.id);
          setActiveWorkspaceId((prev) => prev ?? next.workspace!.id);
        }
        if (next.live) {
          setTerminalWaiterCount(next.live.terminalWaiterCount);
          mergeActivity(next.live.recentActivity);
        }
        setLoadError(null);
        setSelectedNodeId((prev) => {
          const pendingTarget = pendingSelectNodeIdRef.current;
          if (pendingTarget && next.nodes.some((n) => n.id === pendingTarget)) {
            pendingSelectNodeIdRef.current = null;
            return pendingTarget;
          }
          if (prev && next.nodes.some((n) => n.id === prev)) {
            return prev;
          }
          const firstAttention = next.nodes.find(
            (n) =>
              n.humanState === "needs_rework" ||
              n.humanState === "needs_decision" ||
              n.humanState === "ready_for_review",
          );
          return firstAttention?.id ?? next.nodes[0]?.id ?? null;
        });
      } catch (err: unknown) {
        if (isInitial) {
          setLoadError(err instanceof Error ? err.message : t.failedToLoadState);
        }
      } finally {
        if (isInitial) {
          setLoading(false);
        }
      }
    },
    [apiBase, mergeActivity, t.failedToLoadState],
  );

  useEffect(() => {
    void fetchState(true);
  }, [fetchState]);

  // Real-time SSE updates without clobbering unsaved draft review decisions
  useEffect(() => {
    let source: EventSource | null = null;
    try {
      source = new EventSource(`${apiBase}/api/events`);
      source.onopen = () => {
        setSseStatus("live");
      };
      source.addEventListener("connected", (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data) as {
            terminalWaiterCount?: number;
            recentActivity?: ActivityEvent[];
          };
          if (typeof payload.terminalWaiterCount === "number") {
            setTerminalWaiterCount(payload.terminalWaiterCount);
          }
          if (Array.isArray(payload.recentActivity)) {
            mergeActivity(payload.recentActivity);
          }
        } catch {
          // Ignore malformed event payload
        }
      });
      source.addEventListener("waiter-status", (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data) as {
            terminalWaiterCount?: number;
          };
          if (typeof payload.terminalWaiterCount === "number") {
            setTerminalWaiterCount(payload.terminalWaiterCount);
          }
        } catch {
          // Ignore malformed event payload
        }
      });
      source.addEventListener("activity", (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data) as ActivityEvent;
          if (payload && typeof payload.id === "string") {
            mergeActivity([payload]);
          }
        } catch {
          // Ignore malformed event payload
        }
      });
      source.addEventListener("verify-chunk", (evt) => {
        try {
          const payload = JSON.parse((evt as MessageEvent).data) as {
            nodeId?: string;
            chunk?: string;
          };
          if (payload.nodeId && typeof payload.chunk === "string") {
            const nodeId = payload.nodeId;
            const chunk = payload.chunk;
            setVerifyStreamByNode((prev) => {
              const combined = (prev[nodeId] ?? "") + chunk;
              const capped =
                combined.length > 16000 ? combined.slice(combined.length - 16000) : combined;
              return { ...prev, [nodeId]: capped };
            });
          }
        } catch {
          // Ignore malformed event payload
        }
      });
      source.addEventListener("review-submitted", () => {
        void fetchState(false);
      });
      source.addEventListener("update", () => {
        void fetchState(false);
      });
      source.onerror = () => {
        setSseStatus("reconnecting");
      };
    } catch {
      setSseStatus("reconnecting");
    }

    return () => {
      source?.close();
    };
  }, [apiBase, fetchState, mergeActivity]);

  const savedGeneralNotes = snapshot?.review?.generalNotes ?? "";
  const displayedGeneralNotes =
    draftGeneralNotes !== null
      ? draftGeneralNotes
      : getDemoGeneralNotes(savedGeneralNotes, snapshot?.mode.demo ?? false, locale);
  const effectiveGeneralNotes = draftGeneralNotes ?? savedGeneralNotes;

  const isDirty = useMemo(() => {
    if (!snapshot) return false;
    if (clearedSignoffNodeIds.size > 0) return true;
    if (draftGeneralNotes !== null && draftGeneralNotes !== savedGeneralNotes) {
      return true;
    }
    for (const node of snapshot.nodes) {
      for (const a of node.assumptionStates) {
        const draft = draftDecisions[a.id];
        if (draft && !isDecisionEqual(draft, a.decision)) {
          return true;
        }
      }
      const draftSignoff = draftSignoffs[node.id];
      if (draftSignoff && (node.signoffStale || !isSignoffEqual(draftSignoff, node.humanSignoff))) {
        return true;
      }
    }
    return false;
  }, [
    snapshot,
    draftDecisions,
    draftSignoffs,
    clearedSignoffNodeIds,
    draftGeneralNotes,
    savedGeneralNotes,
  ]);

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!isDirty) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  // Escape closes modals
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (copyFallbackText !== null) {
        setCopyFallbackText(null);
      } else if (pendingVerifyNode !== null) {
        setPendingVerifyNode(null);
      } else if (driftModalFile !== null) {
        setDriftModalFile(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [copyFallbackText, pendingVerifyNode, driftModalFile]);

  // Auto-select fallback textarea when shown
  useEffect(() => {
    if (copyFallbackText !== null && fallbackTextareaRef.current) {
      fallbackTextareaRef.current.focus();
      fallbackTextareaRef.current.select();
    }
  }, [copyFallbackText]);

  // Fetch causal explanation & diff for scope drift modal
  useEffect(() => {
    if (driftModalFile === null) return;
    let cancelled = false;
    setDriftDiffState({
      loading: true,
      error: null,
      diff: "",
      explanation: null,
    });
    setDriftRawDiffOpen(true);

    fetch(
      `${apiBase}/api/scope/explain?file=${encodeURIComponent(driftModalFile)}&lang=${locale}`,
      { cache: "no-store" },
    )
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(payload?.error ?? `HTTP ${res.status}`);
        }
        return (await res.json()) as ScopeDriftExplanation;
      })
      .then((data) => {
        if (!cancelled) {
          setDriftDiffState({
            loading: false,
            error: null,
            diff: data.diff,
            explanation: data,
          });
          setDriftTargetNodeId(
            data.suggestedNodeId || selectedNodeId || snapshot?.nodes[0]?.id || "",
          );
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setDriftDiffState({
            loading: false,
            error: err instanceof Error ? err.message : t.toastDiffLoadFailed,
            diff: "",
            explanation: null,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [apiBase, driftModalFile, locale, selectedNodeId, snapshot?.nodes, t.toastDiffLoadFailed]);

  const handleUpdateDecision = useCallback(
    (decision: ReviewDecision) => {
      setDraftDecisions((prev) => {
        const next = { ...prev };
        // If user reverted back to exact saved decision, clean up draft key
        const saved = snapshot?.nodes
          .flatMap((n) => n.assumptionStates)
          .find((a) => a.id === decision.assumptionId)?.decision;
        if (isDecisionEqual(decision, saved)) {
          delete next[decision.assumptionId];
        } else {
          next[decision.assumptionId] = decision;
        }
        return next;
      });
    },
    [snapshot],
  );

  const handleUpdateSignoff = useCallback(
    (signoff: NodeSignoff | null, nodeId: string) => {
      const targetNode = snapshot?.nodes.find((n) => n.id === nodeId);
      const saved = targetNode?.humanSignoff;
      if (!signoff) {
        setDraftSignoffs((prev) => {
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
        if (saved) {
          setClearedSignoffNodeIds((prev) => {
            const next = new Set(prev);
            next.add(nodeId);
            return next;
          });
        }
        return;
      }
      setClearedSignoffNodeIds((prev) => {
        if (!prev.has(nodeId)) return prev;
        const next = new Set(prev);
        next.delete(nodeId);
        return next;
      });
      setDraftSignoffs((prev) => {
        const next = { ...prev };
        if (!targetNode?.signoffStale && isSignoffEqual(signoff, saved)) {
          delete next[nodeId];
        } else {
          next[nodeId] = signoff;
        }
        return next;
      });
    },
    [snapshot],
  );

  const effectiveDraftSignoffs = useMemo(() => {
    const merged: Record<string, NodeSignoff | undefined> = {
      ...draftSignoffs,
    };
    for (const clearedId of clearedSignoffNodeIds) {
      if (!(clearedId in merged)) {
        merged[clearedId] = undefined;
      }
    }
    return merged;
  }, [draftSignoffs, clearedSignoffNodeIds]);

  const collectEffectiveSignoffs = useCallback(
    (
      snap: WorkbenchSnapshot,
      drafts: Record<string, NodeSignoff>,
      clearedIds: Set<string>,
    ): NodeSignoff[] => {
      const byId = new Map<string, NodeSignoff>();
      for (const node of snap.nodes) {
        if (node.id in drafts) {
          byId.set(node.id, drafts[node.id]!);
        } else if (!clearedIds.has(node.id) && node.humanSignoff) {
          byId.set(node.id, node.humanSignoff);
        }
      }
      return Array.from(byId.values());
    },
    [],
  );

  const copyTextToClipboard = useCallback(async (text: string): Promise<boolean> => {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall through to fallback modal
      }
    }
    setCopyFallbackText(text);
    return false;
  }, []);

  const handleCopyPromptOnly = useCallback(async () => {
    if (!snapshot) return;
    const decisionsToSend = collectEffectiveDecisions(snapshot, draftDecisions);
    const signoffsToSend = collectEffectiveSignoffs(snapshot, draftSignoffs, clearedSignoffNodeIds);
    const prompt = buildAgentPrompt(
      snapshot,
      decisionsToSend,
      signoffsToSend,
      displayedGeneralNotes,
      locale,
    );
    const copied = await copyTextToClipboard(prompt);
    if (copied) {
      showToast("success", t.toastPromptCopied);
    }
  }, [
    snapshot,
    draftDecisions,
    draftSignoffs,
    clearedSignoffNodeIds,
    collectEffectiveSignoffs,
    displayedGeneralNotes,
    locale,
    copyTextToClipboard,
    showToast,
    t.toastPromptCopied,
  ]);

  const handleConfirmAndSend = useCallback(async () => {
    if (!snapshot || saving) return;

    const decisionsToSend = collectEffectiveDecisions(snapshot, draftDecisions);
    const signoffsToSend = collectEffectiveSignoffs(snapshot, draftSignoffs, clearedSignoffNodeIds);
    const clearNodeSignoffs = Array.from(clearedSignoffNodeIds);

    if (snapshot.mode.readonly) {
      await handleCopyPromptOnly();
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`${apiBase}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: decisionsToSend,
          nodeSignoffs: signoffsToSend,
          ...(clearNodeSignoffs.length > 0 ? { clearNodeSignoffs } : {}),
          generalNotes: effectiveGeneralNotes,
          submitToTerminal: true,
          locale,
        }),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(payload?.error ?? `HTTP ${res.status}`);
      }
      const updated = (await res.json()) as WorkbenchSnapshot;
      setSnapshot(updated);
      if (updated.live) {
        setTerminalWaiterCount(updated.live.terminalWaiterCount);
        mergeActivity(updated.live.recentActivity);
      }
      setDraftDecisions({});
      setDraftSignoffs({});
      setClearedSignoffNodeIds(new Set());
      setDraftGeneralNotes(null);
      void fetchFleet();

      const reapedCount = (updated.reapedTerminals ?? []).filter((r) => r.ok).length;
      const reapedSuffix =
        reapedCount > 0
          ? ` · ${t.terminalReapedToastPrefix}${reapedCount}${t.terminalReapedToastSuffix}`
          : "";
      const delivered = updated.delivery?.deliveredToWaiters ?? 0;
      const feedbackPath = updated.delivery?.feedbackPath;
      if (delivered > 0) {
        showToast(
          "success",
          `${t.toastDeliveredToWaitersPrefix}${delivered}${t.toastDeliveredToWaitersSuffix}${reapedSuffix}`,
        );
      } else if (updated.mode.demo) {
        showToast("success", t.toastConfirmedDemo);
      } else if (feedbackPath) {
        setSaveToast({
          kind: "success",
          text: `${t.toastConfirmedSavedPrefix}${feedbackPath}${reapedSuffix}`,
          showCopyAction: true,
          showDispatchAction: true,
        });
      } else {
        showToast("success", `${t.toastSavedAndCopied}${reapedSuffix}`);
      }
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : t.toastSaveFailed);
    } finally {
      setSaving(false);
    }
  }, [
    snapshot,
    saving,
    draftDecisions,
    draftSignoffs,
    clearedSignoffNodeIds,
    collectEffectiveSignoffs,
    effectiveGeneralNotes,
    locale,
    t,
    handleCopyPromptOnly,
    mergeActivity,
    showToast,
  ]);

  const handleQuickDispatchFeedback = useCallback(async () => {
    if (!snapshot || snapshot.mode.demo || snapshot.mode.readonly) return;
    try {
      const runnersRes = await fetch(`${apiBase}/api/runners?lang=${locale}`, {
        cache: "no-store",
      });
      if (!runnersRes.ok) return;
      const runnersData = (await runnersRes.json()) as {
        runners?: RunnerInfo[];
      };
      const available = (runnersData.runners ?? []).filter(
        (r) => r.available && r.kind !== "terminal",
      );
      const prefId = loadPreferredRunnerId();
      const chosen = (prefId && available.find((r) => r.id === prefId)) || available[0];
      if (!chosen) return;
      const prefModel = chosen.supportsModelSelection ? loadPreferredRunnerModel(chosen.id) : "";
      const res = await fetch(`${apiBase}/api/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decisions: collectEffectiveDecisions(snapshot, draftDecisions),
          nodeSignoffs: collectEffectiveSignoffs(snapshot, draftSignoffs, clearedSignoffNodeIds),
          generalNotes: effectiveGeneralNotes,
          submitToTerminal: true,
          locale,
          dispatchRunnerId: chosen.id,
          ...(prefModel ? { dispatchModel: prefModel } : {}),
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as WorkbenchSnapshot;
      setSnapshot(data);
      const label = data.delivery?.dispatchedRunnerLabel ?? chosen.label;
      showToast("success", `${t.dispatchToastOk} ${label}`);
      void fetchFleet();
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : t.unknownError);
    }
  }, [
    snapshot,
    apiBase,
    draftDecisions,
    draftSignoffs,
    clearedSignoffNodeIds,
    collectEffectiveSignoffs,
    effectiveGeneralNotes,
    locale,
    showToast,
    t.dispatchToastOk,
    t.unknownError,
  ]);

  const executeVerify = useCallback(
    async (node: ReconciledNode) => {
      setVerifyError(null);
      setVerifyingNodeId(node.id);
      setVerifyStreamByNode((prev) => ({ ...prev, [node.id]: "" }));
      try {
        const res = await fetch(`${apiBase}/api/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nodeId: node.id }),
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(payload?.error ?? `HTTP ${res.status}`);
        }
        const data = (await res.json()) as VerifyResponse;
        const exitCode = data.run?.exitCode;
        showToast(
          exitCode === 0 ? "success" : "error",
          `${t.toastVerifiedPrefix} ${node.id}: ${t.toastVerifyExitLabel} ${exitCode ?? "?"}`,
        );
        await fetchState(false);
        void fetchFleet();
      } catch (err: unknown) {
        setVerifyError(err instanceof Error ? err.message : t.toastVerifyFailed);
      } finally {
        setVerifyingNodeId(null);
      }
    },
    [fetchState, showToast, t],
  );

  const handleRequestVerify = useCallback(
    (node: ReconciledNode) => {
      if (!node.verifyCmd) return;
      if (confirmedCmdsRef.current.has(node.verifyCmd)) {
        void executeVerify(node);
        return;
      }
      setPendingVerifyNode(node);
    },
    [executeVerify],
  );

  const handleConfirmVerify = useCallback(() => {
    if (!pendingVerifyNode?.verifyCmd) return;
    confirmedCmdsRef.current.add(pendingVerifyNode.verifyCmd);
    persistConfirmedCommands(confirmedCmdsRef.current);
    const nodeToRun = pendingVerifyNode;
    setPendingVerifyNode(null);
    void executeVerify(nodeToRun);
  }, [pendingVerifyNode, executeVerify]);

  const handleAcceptScopeFile = useCallback(
    async (file: string, targetNodeId?: string) => {
      if (!snapshot || snapshot.mode.demo || snapshot.mode.readonly) return;
      const nodeIdToUse = targetNodeId || selectedNodeId;
      try {
        const res = await fetch(`${apiBase}/api/scope/accept`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            file,
            ...(nodeIdToUse ? { nodeId: nodeIdToUse } : {}),
          }),
        });
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(payload?.error ?? `HTTP ${res.status}`);
        }
        const updated = (await res.json()) as WorkbenchSnapshot;
        setSnapshot(updated);
        if (updated.live) {
          mergeActivity(updated.live.recentActivity);
        }
        showToast("success", `${t.toastScopeAcceptedPrefix}${file}`);
      } catch (err: unknown) {
        showToast("error", err instanceof Error ? err.message : t.toastScopeActionFailed);
      }
    },
    [apiBase, snapshot, selectedNodeId, mergeActivity, showToast, t],
  );

  const handleRebaseScope = useCallback(async () => {
    if (!snapshot || snapshot.mode.demo || snapshot.mode.readonly) return;
    try {
      const res = await fetch(`${apiBase}/api/scope/rebase`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const payload = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(payload?.error ?? `HTTP ${res.status}`);
      }
      const updated = (await res.json()) as WorkbenchSnapshot;
      setSnapshot(updated);
      if (updated.live) {
        mergeActivity(updated.live.recentActivity);
      }
      showToast("success", `${t.toastScopeRebasedPrefix}${updated.git.baseRef.slice(0, 7)}`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : t.toastScopeActionFailed);
    }
  }, [snapshot, mergeActivity, showToast, t]);

  const selectedNode = useMemo(() => {
    if (!snapshot || !selectedNodeId) return null;
    return snapshot.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [snapshot, selectedNodeId]);

  const allNodeTitlesById = useMemo(() => {
    const map: Record<string, string> = {};
    if (!snapshot) return map;
    for (const n of snapshot.nodes) {
      map[n.id] = getDemoNodeTitle(n.id, n.title, snapshot.mode.demo, locale);
    }
    return map;
  }, [snapshot, locale]);

  const effectiveReworkState = useMemo(() => {
    if (!snapshot) {
      return {
        states: new Map(),
        reworkDetailsByNode: new Map(),
        originNodeIds: new Set<string>(),
      };
    }
    return computeEffectiveReworkDetails(snapshot.nodes, draftDecisions, effectiveDraftSignoffs);
  }, [snapshot, draftDecisions, effectiveDraftSignoffs]);

  const effectiveHumanStates = effectiveReworkState.states;

  const attentionNodes = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.nodes.filter((n) => {
      const st = effectiveHumanStates.get(n.id) ?? n.humanState;
      return st === "needs_rework" || st === "needs_decision" || st === "ready_for_review";
    });
  }, [snapshot, effectiveHumanStates]);

  const highlightedImpactNodeIds = useMemo(() => {
    const result = new Set<string>();
    if (!snapshot || rawImpactNodeIds.length === 0) return result;
    const outgoing = new Map<string, string[]>();
    for (const edge of snapshot.edges) {
      const list = outgoing.get(edge.from);
      if (list) list.push(edge.to);
      else outgoing.set(edge.from, [edge.to]);
    }
    const queue = [...rawImpactNodeIds];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (result.has(current)) continue;
      result.add(current);
      for (const child of outgoing.get(current) ?? []) {
        if (!result.has(child)) queue.push(child);
      }
    }
    return result;
  }, [snapshot, rawImpactNodeIds]);

  const fetchFleet = useCallback(async () => {
    try {
      const res = await fetch("/api/fleet");
      if (!res.ok) return;
      const data = (await res.json()) as { fleet?: FleetServerStatus[] };
      if (Array.isArray(data.fleet)) {
        setFleet(data.fleet);
        if (!userPickedTabRef.current && data.fleet.length > 1) {
          userPickedTabRef.current = true;
          setViewMode("fleet");
        }
      }
    } catch {
      // Non-fatal best-effort polling
    }
  }, []);

  useEffect(() => {
    void fetchFleet();
    const timer = window.setInterval(
      () => {
        void fetchFleet();
      },
      viewMode === "fleet" ? 5_000 : 15_000,
    );
    return () => window.clearInterval(timer);
  }, [fetchFleet, viewMode]);

  const handleCloseNodeTerminal = useCallback(
    async (nodeId: string, requestId?: string) => {
      if (!snapshot || snapshot.mode.demo || snapshot.mode.readonly) return;
      try {
        const res = await fetch(`${apiBase}/api/terminals/gc`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            nodeId,
            ...(requestId ? { requestId } : {}),
          }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          reaped?: Array<{ ok: boolean; detail?: string }>;
          snapshot?: WorkbenchSnapshot;
        };
        if (data.snapshot) {
          setSnapshot(data.snapshot);
        } else {
          void fetchState(false);
        }
        void fetchFleet();
        const failed = (data.reaped ?? []).find((r) => !r.ok);
        if (failed) {
          showToast("error", `${t.terminalCloseFailedToast}${failed.detail ?? ""}`);
        } else {
          showToast("success", t.terminalManualClosedToast);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : t.unknownError;
        showToast("error", `${t.terminalCloseFailedToast}${msg}`);
      }
    },
    [
      apiBase,
      fetchFleet,
      fetchState,
      showToast,
      snapshot,
      t.terminalCloseFailedToast,
      t.terminalManualClosedToast,
      t.unknownError,
    ],
  );

  const handleArchiveIteration = useCallback(async () => {
    if (!snapshot || snapshot.mode.demo || snapshot.mode.readonly) return;
    try {
      const res = await fetch(`${apiBase}/api/iterations/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locale }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        iteration: { label: string };
        snapshot?: WorkbenchSnapshot;
      };
      if (data.snapshot) {
        setSnapshot(data.snapshot);
      } else {
        void fetchState(false);
      }
      void fetchFleet();
      showToast("success", `${t.iterationArchivedToastPrefix}${data.iteration.label}`);
    } catch (err: unknown) {
      showToast("error", err instanceof Error ? err.message : t.unknownError);
    }
  }, [
    apiBase,
    fetchFleet,
    fetchState,
    showToast,
    snapshot,
    t.iterationArchivedToastPrefix,
    t.unknownError,
  ]);

  const handleFocusInOrca = useCallback(
    async (targetWorkspaceId: string) => {
      try {
        const res = await fetch("/api/orca/activate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId: targetWorkspaceId }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const label =
          fleet.find((w) => w.workspaceId === targetWorkspaceId)?.blueprintTitle ??
          targetWorkspaceId;
        showToast("success", `${t.orcaFocusedToast} ${label}`);
      } catch (err: unknown) {
        showToast("error", err instanceof Error ? err.message : t.unknownError);
      }
    },
    [fleet, showToast, t.orcaFocusedToast, t.unknownError],
  );

  const handleDetachWorkspace = useCallback(
    async (targetWorkspaceId: string) => {
      try {
        const res = await fetch("/api/projects/detach", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId: targetWorkspaceId }),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          detached: boolean;
          workspaceId: string;
          name?: string;
          selfShutdown?: boolean;
          redirectUrl?: string | null;
        };
        if (data.selfShutdown) {
          if (data.redirectUrl) {
            showToast("success", `${t.fleetDetachToastOk}${data.name || targetWorkspaceId}`);
            window.location.href = `${data.redirectUrl}?lang=${locale}`;
          } else {
            showToast("success", t.fleetDetachSelfStoppedToast);
            setFleet([]);
          }
          return;
        }
        if (activeWorkspaceId === targetWorkspaceId) {
          setActiveWorkspaceId(null);
        }
        await fetchFleet();
        showToast("success", `${t.fleetDetachToastOk}${data.name || targetWorkspaceId}`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : t.unknownError;
        showToast("error", `${t.fleetDetachToastErr}${msg}`);
      }
    },
    [
      activeWorkspaceId,
      fetchFleet,
      locale,
      showToast,
      t.fleetDetachSelfStoppedToast,
      t.fleetDetachToastErr,
      t.fleetDetachToastOk,
      t.unknownError,
    ],
  );

  const handleSelectWorkspace = useCallback(
    (targetWorkspaceId: string, nodeId?: string) => {
      userPickedTabRef.current = true;
      setFleetOpen(false);
      setVerifyError(null);
      setDraftDecisions({});
      setDraftSignoffs({});
      setClearedSignoffNodeIds(new Set());
      setDraftGeneralNotes(null);
      setRawImpactNodeIds([]);
      if (nodeId) {
        pendingSelectNodeIdRef.current = nodeId;
      } else {
        pendingSelectNodeIdRef.current = null;
      }
      if (targetWorkspaceId === activeWorkspaceId) {
        if (nodeId) setSelectedNodeId(nodeId);
        setViewMode("map");
        return;
      }
      setActiveWorkspaceId(targetWorkspaceId);
      setViewMode("map");
    },
    [activeWorkspaceId],
  );

  useEffect(() => {
    if (!fleetOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (fleetContainerRef.current && !fleetContainerRef.current.contains(e.target as Node)) {
        setFleetOpen(false);
      }
    };
    window.addEventListener("mousedown", onClickOutside);
    return () => window.removeEventListener("mousedown", onClickOutside);
  }, [fleetOpen]);

  const handleToggleNotify = useCallback(async () => {
    if (notifyEnabled) {
      setNotifyEnabled(false);
      return;
    }
    if (typeof Notification === "undefined") {
      return;
    }
    if (Notification.permission === "granted") {
      setNotifyEnabled(true);
      return;
    }
    if (Notification.permission !== "denied") {
      const perm = await Notification.requestPermission();
      setNotifyEnabled(perm === "granted");
    }
  }, [notifyEnabled]);

  const handleJumpToNextAttention = useCallback(() => {
    if (attentionNodes.length === 0) return;
    const currentIdx = attentionNodes.findIndex((n) => n.id === selectedNodeId);
    const nextIdx = (currentIdx + 1) % attentionNodes.length;
    setSelectedNodeId(attentionNodes[nextIdx]!.id);
    setVerifyError(null);
  }, [attentionNodes, selectedNodeId]);

  // Global keyboard shortcuts: Cmd/Ctrl+K palette, 1/2/3 views, [/] node cycle
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdPaletteOpen((prev) => !prev);
        return;
      }
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isEditable || e.metaKey || e.ctrlKey || e.altKey || cmdPaletteOpen) {
        return;
      }
      if (e.key === "1") {
        userPickedTabRef.current = true;
        setViewMode("fleet");
      } else if (e.key === "2") {
        userPickedTabRef.current = true;
        setViewMode("map");
      } else if (e.key === "3") {
        userPickedTabRef.current = true;
        setViewMode("focus");
      } else if (e.key === "]" && snapshot && snapshot.nodes.length > 0) {
        const idx = snapshot.nodes.findIndex((n) => n.id === selectedNodeId);
        const next = snapshot.nodes[(idx + 1) % snapshot.nodes.length]!;
        setSelectedNodeId(next.id);
        setVerifyError(null);
      } else if (e.key === "[" && snapshot && snapshot.nodes.length > 0) {
        const idx = snapshot.nodes.findIndex((n) => n.id === selectedNodeId);
        const prevIdx = (idx - 1 + snapshot.nodes.length) % snapshot.nodes.length;
        setSelectedNodeId(snapshot.nodes[prevIdx]!.id);
        setVerifyError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cmdPaletteOpen, snapshot, selectedNodeId]);

  const titleForTab = snapshot
    ? getDemoBlueprintTitle(snapshot.blueprint.title, snapshot.mode.demo, locale)
    : "";

  const totalFleetAttention = useMemo(() => {
    if (fleet.length <= 1) return attentionNodes.length;
    return fleet.reduce((sum, item) => sum + item.attentionCount, 0);
  }, [fleet, attentionNodes.length]);

  // Dynamic browser tab badge & opt-in background alert
  useEffect(() => {
    if (!snapshot) return;
    const count = totalFleetAttention;
    const label = fleet.length > 1 ? "PlanLens Fleet" : `${titleForTab} — planlens`;
    document.title = count > 0 ? `[${count}] ${label}` : label;
    if (
      notifyEnabled &&
      prevAttentionRef.current !== null &&
      count > prevAttentionRef.current &&
      document.hidden &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      try {
        new Notification(`PlanLens: ${count} ${t.fleetNeedsAttentionSuffix}`, {
          body: titleForTab,
        });
      } catch {
        // Ignore browser notification errors
      }
    }
    prevAttentionRef.current = count;
  }, [
    snapshot,
    totalFleetAttention,
    fleet.length,
    titleForTab,
    notifyEnabled,
    t.fleetNeedsAttentionSuffix,
    t.pageTitle,
  ]);

  if (loading) {
    return (
      <div
        className="flex h-screen flex-col bg-[var(--pl-canvas)] text-[var(--pl-text-primary)]"
        role="status"
        aria-busy="true"
        aria-label={t.loadingWorkbench}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--pl-border)] bg-[var(--pl-header-bg)] px-4">
          <div className="flex items-center gap-3">
            <div className="skeleton-block h-8 w-8 rounded-lg" />
            <div className="skeleton-block h-5 w-44 rounded-md" />
          </div>
          <div className="hidden items-center gap-1 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-1 sm:flex">
            <div className="skeleton-block h-7 w-20 rounded-lg" />
            <div className="skeleton-block h-7 w-20 rounded-lg" />
            <div className="skeleton-block h-7 w-20 rounded-lg" />
          </div>
          <div className="flex items-center gap-2">
            <div className="skeleton-block hidden h-8 w-16 rounded-lg sm:block" />
            <div className="skeleton-block h-8 w-28 rounded-lg" />
          </div>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 p-4 lg:grid-cols-12">
          <div className="studio-card flex flex-col gap-4 rounded-2xl p-4 lg:col-span-6">
            <div className="flex items-center justify-between">
              <div className="skeleton-block h-5 w-32 rounded-md" />
              <div className="skeleton-block h-5 w-16 rounded-full" />
            </div>
            <div className="flex flex-1 flex-col items-center justify-center gap-6 rounded-xl bg-[var(--pl-surface-inset)] p-6">
              <div className="skeleton-block h-28 w-60 rounded-xl" />
              <div className="flex gap-6">
                <div className="skeleton-block h-28 w-52 rounded-xl" />
                <div className="skeleton-block hidden h-28 w-52 rounded-xl sm:block" />
              </div>
            </div>
          </div>
          <div className="flex flex-col gap-3 lg:col-span-6">
            <div className="studio-card rounded-2xl p-6">
              <div className="flex items-center justify-between">
                <div className="skeleton-block h-6 w-48 rounded-md" />
                <div className="skeleton-block h-6 w-20 rounded-full" />
              </div>
              <div className="mt-4 space-y-2">
                <div className="skeleton-block h-4 w-full rounded" />
                <div className="skeleton-block h-4 w-4/5 rounded" />
              </div>
              <div className="mt-5 flex gap-2 border-t border-[var(--pl-border-subtle)] pt-4">
                <div className="skeleton-block h-9 w-28 rounded-lg" />
                <div className="skeleton-block h-9 w-28 rounded-lg" />
              </div>
            </div>
            <div className="studio-card rounded-2xl p-5">
              <div className="skeleton-block h-4 w-36 rounded" />
              <div className="mt-3 skeleton-block h-24 w-full rounded-lg" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (loadError || !snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--pl-canvas)] px-4">
        <div className="motion-modal w-full max-w-md rounded-2xl border border-[var(--pl-badge-danger-border)] bg-[var(--pl-surface-elevated)] p-6 shadow-[var(--pl-shadow-modal)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]">
              <AlertTriangleIcon className="h-5 w-5" />
            </span>
            <span className="title-3 font-semibold text-[var(--pl-text-primary)]">
              {t.unableToLoadTitle}
            </span>
          </div>
          <p className="body-6 mt-3 text-[var(--pl-text-secondary)]">
            {loadError ?? t.noStateReturned}
          </p>
          <button
            type="button"
            onClick={() => void fetchState(true)}
            className="motion-surface button-sm mt-5 inline-flex items-center gap-2 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
          >
            <RefreshIcon className="h-3.5 w-3.5" />
            {t.retry}
          </button>
        </div>
      </div>
    );
  }

  const showBaseRefWarning = snapshot.git.baseRefIsLiteralHead || Boolean(snapshot.git.warning);
  const localizedBlueprintTitle = getDemoBlueprintTitle(
    snapshot.blueprint.title,
    snapshot.mode.demo,
    locale,
  );
  const otherFleetAttention = fleet
    .filter((item) => !item.isCurrent)
    .reduce((sum, item) => sum + item.attentionCount, 0);
  const sseLabel =
    sseStatus === "live"
      ? t.sseLive
      : sseStatus === "connecting"
        ? t.sseConnecting
        : t.sseReconnecting;

  const statusTooltip = [
    snapshot.git.isGitRepo
      ? `${snapshot.git.branch || t.detachedHead} (base: ${snapshot.git.baseRef.slice(0, 7)})`
      : "",
    `${t.sseStreamTitlePrefix}: ${sseLabel}`,
    terminalWaiterCount > 0
      ? `${t.terminalWaitingPrefix}${terminalWaiterCount}${t.terminalWaitingSuffix}`
      : t.terminalReady,
  ]
    .filter(Boolean)
    .join(" · ");

  const canMutateScope =
    !snapshot.mode.demo &&
    !snapshot.mode.readonly &&
    snapshot.blueprint.source === "blueprint-json";

  return (
    <div className="flex h-screen flex-col bg-[var(--pl-canvas)] text-[var(--pl-text-primary)]">
      {/* Precision Translucent Studio Header */}
      <header className="shrink-0 border-b border-[var(--pl-border)] bg-[var(--pl-header-bg)] backdrop-blur-md">
        <div className="flex h-14 flex-nowrap items-center justify-between gap-2 px-3 sm:gap-3 sm:px-4">
          {/* 1. Brand + Project / Fleet Switcher */}
          <div ref={fleetContainerRef} className="relative flex min-w-0 flex-1 items-center gap-2">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]">
              <PlanLensLogoIcon className="h-4 w-4 text-[var(--pl-accent)]" />
            </span>
            <button
              type="button"
              onClick={() => {
                const next = !fleetOpen;
                setFleetOpen(next);
                if (next) void fetchFleet();
              }}
              aria-expanded={fleetOpen}
              className="motion-surface inline-flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--pl-surface-hover)] active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              title={t.fleetActiveTitle}
            >
              <span className="title-4 truncate font-semibold text-[var(--pl-text-primary)]">
                {localizedBlueprintTitle}
              </span>
              {otherFleetAttention > 0 && (
                <span className="caption-3 shrink-0 rounded-full bg-[var(--pl-badge-danger-dot)] px-1.5 py-0 text-[#FFFFFF] tabular-nums">
                  {otherFleetAttention}
                </span>
              )}
              <ChevronDownIcon
                className={`motion-surface h-3.5 w-3.5 shrink-0 text-[var(--pl-text-faint)] ${
                  fleetOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {snapshot.git.isGitRepo && snapshot.git.branch && (
              <span className="caption-5 hidden shrink-0 items-center gap-1 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-muted)] xl:inline-flex">
                <GitBranchIcon className="h-3 w-3 text-[var(--pl-text-faint)]" />
                <span className="max-w-36 truncate">{snapshot.git.branch}</span>
              </span>
            )}

            {snapshot.mode.demo && (
              <span className="caption-3 hidden shrink-0 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0.5 text-[var(--pl-badge-info-text)] sm:inline-flex">
                {t.demoBadge}
              </span>
            )}
            {showBaseRefWarning && (
              <span
                className="shrink-0 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] p-1 text-[var(--pl-badge-warn-text)]"
                title={snapshot.git.warning ?? t.baseRefLiteralWarning}
              >
                <AlertTriangleIcon className="h-3.5 w-3.5" />
              </span>
            )}

            {fleetOpen && (
              <div className="motion-modal absolute left-0 top-full z-40 mt-2 w-80 overflow-hidden rounded-xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]">
                <div className="flex items-center justify-between border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2.5">
                  <span className="caption-3 text-[var(--pl-text-primary)]">
                    {t.fleetActiveTitle}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleToggleNotify()}
                    title={t.fleetNotifyTitle}
                    className={`motion-surface caption-4 rounded-full border px-2 py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                      notifyEnabled
                        ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                        : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                    }`}
                  >
                    {notifyEnabled ? t.fleetNotifyActive : t.fleetNotifyToggle}
                  </button>
                </div>
                <div className="workbench-scroll max-h-72 divide-y divide-[var(--pl-border-subtle)] overflow-y-auto p-1">
                  {(() => {
                    const urgent = fleet.filter((i) => i.isCurrent || i.attentionCount > 0);
                    const quiet = fleet.filter((i) => !i.isCurrent && i.attentionCount === 0);
                    return (
                      <>
                        {urgent.map((item) => {
                          const isViewed = item.workspaceId === activeWorkspaceId;
                          return (
                            <button
                              key={`${item.workspaceId}-${item.port}`}
                              type="button"
                              onClick={() => handleSelectWorkspace(item.workspaceId)}
                              className={`motion-surface block w-full rounded-lg px-3 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                                isViewed
                                  ? "bg-[var(--pl-surface-hover)]"
                                  : "hover:bg-[var(--pl-surface)]"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="caption-3 truncate text-[var(--pl-text-primary)]">
                                  {item.blueprintTitle || item.name}
                                </span>
                                <div className="flex shrink-0 items-center gap-1">
                                  {isViewed && (
                                    <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-1.5 py-0 text-[var(--pl-text-secondary)]">
                                      {t.fleetCurrentBadge}
                                    </span>
                                  )}
                                  {item.attentionCount > 0 && (
                                    <span className="caption-3 rounded-full border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-1.5 py-0 text-[var(--pl-badge-danger-text)] tabular-nums">
                                      {item.attentionCount} {t.fleetNeedsAttentionSuffix}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="caption-5 mt-0.5 flex items-center justify-between gap-2 font-mono text-[var(--pl-text-faint)]">
                                <span className="truncate">{item.branch || `:${item.port}`}</span>
                                <span className="shrink-0 tabular-nums">:{item.port}</span>
                              </div>
                            </button>
                          );
                        })}
                        {quiet.length > 0 && (
                          <div className="caption-4 bg-[var(--pl-surface)] px-3 py-1.5 text-[var(--pl-text-faint)]">
                            {t.fleetQuietSection}
                          </div>
                        )}
                        {quiet.map((item) => (
                          <button
                            key={`${item.workspaceId}-${item.port}`}
                            type="button"
                            onClick={() => handleSelectWorkspace(item.workspaceId)}
                            className="motion-surface flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[var(--pl-text-secondary)] hover:bg-[var(--pl-surface)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                          >
                            <span className="caption-4 truncate">
                              {item.blueprintTitle || item.name}
                            </span>
                            <span className="caption-5 shrink-0 font-mono text-[var(--pl-text-faint)] tabular-nums">
                              :{item.port}
                            </span>
                          </button>
                        ))}
                      </>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>

          {/* 2. Three-Tab View Switcher (Fleet Cockpit · DAG · Focus) */}
          <div
            role="tablist"
            className="hidden shrink-0 items-center rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-1 md:inline-flex"
          >
            {(
              [
                {
                  id: "fleet",
                  label: t.viewTabFleet,
                  badge: totalFleetAttention,
                },
                { id: "map", label: t.viewTabMap, badge: 0 },
                { id: "focus", label: t.viewTabFocus, badge: 0 },
              ] as const
            ).map((tab) => {
              const active = viewMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    userPickedTabRef.current = true;
                    setViewMode(tab.id);
                  }}
                  className={`motion-surface caption-4 inline-flex items-center gap-1.5 rounded-lg px-3 py-1 whitespace-nowrap active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                    active
                      ? "bg-[var(--pl-surface-hover)] font-semibold text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                      : "text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.badge > 0 && (
                    <span className="caption-3 rounded-full bg-[var(--pl-badge-danger-dot)] px-1.5 py-0 text-[#FFFFFF] tabular-nums">
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* 3 & 4. Command Palette + Status + Theme + Language + Actions */}
          <div className="flex shrink-0 flex-nowrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setCmdPaletteOpen(true)}
              aria-label={t.cmdPaletteOpenLabel}
              title={t.cmdPaletteOpenLabel}
              className="motion-surface caption-4 hidden h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 text-[var(--pl-text-muted)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] lg:inline-flex"
            >
              <SearchIcon className="h-3.5 w-3.5" />
              <kbd className="caption-5 font-mono text-[var(--pl-text-faint)]">⌘K</kbd>
            </button>

            <span
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] sm:inline-flex"
              role="status"
              title={statusTooltip}
              aria-label={statusTooltip}
            >
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  terminalWaiterCount > 0 ? "animate-pulse" : ""
                }`}
                style={{
                  backgroundColor:
                    sseStatus === "reconnecting"
                      ? "var(--pl-badge-warn-dot)"
                      : terminalWaiterCount > 0 || sseStatus === "live"
                        ? "var(--pl-badge-success-dot)"
                        : "var(--pl-badge-neutral-dot)",
                }}
              />
            </span>

            <button
              type="button"
              onClick={handleToggleTheme}
              title={theme === "dark" ? t.themeSwitchToLight : t.themeSwitchToDark}
              aria-label={theme === "dark" ? t.themeSwitchToLight : t.themeSwitchToDark}
              className="motion-surface inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.96] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            >
              {theme === "dark" ? (
                <SunIcon className="h-3.5 w-3.5" />
              ) : (
                <MoonIcon className="h-3.5 w-3.5" />
              )}
            </button>

            <div
              role="group"
              aria-label={t.languageSwitcherLabel}
              className="hidden items-center rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] p-0.5 sm:inline-flex"
            >
              {(
                [
                  { code: "zh", label: "中文" },
                  { code: "en", label: "EN" },
                ] as const
              ).map((option) => {
                const active = locale === option.code;
                return (
                  <button
                    key={option.code}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleChangeLocale(option.code)}
                    className={`motion-surface caption-3 rounded-md px-2 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                      active
                        ? "bg-[var(--pl-surface-hover)] text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                        : "text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            {!snapshot.mode.demo && !snapshot.mode.readonly && (
              <button
                type="button"
                onClick={() => {
                  void fetchFleet();
                  setNewReqModalOpen(true);
                }}
                className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-2 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] hover:bg-[var(--pl-surface-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] sm:px-3"
              >
                <PlusIcon className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">{t.newRequestBtn.replace(/^\+\s*/, "")}</span>
              </button>
            )}

            <button
              type="button"
              disabled={saving}
              onClick={() => void handleConfirmAndSend()}
              className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] shadow-[var(--pl-shadow-card)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isDirty && !snapshot.mode.readonly && (
                <span
                  className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--pl-accent)]"
                  title={t.unsavedChanges}
                />
              )}
              {saving ? (
                <RefreshIcon className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckIcon className="h-3.5 w-3.5" />
              )}
              <span className="max-w-36 truncate sm:max-w-none">
                {saving
                  ? t.sendingToTerminal
                  : snapshot.mode.readonly
                    ? t.copyAgentPromptCta
                    : terminalWaiterCount > 0
                      ? t.confirmSendToTerminalCta
                      : t.saveFeedbackShortCta}
              </span>
            </button>
          </div>
        </div>

        {/* Compact mobile tab switcher */}
        <div className="flex items-center justify-center border-t border-[var(--pl-border-subtle)] bg-[var(--pl-surface)] px-3 py-1.5 md:hidden">
          <div
            role="tablist"
            className="inline-flex w-full max-w-sm items-center rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] p-0.5"
          >
            {(
              [
                {
                  id: "fleet",
                  label: t.viewTabFleet,
                  badge: totalFleetAttention,
                },
                { id: "map", label: t.viewTabMap, badge: 0 },
                { id: "focus", label: t.viewTabFocus, badge: 0 },
              ] as const
            ).map((tab) => {
              const active = viewMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    userPickedTabRef.current = true;
                    setViewMode(tab.id);
                  }}
                  className={`motion-surface caption-4 inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 whitespace-nowrap ${
                    active
                      ? "bg-[var(--pl-surface-elevated)] font-semibold text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                      : "text-[var(--pl-text-muted)]"
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.badge > 0 && (
                    <span className="caption-3 rounded-full bg-[var(--pl-badge-danger-dot)] px-1.5 py-0 text-[#FFFFFF] tabular-nums">
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Toast banner */}
        {saveToast && (
          <div
            role="status"
            className={`motion-toast flex items-center justify-between gap-2 border-t px-4 py-2 ${
              saveToast.kind === "success"
                ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                : "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]"
            }`}
          >
            <div className="caption-4 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5">
                {saveToast.kind === "success" ? (
                  <CheckIcon className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                )}
                {saveToast.text}
              </span>
              {saveToast.showCopyAction && (
                <button
                  type="button"
                  onClick={() => void handleCopyPromptOnly()}
                  className="motion-surface caption-3 inline-flex items-center gap-1 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-0.5 text-[var(--pl-badge-success-text)] hover:border-[var(--pl-badge-success-dot)] active:scale-[0.98]"
                >
                  <CopyIcon className="h-3 w-3" />
                  {t.copyToAgentBtn}
                </button>
              )}
              {saveToast.showDispatchAction && !snapshot.mode.demo && !snapshot.mode.readonly && (
                <button
                  type="button"
                  onClick={() => void handleQuickDispatchFeedback()}
                  className="motion-surface caption-3 inline-flex items-center gap-1 rounded-full border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-2.5 py-0.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98]"
                >
                  {t.dispatchFeedbackBtn}
                </button>
              )}
            </div>
            <button
              type="button"
              aria-label={t.dismissNotification}
              onClick={() => setSaveToast(null)}
              className="motion-surface rounded-lg p-1 hover:bg-[var(--pl-surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </header>

      {/* Main Two-Pane Workbench */}
      <main className="grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-auto p-4 lg:grid-cols-12 lg:overflow-hidden">
        {viewMode === "fleet" ? (
          <div className="min-h-[420px] lg:col-span-12 lg:min-h-0">
            <FleetOverview
              fleet={fleet}
              activeWorkspaceId={activeWorkspaceId}
              notifyEnabled={notifyEnabled}
              onToggleNotify={() => void handleToggleNotify()}
              onSelectWorkspace={handleSelectWorkspace}
              onOpenNewRequest={
                !snapshot.mode.demo && !snapshot.mode.readonly
                  ? () => {
                      void fetchFleet();
                      setNewReqModalOpen(true);
                    }
                  : undefined
              }
              onOpenLaunchProject={
                !snapshot.mode.demo && !snapshot.mode.readonly
                  ? () => setLaunchModalOpen(true)
                  : undefined
              }
              onFocusInOrca={
                !snapshot.mode.demo && !snapshot.mode.readonly
                  ? (wsId) => void handleFocusInOrca(wsId)
                  : undefined
              }
              onDetachWorkspace={
                !snapshot.mode.demo && !snapshot.mode.readonly ? handleDetachWorkspace : undefined
              }
              locale={locale}
            />
          </div>
        ) : viewMode === "map" ? (
          <>
            <div className="min-h-[420px] lg:col-span-6 lg:min-h-0">
              <BlueprintGraph
                nodes={snapshot.nodes}
                edges={snapshot.edges}
                selectedNodeId={selectedNodeId}
                onSelectNode={(nodeId) => {
                  setSelectedNodeId(nodeId);
                  setVerifyError(null);
                }}
                highlightedImpactNodeIds={highlightedImpactNodeIds}
                draftDecisions={draftDecisions}
                draftSignoffs={effectiveDraftSignoffs}
                scopeDriftFiles={snapshot.scopeDriftFiles}
                onOpenScopeDrift={() => {
                  const first = snapshot.scopeDriftFiles[0]?.path;
                  if (first) setDriftModalFile(first);
                }}
                attentionCount={attentionNodes.length}
                goal={snapshot.blueprint.goal}
                requests={snapshot.requests}
                blueprintSource={snapshot.blueprint.source}
                blueprintSourcePath={snapshot.blueprint.sourcePath}
                apiBase={apiBase}
                readonlyMode={snapshot.mode.readonly}
                onSynthesizeTriggered={(label) => {
                  showToast("success", `${t.roughPreviewToastOk} ${label}`);
                  void fetchState(false);
                }}
                onOpenContext={() => setContextModalOpen(true)}
                contextHealth={contextHealth}
                onOpenDelivery={() => setDeliveryModalOpen(true)}
                onOpenNewRequest={
                  !snapshot.mode.demo && !snapshot.mode.readonly
                    ? () => {
                        void fetchFleet();
                        setNewReqModalOpen(true);
                      }
                    : undefined
                }
                iterations={snapshot.blueprint.iterations}
                onArchiveIteration={
                  !snapshot.mode.demo && !snapshot.mode.readonly
                    ? handleArchiveIteration
                    : undefined
                }
                locale={locale}
                isDemo={snapshot.mode.demo}
              />
            </div>

            <div className="min-h-[420px] lg:col-span-6 lg:min-h-0">
              <NodeInspector
                node={selectedNode}
                effectiveHumanState={
                  selectedNode ? effectiveHumanStates.get(selectedNode.id) : undefined
                }
                effectiveReworkDetails={
                  selectedNode
                    ? (effectiveReworkState.reworkDetailsByNode.get(selectedNode.id) ?? [])
                    : undefined
                }
                priorReviewDecisions={snapshot.review?.decisions ?? []}
                draftDecisions={draftDecisions}
                onUpdateDecision={handleUpdateDecision}
                draftSignoffs={draftSignoffs}
                clearedSignoffNodeIds={clearedSignoffNodeIds}
                onUpdateSignoff={handleUpdateSignoff}
                onHoverImpactNodeIds={setRawImpactNodeIds}
                allNodeTitlesById={allNodeTitlesById}
                edges={snapshot.edges}
                blueprintGoal={snapshot.blueprint.goal}
                onSelectNode={(nodeId) => {
                  setSelectedNodeId(nodeId);
                  setVerifyError(null);
                }}
                mode={snapshot.mode}
                onRequestVerify={handleRequestVerify}
                verifyingNodeId={verifyingNodeId}
                verifyError={verifyError}
                liveVerifyOutput={selectedNode ? verifyStreamByNode[selectedNode.id] : undefined}
                generalNotes={displayedGeneralNotes}
                onChangeGeneralNotes={(value) => setDraftGeneralNotes(value)}
                onNextAttention={attentionNodes.length > 1 ? handleJumpToNextAttention : undefined}
                onCopyPrompt={() => void handleCopyPromptOnly()}
                onDispatched={(msg) => {
                  showToast("success", msg);
                  void fetchState(false);
                  void fetchFleet();
                }}
                onFocusOrca={
                  activeWorkspaceId ? () => void handleFocusInOrca(activeWorkspaceId) : undefined
                }
                onCloseTerminal={
                  !snapshot.mode.demo && !snapshot.mode.readonly
                    ? handleCloseNodeTerminal
                    : undefined
                }
                onOpenDelivery={() => setDeliveryModalOpen(true)}
                allNodesAccepted={
                  snapshot.nodes.length > 0 &&
                  snapshot.nodes.every(
                    (n) => (effectiveHumanStates.get(n.id) ?? n.humanState) === "human_accepted",
                  )
                }
                apiBase={apiBase}
                locale={locale}
                isDemo={snapshot.mode.demo}
              />
            </div>
          </>
        ) : (
          <>
            <div className="min-h-[260px] lg:col-span-4 lg:min-h-0 xl:col-span-3">
              <FocusList
                nodes={snapshot.nodes}
                effectiveStates={effectiveHumanStates}
                selectedNodeId={selectedNodeId}
                onSelectNode={(nodeId) => {
                  setSelectedNodeId(nodeId);
                  setVerifyError(null);
                }}
                scopeDriftFiles={snapshot.scopeDriftFiles}
                onOpenScopeDrift={() => {
                  const first = snapshot.scopeDriftFiles[0]?.path;
                  if (first) setDriftModalFile(first);
                }}
                locale={locale}
                isDemo={snapshot.mode.demo}
              />
            </div>

            <div className="min-h-[420px] lg:col-span-8 lg:min-h-0 xl:col-span-9">
              <NodeInspector
                node={selectedNode}
                effectiveHumanState={
                  selectedNode ? effectiveHumanStates.get(selectedNode.id) : undefined
                }
                effectiveReworkDetails={
                  selectedNode
                    ? (effectiveReworkState.reworkDetailsByNode.get(selectedNode.id) ?? [])
                    : undefined
                }
                priorReviewDecisions={snapshot.review?.decisions ?? []}
                draftDecisions={draftDecisions}
                onUpdateDecision={handleUpdateDecision}
                draftSignoffs={draftSignoffs}
                clearedSignoffNodeIds={clearedSignoffNodeIds}
                onUpdateSignoff={handleUpdateSignoff}
                onHoverImpactNodeIds={setRawImpactNodeIds}
                allNodeTitlesById={allNodeTitlesById}
                edges={snapshot.edges}
                blueprintGoal={snapshot.blueprint.goal}
                onSelectNode={(nodeId) => {
                  setSelectedNodeId(nodeId);
                  setVerifyError(null);
                }}
                mode={snapshot.mode}
                onRequestVerify={handleRequestVerify}
                verifyingNodeId={verifyingNodeId}
                verifyError={verifyError}
                liveVerifyOutput={selectedNode ? verifyStreamByNode[selectedNode.id] : undefined}
                generalNotes={displayedGeneralNotes}
                onChangeGeneralNotes={(value) => setDraftGeneralNotes(value)}
                onNextAttention={attentionNodes.length > 1 ? handleJumpToNextAttention : undefined}
                onCopyPrompt={() => void handleCopyPromptOnly()}
                onDispatched={(msg) => {
                  showToast("success", msg);
                  void fetchState(false);
                  void fetchFleet();
                }}
                onFocusOrca={
                  activeWorkspaceId ? () => void handleFocusInOrca(activeWorkspaceId) : undefined
                }
                onCloseTerminal={
                  !snapshot.mode.demo && !snapshot.mode.readonly
                    ? handleCloseNodeTerminal
                    : undefined
                }
                onOpenDelivery={() => setDeliveryModalOpen(true)}
                allNodesAccepted={
                  snapshot.nodes.length > 0 &&
                  snapshot.nodes.every(
                    (n) => (effectiveHumanStates.get(n.id) ?? n.humanState) === "human_accepted",
                  )
                }
                apiBase={apiBase}
                locale={locale}
                isDemo={snapshot.mode.demo}
              />
            </div>
          </>
        )}
      </main>

      {/* First-Run verifyCmd Confirmation Modal */}
      {pendingVerifyNode && (
        <div
          className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="verify-modal-title"
          onClick={() => setPendingVerifyNode(null)}
        >
          <div
            className="motion-modal w-full max-w-lg rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] p-6 shadow-[var(--pl-shadow-modal)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="verify-modal-title"
                  className="title-3 font-semibold text-[var(--pl-text-primary)]"
                >
                  {t.verifyModalTitle}
                </h2>
                <p className="caption-5 mt-1 text-[var(--pl-text-muted)]">
                  {t.verifyModalDescPrefix}
                  <code className="rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 text-[var(--pl-text-primary)]">
                    {pendingVerifyNode.id}
                  </code>
                  {t.verifyModalDescSuffix}
                </p>
              </div>
              <button
                type="button"
                aria-label={t.verifyModalCloseLabel}
                onClick={() => setPendingVerifyNode(null)}
                className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)] p-4">
              <div className="caption-3 mb-1.5 uppercase tracking-wider text-[#A3A3A0]">
                {t.verifyModalExactCmd}
              </div>
              <pre className="workbench-scroll overflow-x-auto font-mono text-xs font-medium text-[#F5F5F5] whitespace-pre-wrap break-all">
                {pendingVerifyNode.verifyCmd}
              </pre>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingVerifyNode(null)}
                className="motion-surface button-xsm rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={handleConfirmVerify}
                className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
              >
                <PlayIcon className="h-3.5 w-3.5" />
                {t.runCommand}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scope Drift Diff Preview Modal */}
      {driftModalFile !== null && (
        <div
          className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="drift-diff-title"
          onClick={() => setDriftModalFile(null)}
        >
          <div
            className="motion-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--pl-border)] px-6 py-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]">
                  <FileCodeIcon className="h-4 w-4" />
                </span>
                <h2
                  id="drift-diff-title"
                  className="title-4 truncate font-mono font-semibold text-[var(--pl-text-primary)]"
                >
                  {driftModalFile}
                </h2>
                <span className="caption-3 shrink-0 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 text-[var(--pl-badge-warn-text)]">
                  {t.scopeDriftModalTitle}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {canMutateScope && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleRebaseScope();
                      setDriftModalFile(null);
                    }}
                    className="motion-surface caption-3 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-1.5 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98]"
                  >
                    {t.scopeRebaseBtn}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t.driftModalCloseLabel}
                  onClick={() => setDriftModalFile(null)}
                  className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                >
                  <XIcon className="h-4 w-4" />
                </button>
              </div>
            </div>
            {snapshot.scopeDriftFiles.length > 1 && (
              <div className="workbench-scroll flex items-center gap-1.5 overflow-x-auto border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-6 py-2.5">
                <span className="caption-4 shrink-0 text-[var(--pl-text-faint)]">
                  {t.scopeDriftAllFilesLabel}:
                </span>
                {snapshot.scopeDriftFiles.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setDriftModalFile(f.path)}
                    className={`motion-surface caption-4 shrink-0 rounded-full border px-2.5 py-0.5 font-mono ${
                      f.path === driftModalFile
                        ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                        : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                    }`}
                  >
                    {f.path}
                  </button>
                ))}
              </div>
            )}

            <div className="workbench-scroll min-h-0 flex-1 overflow-auto">
              {driftDiffState.loading ? (
                <div className="caption-5 px-6 py-10 text-center text-[var(--pl-text-muted)]">
                  {t.scopeDriftExplainLoading}
                </div>
              ) : driftDiffState.error ? (
                <div className="caption-4 bg-[var(--pl-badge-danger-bg)] px-6 py-4 text-[var(--pl-badge-danger-text)]">
                  {t.couldNotLoadDiffPrefix} {driftDiffState.error}
                </div>
              ) : (
                <div className="divide-y divide-[var(--pl-border)]">
                  {driftDiffState.explanation && (
                    <div className="space-y-3 bg-[var(--pl-surface)] px-6 py-4">
                      {/* Causal Attribution + File-level Rationale */}
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-3.5">
                          <div className="caption-4 mb-1 font-medium text-[var(--pl-text-faint)]">
                            {t.scopeDriftCausedByLabel}
                          </div>
                          <p className="caption-2 text-[var(--pl-text-primary)]">
                            {driftDiffState.explanation.causedBySummary}
                          </p>
                          {driftDiffState.explanation.commits.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {driftDiffState.explanation.commits.map((c) => (
                                <span
                                  key={c.sha}
                                  title={c.subject}
                                  className="caption-5 inline-flex items-center gap-1 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-secondary)]"
                                >
                                  {c.shortSha}
                                </span>
                              ))}
                            </div>
                          )}
                          {driftDiffState.explanation.relatedNodes.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {driftDiffState.explanation.relatedNodes.map((rn) => (
                                <button
                                  key={rn.nodeId}
                                  type="button"
                                  onClick={() => {
                                    setSelectedNodeId(rn.nodeId);
                                    setDriftModalFile(null);
                                  }}
                                  className="motion-surface caption-5 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0.5 text-[var(--pl-badge-info-text)] hover:border-[var(--pl-badge-info-dot)]"
                                >
                                  {rn.title} · {rn.relation}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-3.5">
                          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                            <span className="caption-4 font-medium text-[var(--pl-text-faint)]">
                              {t.scopeDriftReasonLabel}
                            </span>
                            <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 text-[var(--pl-text-secondary)]">
                              {driftDiffState.explanation.fileRole}
                            </span>
                          </div>
                          <p className="caption-2 text-[var(--pl-text-primary)]">
                            {driftDiffState.explanation.reasonSummary}
                          </p>
                          {driftDiffState.explanation.changeHighlights.length > 0 && (
                            <ul className="mt-2 space-y-1">
                              {driftDiffState.explanation.changeHighlights.map((hl, idx) => (
                                <li
                                  key={idx}
                                  className="caption-5 flex items-start gap-1.5 text-[var(--pl-text-secondary)]"
                                >
                                  <span className="mt-1.5 inline-block h-1 w-1 shrink-0 rounded-full bg-[var(--pl-text-faint)]" />
                                  <span className="break-words">{hl}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                          {driftDiffState.explanation.referencedBy.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              <span className="caption-5 text-[var(--pl-text-faint)]">
                                {t.scopeDriftReferencedByLabel}:
                              </span>
                              {driftDiffState.explanation.referencedBy.map((ref) => (
                                <span
                                  key={ref.fromFile}
                                  className="caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 font-mono text-[var(--pl-text-secondary)]"
                                >
                                  {ref.fromFile}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Smart Triage Assignment Bar */}
                      {canMutateScope && snapshot.nodes.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3.5 py-2.5">
                          <div className="caption-5 min-w-0 flex-1 text-[var(--pl-badge-warn-text)]">
                            {driftDiffState.explanation.suggestedReason ? (
                              <span>
                                <span className="font-semibold">
                                  {t.scopeDriftSuggestedNodeLabel}：
                                </span>
                                {driftDiffState.explanation.suggestedReason}
                              </span>
                            ) : (
                              <span>{t.scopeDriftTargetNodeLabel}</span>
                            )}
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-2">
                            <select
                              value={driftTargetNodeId}
                              onChange={(e) => setDriftTargetNodeId(e.target.value)}
                              aria-label={t.scopeDriftTargetNodeLabel}
                              className="caption-4 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                            >
                              {snapshot.nodes.map((n) => (
                                <option key={n.id} value={n.id}>
                                  {getDemoNodeTitle(n.id, n.title, snapshot.mode.demo, locale)}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={!driftTargetNodeId}
                              onClick={() => {
                                void handleAcceptScopeFile(driftModalFile, driftTargetNodeId);
                                setDriftModalFile(null);
                              }}
                              className="motion-surface caption-3 rounded-lg border border-[var(--pl-badge-warn-dot)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-badge-warn-text)] hover:bg-[var(--pl-surface-hover)] active:scale-[0.98] disabled:opacity-50"
                            >
                              {t.scopeDriftAcceptTargetBtn}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div>
                    <button
                      type="button"
                      onClick={() => setDriftRawDiffOpen((v) => !v)}
                      className="motion-surface caption-4 flex w-full items-center justify-between bg-[var(--pl-surface-elevated)] px-6 py-2.5 text-[var(--pl-text-secondary)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)]"
                    >
                      <span>
                        {driftRawDiffOpen ? t.scopeDriftHideRawDiffBtn : t.scopeDriftShowRawDiffBtn}
                      </span>
                      <span className="font-mono text-[var(--pl-text-muted)] tabular-nums">
                        +{driftDiffState.explanation?.additions ?? 0} / -
                        {driftDiffState.explanation?.deletions ?? 0}
                      </span>
                    </button>
                    {driftRawDiffOpen && (
                      <UnifiedDiffView
                        diff={driftDiffState.diff}
                        maxHeightClass="max-h-[48vh]"
                        locale={locale}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Clipboard Fallback Modal */}
      {copyFallbackText !== null && (
        <div
          className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="copy-fallback-title"
          onClick={() => setCopyFallbackText(null)}
        >
          <div
            className="motion-modal w-full max-w-2xl rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] p-6 shadow-[var(--pl-shadow-modal)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="copy-fallback-title"
                  className="title-3 font-semibold text-[var(--pl-text-primary)]"
                >
                  {t.copyModalTitle}
                </h2>
                <p className="caption-5 mt-1 text-[var(--pl-text-muted)]">
                  {t.copyModalDescPrefix}
                  <kbd className="rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 text-[var(--pl-text-primary)]">
                    Cmd/Ctrl+C
                  </kbd>
                  {t.copyModalDescSuffix}
                </p>
              </div>
              <button
                type="button"
                aria-label={t.copyModalCloseLabel}
                onClick={() => setCopyFallbackText(null)}
                className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>
            <textarea
              ref={fallbackTextareaRef}
              readOnly
              rows={12}
              value={copyFallbackText}
              className="workbench-scroll mt-4 w-full rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] p-3 font-mono text-xs leading-relaxed text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
            />
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setCopyFallbackText(null)}
                className="motion-surface button-xsm rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
              >
                {t.done}
              </button>
            </div>
          </div>
        </div>
      )}

      <CommandPalette
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        nodes={snapshot.nodes}
        effectiveStates={effectiveHumanStates}
        fleet={fleet}
        activeWorkspaceId={activeWorkspaceId}
        viewMode={viewMode}
        theme={theme}
        locale={locale}
        isDemo={snapshot.mode.demo}
        canMutate={!snapshot.mode.demo && !snapshot.mode.readonly}
        onSelectNode={(nodeId) => {
          setSelectedNodeId(nodeId);
          setVerifyError(null);
        }}
        onSelectWorkspace={handleSelectWorkspace}
        onChangeViewMode={(nextMode) => {
          userPickedTabRef.current = true;
          setViewMode(nextMode);
        }}
        onToggleTheme={handleToggleTheme}
        onToggleLocale={() => handleChangeLocale(locale === "zh" ? "en" : "zh")}
        onOpenNewRequest={
          !snapshot.mode.demo && !snapshot.mode.readonly
            ? () => {
                void fetchFleet();
                setNewReqModalOpen(true);
              }
            : undefined
        }
        onOpenDelivery={() => setDeliveryModalOpen(true)}
        onCopyPrompt={() => void handleCopyPromptOnly()}
        onJumpNextAttention={attentionNodes.length > 0 ? handleJumpToNextAttention : undefined}
      />

      <NewRequirementModal
        open={newReqModalOpen}
        onClose={() => setNewReqModalOpen(false)}
        fleet={fleet}
        onFleetLoaded={setFleet}
        hostWorkspaceId={hostWorkspaceId}
        defaultWorkspaceId={activeWorkspaceId}
        currentNodes={snapshot.nodes.map((n) => ({
          id: n.id,
          title: getDemoNodeTitle(n.id, n.title, snapshot.mode.demo, locale),
          summary: n.summary,
          expectedFiles: n.expectedFiles,
        }))}
        onSubmitted={({ request, deliveredToWaiters, workspaceId }) => {
          const toastMsg =
            request.status === "dispatched" && deliveredToWaiters > 0
              ? `${t.newRequestToastDispatched} ${request.title}`
              : request.status === "running"
                ? `${t.newRequestToastRunning} ${request.title} (${request.runnerLabel})`
                : `${t.newRequestToastQueued} ${request.title}`;
          if (!workspaceId || workspaceId === activeWorkspaceId) {
            pendingSelectNodeIdRef.current = request.id;
          }
          showToast("success", toastMsg);
          void fetchState(false);
          void fetchFleet();
        }}
        locale={locale}
      />

      <LaunchProjectModal
        open={launchModalOpen}
        onClose={() => setLaunchModalOpen(false)}
        onProjectReady={({ workspaceId: newWsId, label }) => {
          showToast("success", `${t.launchToastReady} ${label}`);
          void fetchFleet().then(() => {
            handleSelectWorkspace(newWsId);
          });
        }}
        locale={locale}
      />

      <DeliveryModal
        open={deliveryModalOpen}
        onClose={() => setDeliveryModalOpen(false)}
        apiBase={apiBase}
        mode={snapshot.mode}
        locale={locale}
        onCopyText={copyTextToClipboard}
        onRefreshState={() => {
          void fetchState(false);
          void fetchFleet();
        }}
        onToast={showToast}
      />

      <ContextModal
        open={contextModalOpen}
        onClose={() => setContextModalOpen(false)}
        apiBase={apiBase}
        mode={snapshot.mode}
        locale={locale}
        nodes={snapshot.nodes.map((n) => ({
          id: n.id,
          title: getDemoNodeTitle(n.id, n.title, snapshot.mode.demo, locale),
        }))}
        onSelectNode={(nodeId) => {
          setSelectedNodeId(nodeId);
          setVerifyError(null);
          if (viewMode === "fleet") {
            setViewMode("map");
          }
        }}
        onCopyText={copyTextToClipboard}
        onRefreshState={() => {
          void fetchState(false);
          void fetchFleet();
        }}
        onToast={showToast}
      />
    </div>
  );
};
