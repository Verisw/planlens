import type React from "react";
import { useMemo, useState } from "react";
import { getHumanStateLabel, type Locale, MESSAGES } from "../i18n";
import {
  type FleetAttentionItem,
  type FleetServerStatus,
  HUMAN_STATE_META,
  type HumanNodeState,
} from "../types";
import {
  ActivityIcon,
  AlertTriangleIcon,
  ArrowRightIcon,
  BellIcon,
  CheckIcon,
  PlayIcon,
  PlusIcon,
  ShieldCheckIcon,
} from "./Icons";

export interface FleetOverviewProps {
  fleet: FleetServerStatus[];
  activeWorkspaceId: string | null;
  notifyEnabled: boolean;
  onToggleNotify: () => void;
  onSelectWorkspace: (workspaceId: string, nodeId?: string) => void;
  onOpenNewRequest?: () => void;
  onOpenLaunchProject?: () => void;
  onFocusInOrca?: (workspaceId: string) => void;
  onDetachWorkspace?: (workspaceId: string) => Promise<void> | void;
  locale: Locale;
}

function getActionPriority(item: FleetAttentionItem): number {
  if (item.humanState === "needs_rework") return 0;
  if (item.humanState === "needs_decision" && !item.hasImplementation) return 1;
  return 2;
}

export const FleetOverview: React.FC<FleetOverviewProps> = ({
  fleet,
  activeWorkspaceId,
  notifyEnabled,
  onToggleNotify,
  onSelectWorkspace,
  onOpenNewRequest,
  onOpenLaunchProject,
  onFocusInOrca,
  onDetachWorkspace,
  locale,
}) => {
  const t = MESSAGES[locale];
  const [confirmDetachId, setConfirmDetachId] = useState<string | null>(null);
  const [detachingId, setDetachingId] = useState<string | null>(null);

  const { urgentWorktrees, quietWorktrees, unifiedQueue, kpi } = useMemo(() => {
    const urgent: FleetServerStatus[] = [];
    const quiet: FleetServerStatus[] = [];
    const queue: Array<{
      workspace: FleetServerStatus;
      item: FleetAttentionItem;
    }> = [];

    let totalNodes = 0;
    let totalAccepted = 0;
    let totalAttention = 0;
    let totalWaiters = 0;
    let totalDrift = 0;
    let totalWarnings = 0;

    for (const worker of fleet) {
      totalNodes += worker.totalNodes;
      totalAccepted += worker.acceptedCount;
      totalAttention += worker.attentionCount;
      totalWaiters += worker.terminalWaiterCount;
      totalDrift += worker.scopeDriftCount;
      totalWarnings += worker.warningsCount;

      if (worker.attentionCount > 0 || worker.scopeDriftCount > 0) {
        urgent.push(worker);
      } else {
        quiet.push(worker);
      }
      for (const item of worker.attentionItems ?? []) {
        queue.push({ workspace: worker, item });
      }
    }

    queue.sort((a, b) => {
      const pa = getActionPriority(a.item);
      const pb = getActionPriority(b.item);
      if (pa !== pb) return pa - pb;
      if (b.workspace.terminalWaiterCount !== a.workspace.terminalWaiterCount) {
        return b.workspace.terminalWaiterCount - a.workspace.terminalWaiterCount;
      }
      return a.workspace.blueprintTitle.localeCompare(b.workspace.blueprintTitle);
    });

    return {
      urgentWorktrees: urgent,
      quietWorktrees: quiet,
      unifiedQueue: queue,
      kpi: {
        totalNodes,
        totalAccepted,
        totalAttention,
        totalWaiters,
        totalDrift,
        totalWarnings,
        acceptancePct: totalNodes > 0 ? Math.round((totalAccepted / totalNodes) * 100) : 0,
      },
    };
  }, [fleet]);

  const kpiRingRadius = 13;
  const kpiRingCirc = 2 * Math.PI * kpiRingRadius;
  const kpiRingOffset = kpiRingCirc * (1 - kpi.acceptancePct / 100);
  const isHealthClean = kpi.totalDrift === 0 && kpi.totalWarnings === 0;

  const renderWorkerCard = (worker: FleetServerStatus, isQuiet: boolean) => {
    const isActive = worker.workspaceId === activeWorkspaceId;
    const progressPct =
      worker.totalNodes > 0 ? Math.round((worker.acceptedCount / worker.totalNodes) * 100) : 0;
    const isAllDone = worker.totalNodes > 0 && worker.acceptedCount === worker.totalNodes;

    return (
      <div
        key={`${worker.workspaceId}-${worker.port}`}
        role="button"
        tabIndex={0}
        onClick={() => onSelectWorkspace(worker.workspaceId)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectWorkspace(worker.workspaceId);
          }
        }}
        className={`motion-surface w-full cursor-pointer rounded-xl border p-4 text-left active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
          isActive
            ? "border-[var(--pl-border-selected)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-selected)]"
            : isQuiet
              ? "border-[var(--pl-border)] bg-[var(--pl-surface)] hover:-translate-y-0.5 hover:border-[var(--pl-border-strong)] hover:bg-[var(--pl-surface-elevated)] hover:shadow-[var(--pl-shadow-card-hover)]"
              : "border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--pl-text-muted)] hover:shadow-[var(--pl-shadow-card-hover)]"
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="title-4 truncate font-semibold text-[var(--pl-text-primary)]">
              {worker.blueprintTitle || worker.name}
            </div>
            <div className="caption-5 mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[var(--pl-text-faint)]">
              <span className="truncate">{worker.branch || worker.name}</span>
              <span className="opacity-50">·</span>
              <span className="tabular-nums">:{worker.port}</span>
            </div>
          </div>
          {worker.terminalWaiterCount > 0 ? (
            <span className="caption-4 inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-2 py-0.5 text-[var(--pl-badge-success-text)] whitespace-nowrap">
              <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--pl-badge-success-dot)]" />
              {t.fleetWorkerWaitingBadge}
            </span>
          ) : isQuiet ? (
            <span className="caption-4 inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-2 py-0.5 text-[var(--pl-badge-success-text)] whitespace-nowrap">
              <CheckIcon className="h-3 w-3" />
              {t.attentionAllClear}
            </span>
          ) : (
            <span className="caption-4 inline-flex shrink-0 items-center rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 text-[var(--pl-text-secondary)] whitespace-nowrap">
              {t.fleetWorkerActiveBadge}
            </span>
          )}
        </div>

        {/* Clean Progress Bar */}
        <div className="mt-3.5 flex items-center gap-2.5">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--pl-surface-hover)]">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${progressPct}%`,
                backgroundColor: isAllDone
                  ? "var(--pl-badge-success-dot)"
                  : "var(--pl-seg-complete)",
              }}
            />
          </div>
          <span className="caption-5 shrink-0 font-mono text-[var(--pl-text-muted)] tabular-nums">
            {worker.acceptedCount}/{worker.totalNodes} {t.fleetProgressSuffix}
          </span>
        </div>

        {/* Concise Status Counters + Open DAG */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {worker.needsReworkCount > 0 && (
              <span className="caption-4 rounded-full border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-2 py-0.5 text-[var(--pl-badge-danger-text)] tabular-nums">
                ② {worker.needsReworkCount}
              </span>
            )}
            {worker.needsDecisionCount > 0 && (
              <span className="caption-4 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0.5 text-[var(--pl-badge-info-text)] tabular-nums">
                ① {worker.needsDecisionCount}
              </span>
            )}
            {worker.readyForReviewCount > 0 && (
              <span className="caption-4 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 text-[var(--pl-badge-warn-text)] tabular-nums">
                ③ {worker.readyForReviewCount}
              </span>
            )}
            {worker.scopeDriftCount > 0 && (
              <span className="caption-4 inline-flex items-center gap-1 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 text-[var(--pl-badge-warn-text)] tabular-nums">
                <AlertTriangleIcon className="h-3 w-3" />
                {worker.scopeDriftCount} {t.fleetDriftPillSuffix}
              </span>
            )}
            {(worker.orcaWorktreeId || (worker.orcaTerminalCount ?? 0) > 0) && (
              <span className="caption-5 inline-flex items-center gap-1 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-muted)] tabular-nums">
                Orca · {worker.orcaTerminalCount ?? 0} {t.orcaTerminalsSuffix}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {onDetachWorkspace &&
              (confirmDetachId === worker.workspaceId ? (
                <>
                  <button
                    type="button"
                    disabled={detachingId === worker.workspaceId}
                    onClick={async (e) => {
                      e.stopPropagation();
                      setDetachingId(worker.workspaceId);
                      try {
                        await onDetachWorkspace(worker.workspaceId);
                      } finally {
                        setDetachingId(null);
                        setConfirmDetachId(null);
                      }
                    }}
                    className="motion-surface caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-2 py-1 text-[var(--pl-badge-danger-text)] active:scale-[0.98] disabled:opacity-50"
                  >
                    {detachingId === worker.workspaceId
                      ? t.fleetDetachingBtn
                      : t.fleetDetachConfirmBtn}
                  </button>
                  <button
                    type="button"
                    disabled={detachingId === worker.workspaceId}
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDetachId(null);
                    }}
                    className="motion-surface caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-1 text-[var(--pl-text-secondary)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] disabled:opacity-50"
                  >
                    {t.fleetDetachCancelBtn}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  title={t.fleetDetachTitle}
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmDetachId(worker.workspaceId);
                  }}
                  className="motion-surface caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-1 text-[var(--pl-text-muted)] hover:border-[var(--pl-badge-danger-border)] hover:text-[var(--pl-badge-danger-text)] active:scale-[0.98]"
                >
                  {t.fleetDetachBtn}
                </button>
              ))}
            {worker.orcaWorktreeId && onFocusInOrca && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onFocusInOrca(worker.workspaceId);
                }}
                className="motion-surface caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-1 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98]"
              >
                {t.orcaFocusBtn}
              </button>
            )}
            <span className="caption-4 inline-flex shrink-0 items-center gap-1 text-[var(--pl-text-primary)]">
              {t.fleetOpenWorkspaceBtn.replace(/\s*→$/, "")}
              <ArrowRightIcon className="h-3 w-3" />
            </span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      {/* 4-Card Bento Executive KPI Strip */}
      <div className="grid shrink-0 grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="studio-card flex items-center justify-between gap-3 rounded-2xl px-4 py-3.5">
          <div className="min-w-0">
            <div className="caption-4 text-[var(--pl-text-muted)]">{t.fleetKpiWorkspaces}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="heading-5 font-mono text-[var(--pl-text-primary)] tabular-nums">
                {fleet.length}
              </span>
              <span className="caption-5 truncate text-[var(--pl-text-faint)] tabular-nums">
                {kpi.totalWaiters} {t.fleetKpiTerminalsSuffix}
              </span>
            </div>
          </div>
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)]">
            <ActivityIcon className="h-4 w-4" />
          </span>
        </div>

        <div className="studio-card flex items-center justify-between gap-3 rounded-2xl px-4 py-3.5">
          <div className="min-w-0">
            <div className="caption-4 text-[var(--pl-text-muted)]">{t.fleetKpiAttention}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                className={`heading-5 font-mono tabular-nums ${
                  kpi.totalAttention > 0
                    ? "text-[var(--pl-badge-warn-text)]"
                    : "text-[var(--pl-badge-success-text)]"
                }`}
              >
                {kpi.totalAttention}
              </span>
              <span className="caption-5 truncate text-[var(--pl-text-faint)]">
                {kpi.totalAttention > 0 ? t.fleetNeedsAttentionSuffix : t.fleetKpiAttentionClear}
              </span>
            </div>
          </div>
          <span
            className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
              kpi.totalAttention > 0
                ? "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]"
                : "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
            }`}
          >
            {kpi.totalAttention > 0 ? (
              <BellIcon className="h-4 w-4" />
            ) : (
              <CheckIcon className="h-4 w-4" />
            )}
          </span>
        </div>

        <div className="studio-card flex items-center justify-between gap-3 rounded-2xl px-4 py-3.5">
          <div className="min-w-0">
            <div className="caption-4 text-[var(--pl-text-muted)]">{t.fleetKpiProgress}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="heading-5 font-mono text-[var(--pl-text-primary)] tabular-nums">
                {kpi.acceptancePct}%
              </span>
              <span className="caption-5 truncate font-mono text-[var(--pl-text-faint)] tabular-nums">
                {kpi.totalAccepted}/{kpi.totalNodes}
              </span>
            </div>
          </div>
          <svg
            width="36"
            height="36"
            viewBox="0 0 36 36"
            className="shrink-0 -rotate-90"
            aria-hidden="true"
          >
            <circle
              cx="18"
              cy="18"
              r={kpiRingRadius}
              fill="none"
              stroke="var(--pl-border-strong)"
              strokeWidth="3"
            />
            <circle
              cx="18"
              cy="18"
              r={kpiRingRadius}
              fill="none"
              stroke={
                kpi.totalNodes > 0 && kpi.totalAccepted === kpi.totalNodes
                  ? "var(--pl-badge-success-dot)"
                  : "var(--pl-accent)"
              }
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={kpiRingCirc}
              strokeDashoffset={kpiRingOffset}
              style={{
                transition: "stroke-dashoffset 500ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
          </svg>
        </div>

        <div className="studio-card flex items-center justify-between gap-3 rounded-2xl px-4 py-3.5">
          <div className="min-w-0">
            <div className="caption-4 text-[var(--pl-text-muted)]">{t.fleetKpiHealth}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span
                className={`heading-5 font-mono tabular-nums ${
                  isHealthClean
                    ? "text-[var(--pl-badge-success-text)]"
                    : "text-[var(--pl-badge-warn-text)]"
                }`}
              >
                {kpi.totalDrift + kpi.totalWarnings}
              </span>
              <span className="caption-5 truncate text-[var(--pl-text-faint)]">
                {isHealthClean
                  ? t.fleetKpiHealthClean
                  : `${kpi.totalDrift} ${t.fleetKpiHealthDriftSuffix} · ${kpi.totalWarnings} ${t.fleetKpiHealthWarningsSuffix}`}
              </span>
            </div>
          </div>
          <span
            className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
              isHealthClean
                ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                : "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]"
            }`}
          >
            {isHealthClean ? (
              <ShieldCheckIcon className="h-4 w-4" />
            ) : (
              <AlertTriangleIcon className="h-4 w-4" />
            )}
          </span>
        </div>
      </div>

      {/* Main 2-Column Fleet Cockpit */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Column: AI Worktree Fleet */}
        <section className="studio-card flex min-h-0 flex-col overflow-hidden rounded-2xl lg:col-span-5">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--pl-border)] px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="title-4 font-semibold text-[var(--pl-text-primary)]">
                  {t.fleetCockpitTitle}
                </h2>
                <span className="caption-4 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 font-mono text-[var(--pl-text-muted)] tabular-nums">
                  {fleet.length}
                </span>
              </div>
              <p className="caption-5 mt-0.5 truncate text-[var(--pl-text-faint)]">
                {t.fleetCockpitSubtitle}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {onOpenLaunchProject && (
                <button
                  type="button"
                  onClick={onOpenLaunchProject}
                  className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-1.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  {t.launchProjectBtn.replace(/^\+\s*/, "")}
                </button>
              )}
              <button
                type="button"
                onClick={onToggleNotify}
                title={t.fleetNotifyTitle}
                className={`motion-surface button-xsm inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 whitespace-nowrap active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                  notifyEnabled
                    ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                    : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
                }`}
              >
                <BellIcon className="h-3.5 w-3.5" />
                {notifyEnabled ? t.fleetNotifyActive : t.fleetNotifyToggle}
              </button>
            </div>
          </div>

          <div className="workbench-scroll min-h-0 flex-1 space-y-3 overflow-y-auto bg-[var(--pl-surface-inset)] p-4">
            {urgentWorktrees.map((w) => renderWorkerCard(w, false))}

            {quietWorktrees.length > 0 && (
              <div className="pt-2">
                <div className="caption-4 mb-2 px-1 text-[var(--pl-text-faint)]">
                  {t.fleetQuietSection} ({quietWorktrees.length})
                </div>
                <div className="space-y-2.5">
                  {quietWorktrees.map((w) => renderWorkerCard(w, true))}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Right Column: Unified Cross-Project Action Queue */}
        <section className="studio-card flex min-h-0 flex-col overflow-hidden rounded-2xl lg:col-span-7">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--pl-border)] px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="title-4 font-semibold text-[var(--pl-text-primary)]">
                  {t.fleetQueueTitle}
                </h2>
                <span className="caption-3 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0 font-mono text-[var(--pl-badge-warn-text)] tabular-nums">
                  {unifiedQueue.length}
                </span>
              </div>
              <p className="caption-5 mt-0.5 truncate text-[var(--pl-text-faint)]">
                {t.fleetQueueSubtitle}
              </p>
            </div>
            {onOpenNewRequest && (
              <button
                type="button"
                onClick={onOpenNewRequest}
                className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-1.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] hover:bg-[var(--pl-surface-hover)] active:scale-[0.98] whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                {t.newRequestBtn.replace(/^\+\s*/, "")}
              </button>
            )}
          </div>

          <div className="workbench-scroll min-h-0 flex-1 overflow-y-auto bg-[var(--pl-surface-inset)] p-4">
            {unifiedQueue.length === 0 ? (
              <div className="flex h-56 flex-col items-center justify-center rounded-xl border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-6 text-center">
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-badge-success-text)]">
                  <CheckIcon className="h-5 w-5" />
                </span>
                <p className="title-4 mt-3 font-semibold text-[var(--pl-badge-success-text)]">
                  {t.fleetQueueEmpty}
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {unifiedQueue.map(({ workspace, item }) => {
                  const st = item.humanState as HumanNodeState;
                  const meta = HUMAN_STATE_META[st] ?? HUMAN_STATE_META.waiting;
                  return (
                    <div
                      key={`${workspace.workspaceId}-${item.nodeId}`}
                      className="motion-surface flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-4 shadow-[var(--pl-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--pl-border-strong)] hover:shadow-[var(--pl-shadow-card-hover)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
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
                            {getHumanStateLabel(st, locale, item.hasImplementation)}
                          </span>
                          <span className="caption-4 truncate rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 text-[var(--pl-text-secondary)]">
                            {workspace.blueprintTitle || workspace.name}
                          </span>
                          {item.hasTryIt && (
                            <span className="caption-4 inline-flex items-center gap-1 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 text-[var(--pl-text-secondary)]">
                              <PlayIcon className="h-2.5 w-2.5" />
                              {t.fleetHasTryItTag}
                            </span>
                          )}
                        </div>
                        <div className="title-4 mt-2 font-semibold text-[var(--pl-text-primary)]">
                          {item.title}
                        </div>
                        {item.summary && (
                          <p className="caption-5 mt-1 line-clamp-1 text-[var(--pl-text-muted)]">
                            {item.summary}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => onSelectWorkspace(workspace.workspaceId, item.nodeId)}
                        className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
                      >
                        {t.fleetOpenItemBtn.replace(/\s*→$/, "")}
                        <ArrowRightIcon className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
