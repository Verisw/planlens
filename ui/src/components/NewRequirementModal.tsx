import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type Locale, MESSAGES } from "../i18n";
import {
  type FleetServerStatus,
  loadPreferredRunnerId,
  loadPreferredRunnerModel,
  type ProjectContextSnapshot,
  type RequirementRelationType,
  type RequirementRequest,
  type RunnerInfo,
  savePreferredRunnerId,
  savePreferredRunnerModel,
} from "../types";
import { XIcon } from "./Icons";

export interface RequirementNodeRef {
  id: string;
  title: string;
  summary?: string;
  expectedFiles?: string[];
}

const PREVIEW_DOMAIN_GROUPS: readonly (readonly string[])[] = [
  [
    "ui",
    "ux",
    "界面",
    "样式",
    "视觉",
    "美化",
    "配色",
    "工作台",
    "画布",
    "组件",
    "前端",
    "弹窗",
    "布局",
    "交互",
    "图标",
    "字体",
  ],
  ["orca", "舰队", "工作区", "终端", "多项目", "worktree", "fleet", "proxy", "代理"],
  ["测试", "验真", "扫描", "diff", "漂移", "返工", "诚实", "证据", "verify", "reconcil", "honesty"],
  ["需求", "派发", "执行器", "runner", "dispatch", "inbox", "队列", "接单"],
  ["cli", "服务", "hook", "钩子", "sse", "server", "http", "接口", "api", "联动"],
  ["蓝图", "解析", "markdown", "schema", "protocol", "协议", "自动解析", "demo"],
];

function previewFixIntent(text: string): boolean {
  return /(?:修复|修补|解决|排查|bug|fix|crash|error|报错|崩溃|异常|误报|漏|闪退|卡死|断管)/i.test(
    text,
  );
}

function previewExtendsIntent(text: string): boolean {
  return /(?:优化|美化|增强|升级|改进|重构|样式|界面|体验|交互|配色|布局|ui|ux|polish|enhance|improve|extend|支持|新增|补充|打磨)/i.test(
    text,
  );
}

function previewSemanticMatches(query: string, nodes: RequirementNodeRef[]): RequirementNodeRef[] {
  const qLower = query.toLowerCase();
  const qAscii = new Set(
    (qLower.match(/[a-z0-9_-]{2,}/g) ?? []).filter(
      (t) => !["to", "in", "of", "on", "the", "and", "for", "with", "src", "ts", "tsx"].includes(t),
    ),
  );
  const qBigrams = new Set<string>();
  for (const chunk of query.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i < chunk.length - 1; i += 1) {
      qBigrams.add(chunk.slice(i, i + 2));
    }
  }
  const scored = nodes
    .map((node) => {
      const titleLower = node.title.toLowerCase();
      const bodyText = [node.summary ?? "", ...(node.expectedFiles ?? [])].join(" ");
      const bodyLower = bodyText.toLowerCase();
      let score = 0;
      for (const tok of qAscii) {
        if (titleLower.includes(tok)) score += 3;
        else if (bodyLower.includes(tok)) score += 1;
      }
      let tCjk = 0;
      let bCjk = 0;
      for (const bg of qBigrams) {
        if (node.title.includes(bg)) tCjk += 1;
        else if (bodyText.includes(bg)) bCjk += 1;
      }
      score += Math.min(tCjk, 3) * 3 + Math.min(bCjk, 4);
      for (const group of PREVIEW_DOMAIN_GROUPS) {
        if (!group.some((kw) => qLower.includes(kw))) continue;
        if (group.some((kw) => titleLower.includes(kw))) score += 3;
        else if (group.some((kw) => bodyLower.includes(kw))) score += 2;
      }
      return { node, score };
    })
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top || top.score < 3) return [];
  const threshold = Math.max(3, Math.ceil(top.score * 0.6));
  return scored
    .filter((s) => s.score >= threshold)
    .slice(0, 2)
    .map((s) => s.node);
}

export interface NewRequirementModalProps {
  open: boolean;
  onClose: () => void;
  fleet: FleetServerStatus[];
  onFleetLoaded?: (fleet: FleetServerStatus[]) => void;
  hostWorkspaceId: string | null;
  defaultWorkspaceId: string | null;
  currentNodes: RequirementNodeRef[];
  onSubmitted: (params: {
    request: RequirementRequest;
    deliveredToWaiters: number;
    workspaceId: string;
  }) => void;
  locale: Locale;
}

export const NewRequirementModal: React.FC<NewRequirementModalProps> = ({
  open,
  onClose,
  fleet,
  onFleetLoaded,
  hostWorkspaceId,
  defaultWorkspaceId,
  currentNodes,
  onSubmitted,
  locale,
}) => {
  const t = MESSAGES[locale];
  const [modalFleet, setModalFleet] = useState<FleetServerStatus[]>(fleet);
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string>("");
  const [title, setTitle] = useState("");
  const [expectedOutcome, setExpectedOutcome] = useState("");
  const [dependsOn, setDependsOn] = useState<string[]>([]);
  const [relationType, setRelationType] = useState<RequirementRelationType>("auto");
  const [relationNote, setRelationNote] = useState("");
  const [runners, setRunners] = useState<RunnerInfo[]>([]);
  const [selectedRunnerId, setSelectedRunnerId] = useState<string>("inbox-only");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [customModelMode, setCustomModelMode] = useState(false);
  const [targetNodes, setTargetNodes] = useState<RequirementNodeRef[]>([]);
  const [contextSnap, setContextSnap] = useState<ProjectContextSnapshot | null>(null);
  const [forceDispatch, setForceDispatch] = useState(false);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    setModalFleet(fleet);
  }, [fleet]);

  const effectiveFleet = modalFleet.length > 0 ? modalFleet : fleet;

  // Reset form fields ONLY when the modal transitions from closed -> open,
  // never when background fleet polling refreshes the workspace list.
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;
    setTargetWorkspaceId(
      defaultWorkspaceId || hostWorkspaceId || effectiveFleet[0]?.workspaceId || "",
    );
    setTitle("");
    setExpectedOutcome("");
    setDependsOn([]);
    setRelationType("auto");
    setRelationNote("");
    setForceDispatch(false);
    setError(null);
  }, [open, defaultWorkspaceId, hostWorkspaceId, effectiveFleet]);

  // Fetch a fresh fleet list immediately when opening the modal so newly
  // attached or created workspaces appear right away.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch("/api/fleet", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { fleet?: FleetServerStatus[] };
        if (cancelled || !Array.isArray(data.fleet)) return;
        setModalFleet(data.fleet);
        onFleetLoaded?.(data.fleet);
      })
      .catch(() => {
        // Non-fatal: fall back to existing fleet prop
      });
    return () => {
      cancelled = true;
    };
  }, [open, onFleetLoaded]);

  // If the current selection is empty or no longer present once fleet loads,
  // select a valid default workspace without disturbing user edits.
  useEffect(() => {
    if (!open || effectiveFleet.length === 0) return;
    if (targetWorkspaceId && effectiveFleet.some((w) => w.workspaceId === targetWorkspaceId)) {
      return;
    }
    const nextId =
      (defaultWorkspaceId && effectiveFleet.some((w) => w.workspaceId === defaultWorkspaceId)
        ? defaultWorkspaceId
        : null) ||
      (hostWorkspaceId && effectiveFleet.some((w) => w.workspaceId === hostWorkspaceId)
        ? hostWorkspaceId
        : null) ||
      effectiveFleet[0].workspaceId;
    setTargetWorkspaceId(nextId);
  }, [open, effectiveFleet, targetWorkspaceId, defaultWorkspaceId, hostWorkspaceId]);

  const targetApiBase = useMemo(() => {
    if (!targetWorkspaceId || !hostWorkspaceId || targetWorkspaceId === hostWorkspaceId) {
      return "";
    }
    return `/api/fleet/proxy/${encodeURIComponent(targetWorkspaceId)}`;
  }, [targetWorkspaceId, hostWorkspaceId]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoadingMeta(true);
    setError(null);
    setDependsOn([]);

    const loadRunners = fetch(`${targetApiBase}/api/runners?lang=${locale}`, {
      cache: "no-store",
    }).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as { runners?: RunnerInfo[] };
    });

    const loadNodes =
      targetWorkspaceId === defaultWorkspaceId && currentNodes.length > 0
        ? Promise.resolve(currentNodes)
        : fetch(`${targetApiBase}/api/state`, { cache: "no-store" })
            .then(async (r) => {
              if (!r.ok) return [];
              const d = (await r.json()) as {
                nodes?: Array<{
                  id: string;
                  title: string;
                  summary?: string;
                  expectedFiles?: string[];
                }>;
              };
              return (d.nodes ?? []).map((n) => ({
                id: n.id,
                title: n.title,
                summary: n.summary,
                expectedFiles: n.expectedFiles,
              }));
            })
            .catch(() => []);

    const loadContext = fetch(`${targetApiBase}/api/context?lang=${locale}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) return null;
        return (await r.json()) as ProjectContextSnapshot;
      })
      .catch(() => null);

    Promise.all([loadRunners, loadNodes, loadContext])
      .then(([runnersData, nodesList, ctxData]) => {
        if (cancelled) return;
        const list = runnersData.runners ?? [];
        setRunners(list);
        setTargetNodes(nodesList);
        setContextSnap(ctxData);
        setForceDispatch(false);
        const preferredId = loadPreferredRunnerId();
        const preferred = preferredId && list.find((r) => r.id === preferredId && r.available);
        const firstAvailable = preferred || list.find((r) => r.available);
        if (firstAvailable) {
          setSelectedRunnerId(firstAvailable.id);
        } else {
          setSelectedRunnerId("inbox-only");
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t.unknownError);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingMeta(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    open,
    targetApiBase,
    targetWorkspaceId,
    defaultWorkspaceId,
    currentNodes,
    locale,
    t.unknownError,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const selectedRunner = useMemo(
    () => runners.find((r) => r.id === selectedRunnerId),
    [runners, selectedRunnerId],
  );

  useEffect(() => {
    if (!open || !selectedRunner?.supportsModelSelection) {
      setSelectedModel("");
      setCustomModelMode(false);
      return;
    }
    const saved = loadPreferredRunnerModel(selectedRunner.id);
    const presets = selectedRunner.models ?? [];
    if (saved && !presets.some((m) => m.id === saved)) {
      setCustomModelMode(true);
      setSelectedModel(saved);
    } else {
      setCustomModelMode(false);
      setSelectedModel(saved);
    }
  }, [open, selectedRunner]);

  if (!open) return null;

  const toggleDep = (id: string) => {
    setDependsOn((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmedTitle = title.trim();
    const trimmedOutcome = expectedOutcome.trim();
    if (!trimmedTitle || !trimmedOutcome) return;

    setSubmitting(true);
    setError(null);
    const effectiveModel = selectedRunner?.supportsModelSelection ? selectedModel.trim() : "";
    try {
      const res = await fetch(`${targetApiBase}/api/requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: trimmedTitle,
          expectedOutcome: trimmedOutcome,
          dependsOnNodeIds: relationType === "parallel" ? [] : dependsOn,
          relationType,
          ...(relationNote.trim() ? { relationNote: relationNote.trim() } : {}),
          ...(forceDispatch ? { forceDispatch: true } : {}),
          runnerId: selectedRunnerId,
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
      if (selectedRunner?.supportsModelSelection) {
        savePreferredRunnerModel(selectedRunnerId, effectiveModel);
      }
      const data = (await res.json()) as {
        request: RequirementRequest;
        deliveredToWaiters?: number;
      };
      onSubmitted({
        request: data.request,
        deliveredToWaiters: data.deliveredToWaiters ?? 0,
        workspaceId: targetWorkspaceId,
      });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-request-modal-title"
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="motion-modal w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--pl-border)] px-6 py-4">
          <div>
            <h2
              id="new-request-modal-title"
              className="title-3 font-semibold text-[var(--pl-text-primary)]"
            >
              {t.newRequestModalTitle}
            </h2>
            <p className="caption-5 mt-0.5 text-[var(--pl-text-muted)]">
              {t.newRequestModalSubtitle}
            </p>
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

        <div className="workbench-scroll max-h-[72vh] space-y-4 overflow-y-auto px-6 py-4">
          {effectiveFleet.length >= 1 && (
            <div>
              <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                {t.newRequestWorkspaceLabel}
              </label>
              <select
                value={targetWorkspaceId}
                onChange={(e) => setTargetWorkspaceId(e.target.value)}
                className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                {effectiveFleet.map((w) => {
                  const displayLabel =
                    w.blueprintTitle && w.blueprintTitle !== w.name
                      ? `${w.name} · ${w.blueprintTitle}`
                      : w.blueprintTitle || w.name;
                  return (
                    <option key={w.workspaceId} value={w.workspaceId}>
                      {displayLabel} (:{w.port})
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          <div>
            <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
              {t.newRequestTitleLabel}
            </label>
            <input
              type="text"
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t.newRequestTitlePlaceholder}
              className="body-6 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            />
          </div>

          <div>
            <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
              {t.newRequestOutcomeLabel}
            </label>
            <textarea
              required
              rows={3}
              value={expectedOutcome}
              onChange={(e) => setExpectedOutcome(e.target.value)}
              placeholder={t.newRequestOutcomePlaceholder}
              className="body-6 w-full resize-y rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 leading-relaxed text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="caption-4 text-[var(--pl-text-secondary)]">
                {t.newRequestRelationLabel}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "auto", label: t.newRequestRelationAuto },
                  { id: "extends", label: t.newRequestRelationExtends },
                  { id: "depends", label: t.newRequestRelationDepends },
                  { id: "fixes", label: t.newRequestRelationFixes },
                  { id: "parallel", label: t.newRequestRelationParallel },
                ] as const
              ).map((opt) => {
                const active = relationType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setRelationType(opt.id)}
                    className={`motion-surface caption-4 rounded-full border px-2.5 py-1 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                      active
                        ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                        : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {relationType !== "parallel" && (
              <input
                type="text"
                value={relationNote}
                onChange={(e) => setRelationNote(e.target.value)}
                placeholder={t.newRequestRelationNotePlaceholder}
                className="caption-4 mt-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
              />
            )}
          </div>

          {targetNodes.length > 0 && relationType !== "parallel" && (
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="caption-4 text-[var(--pl-text-secondary)]">
                  {t.newRequestDependsLabel}
                </span>
                <span className="caption-5 text-[var(--pl-text-faint)]">
                  {t.newRequestDependsAutoHint}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {targetNodes.map((n) => {
                  const selected = dependsOn.includes(n.id);
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => toggleDep(n.id)}
                      className={`motion-surface caption-4 rounded-full border px-2.5 py-1 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                        selected
                          ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                          : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                      }`}
                    >
                      {n.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {targetNodes.length > 0 &&
            (() => {
              const combined = `${title} ${expectedOutcome}`.trim();
              const resolved =
                relationType === "auto"
                  ? previewFixIntent(combined)
                    ? "fixes"
                    : previewExtendsIntent(combined)
                      ? "extends"
                      : "depends"
                  : relationType;
              const labelMap: Record<Exclude<RequirementRelationType, "auto">, string> = {
                fixes: t.newRequestRelationFixes,
                extends: t.newRequestRelationExtends,
                depends: t.newRequestRelationDepends,
                parallel: t.newRequestRelationParallel,
              };
              const edgeLabel =
                resolved !== "parallel" &&
                relationNote.trim().length > 0 &&
                relationNote.trim().length <= 16
                  ? relationNote.trim()
                  : labelMap[resolved];
              const picked = targetNodes.filter((n) => dependsOn.includes(n.id));
              const matched =
                resolved === "parallel"
                  ? []
                  : picked.length > 0
                    ? picked
                    : combined
                      ? previewSemanticMatches(combined, targetNodes)
                      : [];
              const targets =
                resolved === "parallel"
                  ? []
                  : matched.length > 0
                    ? matched
                    : [targetNodes[targetNodes.length - 1]!];
              return (
                <div className="caption-5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2 text-[var(--pl-text-secondary)]">
                  <span className="font-semibold text-[var(--pl-text-primary)]">
                    {t.newRequestEdgePreviewPrefix}
                  </span>
                  {resolved === "parallel" ? (
                    <span>{t.newRequestEdgePreviewParallel}</span>
                  ) : (
                    <span>
                      {targets.map((tn) => tn.title).join("、")} —[
                      <span className="font-medium text-[var(--pl-badge-info-text)]">
                        {edgeLabel}
                      </span>
                      ]→ {title.trim() || "..."}
                    </span>
                  )}
                </div>
              );
            })()}

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="caption-4 text-[var(--pl-text-secondary)]">
                {t.newRequestRunnerLabel}
              </span>
              <span className="caption-5 text-[var(--pl-text-faint)]">
                {t.newRequestRunnerHint}
              </span>
            </div>
            {loadingMeta && runners.length === 0 ? (
              <div className="space-y-2">
                <div className="skeleton-block h-14 w-full rounded-xl" />
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {runners.map((runner) => {
                  const active = selectedRunnerId === runner.id;
                  const statusLabel =
                    runner.kind === "terminal" && runner.available
                      ? t.newRequestRunnerTerminalLive
                      : runner.kind === "orca" && runner.available
                        ? t.newRequestRunnerOrcaBadge
                        : runner.available
                          ? t.newRequestRunnerAvailable
                          : t.newRequestRunnerUnavailable;
                  return (
                    <button
                      key={runner.id}
                      type="button"
                      disabled={!runner.available}
                      onClick={() => {
                        setSelectedRunnerId(runner.id);
                        savePreferredRunnerId(runner.id);
                      }}
                      className={`motion-surface flex flex-col rounded-xl border p-3 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                        !runner.available
                          ? "cursor-not-allowed border-[var(--pl-border-subtle)] bg-[var(--pl-surface)] opacity-45"
                          : active
                            ? "border-[var(--pl-border-selected)] bg-[var(--pl-surface-hover)] shadow-[var(--pl-shadow-selected)] active:scale-[0.99]"
                            : "border-[var(--pl-border)] bg-[var(--pl-surface)] hover:border-[var(--pl-border-strong)] active:scale-[0.99]"
                      }`}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="caption-3 truncate text-[var(--pl-text-primary)]">
                          {runner.label}
                        </span>
                        <span
                          className={`caption-4 shrink-0 rounded-full border px-2 py-0 ${
                            runner.kind === "terminal" && runner.available
                              ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                              : runner.kind === "orca" && runner.available
                                ? "border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] text-[var(--pl-badge-info-text)]"
                                : runner.available
                                  ? "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)]"
                                  : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-faint)]"
                          }`}
                        >
                          {statusLabel}
                        </span>
                      </div>
                      <span className="caption-5 mt-1 line-clamp-1 font-mono text-[var(--pl-text-faint)]">
                        {runner.resolvedPath ?? runner.bin ?? runner.kind}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {selectedRunner?.supportsModelSelection && (
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="caption-4 text-[var(--pl-text-secondary)]">
                  {t.runnerModelLabel} · {selectedRunner.label}
                </span>
                <span className="caption-5 text-[var(--pl-text-faint)]">{t.runnerModelHint}</span>
              </div>
              <select
                value={customModelMode ? "__custom__" : selectedModel}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "__custom__") {
                    setCustomModelMode(true);
                    const presets = selectedRunner.models ?? [];
                    if (presets.some((m) => m.id === selectedModel)) {
                      setSelectedModel("");
                    }
                  } else {
                    setCustomModelMode(false);
                    setSelectedModel(val);
                    savePreferredRunnerModel(selectedRunnerId, val);
                  }
                }}
                aria-label={t.runnerModelLabel}
                className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                <option value="">{t.runnerModelDefaultOption}</option>
                {(selectedRunner.models ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                    {m.label !== m.id ? ` (${m.id})` : ""}
                    {m.isDefault ? ` · ${t.runnerModelDefaultBadge}` : ""}
                  </option>
                ))}
                <option value="__custom__">{t.runnerModelCustomOption}</option>
              </select>
              {customModelMode && (
                <input
                  type="text"
                  value={selectedModel}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedModel(val);
                    savePreferredRunnerModel(selectedRunnerId, val);
                  }}
                  placeholder={t.runnerModelCustomPlaceholder}
                  className="caption-4 mt-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 font-mono text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                />
              )}
            </div>
          )}

          {contextSnap && (
            <div
              className={`rounded-xl border px-3 py-2.5 ${
                contextSnap.health.status === "drifted"
                  ? "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)]"
                  : "border-[var(--pl-border)] bg-[var(--pl-surface)]"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="caption-4 font-semibold text-[var(--pl-text-primary)]">
                  {t.newReqContextBannerTitle} · {t.contextRevLabel}:{" "}
                  <span className="font-mono">{contextSnap.contextHash}</span>
                </span>
                <span className="caption-5 font-mono text-[var(--pl-text-muted)] tabular-nums">
                  {contextSnap.health.metrics.enabledInvariantCount} {t.newReqContextRulesSuffix} ·{" "}
                  {contextSnap.health.metrics.lockedDecisionCount} {t.newReqContextDecisionsSuffix}{" "}
                  · {contextSnap.health.metrics.acceptedContractCount}{" "}
                  {t.newReqContextBaselinesSuffix} · ~{contextSnap.compiledPacket.estimatedTokens}/
                  {contextSnap.compiledPacket.budgetTokens}t
                </span>
              </div>
              {contextSnap.health.status === "drifted" && (
                <div className="mt-1.5 space-y-1.5">
                  <p className="caption-5 text-[var(--pl-badge-danger-text)]">
                    {t.newReqContextDriftWarn}
                  </p>
                  {contextSnap.config.driftPolicy === "block" && (
                    <label className="caption-5 flex cursor-pointer items-center gap-1.5 font-medium text-[var(--pl-badge-danger-text)]">
                      <input
                        type="checkbox"
                        checked={forceDispatch}
                        onChange={(e) => setForceDispatch(e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--pl-badge-danger-dot)]"
                      />
                      <span>{t.newReqContextForceCheckbox}</span>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}

          {error && (
            <div className="caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 text-[var(--pl-badge-danger-text)]">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--pl-border)] bg-[var(--pl-surface)] px-6 py-4">
          <button
            type="button"
            onClick={onClose}
            className="motion-surface button-xsm rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            {t.cancel}
          </button>
          <button
            type="submit"
            disabled={
              submitting ||
              !title.trim() ||
              !expectedOutcome.trim() ||
              (contextSnap?.config.driftPolicy === "block" &&
                contextSnap?.health.status === "drifted" &&
                !forceDispatch)
            }
            className="motion-surface button-xsm rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? t.newRequestSubmittingBtn : t.newRequestSubmitBtn}
          </button>
        </div>
      </form>
    </div>
  );
};
