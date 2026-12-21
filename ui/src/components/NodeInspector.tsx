import type React from "react";
import { useEffect, useRef, useState } from "react";
import {
  getDemoAssumptionStatement,
  getDemoNodeSummary,
  getDemoNodeTitle,
  getDemoOptionLabel,
  getFileStatusLabel,
  getHumanStateLabel,
  getRiskLabel,
  type Locale,
  MESSAGES,
} from "../i18n";
import {
  type AssumptionState,
  type BlueprintEdge,
  type ChangedFileInfo,
  type DiffResponse,
  formatDuration,
  formatTimestamp,
  HUMAN_STATE_META,
  type HumanNodeState,
  loadPreferredRunnerId,
  loadPreferredRunnerModel,
  type NodeOriginKind,
  type NodeSignoff,
  type NodeTimelineEvent,
  type OptionImpact,
  type ReconciledNode,
  type ReviewAction,
  type ReviewDecision,
  type ReworkDetail,
  type RiskLevel,
  type RunnerInfo,
  savePreferredRunnerId,
  savePreferredRunnerModel,
  type TryItResponse,
  type TryItSpec,
} from "../types";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CopyIcon,
  FileCodeIcon,
  LayersIcon,
  PlayIcon,
  RefreshIcon,
  ShieldAlertIcon,
  SlidersIcon,
  TerminalIcon,
  XIcon,
} from "./Icons";

interface NodeInspectorProps {
  node: ReconciledNode | null;
  effectiveHumanState?: HumanNodeState;
  effectiveReworkDetails?: ReworkDetail[];
  priorReviewDecisions: ReviewDecision[];
  draftDecisions: Record<string, ReviewDecision>;
  onUpdateDecision: (decision: ReviewDecision) => void;
  draftSignoffs: Record<string, NodeSignoff>;
  clearedSignoffNodeIds?: Set<string>;
  onUpdateSignoff: (signoff: NodeSignoff | null, nodeId: string) => void;
  onHoverImpactNodeIds: (nodeIds: string[]) => void;
  allNodeTitlesById: Record<string, string>;
  edges?: BlueprintEdge[];
  blueprintGoal?: string;
  onSelectNode: (nodeId: string) => void;
  mode: { demo: boolean; readonly: boolean };
  onRequestVerify: (node: ReconciledNode) => void;
  verifyingNodeId: string | null;
  verifyError: string | null;
  liveVerifyOutput?: string;
  generalNotes: string;
  onChangeGeneralNotes: (value: string) => void;
  onNextAttention?: () => void;
  onCopyPrompt?: () => void;
  onDispatched?: (msg: string) => void;
  onFocusOrca?: () => void;
  onCloseTerminal?: (nodeId: string, requestId?: string) => Promise<void> | void;
  onOpenDelivery?: () => void;
  allNodesAccepted?: boolean;
  apiBase?: string;
  locale: Locale;
  isDemo: boolean;
}

function renderInlineDiffSpan(
  line: string,
  pairLine: string | undefined,
  isAdd: boolean,
): React.ReactNode {
  if (!pairLine || line.length < 2 || pairLine.length < 2) {
    return line.length > 0 ? line : " ";
  }
  const prefix = line[0];
  const a = line.slice(1);
  const b = pairLine.slice(1);
  let start = 0;
  const minLen = Math.min(a.length, b.length);
  while (start < minLen && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  if (start === 0 && endA === a.length && endB === b.length) {
    return line;
  }
  const highlightClass = isAdd
    ? "bg-[var(--pl-diff-add-mark)] text-[var(--pl-diff-add-text)] rounded-[2px]"
    : "bg-[var(--pl-diff-del-mark)] text-[var(--pl-diff-del-text)] rounded-[2px]";
  return (
    <>
      {prefix}
      {a.slice(0, start)}
      <span className={highlightClass}>{a.slice(start, endA)}</span>
      {a.slice(endA)}
    </>
  );
}

export const UnifiedDiffView: React.FC<{
  diff: string;
  maxHeightClass?: string;
  locale?: Locale;
  defaultWrap?: boolean;
}> = ({ diff, maxHeightClass = "max-h-80", locale = "en", defaultWrap = true }) => {
  const [wrapLines, setWrapLines] = useState(defaultWrap);
  const t = MESSAGES[locale];
  if (!diff || diff.trim().length === 0) {
    return <div className="caption-5 px-4 py-5 text-[var(--pl-text-muted)]">{t.noDiffLines}</div>;
  }

  const lines = diff.split(/\r?\n/);

  return (
    <div className="bg-[var(--pl-diff-bg)]">
      <div className="flex items-center justify-end border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-1.5">
        <button
          type="button"
          onClick={() => setWrapLines((prev) => !prev)}
          aria-pressed={wrapLines}
          className={`motion-surface caption-4 rounded-full border px-2.5 py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
            wrapLines
              ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
              : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
          }`}
        >
          {t.diffWrapLines}
        </button>
      </div>
      <div
        className={`workbench-scroll ${maxHeightClass} overflow-auto bg-[var(--pl-diff-bg)] font-mono text-xs leading-5`}
      >
        <table className="w-full table-fixed border-collapse">
          <tbody>
            {lines.map((line, idx) => {
              let rowClass = "bg-[var(--pl-diff-bg)] text-[var(--pl-diff-text)]";
              let content: React.ReactNode = line.length > 0 ? line : " ";
              if (line.startsWith("+++") || line.startsWith("---")) {
                rowClass = "bg-[var(--pl-diff-meta-bg)] text-[var(--pl-diff-meta-text)]";
              } else if (
                line.startsWith("diff --git") ||
                line.startsWith("index ") ||
                line.startsWith("new file mode") ||
                line.startsWith("deleted file mode")
              ) {
                rowClass = "bg-[var(--pl-diff-meta-bg)] text-[var(--pl-diff-meta-text)]";
              } else if (line.startsWith("@@")) {
                rowClass = "bg-[var(--pl-diff-hunk-bg)] text-[var(--pl-diff-hunk-text)]";
              } else if (line.startsWith("+")) {
                rowClass = "bg-[var(--pl-diff-add-bg)] text-[var(--pl-diff-add-text)]";
                const prev = idx > 0 ? lines[idx - 1] : undefined;
                if (prev?.startsWith("-") && !prev.startsWith("---")) {
                  content = renderInlineDiffSpan(line, prev, true);
                }
              } else if (line.startsWith("-")) {
                rowClass = "bg-[var(--pl-diff-del-bg)] text-[var(--pl-diff-del-text)]";
                const next = idx + 1 < lines.length ? lines[idx + 1] : undefined;
                if (next?.startsWith("+") && !next.startsWith("+++")) {
                  content = renderInlineDiffSpan(line, next, false);
                }
              }

              return (
                <tr key={idx} className={rowClass}>
                  <td className="w-11 select-none px-2.5 py-0.5 text-right text-xs text-[var(--pl-diff-gutter)] tabular-nums align-top">
                    {idx + 1}
                  </td>
                  <td
                    className={`px-2.5 py-0.5 ${
                      wrapLines ? "whitespace-pre-wrap break-words" : "whitespace-pre"
                    }`}
                  >
                    {content}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

function getRiskPill(risk: RiskLevel) {
  switch (risk) {
    case "high":
      return "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]";
    case "medium":
      return "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]";
    default:
      return "border-[var(--pl-badge-neutral-border)] bg-[var(--pl-badge-neutral-bg)] text-[var(--pl-badge-neutral-text)]";
  }
}

function getFileStatusPill(status: ChangedFileInfo["status"], locale: Locale) {
  const label = getFileStatusLabel(status, locale);
  switch (status) {
    case "added":
      return {
        label,
        className:
          "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]",
      };
    case "deleted":
      return {
        label,
        className:
          "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]",
      };
    case "untracked":
      return {
        label,
        className:
          "border-[var(--pl-badge-neutral-border)] bg-[var(--pl-badge-neutral-bg)] text-[var(--pl-badge-neutral-text)]",
      };
    default:
      return {
        label,
        className:
          "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]",
      };
  }
}

const InlineDiffPanel: React.FC<{
  filePath: string;
  apiBase?: string;
  locale: Locale;
}> = ({ filePath, apiBase = "", locale }) => {
  const t = MESSAGES[locale];
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [diff, setDiff] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetch(`${apiBase}/api/diff?file=${encodeURIComponent(filePath)}`)
      .then(async (res) => {
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(payload?.error ?? `HTTP ${res.status}`);
        }
        return (await res.json()) as DiffResponse;
      })
      .then((data) => {
        if (!cancelled) {
          setDiff(data.diff);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t.toastDiffLoadFailed);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [filePath, apiBase, t.toastDiffLoadFailed]);

  if (loading) {
    return (
      <div className="caption-5 border-t border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-3 text-[var(--pl-text-muted)]">
        {t.loadingDiff}
      </div>
    );
  }

  if (error) {
    return (
      <div className="caption-5 border-t border-[var(--pl-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2.5 text-[var(--pl-badge-danger-text)]">
        {t.couldNotLoadDiffPrefix} {error}
      </div>
    );
  }

  return (
    <div className="border-t border-[var(--pl-border)]">
      <UnifiedDiffView diff={diff} locale={locale} />
    </div>
  );
};

interface AssumptionCardProps {
  nodeId: string;
  assumption: AssumptionState;
  priorDecision: ReviewDecision | undefined;
  activeDecision: ReviewDecision | undefined;
  isDraftModified: boolean;
  onUpdateDecision: (decision: ReviewDecision) => void;
  onHoverImpactNodeIds: (nodeIds: string[]) => void;
  allNodeTitlesById: Record<string, string>;
  edges?: BlueprintEdge[];
  blueprintGoal?: string;
  onSelectNode: (nodeId: string) => void;
  disabled: boolean;
  locale: Locale;
  isDemo: boolean;
}

const AssumptionCard: React.FC<AssumptionCardProps> = ({
  nodeId,
  assumption,
  priorDecision,
  activeDecision,
  isDraftModified,
  onUpdateDecision,
  onHoverImpactNodeIds,
  allNodeTitlesById,
  onSelectNode,
  disabled,
  locale,
  isDemo,
}) => {
  const t = MESSAGES[locale];
  const [previewedOption, setPreviewedOption] = useState<string | null>(null);

  const isStale =
    priorDecision !== undefined && priorDecision.statementHash !== assumption.statementHash;

  const activeAction = activeDecision?.action;
  const options = assumption.options ?? [];
  const optionDetails = assumption.optionDetails ?? [];

  const detailByOption = new Map<string, OptionImpact>();
  for (const d of optionDetails) {
    detailByOption.set(d.option, d);
  }

  const focusedOptionName =
    previewedOption ??
    activeDecision?.selectedOption ??
    assumption.recommended ??
    optionDetails[0]?.option ??
    null;
  const focusedDetail = focusedOptionName ? detailByOption.get(focusedOptionName) : undefined;

  const applyOptionSelection = (opt: string) => {
    const isRecommended = assumption.recommended !== undefined && opt === assumption.recommended;
    onUpdateDecision({
      assumptionId: assumption.id,
      nodeId,
      statementHash: assumption.statementHash,
      action: isRecommended ? "approve" : "override",
      selectedOption: opt,
      ...(activeDecision?.note ? { note: activeDecision.note } : {}),
    });
  };

  const handleAction = (action: ReviewAction) => {
    const next: ReviewDecision = {
      assumptionId: assumption.id,
      nodeId,
      statementHash: assumption.statementHash,
      action,
    };

    if (action === "override") {
      const existingOption =
        activeAction === "override" ? activeDecision?.selectedOption : undefined;
      next.selectedOption =
        existingOption ??
        options.find((o) => o !== assumption.recommended) ??
        assumption.recommended ??
        options[0] ??
        "";
      const detail = next.selectedOption ? detailByOption.get(next.selectedOption) : undefined;
      if (detail?.affectedNodeIds) {
        onHoverImpactNodeIds(detail.affectedNodeIds);
      }
    } else if (action === "approve" && assumption.recommended) {
      next.selectedOption = assumption.recommended;
      onHoverImpactNodeIds([]);
    } else if (action === "reject") {
      onHoverImpactNodeIds([nodeId]);
    }

    if (activeDecision?.note !== undefined && activeDecision.note.length > 0) {
      next.note = activeDecision.note;
    }

    onUpdateDecision(next);
  };

  const handleNoteChange = (note: string) => {
    if (!activeAction) return;
    const next: ReviewDecision = {
      assumptionId: assumption.id,
      nodeId,
      statementHash: assumption.statementHash,
      action: activeAction,
    };
    if (activeAction === "override") {
      next.selectedOption =
        activeDecision?.selectedOption ?? assumption.recommended ?? options[0] ?? "";
    } else if (activeAction === "approve" && assumption.recommended) {
      next.selectedOption = assumption.recommended;
    }
    if (note.length > 0) {
      next.note = note;
    }
    onUpdateDecision(next);
  };

  return (
    <div
      className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4"
      onMouseLeave={() => {
        setPreviewedOption(null);
        onHoverImpactNodeIds([]);
      }}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={`caption-3 rounded-full border px-2 py-0.5 uppercase tracking-wide ${getRiskPill(assumption.risk)}`}
          >
            {getRiskLabel(assumption.risk, locale)}
          </span>
          <span className="caption-5 font-mono text-[var(--pl-text-faint)]">{assumption.id}</span>
          {isStale && (
            <span
              className="caption-3 inline-flex items-center gap-1 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 text-[var(--pl-badge-warn-text)]"
              title={t.assumptionStaleTooltip}
            >
              <AlertTriangleIcon className="h-3 w-3" />
              {t.assumptionStaleBadge}
            </span>
          )}
          {isDraftModified && (
            <span className="caption-4 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0.5 text-[var(--pl-badge-info-text)]">
              {t.assumptionUnsavedBadge}
            </span>
          )}
        </div>
        {activeAction && (
          <span
            className={`caption-3 rounded-full border px-2 py-0.5 ${
              activeAction === "approve"
                ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                : activeAction === "override"
                  ? "border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] text-[var(--pl-badge-info-text)]"
                  : "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]"
            }`}
          >
            {activeAction === "approve"
              ? t.decisionApproved
              : activeAction === "override"
                ? t.decisionOverridden
                : t.decisionRejected}
          </span>
        )}
      </div>

      <p className="body-6 text-[var(--pl-text-primary)]">
        {getDemoAssumptionStatement(assumption.id, assumption.statement, isDemo, locale)}
      </p>

      {/* Rich Option Cards + Live Consequence Preview */}
      {optionDetails.length > 0 ? (
        <div className="mt-3">
          <div className="flex flex-wrap gap-2">
            {optionDetails.map((detail) => {
              const isSelected = activeDecision?.selectedOption === detail.option;
              const isFocused = focusedOptionName === detail.option;
              const isRec = assumption.recommended === detail.option;
              return (
                <button
                  key={detail.option}
                  type="button"
                  disabled={disabled}
                  onMouseEnter={() => {
                    setPreviewedOption(detail.option);
                    onHoverImpactNodeIds(detail.affectedNodeIds ?? [nodeId]);
                  }}
                  onFocus={() => {
                    setPreviewedOption(detail.option);
                    onHoverImpactNodeIds(detail.affectedNodeIds ?? [nodeId]);
                  }}
                  onClick={() => applyOptionSelection(detail.option)}
                  className={`motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:opacity-50 ${
                    isSelected
                      ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)] shadow-[var(--pl-shadow-card)]"
                      : isFocused
                        ? "border-[var(--pl-badge-warn-dot)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]"
                        : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
                  }`}
                >
                  <span>{getDemoOptionLabel(detail.option, isDemo, locale)}</span>
                  {isRec && (
                    <span
                      className={`caption-5 rounded-full border px-1.5 py-0 ${
                        isSelected
                          ? "border-current/30 opacity-85"
                          : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-muted)]"
                      }`}
                    >
                      {t.recommendedTag}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {focusedDetail && (
            <div className="mt-3 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-4 shadow-[var(--pl-shadow-card)]">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="caption-3 text-[var(--pl-text-primary)]">
                  {t.consequencePreviewTitle} ·{" "}
                  <span className="text-[var(--pl-text-muted)]">
                    {getDemoOptionLabel(focusedDetail.option, isDemo, locale)}
                  </span>
                </span>
                {activeDecision?.selectedOption !== focusedDetail.option && !disabled && (
                  <button
                    type="button"
                    onClick={() => applyOptionSelection(focusedDetail.option)}
                    className="motion-surface caption-3 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-2.5 py-1 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98]"
                  >
                    {t.consequenceUseOption}
                  </button>
                )}
              </div>

              <p className="caption-2 text-[var(--pl-text-secondary)]">{focusedDetail.summary}</p>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {focusedDetail.behaviorBefore && (
                  <div className="rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] p-3">
                    <div className="caption-3 mb-1 uppercase tracking-wider text-[var(--pl-text-faint)]">
                      {t.consequenceBefore}
                    </div>
                    <p className="caption-5 text-[var(--pl-text-secondary)]">
                      {focusedDetail.behaviorBefore}
                    </p>
                  </div>
                )}
                <div
                  className={`rounded-lg border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] p-3 ${
                    focusedDetail.behaviorBefore ? "" : "sm:col-span-2"
                  }`}
                >
                  <div className="caption-3 mb-1 uppercase tracking-wider text-[var(--pl-badge-info-text)]">
                    {t.consequenceAfter}
                  </div>
                  <p className="caption-5 text-[var(--pl-text-primary)]">
                    {focusedDetail.behaviorAfter}
                  </p>
                </div>
              </div>

              {((focusedDetail.pros && focusedDetail.pros.length > 0) ||
                (focusedDetail.cons && focusedDetail.cons.length > 0)) && (
                <div className="caption-5 mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {focusedDetail.pros && focusedDetail.pros.length > 0 && (
                    <div className="text-[var(--pl-badge-success-text)]">
                      <div className="caption-3 mb-1 uppercase tracking-wider">
                        {t.consequencePros}
                      </div>
                      <ul className="space-y-1">
                        {focusedDetail.pros.map((p) => (
                          <li key={p}>+ {p}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {focusedDetail.cons && focusedDetail.cons.length > 0 && (
                    <div className="text-[var(--pl-badge-warn-text)]">
                      <div className="caption-3 mb-1 uppercase tracking-wider">
                        {t.consequenceCons}
                      </div>
                      <ul className="space-y-1">
                        {focusedDetail.cons.map((c) => (
                          <li key={c}>− {c}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {focusedDetail.affectedNodeIds && focusedDetail.affectedNodeIds.length > 0 && (
                <div className="caption-5 mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="text-[var(--pl-text-muted)]">{t.consequenceAffectedNodes}</span>
                  {focusedDetail.affectedNodeIds.map((targetId) => (
                    <button
                      key={targetId}
                      type="button"
                      onClick={() => onSelectNode(targetId)}
                      className="motion-surface caption-4 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 font-mono text-[var(--pl-badge-warn-text)] hover:border-[var(--pl-badge-warn-dot)]"
                    >
                      {allNodeTitlesById[targetId] ?? targetId}
                    </button>
                  ))}
                </div>
              )}

              {focusedDetail.extraFiles && focusedDetail.extraFiles.length > 0 && (
                <div className="caption-5 mt-2 flex flex-wrap items-center gap-1.5 text-[var(--pl-text-muted)]">
                  <span>{t.consequenceExtraFiles}</span>
                  {focusedDetail.extraFiles.map((f) => (
                    <code
                      key={f}
                      className="rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 text-[var(--pl-text-secondary)]"
                    >
                      {f}
                    </code>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        assumption.recommended && (
          <p className="caption-5 mt-2 text-[var(--pl-text-muted)]">
            {t.recommendedPrefix}{" "}
            <span className="font-medium text-[var(--pl-text-primary)]">
              {getDemoOptionLabel(assumption.recommended, isDemo, locale)}
            </span>
          </p>
        )
      )}

      {/* Action buttons */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => handleAction("approve")}
          aria-pressed={activeAction === "approve"}
          className={`motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:cursor-not-allowed disabled:opacity-50 ${
            activeAction === "approve"
              ? "border-[var(--pl-badge-success-dot)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
              : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
          }`}
        >
          <CheckIcon className="h-3.5 w-3.5" />
          {t.actionApprove}
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() => handleAction("override")}
          aria-pressed={activeAction === "override"}
          className={`motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:cursor-not-allowed disabled:opacity-50 ${
            activeAction === "override"
              ? "border-[var(--pl-badge-info-dot)] bg-[var(--pl-badge-info-bg)] text-[var(--pl-badge-info-text)]"
              : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
          }`}
        >
          <SlidersIcon className="h-3.5 w-3.5" />
          {t.actionOverride}
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() => handleAction("reject")}
          aria-pressed={activeAction === "reject"}
          className={`motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:cursor-not-allowed disabled:opacity-50 ${
            activeAction === "reject"
              ? "border-[var(--pl-badge-danger-dot)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]"
              : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
          }`}
        >
          <XIcon className="h-3.5 w-3.5" />
          {t.actionReject}
        </button>
      </div>

      {/* Fallback override picker when optionDetails are absent */}
      {activeAction === "override" && optionDetails.length === 0 && (
        <div className="mt-3 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-3">
          <div className="caption-4 mb-2 text-[var(--pl-text-muted)]">
            {options.length > 0 ? t.selectReplacementOption : t.specifyOverrideChoice}
          </div>
          {options.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {options.map((opt) => {
                const selected = activeDecision?.selectedOption === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      onUpdateDecision({
                        assumptionId: assumption.id,
                        nodeId,
                        statementHash: assumption.statementHash,
                        action: "override",
                        selectedOption: opt,
                        ...(activeDecision?.note ? { note: activeDecision.note } : {}),
                      })
                    }
                    className={`motion-surface caption-4 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left active:scale-[0.99] disabled:opacity-50 ${
                      selected
                        ? "border-[var(--pl-badge-info-dot)] bg-[var(--pl-badge-info-bg)] font-semibold text-[var(--pl-badge-info-text)]"
                        : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                    }`}
                  >
                    <span>{getDemoOptionLabel(opt, isDemo, locale)}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <input
              type="text"
              disabled={disabled}
              value={activeDecision?.selectedOption ?? ""}
              onChange={(e) =>
                onUpdateDecision({
                  assumptionId: assumption.id,
                  nodeId,
                  statementHash: assumption.statementHash,
                  action: "override",
                  selectedOption: e.target.value,
                  ...(activeDecision?.note ? { note: activeDecision.note } : {}),
                })
              }
              placeholder={t.enterPreferredBehavior}
              className="caption-5 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:bg-[var(--pl-surface-elevated)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            />
          )}
        </div>
      )}

      <div className="mt-3">
        <label htmlFor={`note-${assumption.id}`} className="sr-only">
          {t.noteLabelPrefix} {assumption.id}
        </label>
        <input
          id={`note-${assumption.id}`}
          type="text"
          disabled={disabled || !activeAction}
          value={activeDecision?.note ?? ""}
          onChange={(e) => handleNoteChange(e.target.value)}
          placeholder={activeAction ? t.notePlaceholderActive : t.notePlaceholderInactive}
          className="caption-5 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:cursor-not-allowed disabled:bg-[var(--pl-surface-hover)] disabled:text-[var(--pl-text-faint)]"
        />
      </div>
    </div>
  );
};

function formatReworkDetailText(detail: ReworkDetail, locale: Locale): string {
  const t = MESSAGES[locale];
  const noteText = detail.note?.trim();
  const sep = locale === "zh" ? "：" : ": ";
  switch (detail.kind) {
    case "signoff":
      return noteText
        ? `${t.reworkDetailSignoffPrefix}${sep}${noteText}`
        : t.reworkDetailSignoffEmpty;
    case "override":
      return `${t.reworkDetailOverridePrefix} "${detail.assumptionId ?? ""}"${detail.selectedOption ? ` -> ${detail.selectedOption}` : ""}${noteText ? `${sep}${noteText}` : ""}`;
    case "reject":
      return `${t.reworkDetailRejectPrefix} "${detail.assumptionId ?? ""}"${noteText ? `${sep}${noteText}` : ""}`;
    case "upstream":
      return locale === "zh"
        ? `${t.reworkDetailUpstreamPrefix}${detail.sourceNodeTitle}${t.reworkDetailUpstreamSuffix}${noteText ? `${sep}${noteText}` : ""}`
        : `${t.reworkDetailUpstreamPrefix} "${detail.sourceNodeTitle}" (${detail.sourceNodeId}) ${t.reworkDetailUpstreamSuffix}${noteText ? `${sep}${noteText}` : ""}`;
  }
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

const TryItSandbox: React.FC<{
  nodeId: string;
  spec: TryItSpec;
  disabled: boolean;
  apiBase?: string;
  locale: Locale;
}> = ({ nodeId, spec, disabled, apiBase = "", locale }) => {
  const t = MESSAGES[locale];
  const [input, setInput] = useState(spec.presets?.[0]?.input ?? "");
  const [activeHint, setActiveHint] = useState<string | undefined>(spec.presets?.[0]?.expectedHint);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TryItResponse | null>(null);
  const [copiedOutput, setCopiedOutput] = useState(false);

  useEffect(() => {
    setInput(spec.presets?.[0]?.input ?? "");
    setActiveHint(spec.presets?.[0]?.expectedHint);
    setError(null);
    setResult(null);
    setCopiedOutput(false);
  }, [nodeId, spec, apiBase]);

  const handleRun = async () => {
    if (disabled || running) return;
    setRunning(true);
    setError(null);
    setCopiedOutput(false);
    try {
      const res = await fetch(`${apiBase}/api/try-it`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId, input }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as TryItResponse;
      setResult(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setRunning(false);
    }
  };

  const handleCopyOutput = async () => {
    if (!result) return;
    const text = result.stdout.trim().length > 0 ? result.stdout : result.stderr;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedOutput(true);
      window.setTimeout(() => setCopiedOutput(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <section className="studio-card overflow-hidden rounded-2xl">
      {/* Console window chrome header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex shrink-0 items-center gap-1.5" aria-hidden="true">
            <span className="h-2 w-2 rounded-full bg-[var(--pl-border-strong)]" />
            <span className="h-2 w-2 rounded-full bg-[var(--pl-border-strong)]" />
            <span className="h-2 w-2 rounded-full bg-[var(--pl-border-strong)]" />
          </div>
          <h3 className="title-4 inline-flex min-w-0 items-center gap-1.5 truncate font-semibold text-[var(--pl-text-primary)]">
            <TerminalIcon className="h-3.5 w-3.5 shrink-0 text-[var(--pl-accent)]" />
            <span className="truncate">{spec.label || t.tryItTitle}</span>
          </h3>
        </div>
        <button
          type="button"
          disabled={disabled || running}
          title={disabled ? t.tryItDisabledHint : undefined}
          onClick={() => void handleRun()}
          className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-1.5 text-[var(--pl-cta-text)] shadow-[var(--pl-shadow-card)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {running ? (
            <RefreshIcon className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <PlayIcon className="h-3.5 w-3.5" />
          )}
          {running ? t.tryItRunningBtn : t.tryItRunBtn}
        </button>
      </div>

      <div className="space-y-3 p-4">
        {spec.description && (
          <p className="caption-5 text-[var(--pl-text-muted)]">{spec.description}</p>
        )}

        {spec.presets && spec.presets.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="caption-4 text-[var(--pl-text-faint)]">{t.tryItPresetsLabel}:</span>
            {spec.presets.map((preset) => {
              const active = input === preset.input;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setInput(preset.input);
                    setActiveHint(preset.expectedHint);
                  }}
                  className={`motion-surface caption-4 rounded-full border px-2.5 py-1 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                    active
                      ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                      : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        )}

        {activeHint && (
          <div className="caption-5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2 text-[var(--pl-text-secondary)]">
            <span className="font-semibold text-[var(--pl-text-primary)]">
              {t.tryItExpectedHintPrefix}
            </span>{" "}
            {activeHint}
          </div>
        )}

        <div>
          <label className="caption-4 mb-1 block text-[var(--pl-text-faint)]">
            {t.tryItInputLabel}
          </label>
          <textarea
            rows={4}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={spec.inputPlaceholder}
            className="workbench-scroll w-full resize-y rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 font-mono text-xs text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          />
        </div>

        {error && (
          <div className="caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 text-[var(--pl-badge-danger-text)]">
            {error}
          </div>
        )}

        {result && (
          <div className="overflow-hidden rounded-xl border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)]">
            <div className="caption-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bar)] px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[#E5E5E5]">{t.tryItActualOutputLabel}</span>
                <span
                  className={`caption-3 rounded-full border px-2 py-0 font-mono tabular-nums ${
                    result.exitCode === 0
                      ? "border-[#166534] bg-[#052E16] text-[#86EFAC]"
                      : "border-[#991B1B] bg-[#2A1616] text-[#FCA5A5]"
                  }`}
                >
                  {result.timedOut ? t.tryItTimedOut : `${t.exitCodePrefix} ${result.exitCode}`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[#A3A3A0] tabular-nums">
                  {formatDuration(result.durationMs)}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyOutput()}
                  className="motion-surface caption-5 inline-flex items-center gap-1 rounded-md border border-[#3F3F46] bg-[#272727] px-2 py-0.5 text-[#E4E4E7] hover:bg-[#313131]"
                >
                  {copiedOutput ? (
                    <CheckIcon className="h-3 w-3 text-[#86EFAC]" />
                  ) : (
                    <CopyIcon className="h-3 w-3" />
                  )}
                  {copiedOutput ? t.tryItCopiedOutput : t.tryItCopyOutput}
                </button>
              </div>
            </div>
            <pre className="workbench-scroll max-h-60 overflow-auto bg-[var(--pl-terminal-bg)] px-3 py-3 font-mono text-xs leading-relaxed text-[#F5F5F5] whitespace-pre-wrap break-words">
              {result.stdout.trim().length > 0
                ? result.stdout
                : result.stderr.trim().length > 0
                  ? result.stderr
                  : t.tryItNoOutput}
            </pre>
            {result.stdout.trim().length > 0 && result.stderr.trim().length > 0 && (
              <pre className="workbench-scroll max-h-32 overflow-auto border-t border-[#3F1D1D] bg-[#2A1616] px-3 py-2 font-mono text-xs text-[#FCA5A5] whitespace-pre-wrap break-words">
                {result.stderr}
              </pre>
            )}
          </div>
        )}
      </div>
    </section>
  );
};

function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isFinite(ms)) {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return iso.length <= 12 ? iso : "";
}

function getOriginKindLabel(kind: NodeOriginKind, locale: Locale): string {
  const t = MESSAGES[locale];
  switch (kind) {
    case "goal":
      return t.lineageOriginKindGoal;
    case "decision":
      return t.lineageOriginKindDecision;
    case "requirement":
      return t.lineageOriginKindRequirement;
    case "dependency":
      return t.lineageOriginKindDependency;
  }
}

function getTimelineKindMeta(
  kind: NodeTimelineEvent["kind"],
  locale: Locale,
): { label: string; dotColor: string } {
  const t = MESSAGES[locale];
  switch (kind) {
    case "origin":
      return {
        label: t.timelineKindOrigin,
        dotColor: "var(--pl-badge-neutral-dot)",
      };
    case "dispatch":
      return {
        label: t.timelineKindDispatch,
        dotColor: "var(--pl-badge-info-dot)",
      };
    case "decision":
      return {
        label: t.timelineKindDecision,
        dotColor: "var(--pl-badge-info-dot)",
      };
    case "code":
      return {
        label: t.timelineKindCode,
        dotColor: "var(--pl-text-primary)",
      };
    case "verify_pass":
      return {
        label: t.timelineKindVerifyPass,
        dotColor: "var(--pl-badge-success-dot)",
      };
    case "verify_fail":
      return {
        label: t.timelineKindVerifyFail,
        dotColor: "var(--pl-badge-danger-dot)",
      };
    case "rework":
      return {
        label: t.timelineKindRework,
        dotColor: "var(--pl-badge-danger-dot)",
      };
    case "accepted":
      return {
        label: t.timelineKindAccepted,
        dotColor: "var(--pl-badge-success-dot)",
      };
  }
}

export const NodeInspector: React.FC<NodeInspectorProps> = ({
  node,
  effectiveHumanState,
  effectiveReworkDetails,
  priorReviewDecisions,
  draftDecisions,
  onUpdateDecision,
  draftSignoffs,
  clearedSignoffNodeIds,
  onUpdateSignoff,
  onHoverImpactNodeIds,
  allNodeTitlesById,
  edges,
  blueprintGoal,
  onSelectNode,
  mode,
  onRequestVerify,
  verifyingNodeId,
  verifyError,
  liveVerifyOutput,
  generalNotes,
  onChangeGeneralNotes,
  onNextAttention,
  onCopyPrompt,
  onDispatched,
  onFocusOrca,
  onCloseTerminal,
  onOpenDelivery,
  allNodesAccepted,
  apiBase = "",
  locale,
  isDemo,
}) => {
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(new Set());
  const [techOpen, setTechOpen] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [dispatchRunners, setDispatchRunners] = useState<RunnerInfo[]>([]);
  const [dispatchRunnerId, setDispatchRunnerId] = useState<string>("");
  const [dispatchModel, setDispatchModel] = useState<string>("");
  const [dispatchCustomModel, setDispatchCustomModel] = useState(false);
  const [dispatchExtra, setDispatchExtra] = useState("");
  const [closingTerminal, setClosingTerminal] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [dispatchLogOpen, setDispatchLogOpen] = useState(false);
  const liveOutputRef = useRef<HTMLPreElement | null>(null);
  const t = MESSAGES[locale];

  const isVerifying = node !== null && verifyingNodeId === node.id;

  useEffect(() => {
    setExpandedFiles(new Set());
    setTechOpen(false);
    setDispatchOpen(false);
    setDispatchExtra("");
    setDispatchError(null);
    setDispatchLogOpen(false);
  }, [node?.id]);

  useEffect(() => {
    if (!dispatchOpen || mode.demo || mode.readonly) return;
    let cancelled = false;
    fetch(`${apiBase}/api/runners?lang=${locale}`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as { runners?: RunnerInfo[] };
      })
      .then((data) => {
        if (cancelled || !data?.runners) return;
        const available = data.runners.filter((r) => r.available);
        setDispatchRunners(available);
        const pref = loadPreferredRunnerId();
        const chosen = (pref && available.find((r) => r.id === pref)?.id) || available[0]?.id || "";
        setDispatchRunnerId((prev) =>
          prev && available.some((r) => r.id === prev) ? prev : chosen,
        );
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [dispatchOpen, apiBase, mode.demo, mode.readonly]);

  const selectedDispatchRunner = dispatchRunners.find((r) => r.id === dispatchRunnerId);

  useEffect(() => {
    if (!dispatchOpen || !selectedDispatchRunner?.supportsModelSelection) {
      setDispatchModel("");
      setDispatchCustomModel(false);
      return;
    }
    const saved = loadPreferredRunnerModel(selectedDispatchRunner.id);
    const presets = selectedDispatchRunner.models ?? [];
    if (saved && !presets.some((m) => m.id === saved)) {
      setDispatchCustomModel(true);
      setDispatchModel(saved);
    } else {
      setDispatchCustomModel(false);
      setDispatchModel(saved);
    }
  }, [dispatchOpen, selectedDispatchRunner]);

  const handleDispatchNode = async () => {
    if (!node || !dispatchRunnerId || dispatching) return;
    setDispatching(true);
    setDispatchError(null);
    const effectiveModel = selectedDispatchRunner?.supportsModelSelection
      ? dispatchModel.trim()
      : "";
    try {
      const res = await fetch(`${apiBase}/api/nodes/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeId: node.id,
          runnerId: dispatchRunnerId,
          ...(effectiveModel ? { model: effectiveModel } : {}),
          ...(dispatchExtra.trim() ? { extraInstruction: dispatchExtra.trim() } : {}),
          locale,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        request: { runnerLabel: string };
      };
      savePreferredRunnerId(dispatchRunnerId);
      if (selectedDispatchRunner?.supportsModelSelection) {
        savePreferredRunnerModel(dispatchRunnerId, effectiveModel);
      }
      setDispatchOpen(false);
      setDispatchExtra("");
      onDispatched?.(
        `${t.dispatchToastOk} ${data.request.runnerLabel}${effectiveModel ? ` (${effectiveModel})` : ""}`,
      );
    } catch (err: unknown) {
      setDispatchError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setDispatching(false);
    }
  };

  useEffect(() => {
    if (isVerifying) {
      setTechOpen(true);
    }
  }, [isVerifying]);

  useEffect(() => {
    if (liveOutputRef.current) {
      liveOutputRef.current.scrollTop = liveOutputRef.current.scrollHeight;
    }
  }, [liveVerifyOutput]);

  if (!node) {
    return (
      <div className="studio-card flex h-full items-center justify-center rounded-2xl p-8 text-center">
        <div className="flex flex-col items-center">
          <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-muted)]">
            <LayersIcon className="h-5 w-5" />
          </span>
          <p className="title-4 mt-3 font-semibold text-[var(--pl-text-primary)]">
            {t.emptyInspectorTitle}
          </p>
          <p className="caption-5 mt-1 max-w-xs text-[var(--pl-text-muted)]">
            {t.emptyInspectorDesc}
          </p>
        </div>
      </div>
    );
  }

  const displayHumanState = effectiveHumanState ?? node.humanState;
  const meta = HUMAN_STATE_META[displayHumanState];
  const activeSignoff =
    node.id in draftSignoffs
      ? draftSignoffs[node.id]
      : clearedSignoffNodeIds?.has(node.id)
        ? undefined
        : node.humanSignoff;
  const isAcceptedStaleWithoutDraft = Boolean(node.signoffStale && !(node.id in draftSignoffs));
  const isAcceptedSelected = activeSignoff?.action === "accepted" && !isAcceptedStaleWithoutDraft;
  const staleHasFailureOrFindings = Boolean(
    node.status === "drift_or_failed" || node.findings.length > 0,
  );
  const staleNeedsVerify = Boolean(
    node.signoffStale &&
      (staleHasFailureOrFindings || (node.evidenceStale && node.latestEvidence !== null)),
  );
  const staleBannerText = staleHasFailureOrFindings
    ? t.staleSignoffFailedHint
    : node.needsAutoReverify
      ? t.autoReverifyPendingNotice
      : node.evidenceStale && node.latestEvidence !== null
        ? t.staleSignoffNeedVerifyHint
        : t.staleSignoffNeedReacceptHint;
  const displayReworkDetails = effectiveReworkDetails ?? node.reworkDetails ?? [];
  const verifyDisabled = mode.demo || mode.readonly || !node.verifyCmd || isVerifying;
  const verifyDisabledReason = mode.demo
    ? t.verifyDisabledDemo
    : mode.readonly
      ? t.verifyDisabledReadonly
      : !node.verifyCmd
        ? t.verifyDisabledNoCmd
        : undefined;

  const totalAdds = node.matchedFiles.reduce((sum, f) => sum + f.additions, 0);
  const totalDels = node.matchedFiles.reduce((sum, f) => sum + f.deletions, 0);
  const ciPass = node.latestEvidence?.exitCode === 0;
  const ciFail = node.latestEvidence !== null && node.latestEvidence.exitCode !== 0;

  const toggleFile = (filePath: string) => {
    setExpandedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(filePath)) next.delete(filePath);
      else next.add(filePath);
      return next;
    });
  };

  const priorMap = new Map<string, ReviewDecision>();
  for (const decision of priorReviewDecisions) {
    priorMap.set(decision.assumptionId, decision);
  }

  const setSignoffAction = (action: "accepted" | "rework") => {
    onUpdateSignoff(
      {
        nodeId: node.id,
        action,
        ...(activeSignoff?.note ? { note: activeSignoff.note } : {}),
        updatedAt: new Date().toISOString(),
      },
      node.id,
    );
  };

  const setSignoffNote = (note: string) => {
    onUpdateSignoff(
      {
        nodeId: node.id,
        action: activeSignoff?.action ?? "rework",
        ...(note.length > 0 ? { note } : {}),
        updatedAt: new Date().toISOString(),
      },
      node.id,
    );
  };

  // Surface only verified runs or inline screenshot previews on the calm main view
  const surfacedProofs = (node.behaviorProofs ?? [])
    .map((proof, idx) => ({
      proof,
      verification: node.proofVerifications?.[idx],
    }))
    .filter(
      ({ proof, verification }) =>
        verification?.status === "verified_evidence" ||
        (proof.kind === "preview" && Boolean(proof.source && IMAGE_EXT_RE.test(proof.source))),
    );

  // Move unverified/source-only text proofs quietly into Technical Details
  const detailProofs = (node.behaviorProofs ?? [])
    .map((proof, idx) => ({
      proof,
      verification: node.proofVerifications?.[idx],
    }))
    .filter(
      ({ proof, verification }) =>
        !(
          verification?.status === "verified_evidence" ||
          (proof.kind === "preview" && Boolean(proof.source && IMAGE_EXT_RE.test(proof.source)))
        ),
    );

  const topDeltas = (node.behaviorDeltas ?? []).slice(0, 3);
  const showOutcomeCard =
    topDeltas.length > 0 || Boolean(node.concreteExample) || surfacedProofs.length > 0;

  const incomingCount = (edges ?? []).filter((e) => e.to === node.id).length;
  const outgoingCount = (edges ?? []).filter((e) => e.from === node.id).length;

  return (
    <div className="workbench-scroll flex h-full flex-col gap-3 overflow-y-auto pr-1">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 pb-4">
        {/* 1. Primary Task Card */}
        <section className="studio-card rounded-2xl p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h2 className="heading-6 text-[var(--pl-text-primary)]">
              {getDemoNodeTitle(node.id, node.title, isDemo, locale)}
            </h2>
            <span
              className="caption-4 inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5"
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
              {getHumanStateLabel(
                displayHumanState,
                locale,
                node.matchedFiles.length > 0 || node.latestEvidence !== null,
              )}
            </span>
          </div>

          <p className="body-6 mt-2.5 leading-relaxed text-[var(--pl-text-secondary)]">
            {getDemoNodeSummary(node.id, node.summary, isDemo, locale)}
          </p>

          {/* Compact Quick Telemetry Strip */}
          <div className="mt-4 grid grid-cols-3 gap-2">
            <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2">
              <div className="caption-5 text-[var(--pl-text-faint)]">{t.inspectorStatFiles}</div>
              <div className="caption-4 mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[var(--pl-text-primary)] tabular-nums">
                <span>{node.matchedFiles.length}</span>
                {node.matchedFiles.length > 0 && (
                  <span className="text-[var(--pl-text-faint)]">
                    <span className="text-[var(--pl-badge-success-text)]">+{totalAdds}</span>/
                    <span className="text-[var(--pl-badge-danger-text)]">-{totalDels}</span>
                  </span>
                )}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2">
              <div className="caption-5 text-[var(--pl-text-faint)]">{t.inspectorStatVerify}</div>
              <div
                className={`caption-4 mt-0.5 truncate font-mono tabular-nums ${
                  ciPass
                    ? "text-[var(--pl-badge-success-text)]"
                    : ciFail
                      ? "text-[var(--pl-badge-danger-text)]"
                      : "text-[var(--pl-text-muted)]"
                }`}
              >
                {node.latestEvidence
                  ? `${t.exitCodePrefix} ${node.latestEvidence.exitCode} · ${formatDuration(node.latestEvidence.durationMs)}`
                  : t.inspectorStatNotRun}
              </div>
            </div>
            <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2">
              <div className="caption-5 text-[var(--pl-text-faint)]">{t.inspectorStatLineage}</div>
              <div className="caption-4 mt-0.5 font-mono text-[var(--pl-text-primary)] tabular-nums">
                ↑ {incomingCount} · ↓ {outgoingCount}
              </div>
            </div>
          </div>

          {node.signoffStale && (staleNeedsVerify || !draftSignoffs[node.id]) && (
            <div className="caption-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3 py-2 text-[var(--pl-badge-warn-text)]">
              <div className="flex min-w-0 items-center gap-1.5">
                <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                <span>{staleBannerText}</span>
              </div>
              {staleNeedsVerify && !mode.demo && !mode.readonly && node.verifyCmd ? (
                <button
                  type="button"
                  disabled={isVerifying}
                  onClick={() => onRequestVerify(node)}
                  className="motion-surface caption-4 shrink-0 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface)] px-2.5 py-1 text-[var(--pl-text-primary)] hover:border-[var(--pl-text-primary)] disabled:opacity-50"
                >
                  {isVerifying ? t.runningVerify : t.staleSignoffRunVerifyBtn}
                </button>
              ) : !staleNeedsVerify && !mode.readonly && !(node.id in draftSignoffs) ? (
                <button
                  type="button"
                  onClick={() => setSignoffAction("accepted")}
                  className="motion-surface caption-4 shrink-0 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface)] px-2.5 py-1 text-[var(--pl-text-primary)] hover:border-[var(--pl-badge-success-dot)]"
                >
                  {t.signoffReacceptBtn}
                </button>
              ) : null}
            </div>
          )}

          {displayHumanState === "human_accepted" && node.autoReverifiedAt && (
            <div className="caption-5 mt-3 flex items-center gap-1.5 rounded-lg border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-3 py-2 text-[var(--pl-badge-success-text)]">
              <CheckIcon className="h-3.5 w-3.5 shrink-0" />
              <span>{t.autoReverifiedNotice}</span>
            </div>
          )}

          {node.previousReworkNote && displayReworkDetails.length === 0 && (
            <div className="caption-5 mt-3 rounded-lg border border-[var(--pl-badge-sky-border)] bg-[var(--pl-badge-sky-bg)] px-3 py-2 text-[var(--pl-badge-sky-text)]">
              <span className="font-semibold">{t.reworkedHealedNotePrefix}</span>{" "}
              <span>{node.previousReworkNote}</span>
            </div>
          )}

          {displayHumanState === "human_accepted" &&
            node.sharedFileUpdates &&
            node.sharedFileUpdates.length > 0 && (
              <div className="caption-5 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-muted)] px-3 py-2 text-[var(--pl-text-secondary)]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span>{t.sharedFilesUpdatedNoticePrefix}</span>
                  {node.sharedFileUpdates.map((upd) => (
                    <button
                      key={upd.nodeId}
                      type="button"
                      onClick={() => onSelectNode(upd.nodeId)}
                      title={upd.files.join("\n")}
                      className="motion-surface caption-4 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-text-secondary)]"
                    >
                      {upd.title} · {upd.files.length}
                    </button>
                  ))}
                </div>
                {!mode.demo && !mode.readonly && node.verifyCmd && (
                  <button
                    type="button"
                    disabled={isVerifying}
                    onClick={() => onRequestVerify(node)}
                    className="motion-surface caption-4 shrink-0 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 py-1 text-[var(--pl-text-primary)] hover:border-[var(--pl-text-primary)] disabled:opacity-50"
                  >
                    {isVerifying ? t.runningVerify : t.sharedFilesRegressionVerifyBtn}
                  </button>
                )}
              </div>
            )}

          {(displayReworkDetails.length > 0 || node.reworkReasons.length > 0) && (
            <div
              className={`caption-5 mt-3 rounded-lg border px-3 py-2.5 ${
                displayHumanState === "blocked_upstream"
                  ? "border-[var(--pl-badge-amber-border)] bg-[var(--pl-badge-amber-bg)] text-[var(--pl-badge-amber-text)]"
                  : "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]"
              }`}
            >
              <div className="caption-3 mb-1 flex items-center gap-1.5">
                <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
                {t.signoffReworkReasonsTitle}
              </div>
              <ul className="list-disc space-y-0.5 pl-4">
                {displayReworkDetails.length > 0
                  ? displayReworkDetails.map((d, idx) => (
                      <li key={`${d.kind}-${d.sourceNodeId}-${idx}`}>
                        {formatReworkDetailText(d, locale)}
                      </li>
                    ))
                  : node.reworkReasons.map((r) => <li key={r}>{r}</li>)}
              </ul>
            </div>
          )}

          {/* Direct Action Bar */}
          {!mode.readonly && (
            <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-[var(--pl-border-subtle)] pt-4">
              <button
                type="button"
                onClick={() => setSignoffAction("accepted")}
                aria-pressed={isAcceptedSelected}
                className={`motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                  isAcceptedSelected
                    ? "border-[var(--pl-badge-success-dot)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                    : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-primary)] hover:border-[var(--pl-badge-success-dot)]"
                }`}
              >
                <CheckIcon className="h-3.5 w-3.5" />
                {isAcceptedStaleWithoutDraft ? t.signoffReacceptBtn : t.signoffAcceptedBtn}
              </button>

              <button
                type="button"
                onMouseEnter={() => onHoverImpactNodeIds([node.id, ...node.downstreamNodeIds])}
                onMouseLeave={() => onHoverImpactNodeIds([])}
                onClick={() => setSignoffAction("rework")}
                aria-pressed={activeSignoff?.action === "rework"}
                className={`motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                  activeSignoff?.action === "rework"
                    ? "border-[var(--pl-badge-danger-dot)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]"
                    : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-primary)] hover:border-[var(--pl-badge-danger-dot)]"
                }`}
              >
                <RefreshIcon className="h-3.5 w-3.5" />
                {t.signoffReworkBtn}
              </button>

              {activeSignoff && (
                <button
                  type="button"
                  onClick={() => onUpdateSignoff(null, node.id)}
                  className="motion-surface caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 py-2 text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)] active:scale-[0.98]"
                >
                  {t.signoffClearBtn}
                </button>
              )}

              {onNextAttention && (
                <button
                  type="button"
                  onClick={onNextAttention}
                  className="motion-surface caption-4 ml-auto rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98]"
                >
                  {t.nextAttentionItemBtn}
                </button>
              )}
            </div>
          )}

          {!mode.readonly && activeSignoff?.action === "rework" && (
            <div className="mt-3 space-y-2">
              <input
                type="text"
                value={activeSignoff.note ?? ""}
                onChange={(e) => setSignoffNote(e.target.value)}
                placeholder={t.signoffReworkPlaceholder}
                className="caption-2 w-full rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-surface)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-badge-danger-dot)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-badge-danger-border)]"
              />
              {node.downstreamNodeIds.length > 0 && (
                <div className="caption-5 flex flex-wrap items-center gap-1.5 text-[var(--pl-badge-warn-text)]">
                  <span>{t.signoffDownstreamWarning}</span>
                  {node.downstreamNodeIds.map((dId) => (
                    <button
                      key={dId}
                      type="button"
                      onClick={() => onSelectNode(dId)}
                      className="motion-surface caption-4 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 text-[var(--pl-badge-warn-text)] hover:border-[var(--pl-badge-warn-dot)]"
                    >
                      {allNodeTitlesById[dId] ?? dId}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* All accepted delivery callout */}
          {allNodesAccepted && onOpenDelivery && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-3 py-2">
              <span className="caption-4 font-medium text-[var(--pl-badge-success-text)]">
                {t.allAcceptedBannerTitle}
              </span>
              <button
                type="button"
                onClick={onOpenDelivery}
                className="motion-surface caption-4 rounded-lg border border-[var(--pl-badge-success-dot)] bg-[var(--pl-surface-elevated)] px-2.5 py-1 font-medium text-[var(--pl-badge-success-text)] hover:bg-[var(--pl-surface-hover)]"
              >
                {t.allAcceptedBannerBtn}
              </button>
            </div>
          )}

          {/* Inline AI Execution & Node Dispatch */}
          {!mode.demo && !mode.readonly && (
            <div className="mt-3 border-t border-[var(--pl-border-subtle)] pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="caption-4 font-medium text-[var(--pl-text-faint)]">
                    {t.dispatchSectionTitle}
                  </span>
                  {node.activeExecution ? (
                    <>
                      <span
                        className={`caption-4 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium ${
                          node.activeExecution.status === "failed"
                            ? "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]"
                            : node.activeExecution.status === "done"
                              ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                              : node.activeExecution.status === "running" ||
                                  node.activeExecution.status === "dispatched"
                                ? "border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] text-[var(--pl-badge-info-text)]"
                                : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)]"
                        }`}
                      >
                        {(node.activeExecution.status === "running" ||
                          node.activeExecution.status === "dispatched") &&
                          node.activeExecution.terminalState !== "closed" && (
                            <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--pl-badge-info-dot)]" />
                          )}
                        {node.activeExecution.runnerLabel}
                        {node.activeExecution.model && (
                          <span className="rounded border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0 font-mono text-[var(--pl-text-secondary)]">
                            {node.activeExecution.model}
                          </span>
                        )}
                        {" · "}
                        {node.activeExecution.status === "running"
                          ? t.requestStatusRunning
                          : node.activeExecution.status === "dispatched"
                            ? t.requestStatusDispatched
                            : node.activeExecution.status === "done"
                              ? t.requestStatusDone
                              : node.activeExecution.status === "failed"
                                ? t.requestStatusFailed
                                : t.requestStatusQueued}
                      </span>
                      {node.activeExecution.terminalState === "closed" && (
                        <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 text-[var(--pl-text-faint)]">
                          {t.terminalClosedBadge}
                        </span>
                      )}
                      {node.activeExecution.outputTail && (
                        <button
                          type="button"
                          onClick={() => setDispatchLogOpen((v) => !v)}
                          className="caption-5 text-[var(--pl-text-muted)] underline-offset-2 hover:underline"
                        >
                          {t.dispatchOutputToggle}
                        </button>
                      )}
                    </>
                  ) : null}
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {node.activeExecution?.orcaTerminalHandle &&
                    node.activeExecution.terminalState !== "closed" &&
                    onCloseTerminal && (
                      <button
                        type="button"
                        disabled={closingTerminal}
                        onClick={async () => {
                          setClosingTerminal(true);
                          try {
                            await onCloseTerminal(node.id, node.activeExecution?.requestId);
                          } finally {
                            setClosingTerminal(false);
                          }
                        }}
                        className="motion-surface caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 py-1 text-[var(--pl-text-muted)] hover:border-[var(--pl-badge-danger-border)] hover:text-[var(--pl-badge-danger-text)] disabled:opacity-50"
                      >
                        {closingTerminal ? t.terminalClosingBtn : t.terminalCloseBtn}
                      </button>
                    )}
                  {node.activeExecution?.runnerId.startsWith("orca-") &&
                    node.activeExecution.terminalState !== "closed" &&
                    onFocusOrca && (
                      <button
                        type="button"
                        onClick={onFocusOrca}
                        className="motion-surface caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 py-1 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
                      >
                        {t.orcaFocusBtn}
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => setDispatchOpen((v) => !v)}
                    className="motion-surface caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 py-1 font-medium text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] hover:bg-[var(--pl-surface-hover)]"
                  >
                    {node.activeExecution ? t.dispatchRetryBtn : t.dispatchOpenBtn}
                  </button>
                </div>
              </div>

              {dispatchLogOpen && node.activeExecution?.outputTail && (
                <pre className="workbench-scroll mt-2 max-h-28 overflow-auto rounded-lg border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)] px-2.5 py-2 font-mono text-xs text-[#E4E4E7] whitespace-pre-wrap">
                  {node.activeExecution.outputTail}
                </pre>
              )}

              {dispatchOpen && (
                <div className="mt-2.5 space-y-2 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={dispatchRunnerId}
                      onChange={(e) => setDispatchRunnerId(e.target.value)}
                      className="caption-4 min-w-[180px] flex-1 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                    >
                      {dispatchRunners.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={dispatching || !dispatchRunnerId}
                      onClick={() => void handleDispatchNode()}
                      className="motion-surface button-xsm rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-1.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] disabled:opacity-50"
                    >
                      {dispatching ? t.dispatchSubmittingBtn : t.dispatchSubmitBtn}
                    </button>
                  </div>
                  {selectedDispatchRunner?.supportsModelSelection && (
                    <div className="space-y-1.5">
                      <select
                        value={dispatchCustomModel ? "__custom__" : dispatchModel}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === "__custom__") {
                            setDispatchCustomModel(true);
                            if (
                              (selectedDispatchRunner.models ?? []).some(
                                (m) => m.id === dispatchModel,
                              )
                            ) {
                              setDispatchModel("");
                            }
                          } else {
                            setDispatchCustomModel(false);
                            setDispatchModel(val);
                            savePreferredRunnerModel(dispatchRunnerId, val);
                          }
                        }}
                        aria-label={t.runnerModelLabel}
                        className="caption-4 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                      >
                        <option value="">{t.runnerModelDefaultOption}</option>
                        {(selectedDispatchRunner.models ?? []).map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                            {m.label !== m.id ? ` (${m.id})` : ""}
                            {m.isDefault ? ` · ${t.runnerModelDefaultBadge}` : ""}
                          </option>
                        ))}
                        <option value="__custom__">{t.runnerModelCustomOption}</option>
                      </select>
                      {dispatchCustomModel && (
                        <input
                          type="text"
                          value={dispatchModel}
                          onChange={(e) => {
                            setDispatchModel(e.target.value);
                            savePreferredRunnerModel(dispatchRunnerId, e.target.value);
                          }}
                          placeholder={t.runnerModelCustomPlaceholder}
                          className="caption-4 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-1.5 font-mono text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                        />
                      )}
                    </div>
                  )}
                  <input
                    type="text"
                    value={dispatchExtra}
                    onChange={(e) => setDispatchExtra(e.target.value)}
                    placeholder={t.dispatchExtraPlaceholder}
                    className="caption-4 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-1.5 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                  />
                  {dispatchError && (
                    <p className="caption-4 text-[var(--pl-badge-danger-text)]">{dispatchError}</p>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* 1.5 Lineage & Progress History (Calm 3-row Provenance Card) */}
        {(() => {
          const incomingEdges = (edges ?? []).filter((e) => e.to === node.id);
          const outgoingEdges = (edges ?? []).filter((e) => e.from === node.id);
          const incomingRationales = incomingEdges
            .map((e) => e.rationale?.trim())
            .filter((r): r is string => Boolean(r));
          const timelineItems = (node.timeline ?? []).slice(-5);
          const originKind = node.origin?.kind ?? "goal";
          const originReason = node.origin?.reason ?? blueprintGoal ?? t.lineageOriginFallbackGoal;
          return (
            <section className="studio-card space-y-3 rounded-2xl p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="caption-3 inline-flex items-center gap-1.5 text-[var(--pl-text-primary)]">
                  <ClockIcon className="h-3.5 w-3.5 text-[var(--pl-text-muted)]" />
                  {t.lineageCardTitle}
                </h3>
                {node.origin?.sourceRef && (
                  <span className="caption-5 truncate font-mono text-[var(--pl-text-faint)]">
                    {node.origin.sourceRef}
                  </span>
                )}
              </div>

              {/* Row 1: Why it exists */}
              <div className="caption-5 flex flex-wrap items-baseline gap-2">
                <span className="caption-4 shrink-0 text-[var(--pl-text-faint)]">
                  {t.lineageOriginLabel}
                </span>
                <span className="caption-4 shrink-0 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 text-[var(--pl-text-secondary)]">
                  {getOriginKindLabel(originKind, locale)}
                </span>
                <span className="text-[var(--pl-text-secondary)]">{originReason}</span>
              </div>

              {/* Row 2: Upstream & Downstream clickable links */}
              <div className="caption-5 space-y-2 border-t border-[var(--pl-border-subtle)] pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="caption-4 shrink-0 text-[var(--pl-text-faint)]">
                    {t.lineageUpstreamLabel}
                  </span>
                  {incomingEdges.length === 0 ? (
                    <span className="text-[var(--pl-text-faint)]">{t.lineageUpstreamNone}</span>
                  ) : (
                    incomingEdges.map((edge, idx) => (
                      <button
                        key={`${edge.from}-${idx}`}
                        type="button"
                        title={edge.rationale}
                        onClick={() => onSelectNode(edge.from)}
                        className="motion-surface caption-4 inline-flex items-center gap-1 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2.5 py-0.5 text-[var(--pl-badge-info-text)] hover:border-[var(--pl-badge-info-dot)]"
                      >
                        <span>← {allNodeTitlesById[edge.from] ?? edge.from}</span>
                        {edge.label && <span className="opacity-50">·</span>}
                        {edge.label && <span className="font-normal opacity-85">{edge.label}</span>}
                      </button>
                    ))
                  )}
                </div>
                {incomingRationales.length > 0 && (
                  <p className="caption-5 text-[var(--pl-text-muted)]">
                    {incomingRationales.join("；")}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="caption-4 shrink-0 text-[var(--pl-text-faint)]">
                    {t.lineageDownstreamLabel}
                  </span>
                  {outgoingEdges.length === 0 ? (
                    <span className="text-[var(--pl-text-faint)]">{t.lineageDownstreamNone}</span>
                  ) : (
                    outgoingEdges.map((edge, idx) => (
                      <button
                        key={`${edge.to}-${idx}`}
                        type="button"
                        title={edge.rationale}
                        onClick={() => onSelectNode(edge.to)}
                        className="motion-surface caption-4 inline-flex items-center gap-1 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 py-0.5 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]"
                      >
                        <span>→ {allNodeTitlesById[edge.to] ?? edge.to}</span>
                        {edge.label && <span className="opacity-50">·</span>}
                        {edge.label && <span className="font-normal opacity-80">{edge.label}</span>}
                      </button>
                    ))
                  )}
                </div>
              </div>

              {/* Row 3: Chronological Progress Log */}
              {timelineItems.length > 0 && (
                <div className="border-t border-[var(--pl-border-subtle)] pt-2.5">
                  <div className="caption-4 mb-2 text-[var(--pl-text-faint)]">
                    {t.lineageTimelineLabel}
                  </div>
                  <ol className="space-y-1.5">
                    {timelineItems.map((ev, idx) => {
                      const evMeta = getTimelineKindMeta(ev.kind, locale);
                      const shortAt = formatShortTime(ev.at);
                      return (
                        <li
                          key={`${ev.kind}-${idx}`}
                          className="caption-5 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--pl-border-subtle)] bg-[var(--pl-surface)] px-2.5 py-1.5"
                        >
                          <span
                            className="inline-block h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: evMeta.dotColor }}
                          />
                          {shortAt && (
                            <span className="font-mono text-[var(--pl-text-faint)] tabular-nums">
                              {shortAt}
                            </span>
                          )}
                          <span className="font-semibold text-[var(--pl-text-primary)]">
                            {evMeta.label}
                          </span>
                          {ev.summary && (
                            <span className="text-[var(--pl-text-secondary)]">{ev.summary}</span>
                          )}
                          {ev.detail && (
                            <span className="text-[var(--pl-text-muted)]">({ev.detail})</span>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </div>
              )}
            </section>
          );
        })()}

        {/* 2. Decisions (ONLY rendered when this node actually has assumptions!) */}
        {node.assumptionStates.length > 0 && (
          <section className="studio-card rounded-2xl p-4">
            <div className="mb-3 flex items-center gap-2">
              <SlidersIcon className="h-4 w-4 text-[var(--pl-text-muted)]" />
              <h3 className="title-4 font-semibold text-[var(--pl-text-primary)]">
                {t.section2Title}
              </h3>
            </div>
            <div className="flex flex-col gap-3">
              {node.assumptionStates.map((assumption) => {
                const draft = draftDecisions[assumption.id];
                const activeDecision = draft ?? assumption.decision;
                return (
                  <AssumptionCard
                    key={assumption.id}
                    nodeId={node.id}
                    assumption={assumption}
                    priorDecision={priorMap.get(assumption.id)}
                    activeDecision={activeDecision}
                    isDraftModified={draft !== undefined}
                    onUpdateDecision={onUpdateDecision}
                    onHoverImpactNodeIds={onHoverImpactNodeIds}
                    allNodeTitlesById={allNodeTitlesById}
                    onSelectNode={onSelectNode}
                    disabled={mode.readonly}
                    locale={locale}
                    isDemo={isDemo}
                  />
                );
              })}
            </div>
          </section>
        )}

        {/* 3. Live Try-It Sandbox — prominent above the fold! */}
        {node.tryIt && (
          <TryItSandbox
            nodeId={node.id}
            spec={node.tryIt}
            disabled={mode.demo || mode.readonly}
            apiBase={apiBase}
            locale={locale}
          />
        )}

        {/* 4. Single Unified Outcome Card */}
        {showOutcomeCard && (
          <section className="studio-card rounded-2xl p-4">
            <h3 className="title-4 mb-3 font-semibold text-[var(--pl-text-primary)]">
              {t.outcomesTitle}
            </h3>

            {topDeltas.length > 0 ? (
              <ul className="caption-2 space-y-2 text-[var(--pl-text-secondary)]">
                {topDeltas.map((delta) => (
                  <li key={delta} className="flex items-start gap-2.5">
                    <span className="mt-2 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--pl-accent)]" />
                    <span>{delta}</span>
                  </li>
                ))}
              </ul>
            ) : node.concreteExample ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] p-3">
                  <div className="caption-3 mb-1 uppercase tracking-wider text-[var(--pl-text-faint)]">
                    {t.inputBefore}
                  </div>
                  <p className="caption-5 text-[var(--pl-text-primary)] whitespace-pre-wrap break-words">
                    {node.concreteExample.input}
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] p-3">
                  <div className="caption-3 mb-1 uppercase tracking-wider text-[var(--pl-text-faint)]">
                    {t.outputAfter}
                  </div>
                  <p className="caption-5 text-[var(--pl-text-primary)] whitespace-pre-wrap break-words">
                    {node.concreteExample.output}
                  </p>
                </div>
              </div>
            ) : null}

            {surfacedProofs.length > 0 && (
              <div className="mt-3 flex flex-col gap-2">
                {surfacedProofs.map(({ proof, verification }, idx) => (
                  <div
                    key={`${proof.label}-${idx}`}
                    className="rounded-lg border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] p-3"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="caption-3 text-[var(--pl-badge-success-text)]">
                        {proof.label}
                      </span>
                      {verification?.status === "verified_evidence" && (
                        <span className="caption-4 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-surface-elevated)] px-2 py-0 text-[var(--pl-badge-success-text)]">
                          {t.proofVerifiedEvidence}
                        </span>
                      )}
                    </div>
                    {proof.kind === "preview" && proof.source && IMAGE_EXT_RE.test(proof.source) ? (
                      <div className="overflow-hidden rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-1">
                        <img
                          src={`${apiBase}/api/artifact?path=${encodeURIComponent(proof.source)}`}
                          alt={proof.label}
                          className="max-h-72 w-full rounded object-contain"
                          loading="lazy"
                        />
                      </div>
                    ) : (
                      <pre className="workbench-scroll overflow-x-auto text-xs text-[var(--pl-text-primary)] whitespace-pre-wrap break-words">
                        {proof.after}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 5. Single Quiet Collapsible Technical Details Drawer */}
        <section className="studio-card overflow-hidden rounded-2xl">
          <button
            type="button"
            aria-expanded={techOpen}
            onClick={() => setTechOpen((prev) => !prev)}
            className="motion-surface flex w-full items-center justify-between gap-2 px-4 py-3 text-left hover:bg-[var(--pl-surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--pl-ring-focus)]"
          >
            <span className="caption-4 inline-flex items-center gap-2 text-[var(--pl-text-secondary)]">
              {techOpen ? (
                <ChevronDownIcon className="h-3.5 w-3.5" />
              ) : (
                <ChevronRightIcon className="h-3.5 w-3.5" />
              )}
              <span>{t.techDetailsDrawerTitle}</span>
              {node.findings.length > 0 && (
                <span className="caption-4 inline-flex items-center gap-1 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0 text-[var(--pl-badge-warn-text)] tabular-nums">
                  <ShieldAlertIcon className="h-3 w-3" />
                  {node.findings.length}
                </span>
              )}
              {ciFail && (
                <span className="caption-4 rounded-full border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-2 py-0 text-[var(--pl-badge-danger-text)]">
                  {t.ciFailLabel}
                </span>
              )}
            </span>
            <span className="caption-5 font-mono text-[var(--pl-text-faint)]">{node.id}</span>
          </button>

          {techOpen && (
            <div className="space-y-4 border-t border-[var(--pl-border)] p-4">
              {/* Matched Files & Diffs */}
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="caption-3 inline-flex items-center gap-1.5 text-[var(--pl-text-secondary)]">
                    <FileCodeIcon className="h-3.5 w-3.5" />
                    {t.matchedGitFilesTitle}
                  </span>
                  {node.matchedFiles.length > 0 && (
                    <span className="caption-5 font-mono tabular-nums">
                      <span className="text-[var(--pl-badge-success-text)]">+{totalAdds}</span>
                      <span className="text-[var(--pl-text-faint)]"> / </span>
                      <span className="text-[var(--pl-badge-danger-text)]">-{totalDels}</span>
                    </span>
                  )}
                </div>

                {node.matchedFiles.length === 0 ? (
                  <div className="caption-5 rounded-lg border border-dashed border-[var(--pl-border-strong)] bg-[var(--pl-surface)] px-3 py-2.5 text-[var(--pl-text-muted)]">
                    {t.noMatchedFiles}
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {node.matchedFiles.map((file) => {
                      const isExpanded = expandedFiles.has(file.path);
                      const pill = getFileStatusPill(file.status, locale);
                      return (
                        <div
                          key={file.path}
                          className="overflow-hidden rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)]"
                        >
                          <button
                            type="button"
                            aria-expanded={isExpanded}
                            onClick={() => toggleFile(file.path)}
                            className="motion-surface caption-5 flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--pl-surface-hover)]"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              {isExpanded ? (
                                <ChevronDownIcon className="h-3.5 w-3.5 shrink-0 text-[var(--pl-text-muted)]" />
                              ) : (
                                <ChevronRightIcon className="h-3.5 w-3.5 shrink-0 text-[var(--pl-text-muted)]" />
                              )}
                              <span className="truncate font-mono text-[var(--pl-text-primary)]">
                                {file.path}
                              </span>
                            </span>
                            <span className="flex shrink-0 items-center gap-2">
                              <span
                                className={`caption-4 rounded-full border px-2 py-0 ${pill.className}`}
                              >
                                {pill.label}
                              </span>
                              <span className="font-mono tabular-nums">
                                <span className="text-[var(--pl-badge-success-text)]">
                                  +{file.additions}
                                </span>
                                <span className="text-[var(--pl-text-faint)]">/</span>
                                <span className="text-[var(--pl-badge-danger-text)]">
                                  -{file.deletions}
                                </span>
                              </span>
                            </span>
                          </button>
                          {isExpanded && (
                            <InlineDiffPanel
                              filePath={file.path}
                              apiBase={apiBase}
                              locale={locale}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Source-only / unverified AI proof claims tucked here */}
              {detailProofs.length > 0 && (
                <div>
                  <div className="caption-3 mb-2 text-[var(--pl-text-secondary)]">
                    {t.behaviorProofsTitle}
                  </div>
                  <div className="flex flex-col gap-1.5">
                    {detailProofs.map(({ proof, verification }, idx) => (
                      <div
                        key={`${proof.label}-${idx}`}
                        className="caption-5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] p-3"
                      >
                        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--pl-text-primary)]">
                            {proof.label}
                          </span>
                          <span className="rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0 text-[var(--pl-text-muted)]">
                            {verification?.status === "source_exists"
                              ? t.proofSourceExists
                              : t.proofUnverifiedClaim}
                          </span>
                        </div>
                        <pre className="workbench-scroll overflow-x-auto text-[var(--pl-text-secondary)] whitespace-pre-wrap break-words">
                          {proof.after}
                        </pre>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Honesty Scan + Verify Command */}
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="caption-3 inline-flex items-center gap-1.5 text-[var(--pl-text-secondary)]">
                    <TerminalIcon className="h-3.5 w-3.5" />
                    {t.honestyScanTitle}
                  </span>
                  <span
                    className={`caption-4 rounded-full border px-2 py-0 tabular-nums ${
                      node.findings.length > 0
                        ? "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]"
                        : "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                    }`}
                  >
                    {node.findings.length === 0
                      ? t.zeroWarnings
                      : `${node.findings.length} ${node.findings.length === 1 ? t.warningSingularSuffix : t.warningPluralSuffix}`}
                  </span>
                </div>
                {node.findings.length > 0 && (
                  <div className="mb-2 flex flex-col gap-1.5">
                    {node.findings.map((finding, idx) => (
                      <div
                        key={`${finding.path}-${finding.line}-${idx}`}
                        className="caption-5 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] p-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[var(--pl-text-primary)]">
                            {finding.path}:{finding.line}
                          </span>
                          <span className="font-mono font-semibold text-[var(--pl-badge-warn-text)]">
                            {finding.marker}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="mt-3 flex items-center justify-between gap-2">
                  <span className="caption-3 text-[var(--pl-text-secondary)]">
                    {t.latestEvidenceTitle}
                  </span>
                  <button
                    type="button"
                    disabled={verifyDisabled}
                    title={verifyDisabledReason}
                    onClick={() => onRequestVerify(node)}
                    className="motion-surface caption-4 inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 py-1 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] active:scale-[0.98] disabled:opacity-50"
                  >
                    {isVerifying ? (
                      <RefreshIcon className="h-3 w-3 animate-spin" />
                    ) : (
                      <PlayIcon className="h-3 w-3" />
                    )}
                    {isVerifying ? t.runningVerify : t.runVerifyCmd}
                  </button>
                </div>

                {node.verifyCmd && (
                  <div className="mt-2 space-y-1.5">
                    <div className="rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 font-mono text-xs text-[var(--pl-text-secondary)] break-words">
                      $ {node.verifyCmd}
                    </div>
                    {node.verifyCmdWarning && (
                      <div className="caption-4 inline-flex items-center gap-1 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2.5 py-0.5 text-[var(--pl-badge-warn-text)]">
                        <AlertTriangleIcon className="h-3 w-3 shrink-0" />
                        {t.verifyFilterWarningLabel}
                      </div>
                    )}
                  </div>
                )}

                {verifyError && (
                  <div className="caption-4 mt-2 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-1.5 text-[var(--pl-badge-danger-text)]">
                    {verifyError}
                  </div>
                )}

                {isVerifying && (
                  <pre
                    ref={liveOutputRef}
                    className="workbench-scroll mt-2 max-h-44 overflow-auto rounded-lg border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)] p-3 font-mono text-xs text-[#86EFAC] whitespace-pre-wrap"
                  >
                    {liveVerifyOutput || t.liveStreamWaiting}
                  </pre>
                )}

                {node.latestEvidence && (
                  <div className="mt-2 overflow-hidden rounded-xl border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)]">
                    <div className="caption-4 flex items-center justify-between border-b border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bar)] px-3 py-1.5">
                      <span
                        className={`font-mono font-semibold ${
                          ciPass ? "text-[#86EFAC]" : "text-[#FCA5A5]"
                        }`}
                      >
                        {t.exitCodePrefix} {node.latestEvidence.exitCode} ·{" "}
                        {formatDuration(node.latestEvidence.durationMs)}
                      </span>
                      <span className="text-[#A3A3A0]">
                        {formatTimestamp(node.latestEvidence.finishedAt, locale)}
                      </span>
                    </div>
                    <pre className="workbench-scroll max-h-40 overflow-auto bg-[var(--pl-terminal-bg)] px-3 py-2.5 font-mono text-xs text-[#F5F5F5] whitespace-pre-wrap">
                      {node.latestEvidence.outputTail || t.noOutputCaptured}
                    </pre>
                  </div>
                )}
              </div>

              {/* Global Review Notes + Copy Prompt */}
              <div className="border-t border-[var(--pl-border-subtle)] pt-3">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="general-review-notes"
                    className="caption-4 text-[var(--pl-text-secondary)]"
                  >
                    {t.generalNotesLabel}
                  </label>
                  {onCopyPrompt && (
                    <button
                      type="button"
                      onClick={onCopyPrompt}
                      className="motion-surface caption-4 text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                    >
                      {t.copyFeedbackLink}
                    </button>
                  )}
                </div>
                <textarea
                  id="general-review-notes"
                  rows={2}
                  disabled={mode.readonly}
                  value={generalNotes}
                  onChange={(e) => onChangeGeneralNotes(e.target.value)}
                  placeholder={t.generalNotesPlaceholder}
                  className="caption-2 w-full resize-y rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:opacity-50"
                />
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
