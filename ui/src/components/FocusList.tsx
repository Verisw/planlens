import type React from "react";
import { useState } from "react";
import { getDemoNodeTitle, getHumanStateLabel, type Locale, MESSAGES } from "../i18n";
import {
  type ChangedFileInfo,
  HUMAN_STATE_META,
  type HumanNodeState,
  type ReconciledNode,
} from "../types";
import { AlertTriangleIcon, ChevronDownIcon, ChevronRightIcon, PlayIcon } from "./Icons";

interface FocusListProps {
  nodes: ReconciledNode[];
  effectiveStates: Map<string, HumanNodeState>;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  scopeDriftFiles: ChangedFileInfo[];
  onOpenScopeDrift: () => void;
  locale: Locale;
  isDemo: boolean;
}

export const FocusList: React.FC<FocusListProps> = ({
  nodes,
  effectiveStates,
  selectedNodeId,
  onSelectNode,
  scopeDriftFiles,
  onOpenScopeDrift,
  locale,
  isDemo,
}) => {
  const [othersExpanded, setOthersExpanded] = useState(true);
  const t = MESSAGES[locale];

  const needsYou = nodes.filter((n) => {
    const st = effectiveStates.get(n.id) ?? n.humanState;
    return st === "needs_rework" || st === "needs_decision" || st === "ready_for_review";
  });

  const others = nodes.filter((n) => {
    const st = effectiveStates.get(n.id) ?? n.humanState;
    return !(st === "needs_rework" || st === "needs_decision" || st === "ready_for_review");
  });

  return (
    <div className="flex h-full flex-col gap-3 overflow-hidden">
      <div className="workbench-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
        {/* Primary Group: Needs You */}
        <section>
          <div className="mb-2 flex items-center justify-between px-1">
            <h2 className="caption-3 text-[var(--pl-text-primary)]">{t.focusNeedsYouTitle}</h2>
            <span className="caption-4 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 font-mono text-[var(--pl-text-muted)] tabular-nums">
              {needsYou.length}
            </span>
          </div>

          {needsYou.length === 0 ? (
            <div className="caption-4 rounded-xl border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-4 py-3 text-[var(--pl-badge-success-text)]">
              {t.attentionAllClear}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {needsYou.map((node) => {
                const st = effectiveStates.get(node.id) ?? node.humanState;
                const meta = HUMAN_STATE_META[st];
                const isSelected = node.id === selectedNodeId;
                const title = getDemoNodeTitle(node.id, node.title, isDemo, locale);
                return (
                  <button
                    key={node.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectNode(node.id)}
                    className={`motion-surface w-full rounded-xl border p-3.5 text-left active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                      isSelected
                        ? "border-[var(--pl-border-selected)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-selected)]"
                        : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--pl-border-strong)] hover:shadow-[var(--pl-shadow-card-hover)]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="title-4 font-semibold text-[var(--pl-text-primary)]">
                        {title}
                      </span>
                      <span
                        className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: meta.dotColor }}
                      />
                    </div>
                    <div className="mt-2.5 flex items-center justify-between gap-2">
                      <span
                        className="caption-4 inline-flex items-center rounded-full border px-2 py-0.5"
                        style={{
                          backgroundColor: meta.badgeBg,
                          borderColor: meta.badgeBorder,
                          color: meta.badgeText,
                        }}
                      >
                        {getHumanStateLabel(
                          st,
                          locale,
                          node.matchedFiles.length > 0 || node.latestEvidence !== null,
                        )}
                      </span>
                      <div className="caption-5 flex shrink-0 items-center gap-1.5 text-[var(--pl-text-faint)]">
                        {node.matchedFiles.length > 0 && (
                          <span className="font-mono tabular-nums">
                            {node.matchedFiles.length} {t.canvasFilesChipSuffix}
                          </span>
                        )}
                        {node.tryIt && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0 text-[var(--pl-text-secondary)]">
                            <PlayIcon className="h-2.5 w-2.5" />
                            {t.canvasTryItChip}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Secondary Group: Other Steps (muted, collapsible) */}
        {others.length > 0 && (
          <section>
            <button
              type="button"
              aria-expanded={othersExpanded}
              onClick={() => setOthersExpanded((prev) => !prev)}
              className="motion-surface caption-4 mb-2 flex w-full items-center justify-between rounded-lg px-1.5 py-1 text-left text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            >
              <span className="inline-flex items-center gap-1">
                {othersExpanded ? (
                  <ChevronDownIcon className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRightIcon className="h-3.5 w-3.5" />
                )}
                {t.focusOtherStepsTitle}
              </span>
              <span className="font-mono tabular-nums">{others.length}</span>
            </button>

            {othersExpanded && (
              <div className="flex flex-col gap-1">
                {others.map((node) => {
                  const st = effectiveStates.get(node.id) ?? node.humanState;
                  const meta = HUMAN_STATE_META[st];
                  const isSelected = node.id === selectedNodeId;
                  const title = getDemoNodeTitle(node.id, node.title, isDemo, locale);
                  return (
                    <button
                      key={node.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => onSelectNode(node.id)}
                      className={`motion-surface flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                        isSelected
                          ? "border-[var(--pl-border-selected)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                          : "border-transparent bg-transparent text-[var(--pl-text-secondary)] hover:border-[var(--pl-border)] hover:bg-[var(--pl-surface)]"
                      }`}
                    >
                      <span className="inline-flex min-w-0 items-center gap-2">
                        <span
                          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: meta.dotColor }}
                        />
                        <span className="caption-1 truncate">{title}</span>
                      </span>
                      <span className="caption-5 shrink-0 text-[var(--pl-text-faint)]">
                        {getHumanStateLabel(
                          st,
                          locale,
                          node.matchedFiles.length > 0 || node.latestEvidence !== null,
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>

      {/* Single Exception Strip — ONLY visible when unplanned files exist */}
      {scopeDriftFiles.length > 0 && (
        <button
          type="button"
          onClick={onOpenScopeDrift}
          className="motion-surface caption-4 flex shrink-0 items-center justify-between gap-2 rounded-xl border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3.5 py-2.5 text-left text-[var(--pl-badge-warn-text)] hover:border-[var(--pl-badge-warn-dot)] active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-badge-warn-dot)]"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
            <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate tabular-nums">
              {scopeDriftFiles.length} {t.focusDriftNotice}
            </span>
          </span>
          <span className="caption-3 shrink-0">{t.focusDriftInspectBtn}</span>
        </button>
      )}
    </div>
  );
};
