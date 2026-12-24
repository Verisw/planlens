import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { type Locale, MESSAGES, type Messages } from "../i18n";
import { ask, reasonOf } from "../service";
import type { JournalEntry, JournalResponse, MemoryDelivery } from "../types";
import { ArrowRightIcon, RefreshIcon } from "./Icons";

export interface JournalPanelProps {
  apiBase: string;
  locale: Locale;
  canWrite: boolean;
  /** Milestones of the plan. A record can be about one that has left it. */
  nodes: Array<{ id: string }>;
  /** A new value means the project changed; the list is read again, typed reasons stay. */
  refreshKey: unknown;
  /** Opens the milestone in the workbench, where decisions are changed. */
  onOpenNode: (nodeId: string) => void;
  onCopyText: (text: string) => Promise<boolean>;
  onToast: (kind: "success" | "error", text: string) => void;
  /** Whether closing now would throw away a reason the owner is typing. */
  onUnsavedChange: (hasUnsaved: boolean) => void;
}

type JournalFilter = "all" | "decision" | "experience" | "progress";

export const TONE = {
  success:
    "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]",
  info: "border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] text-[var(--pl-badge-info-text)]",
  warn: "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]",
  danger:
    "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]",
  neutral:
    "border-[var(--pl-badge-neutral-border)] bg-[var(--pl-badge-neutral-bg)] text-[var(--pl-badge-neutral-text)]",
} as const;

function matchesFilter(entry: JournalEntry, filter: JournalFilter): boolean {
  const { kind } = entry.event;
  if (filter === "decision") return kind === "decision";
  if (filter === "experience") return kind === "attempt" || kind === "lesson";
  if (filter === "progress") {
    return kind === "milestone" || kind === "signoff";
  }
  return true;
}

function describeEntry(
  entry: JournalEntry,
  t: Messages,
): { label: string; tone: keyof typeof TONE; text: string; detail?: string; nodeId?: string } {
  const event = entry.event;
  switch (event.kind) {
    case "decision": {
      const actionLabel = (value: { action: string; selectedOption?: string }) =>
        value.selectedOption ||
        (value.action === "approve"
          ? t.journalActionApprove
          : value.action === "reject"
            ? t.journalActionReject
            : t.journalActionOverride);
      const current = actionLabel(event);
      const change =
        event.change === "invalidated"
          ? event.reason === "node_removed"
            ? t.journalDecisionNodeRemoved
            : t.journalDecisionReworded
          : event.change === "changed" && event.previous
            ? `${actionLabel(event.previous)} → ${current}`
            : current;
      return {
        label: event.change === "invalidated" ? t.journalDecisionInvalidated : t.journalDecision,
        tone: event.change === "invalidated" ? "warn" : "neutral",
        text: event.statement,
        detail: event.note ? `${change} · ${event.note}` : change,
        nodeId: event.nodeId,
      };
    }
    case "attempt":
      return {
        label: event.unconfirmed
          ? t.journalAttemptUnconfirmed
          : event.result === "failed"
            ? t.journalAttemptFailed
            : event.result === "partial"
              ? t.journalAttemptPartial
              : t.journalAttemptWorked,
        tone: event.unconfirmed
          ? "neutral"
          : event.result === "failed"
            ? "danger"
            : event.result === "partial"
              ? "warn"
              : "success",
        text: event.text,
        detail: event.reason,
        nodeId: event.nodeId,
      };
    case "lesson":
      return { label: t.journalLesson, tone: "neutral", text: event.text, nodeId: event.nodeId };
    case "milestone":
      return {
        label: t.journalMilestone,
        tone: "success",
        text: event.label,
        detail: event.commitSha?.slice(0, 7),
      };
    case "signoff":
      return {
        label: event.action === "accepted" ? t.journalAccepted : t.journalRework,
        tone: event.action === "accepted" ? "success" : "warn",
        text: event.title,
        detail:
          event.note && event.noteScope
            ? `${event.note} · ${event.noteScope === "once" ? t.journalNoteOnce : t.journalNoteStanding}`
            : event.note,
        nodeId: event.nodeId,
      };
  }
}

/** Without colours: when two classes set the same one, the order in the stylesheet decides. */
const BUTTON =
  "motion-surface caption-5 inline-flex items-center gap-1 rounded-lg border px-2 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:opacity-50";
export const SMALL_BUTTON = `${BUTTON} border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]`;
/** The one thing to do in its place. */
export const MAIN_BUTTON = `${BUTTON} border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)]`;
export const DANGER_BUTTON = `${BUTTON} ${TONE.danger}`;

function describeDelivery(
  item: MemoryDelivery,
  t: Messages,
  formatTime: (iso: string) => string,
): { text: string; tone: keyof typeof TONE } {
  if (!item.installed) return { text: t.journalDeliveryNotInstalled, tone: "warn" };
  if (item.outdated) return { text: t.journalDeliveryOutdated, tone: "warn" };
  // Cursor has no hook that can add text to a session.
  if (item.terminal === "cursor") return { text: t.journalDeliveryUnsupported, tone: "neutral" };
  return item.lastDeliveredAt
    ? {
        text: t.journalDeliveryLast.replace("{time}", formatTime(item.lastDeliveredAt)),
        tone: "success",
      }
    : { text: t.journalDeliveryNever, tone: "neutral" };
}

const formatDay = (iso: string, locale: Locale) =>
  new Date(iso).toLocaleString(locale === "zh" ? "zh-CN" : "en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const CODE = "select-all break-all font-mono text-[var(--pl-text-secondary)]";

/** Which AI tools get the rules and the progress by themselves, and what to do about the others. */
export function HookList(props: {
  items: MemoryDelivery[];
  locale: Locale;
  t: Messages;
  onCopyText: (text: string) => Promise<boolean>;
  onToast: (kind: "success" | "error", text: string) => void;
}) {
  const { items, locale, t, onCopyText, onToast } = props;
  const copy = async (text: string) => {
    if (await onCopyText(text)) onToast("success", t.hookCopied);
  };
  return (
    <ul className="space-y-3">
      {items.map((item) => {
        const state = describeDelivery(item, t, (iso) => formatDay(iso, locale));
        // It starts with the command that works on this computer.
        const [command = ""] = item.installCommand.split(" hook install");
        const lines = t.hookCursorLines.replaceAll("{command}", () => command);
        return (
          <li key={item.terminal} className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="caption-4 font-medium text-[var(--pl-text-primary)]">
                {item.label}
              </span>
              <span className={`caption-5 rounded-full border px-2 py-0.5 ${TONE[state.tone]}`}>
                {state.text}
              </span>
            </div>
            {(!item.installed || item.outdated) && (
              <p className="caption-5 text-[var(--pl-text-muted)]">
                {t.journalDeliveryRunHint} <code className={CODE}>{item.installCommand}</code>
              </p>
            )}
            {item.terminal === "cursor" && (
              <div className="space-y-1.5">
                <p className="caption-5 text-[var(--pl-text-muted)]">{t.hookCursorNote}</p>
                <div className="flex items-start gap-2 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2">
                  <pre className="caption-5 min-w-0 flex-1 font-mono break-words whitespace-pre-wrap text-[var(--pl-text-primary)]">
                    {lines}
                  </pre>
                  <button type="button" className={SMALL_BUTTON} onClick={() => void copy(lines)}>
                    {t.homelessCopyBtn}
                  </button>
                </div>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export const JournalPanel: React.FC<JournalPanelProps> = ({
  apiBase,
  locale,
  canWrite,
  nodes,
  refreshKey,
  onOpenNode,
  onCopyText,
  onToast,
  onUnsavedChange,
}) => {
  const t = MESSAGES[locale];
  const [data, setData] = useState<JournalResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<JournalFilter>("all");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  /** By record, so that starting on another one keeps what was typed. */
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const hasUnsaved = Object.values(reasons).some((text) => text.trim() !== "");
  useEffect(() => {
    onUnsavedChange(hasUnsaved);
    return () => onUnsavedChange(false);
  }, [hasUnsaved, onUnsavedChange]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const next = await ask<JournalResponse>(
          { apiBase, locale },
          "/api/journal",
          undefined,
          signal,
        );
        setData(next);
      } catch (err: unknown) {
        if (signal?.aborted) return;
        setError(reasonOf(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [apiBase, locale],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, refreshKey]);

  const forgetReason = (id: string) => setReasons(({ [id]: _, ...rest }) => rest);

  const setWithdrawn = async (id: string, restore: boolean) => {
    const reason = reasons[id]?.trim();
    setBusyId(id);
    try {
      await ask({ apiBase, locale }, "/api/journal/retract", {
        id,
        restore,
        ...(!restore && reason ? { reason } : {}),
      });
      setConfirmingId(null);
      forgetReason(id);
      onToast("success", restore ? t.journalRestoredToast : t.journalWithdrawnToast);
      await load();
    } catch (err: unknown) {
      onToast("error", `${t.saveFailedPrefix}${reasonOf(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  if (error && !data) {
    return (
      <div className="caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 text-[var(--pl-badge-danger-text)]">
        {error}
      </div>
    );
  }
  if (!data) return <div className="skeleton-block h-40 rounded-xl" />;

  const { brief } = data;
  const nextNodeId = brief?.nextStep.nodeId;
  const visible = data.entries.filter((entry) => matchesFilter(entry, filter));

  return (
    <div className="space-y-4">
      {error && (
        <div className="caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 text-[var(--pl-badge-danger-text)]">
          {error}
        </div>
      )}

      {brief && (
        <section className="space-y-2 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="caption-3 font-semibold text-[var(--pl-text-primary)]">
              {t.journalResumeTitle}
            </h3>
            {brief.progress.total > 0 && (
              <span className="caption-5 text-[var(--pl-text-muted)] tabular-nums">
                {t.journalProgressLabel} {brief.progress.done}/{brief.progress.total}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="body-6 min-w-0 flex-1 text-[var(--pl-text-primary)]">
              <span className="font-medium">{t.journalNextStepLabel}</span> {brief.nextStep.text}
            </p>
            {nextNodeId && (
              <button type="button" className={SMALL_BUTTON} onClick={() => onOpenNode(nextNodeId)}>
                {t.contextJumpToNodeBtn}
                <ArrowRightIcon className="h-3 w-3" />
              </button>
            )}
          </div>
          {brief.pendingDecisions.length > 0 && (
            <div>
              <p className="caption-4 font-medium text-[var(--pl-text-secondary)]">
                {t.journalPendingDecisionsLabel}
              </p>
              <ul className="mt-1 space-y-1">
                {brief.pendingDecisions.map((item) => (
                  <li key={`${item.nodeId}:${item.id}`}>
                    <button
                      type="button"
                      onClick={() => onOpenNode(item.nodeId)}
                      className="caption-4 rounded text-left text-[var(--pl-text-primary)] underline decoration-[var(--pl-border-strong)] underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                    >
                      {item.statement}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {brief.repeatedFailures.length > 0 && (
            <div>
              <p className="caption-4 font-medium text-[var(--pl-text-secondary)]">
                {t.journalRepeatedFailuresLabel}
              </p>
              <ul className="mt-1 space-y-1">
                {brief.repeatedFailures.map((item) => (
                  <li
                    key={item.cmd}
                    className="caption-5 break-all font-mono text-[var(--pl-text-secondary)]"
                  >
                    {item.cmd} ×{item.count}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {brief.warnings.map((warning) => (
            <p
              key={warning}
              className={`caption-4 rounded-lg border px-2.5 py-1.5 break-words ${TONE.warn}`}
            >
              {warning}
            </p>
          ))}
        </section>
      )}

      {data.delivery && data.delivery.length > 0 && (
        <section className="space-y-2 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
          <h3 className="caption-3 font-semibold text-[var(--pl-text-primary)]">
            {t.journalDeliveryTitle}
          </h3>
          <HookList
            items={data.delivery}
            locale={locale}
            t={t}
            onCopyText={onCopyText}
            onToast={onToast}
          />
        </section>
      )}

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: "all", label: t.journalFilterAll },
                { id: "decision", label: t.journalFilterDecisions },
                { id: "experience", label: t.journalFilterExperience },
                { id: "progress", label: t.journalFilterProgress },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
                className={`motion-surface caption-4 rounded-full border px-2.5 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                  filter === item.id
                    ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                    : "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className={SMALL_BUTTON}
          >
            <RefreshIcon className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            {t.journalRefreshBtn}
          </button>
        </div>

        {visible.length === 0 ? (
          <p className="caption-4 rounded-xl border border-dashed border-[var(--pl-border)] px-4 py-6 text-center text-[var(--pl-text-muted)]">
            {t.journalEmpty}
          </p>
        ) : (
          <ul className="space-y-2">
            {visible.map((entry) => {
              const { event } = entry;
              const view = describeEntry(entry, t);
              const { nodeId } = view;
              const withdrawable = event.kind === "attempt" || event.kind === "lesson";
              const muted = Boolean(entry.retracted || entry.resolvedBy);
              return (
                <li
                  key={event.id}
                  className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`caption-5 rounded-full border px-2 py-0.5 font-medium ${TONE[muted ? "neutral" : view.tone]}`}
                    >
                      {view.label}
                    </span>
                    {entry.retracted && (
                      <span className={`caption-5 rounded-full border px-2 py-0.5 ${TONE.neutral}`}>
                        {t.journalWithdrawnBadge}
                      </span>
                    )}
                    {entry.resolvedBy && !entry.retracted && (
                      <span className={`caption-5 rounded-full border px-2 py-0.5 ${TONE.success}`}>
                        {t.journalResolvedBadge}
                      </span>
                    )}
                    <span className="caption-5 text-[var(--pl-text-faint)] tabular-nums">
                      {formatDay(event.at, locale)}
                      {event.source === "agent" ? ` · ${t.journalSourceAgent}` : ""}
                      {event.branch && event.branch !== brief?.branch ? ` · ${event.branch}` : ""}
                    </span>
                    <span className="ml-auto flex items-center gap-1.5">
                      {nodeId && nodes.some(({ id }) => id === nodeId) && (
                        <button
                          type="button"
                          className={SMALL_BUTTON}
                          onClick={() => onOpenNode(nodeId)}
                        >
                          {event.kind === "decision"
                            ? t.journalChangeDecisionBtn
                            : t.contextJumpToNodeBtn}
                        </button>
                      )}
                      {canWrite && withdrawable && entry.retracted && (
                        <button
                          type="button"
                          disabled={busyId === event.id}
                          className={SMALL_BUTTON}
                          onClick={() => void setWithdrawn(event.id, true)}
                        >
                          {t.journalRestoreBtn}
                        </button>
                      )}
                      {canWrite &&
                        withdrawable &&
                        !entry.retracted &&
                        confirmingId !== event.id && (
                          <button
                            type="button"
                            className={SMALL_BUTTON}
                            onClick={() => setConfirmingId(event.id)}
                          >
                            {t.journalWithdrawBtn}
                          </button>
                        )}
                    </span>
                  </div>
                  <p
                    className={`body-6 mt-1.5 break-words ${
                      entry.retracted
                        ? "text-[var(--pl-text-faint)] line-through"
                        : "text-[var(--pl-text-primary)]"
                    }`}
                  >
                    {view.text}
                  </p>
                  {view.detail && (
                    <p className="caption-4 mt-0.5 whitespace-pre-line break-words text-[var(--pl-text-secondary)]">
                      {view.detail}
                    </p>
                  )}
                  {entry.retracted?.reason && (
                    <p className="caption-5 mt-0.5 break-words text-[var(--pl-text-muted)]">
                      {t.journalWithdrawReasonLabel} {entry.retracted.reason}
                    </p>
                  )}
                  {confirmingId === event.id && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={reasons[event.id] ?? ""}
                        disabled={busyId === event.id}
                        onChange={(e) => {
                          const text = e.target.value;
                          setReasons((prev) => ({ ...prev, [event.id]: text }));
                        }}
                        placeholder={t.journalWithdrawReasonPlaceholder}
                        aria-label={t.journalWithdrawReasonPlaceholder}
                        className="caption-4 min-w-0 flex-1 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-2.5 py-1.5 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={busyId === event.id}
                        className={SMALL_BUTTON}
                        onClick={() => void setWithdrawn(event.id, false)}
                      >
                        {t.journalWithdrawConfirmBtn}
                      </button>
                      <button
                        type="button"
                        className={SMALL_BUTTON}
                        onClick={() => {
                          setConfirmingId(null);
                          forgetReason(event.id);
                        }}
                      >
                        {t.cancel}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {data.total > data.entries.length && (
          <p className="caption-5 text-[var(--pl-text-muted)]">
            {t.journalOlderHidden.replace("{n}", String(data.total - data.entries.length))}
          </p>
        )}
      </section>
    </div>
  );
};
