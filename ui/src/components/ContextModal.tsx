import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { type Locale, MESSAGES } from "../i18n";
import type {
  ContextDriftPolicy,
  ProjectContextConfig,
  ProjectContextSnapshot,
  ProjectInvariant,
  ProjectInvariantCategory,
} from "../types";
import {
  AlertTriangleIcon,
  CheckIcon,
  CopyIcon,
  LayersIcon,
  PlusIcon,
  RefreshIcon,
  XIcon,
} from "./Icons";

export interface ContextModalProps {
  open: boolean;
  onClose: () => void;
  apiBase: string;
  mode: { demo: boolean; readonly: boolean };
  locale: Locale;
  nodes: Array<{ id: string; title: string }>;
  onSelectNode: (nodeId: string) => void;
  onCopyText: (text: string) => Promise<boolean>;
  onRefreshState: () => void;
  onToast: (kind: "success" | "error", text: string) => void;
}

type ContextTab = "audit" | "rules" | "packet";

const TOKEN_BUDGET_PRESETS = [1500, 2400, 4000, 6000];

const CATEGORY_OPTIONS: ProjectInvariantCategory[] = [
  "architecture",
  "product",
  "ui",
  "quality",
  "boundary",
];

export const ContextModal: React.FC<ContextModalProps> = ({
  open,
  onClose,
  apiBase,
  mode,
  locale,
  nodes,
  onSelectNode,
  onCopyText,
  onRefreshState,
  onToast,
}) => {
  const t = MESSAGES[locale];
  const [tab, setTab] = useState<ContextTab>("audit");
  const [data, setData] = useState<ProjectContextSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [targetNodeId, setTargetNodeId] = useState<string>("");

  const [draftConfig, setDraftConfig] = useState<ProjectContextConfig | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [newRule, setNewRule] = useState("");
  const [newPaths, setNewPaths] = useState("");
  const [newCategory, setNewCategory] = useState<ProjectInvariantCategory>("architecture");
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const canWrite = !mode.demo && !mode.readonly;

  const getCategoryLabel = (cat: ProjectInvariantCategory): string => {
    switch (cat) {
      case "architecture":
        return t.contextCatArchitecture;
      case "product":
        return t.contextCatProduct;
      case "ui":
        return t.contextCatUi;
      case "quality":
        return t.contextCatQuality;
      case "boundary":
        return t.contextCatBoundary;
    }
  };

  const getStatusMeta = (status: ProjectContextSnapshot["health"]["status"]) => {
    if (status === "synced") {
      return {
        label: t.contextStatusSynced,
        cls: "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]",
      };
    }
    if (status === "drifted") {
      return {
        label: t.contextStatusDrifted,
        cls: "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]",
      };
    }
    return {
      label: t.contextStatusAttention,
      cls: "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]",
    };
  };

  const getSeverityBadge = (severity: "high" | "medium" | "low") => {
    if (severity === "high") {
      return {
        label: t.contextSeverityHigh,
        cls: "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]",
      };
    }
    if (severity === "medium") {
      return {
        label: t.contextSeverityMedium,
        cls: "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]",
      };
    }
    return {
      label: t.contextSeverityLow,
      cls: "border-[var(--pl-badge-neutral-border)] bg-[var(--pl-badge-neutral-bg)] text-[var(--pl-badge-neutral-text)]",
    };
  };

  const fetchContext = useCallback(
    async (target: string, syncDraft: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({ lang: locale });
        if (target) qs.set("targetNodeId", target);
        const res = await fetch(`${apiBase}/api/context?${qs.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          if (
            res.status === 404 &&
            (body?.error === "Unsupported proxy path" || body?.error === "Not found")
          ) {
            throw new Error(t.contextStaleServerError);
          }
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const next = (await res.json()) as ProjectContextSnapshot;
        setData(next);
        if (syncDraft) {
          setDraftConfig(next.config);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : t.unknownError);
      } finally {
        setLoading(false);
      }
    },
    [apiBase, locale, t.contextStaleServerError, t.unknownError],
  );

  useEffect(() => {
    if (!open) return;
    setTab("audit");
    setTargetNodeId("");
    void fetchContext("", true);
  }, [open, fetchContext]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleTargetChange = (nextTarget: string) => {
    setTargetNodeId(nextTarget);
    void fetchContext(nextTarget, false);
  };

  const handleAddInvariant = () => {
    if (!draftConfig || !canWrite) return;
    const title = newTitle.trim();
    const rule = newRule.trim();
    if (!title || !rule) return;
    const parsedPaths = Array.from(
      new Set(
        newPaths
          .split(/[,，]/)
          .map((p) =>
            p
              .trim()
              .replace(/\\/g, "/")
              .replace(/^(?:\.\/)+/, ""),
          )
          .filter(Boolean),
      ),
    );
    const inv: ProjectInvariant = {
      id: `inv-${Date.now().toString(36)}`,
      title,
      rule,
      category: newCategory,
      ...(parsedPaths.length > 0 ? { paths: parsedPaths } : {}),
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    setDraftConfig({
      ...draftConfig,
      invariants: [...draftConfig.invariants, inv],
    });
    setNewTitle("");
    setNewRule("");
    setNewPaths("");
  };

  const handlePromoteDecision = (d: ProjectContextSnapshot["lockedDecisions"][number]) => {
    if (!draftConfig || !canWrite) return;
    if (draftConfig.invariants.some((inv) => inv.promotedFromDecisionId === d.assumptionId)) {
      return;
    }
    const ruleParts = [d.statement];
    if (d.selectedOption) ruleParts.push(`→ ${d.selectedOption}`);
    if (d.note?.trim()) ruleParts.push(`(${d.note.trim()})`);
    const inv: ProjectInvariant = {
      id: `inv-adr-${d.assumptionId}`,
      title: `${d.nodeTitle} · ${d.assumptionId}`,
      rule: ruleParts.join(" "),
      category: "architecture",
      promotedFromDecisionId: d.assumptionId,
      enabled: true,
      createdAt: new Date().toISOString(),
    };
    setDraftConfig({
      ...draftConfig,
      invariants: [...draftConfig.invariants, inv],
    });
    onToast("success", t.contextDecisionPromotedToast);
  };

  const handleToggleInvariant = (id: string) => {
    if (!draftConfig || !canWrite) return;
    setDraftConfig({
      ...draftConfig,
      invariants: draftConfig.invariants.map((item) =>
        item.id === id ? { ...item, enabled: !item.enabled } : item,
      ),
    });
  };

  const handleDeleteInvariant = (id: string) => {
    if (!draftConfig || !canWrite) return;
    setDraftConfig({
      ...draftConfig,
      invariants: draftConfig.invariants.filter((item) => item.id !== id),
    });
  };

  const handleSaveConfig = async () => {
    if (!draftConfig || !canWrite || saving) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/api/context`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftConfig),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        if (
          res.status === 404 &&
          (body?.error === "Unsupported proxy path" || body?.error === "Not found")
        ) {
          throw new Error(t.contextStaleServerError);
        }
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const next = (await res.json()) as ProjectContextSnapshot;
      setData(next);
      setDraftConfig(next.config);
      onRefreshState();
      onToast("success", t.contextSavedToast);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setSaving(false);
    }
  };

  const handleSyncPack = async () => {
    if (!canWrite || syncing) return;
    setSyncing(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/api/context/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        if (
          res.status === 404 &&
          (body?.error === "Unsupported proxy path" || body?.error === "Not found")
        ) {
          throw new Error(t.contextStaleServerError);
        }
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const next = (await res.json()) as ProjectContextSnapshot;
      setData(next);
      onRefreshState();
      onToast("success", t.contextSyncedToast);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setSyncing(false);
    }
  };

  const handleCopyPacket = async () => {
    if (!data) return;
    const ok = await onCopyText(data.compiledPacket.markdown);
    if (ok) {
      onToast("success", t.contextCopiedToast);
    }
  };

  const statusMeta = data ? getStatusMeta(data.health.status) : null;

  return (
    <div
      className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="context-modal-title"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="motion-modal flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--pl-border)] px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-primary)]">
                <LayersIcon className="h-4 w-4" />
              </span>
              <h2
                id="context-modal-title"
                className="title-4 font-semibold text-[var(--pl-text-primary)]"
              >
                {t.contextModalTitle}
              </h2>
              {data && statusMeta && (
                <span
                  className={`caption-4 rounded-full border px-2 py-0.5 font-medium tabular-nums ${statusMeta.cls}`}
                >
                  {statusMeta.label} · {data.health.score}
                </span>
              )}
              {data && (
                <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-secondary)]">
                  {t.contextRevLabel}: {data.contextHash}
                </span>
              )}
              {data && (
                <span
                  className={`caption-5 rounded-full border px-2 py-0.5 ${
                    data.contextPackSynced
                      ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                      : "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]"
                  }`}
                >
                  {data.contextPackSynced ? t.contextPackSyncedBadge : t.contextPackUnsyncedBadge}
                </span>
              )}
            </div>
            <p className="caption-5 mt-1 text-[var(--pl-text-muted)]">{t.contextModalSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.cancel}
            className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        {/* Tab Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-5 py-2">
          <div
            role="tablist"
            className="inline-flex items-center rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] p-0.5"
          >
            {(
              [
                {
                  id: "audit",
                  label: t.contextTabAudit,
                  badge: data?.health.issues.length ?? 0,
                },
                {
                  id: "rules",
                  label: t.contextTabRules,
                  badge: data?.health.metrics.enabledInvariantCount ?? 0,
                },
                {
                  id: "packet",
                  label: t.contextTabPacket,
                  badge: 0,
                },
              ] as const
            ).map((item) => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={`motion-surface caption-4 inline-flex items-center gap-1.5 rounded-lg px-3 py-1 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                    active
                      ? "bg-[var(--pl-surface-elevated)] font-semibold text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                      : "text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                  }`}
                >
                  <span>{item.label}</span>
                  {item.badge > 0 && (
                    <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0 font-mono text-[var(--pl-text-secondary)] tabular-nums">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {!canWrite && (
            <span className="caption-5 text-[var(--pl-text-muted)]">{t.contextReadonlyNote}</span>
          )}
        </div>

        {/* Body */}
        <div className="workbench-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div className="caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 text-[var(--pl-badge-danger-text)]">
              {error}
            </div>
          )}

          {loading && !data ? (
            <div className="space-y-3 py-6">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="skeleton-block h-16 rounded-xl" />
                <div className="skeleton-block h-16 rounded-xl" />
                <div className="skeleton-block h-16 rounded-xl" />
                <div className="skeleton-block h-16 rounded-xl" />
              </div>
              <div className="skeleton-block h-32 rounded-xl" />
            </div>
          ) : data ? (
            <>
              {tab === "audit" && (
                <>
                  {/* 4 KPI Cards */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3.5 py-3">
                      <div className="caption-5 text-[var(--pl-text-muted)]">
                        {t.contextKpiScore}
                      </div>
                      <div className="title-4 mt-1 font-mono font-semibold text-[var(--pl-text-primary)] tabular-nums">
                        {data.health.score}/100
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3.5 py-3">
                      <div className="caption-5 text-[var(--pl-text-muted)]">
                        {t.contextKpiInvariants}
                      </div>
                      <div className="title-4 mt-1 font-mono font-semibold text-[var(--pl-text-primary)] tabular-nums">
                        {data.health.metrics.enabledInvariantCount}/
                        {data.health.metrics.invariantCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3.5 py-3">
                      <div className="caption-5 text-[var(--pl-text-muted)]">
                        {t.contextKpiDecisions}
                      </div>
                      <div className="title-4 mt-1 font-mono font-semibold text-[var(--pl-text-primary)] tabular-nums">
                        {data.health.metrics.lockedDecisionCount}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3.5 py-3">
                      <div className="caption-5 text-[var(--pl-text-muted)]">
                        {t.contextKpiTokens}
                      </div>
                      <div className="title-4 mt-1 font-mono font-semibold text-[var(--pl-text-primary)] tabular-nums">
                        ~{data.compiledPacket.estimatedTokens}/{data.compiledPacket.budgetTokens}
                      </div>
                    </div>
                  </div>

                  {/* 4-Layer Architecture Overview */}
                  <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                    <h3 className="caption-3 mb-2.5 font-semibold text-[var(--pl-text-primary)]">
                      {t.contextLayersTitle}
                    </h3>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {[
                        {
                          title: t.contextLayer1Title,
                          desc: t.contextLayer1Desc,
                        },
                        {
                          title: t.contextLayer2Title,
                          desc: t.contextLayer2Desc,
                        },
                        {
                          title: t.contextLayer3Title,
                          desc: t.contextLayer3Desc,
                        },
                        {
                          title: t.contextLayer4Title,
                          desc: t.contextLayer4Desc,
                        },
                      ].map((layer) => (
                        <div
                          key={layer.title}
                          className="rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-3"
                        >
                          <div className="caption-4 font-semibold text-[var(--pl-text-primary)]">
                            {layer.title}
                          </div>
                          <p className="caption-5 mt-1 leading-relaxed text-[var(--pl-text-secondary)]">
                            {layer.desc}
                          </p>
                        </div>
                      ))}
                    </div>
                  </section>

                  {/* Consistency & Drift Audit Issues */}
                  <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                    <h3 className="caption-3 mb-2.5 font-semibold text-[var(--pl-text-primary)]">
                      {t.contextIssuesTitle}
                    </h3>
                    {data.health.issues.length === 0 ? (
                      <div className="caption-4 flex items-center gap-2 rounded-lg border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-3 py-2.5 text-[var(--pl-badge-success-text)]">
                        <CheckIcon className="h-4 w-4 shrink-0" />
                        <span>{t.contextIssuesClear}</span>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {data.health.issues.map((issue) => {
                          const sev = getSeverityBadge(issue.severity);
                          return (
                            <div
                              key={issue.id}
                              className="rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-3"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0 text-[var(--pl-badge-warn-dot)]" />
                                  <span className="caption-4 font-semibold text-[var(--pl-text-primary)]">
                                    {issue.title}
                                  </span>
                                </div>
                                <span
                                  className={`caption-5 rounded-full border px-2 py-0 font-medium ${sev.cls}`}
                                >
                                  {sev.label}
                                </span>
                              </div>
                              <p className="caption-5 mt-1 text-[var(--pl-text-secondary)]">
                                {issue.detail}
                              </p>
                              <p className="caption-5 mt-1 text-[var(--pl-text-muted)]">
                                {issue.remediation}
                              </p>
                              {issue.nodeIds.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {issue.nodeIds.map((nid) => (
                                    <button
                                      key={nid}
                                      type="button"
                                      onClick={() => {
                                        onSelectNode(nid);
                                        onClose();
                                      }}
                                      className="motion-surface caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)]"
                                    >
                                      {t.contextJumpToNodeBtn}: {nid}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* Active Work Sync List */}
                  <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                    <h3 className="caption-3 mb-2.5 font-semibold text-[var(--pl-text-primary)]">
                      {t.contextActiveDispatchesTitle}
                    </h3>
                    {data.activeWork.length === 0 ? (
                      <p className="caption-5 text-[var(--pl-text-muted)]">
                        {t.contextActiveEmpty}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {data.activeWork.map((item) => (
                          <div
                            key={item.nodeId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2"
                          >
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectNode(item.nodeId);
                                  onClose();
                                }}
                                className="caption-4 font-semibold text-[var(--pl-text-primary)] hover:underline"
                              >
                                {item.title}
                              </button>
                              <div className="caption-5 font-mono text-[var(--pl-text-muted)]">
                                {item.nodeId}
                                {item.runnerLabel
                                  ? ` · ${item.runnerLabel} (${item.requestStatus})`
                                  : ""}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              {item.contextHash && (
                                <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-secondary)]">
                                  {t.contextRevLabel}: {item.contextHash}
                                </span>
                              )}
                              {item.contextOutdated && (
                                <span className="caption-5 rounded-full border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-2 py-0.5 font-medium text-[var(--pl-badge-danger-text)]">
                                  {t.contextActiveOutdatedBadge}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}

              {tab === "rules" && draftConfig && (
                <>
                  {/* Invariants Manager */}
                  <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                    <h3 className="caption-3 mb-2.5 font-semibold text-[var(--pl-text-primary)]">
                      {t.contextInvariantsTitle}
                    </h3>
                    {draftConfig.invariants.length === 0 ? (
                      <p className="caption-5 mb-3 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2.5 text-[var(--pl-text-secondary)]">
                        {t.contextInvariantsEmpty}
                      </p>
                    ) : (
                      <div className="mb-3 space-y-2">
                        {draftConfig.invariants.map((inv) => (
                          <div
                            key={inv.id}
                            className={`rounded-lg border p-3 ${
                              inv.enabled
                                ? "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)]"
                                : "border-[var(--pl-border-subtle)] bg-[var(--pl-surface)] opacity-60"
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <span className="caption-5 shrink-0 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 text-[var(--pl-text-secondary)]">
                                  {getCategoryLabel(inv.category)}
                                </span>
                                <span
                                  className={`caption-5 shrink-0 rounded-full border px-2 py-0 font-mono ${
                                    inv.paths && inv.paths.length > 0
                                      ? "border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] text-[var(--pl-badge-info-text)]"
                                      : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-muted)]"
                                  }`}
                                >
                                  {inv.paths && inv.paths.length > 0
                                    ? `${t.contextInvariantScopeScopedPrefix}${inv.paths.join(", ")}`
                                    : t.contextInvariantScopeGlobalBadge}
                                </span>
                                <span className="caption-4 truncate font-semibold text-[var(--pl-text-primary)]">
                                  {inv.title}
                                </span>
                              </div>
                              {canWrite && (
                                <div className="flex shrink-0 items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleToggleInvariant(inv.id)}
                                    className="motion-surface caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                                  >
                                    {inv.enabled
                                      ? t.contextInvariantEnabled
                                      : t.contextInvariantDisabled}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteInvariant(inv.id)}
                                    className="motion-surface caption-5 rounded-md border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-2 py-0.5 text-[var(--pl-badge-danger-text)] hover:border-[var(--pl-badge-danger-dot)]"
                                  >
                                    {t.contextInvariantDeleteBtn}
                                  </button>
                                </div>
                              )}
                            </div>
                            <p className="caption-5 mt-1.5 leading-relaxed text-[var(--pl-text-secondary)]">
                              {inv.rule}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {canWrite && (
                      <div className="space-y-2 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-3">
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <input
                            type="text"
                            value={newTitle}
                            onChange={(e) => setNewTitle(e.target.value)}
                            aria-label={t.contextInvariantTitlePlaceholder}
                            className="caption-4 flex-1 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                            maxLength={80}
                          />
                          <select
                            value={newCategory}
                            onChange={(e) =>
                              setNewCategory(e.target.value as ProjectInvariantCategory)
                            }
                            className="caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-2.5 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                          >
                            {CATEGORY_OPTIONS.map((cat) => (
                              <option key={cat} value={cat}>
                                {getCategoryLabel(cat)}
                              </option>
                            ))}
                          </select>
                        </div>
                        <textarea
                          rows={2}
                          value={newRule}
                          onChange={(e) => setNewRule(e.target.value)}
                          aria-label={t.contextInvariantRulePlaceholder}
                          className="caption-4 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                        />
                        <input
                          type="text"
                          value={newPaths}
                          onChange={(e) => setNewPaths(e.target.value)}
                          aria-label={t.contextInvariantScopePlaceholder}
                          placeholder={t.contextInvariantScopePlaceholder}
                          className="caption-4 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 font-mono text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <span className="caption-5 text-[var(--pl-text-muted)]">
                            {t.contextInvariantTitlePlaceholder}
                          </span>
                          <button
                            type="button"
                            disabled={!newTitle.trim() || !newRule.trim()}
                            onClick={handleAddInvariant}
                            className="motion-surface button-xsm inline-flex items-center gap-1 rounded-lg border border-[var(--pl-border-strong)] bg-[var(--pl-surface)] px-3 py-1 text-[var(--pl-text-primary)] hover:bg-[var(--pl-surface-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <PlusIcon className="h-3.5 w-3.5" />
                            {t.contextInvariantAddBtn}
                          </button>
                        </div>
                      </div>
                    )}
                  </section>

                  {/* Settings Card */}
                  <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                    <h3 className="caption-3 mb-3 font-semibold text-[var(--pl-text-primary)]">
                      {t.contextSettingsTitle}
                    </h3>
                    <div className="space-y-3">
                      <label className="caption-4 flex cursor-pointer items-center gap-2 text-[var(--pl-text-primary)]">
                        <input
                          type="checkbox"
                          disabled={!canWrite}
                          checked={draftConfig.autoInjectOnDispatch}
                          onChange={(e) =>
                            setDraftConfig({
                              ...draftConfig,
                              autoInjectOnDispatch: e.target.checked,
                            })
                          }
                          className="h-4 w-4 rounded border-[var(--pl-border-strong)] accent-[var(--pl-accent)]"
                        />
                        <span>{t.contextAutoInjectLabel}</span>
                      </label>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="caption-5 mb-1 block text-[var(--pl-text-secondary)]">
                            {t.contextTokenBudgetLabel}
                          </label>
                          <select
                            disabled={!canWrite}
                            value={draftConfig.tokenBudget}
                            onChange={(e) =>
                              setDraftConfig({
                                ...draftConfig,
                                tokenBudget: Number(e.target.value),
                              })
                            }
                            className="caption-4 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 font-mono text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none disabled:opacity-60"
                          >
                            {TOKEN_BUDGET_PRESETS.map((budget) => (
                              <option key={budget} value={budget}>
                                {budget} tokens
                              </option>
                            ))}
                            {!TOKEN_BUDGET_PRESETS.includes(draftConfig.tokenBudget) && (
                              <option value={draftConfig.tokenBudget}>
                                {draftConfig.tokenBudget} tokens
                              </option>
                            )}
                          </select>
                        </div>

                        <div>
                          <label className="caption-5 mb-1 block text-[var(--pl-text-secondary)]">
                            {t.contextDriftPolicyLabel}
                          </label>
                          <select
                            disabled={!canWrite}
                            value={draftConfig.driftPolicy}
                            onChange={(e) =>
                              setDraftConfig({
                                ...draftConfig,
                                driftPolicy: e.target.value as ContextDriftPolicy,
                              })
                            }
                            className="caption-4 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none disabled:opacity-60"
                          >
                            <option value="warn">{t.contextDriftPolicyWarn}</option>
                            <option value="block">{t.contextDriftPolicyBlock}</option>
                          </select>
                        </div>
                      </div>

                      {canWrite && (
                        <div className="flex justify-end pt-1">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleSaveConfig()}
                            className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3.5 py-1.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] disabled:opacity-50"
                          >
                            {saving ? (
                              <RefreshIcon className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckIcon className="h-3.5 w-3.5" />
                            )}
                            {saving ? t.contextSavingBtn : t.contextSaveBtn}
                          </button>
                        </div>
                      )}
                    </div>
                  </section>

                  {/* Locked Decisions Ledger */}
                  <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                    <h3 className="caption-3 mb-2 font-semibold text-[var(--pl-text-primary)]">
                      {t.contextLockedDecisionsTitle}
                    </h3>
                    {data.lockedDecisions.length === 0 ? (
                      <p className="caption-5 text-[var(--pl-text-muted)]">
                        {t.contextLockedDecisionsEmpty}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {data.lockedDecisions.map((d) => {
                          const isPromoted =
                            Boolean(d.promoted) ||
                            draftConfig.invariants.some(
                              (inv) => inv.promotedFromDecisionId === d.assumptionId,
                            );
                          return (
                            <div
                              key={d.assumptionId}
                              className="rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="caption-4 font-semibold text-[var(--pl-text-primary)]">
                                  {d.nodeTitle} · {d.assumptionId}
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {d.settled && (
                                    <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 font-mono text-[var(--pl-text-muted)]">
                                      {t.contextDecisionSettledBadge}
                                      {d.iterationId ? ` (${d.iterationId})` : ""}
                                    </span>
                                  )}
                                  {isPromoted && (
                                    <span className="caption-5 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-2 py-0 text-[var(--pl-badge-success-text)]">
                                      {t.contextDecisionPromotedBadge}
                                    </span>
                                  )}
                                  <span className="caption-5 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0 text-[var(--pl-badge-info-text)]">
                                    {d.selectedOption ?? d.action}
                                  </span>
                                  {canWrite && !isPromoted && (
                                    <button
                                      type="button"
                                      onClick={() => handlePromoteDecision(d)}
                                      className="motion-surface caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 text-[var(--pl-text-secondary)] hover:border-[var(--pl-badge-success-dot)] hover:text-[var(--pl-badge-success-text)]"
                                    >
                                      {t.contextDecisionPromoteBtn}
                                    </button>
                                  )}
                                </div>
                              </div>
                              <p className="caption-5 mt-1 text-[var(--pl-text-secondary)]">
                                {d.statement}
                              </p>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* Accepted Milestone Contracts */}
                  <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                    <h3 className="caption-3 mb-2 font-semibold text-[var(--pl-text-primary)]">
                      {t.contextAcceptedContractsTitle}
                    </h3>
                    {data.acceptedContracts.length === 0 ? (
                      <p className="caption-5 text-[var(--pl-text-muted)]">
                        {t.contextAcceptedContractsEmpty}
                      </p>
                    ) : (
                      <div className="space-y-2">
                        {data.acceptedContracts.map((c) => (
                          <div
                            key={c.nodeId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2"
                          >
                            <div className="min-w-0">
                              <div className="caption-4 font-semibold text-[var(--pl-text-primary)]">
                                {c.title}
                              </div>
                              <div className="caption-5 truncate font-mono text-[var(--pl-text-muted)]">
                                {c.nodeId} · {c.expectedFiles.length} files
                              </div>
                            </div>
                            <span
                              className={`caption-5 rounded-full border px-2 py-0.5 ${
                                c.fresh
                                  ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                                  : "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]"
                              }`}
                            >
                              {c.fresh ? t.contextContractFreshBadge : t.contextContractStaleBadge}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}

              {tab === "packet" && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <label className="caption-4 text-[var(--pl-text-secondary)]">
                        {t.contextTargetLabel}
                      </label>
                      <select
                        value={targetNodeId}
                        onChange={(e) => handleTargetChange(e.target.value)}
                        className="caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-2.5 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                      >
                        <option value="">{t.contextTargetGlobal}</option>
                        {nodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            {n.title} ({n.id})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-center gap-2">
                      {data.compiledPacket.truncated && (
                        <span className="caption-5 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 text-[var(--pl-badge-warn-text)]">
                          {t.contextTruncatedBadge}
                        </span>
                      )}
                      <span className="caption-5 font-mono text-[var(--pl-text-secondary)] tabular-nums">
                        ~{data.compiledPacket.estimatedTokens}/{data.compiledPacket.budgetTokens}{" "}
                        tokens
                      </span>
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)]">
                    <div className="flex items-center justify-between border-b border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bar)] px-3 py-2">
                      <span className="caption-5 font-mono text-[#A3A3A3]">
                        {data.contextPackPath} · {t.contextRevLabel}: {data.contextHash}
                      </span>
                      <span className="caption-5 font-mono text-[#A3A3A3]">
                        {data.compiledPacket.includedSections.join(" · ")}
                      </span>
                    </div>
                    <pre className="workbench-scroll max-h-[50vh] overflow-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-[#E5E5E5]">
                      {data.compiledPacket.markdown}
                    </pre>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--pl-border)] bg-[var(--pl-surface)] px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {canWrite && (
              <button
                type="button"
                disabled={syncing}
                onClick={() => void handleSyncPack()}
                className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] disabled:opacity-50"
              >
                <RefreshIcon className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                {syncing ? t.contextSyncingBtn : t.contextSyncBtn}
              </button>
            )}
            <button
              type="button"
              disabled={!data}
              onClick={() => void handleCopyPacket()}
              className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] disabled:opacity-50"
            >
              <CopyIcon className="h-3.5 w-3.5" />
              {t.contextCopyBtn}
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="motion-surface button-xsm rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-text-secondary)] hover:text-[var(--pl-text-primary)]"
          >
            {t.done}
          </button>
        </div>
      </div>
    </div>
  );
};
