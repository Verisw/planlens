import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { type Locale, MESSAGES } from "../i18n";
import type { DeliveryStatus } from "../types";
import { AlertTriangleIcon, CheckIcon, CopyIcon, PlayIcon, RefreshIcon, XIcon } from "./Icons";

export interface DeliveryModalProps {
  open: boolean;
  onClose: () => void;
  apiBase: string;
  mode: { demo: boolean; readonly: boolean };
  locale: Locale;
  onCopyText: (text: string) => Promise<boolean>;
  onRefreshState: () => void;
  onToast: (kind: "success" | "error", text: string) => void;
}

export const DeliveryModal: React.FC<DeliveryModalProps> = ({
  open,
  onClose,
  apiBase,
  mode,
  locale,
  onCopyText,
  onRefreshState,
  onToast,
}) => {
  const t = MESSAGES[locale];
  const [status, setStatus] = useState<DeliveryStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [committing, setCommitting] = useState(false);
  const [verifyingAll, setVerifyingAll] = useState(false);
  const [confirmVerifyAll, setConfirmVerifyAll] = useState(false);
  const [verifySummary, setVerifySummary] = useState<string | null>(null);
  const [rebasing, setRebasing] = useState(false);

  const loadStatus = useCallback(
    async (prefillMessage = false) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`${apiBase}/api/delivery/status?lang=${locale}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error ?? `HTTP ${res.status}`);
        }
        const data = (await res.json()) as DeliveryStatus;
        setStatus(data);
        if (prefillMessage) {
          setCommitMessage(data.suggestedCommitMessage);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : t.unknownError);
      } finally {
        setLoading(false);
      }
    },
    [apiBase, locale, t.unknownError],
  );

  useEffect(() => {
    if (!open) return;
    setConfirmVerifyAll(false);
    setVerifySummary(null);
    void loadStatus(true);
  }, [open, loadStatus]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const canWrite = !mode.demo && !mode.readonly;

  const handleRunVerifyAll = async () => {
    if (!canWrite || verifyingAll) return;
    setConfirmVerifyAll(false);
    setVerifyingAll(true);
    setError(null);
    setVerifySummary(null);
    try {
      const res = await fetch(`${apiBase}/api/verify/all`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ onlyUnverified: false }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        ranCount: number;
        passedCount: number;
        failedCount: number;
      };
      setVerifySummary(
        `${t.deliveryVerifyAllDonePrefix} ${data.passedCount}/${data.ranCount} pass${data.failedCount > 0 ? `, ${data.failedCount} fail` : ""}`,
      );
      onRefreshState();
      await loadStatus(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setVerifyingAll(false);
    }
  };

  const handleCommitLocal = async () => {
    if (!canWrite || committing || !commitMessage.trim()) return;
    setCommitting(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/api/delivery/commit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: commitMessage.trim(), locale }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        commitSha: string;
        delivery?: DeliveryStatus;
      };
      onToast("success", `${t.deliveryCommitToastOk} ${data.commitSha.slice(0, 7)}`);
      if (data.delivery) {
        setStatus(data.delivery);
      } else {
        await loadStatus(false);
      }
      onRefreshState();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setCommitting(false);
    }
  };

  const handleCopySummary = async () => {
    if (!status) return;
    const copied = await onCopyText(status.deliverySummaryMarkdown);
    if (copied) {
      onToast("success", t.deliveryCopySummaryToastOk);
    }
  };

  const handleStartNextRound = async () => {
    if (!canWrite || rebasing) return;
    setRebasing(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase}/api/scope/rebase`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      onToast("success", t.deliveryNextRoundToastOk);
      onRefreshState();
      await loadStatus(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
    } finally {
      setRebasing(false);
    }
  };

  const blockersTotal = status
    ? status.pendingDecisionCount +
      status.reworkCount +
      status.scopeDriftCount +
      status.warningsCount
    : 0;

  return (
    <div
      className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delivery-modal-title"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="motion-modal w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--pl-border)] px-6 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2
                id="delivery-modal-title"
                className="title-3 font-semibold text-[var(--pl-text-primary)]"
              >
                {t.deliveryModalTitle}
              </h2>
              {status && (
                <span
                  className={`caption-4 rounded-full border px-2 py-0.5 font-medium ${
                    status.readyToDeliver
                      ? "border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] text-[var(--pl-badge-success-text)]"
                      : "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]"
                  }`}
                >
                  {status.readyToDeliver ? t.deliveryReadyBadge : t.deliveryNotReadyBadge}
                </span>
              )}
            </div>
            <p className="caption-5 mt-0.5 text-[var(--pl-text-muted)]">
              {t.deliveryModalSubtitle}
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

        <div className="workbench-scroll max-h-[76vh] space-y-4 overflow-y-auto px-6 py-4">
          {error && (
            <div className="caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 text-[var(--pl-badge-danger-text)]">
              {error}
            </div>
          )}

          {loading && !status ? (
            <div className="space-y-2 py-6">
              <div className="skeleton-block h-24 w-full rounded-xl" />
              <div className="skeleton-block h-24 w-full rounded-xl" />
            </div>
          ) : status ? (
            <>
              {/* 1. Readiness Checklist */}
              <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <h3 className="caption-3 font-semibold text-[var(--pl-text-primary)]">
                    {t.deliveryChecklistTitle}
                  </h3>
                  <span className="caption-5 font-mono text-[var(--pl-text-faint)]">
                    {status.branch || "(detached)"} · {status.headSha.slice(0, 7)}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex items-center justify-between rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2">
                    <span className="caption-5 text-[var(--pl-text-secondary)]">
                      {t.deliveryCheckAccepted}
                    </span>
                    <span
                      className={`caption-4 font-mono font-medium tabular-nums ${
                        status.totalNodes > 0 && status.acceptedCount === status.totalNodes
                          ? "text-[var(--pl-badge-success-text)]"
                          : "text-[var(--pl-badge-warn-text)]"
                      }`}
                    >
                      {status.acceptedCount}/{status.totalNodes}
                    </span>
                  </div>

                  <div className="flex items-center justify-between rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2">
                    <span className="caption-5 text-[var(--pl-text-secondary)]">
                      {t.deliveryCheckVerified}
                    </span>
                    <span
                      className={`caption-4 font-mono font-medium tabular-nums ${
                        status.verifiableCount > 0 && status.verifiedCount >= status.verifiableCount
                          ? "text-[var(--pl-badge-success-text)]"
                          : "text-[var(--pl-text-secondary)]"
                      }`}
                    >
                      {status.verifiedCount}/{status.totalNodes}
                    </span>
                  </div>

                  <div className="flex items-center justify-between rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2">
                    <span className="caption-5 text-[var(--pl-text-secondary)]">
                      {t.deliveryCheckBlockers}
                    </span>
                    <span
                      className={`caption-4 font-medium tabular-nums ${
                        blockersTotal === 0
                          ? "text-[var(--pl-badge-success-text)]"
                          : "text-[var(--pl-badge-danger-text)]"
                      }`}
                    >
                      {blockersTotal === 0 ? t.deliveryCheckBlockersClear : blockersTotal}
                    </span>
                  </div>

                  <div className="flex items-center justify-between rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2">
                    <span className="caption-5 text-[var(--pl-text-secondary)]">
                      {t.deliveryCheckUncommitted}
                    </span>
                    <span className="caption-4 font-mono font-medium text-[var(--pl-text-primary)] tabular-nums">
                      {status.uncommittedFiles.length}
                    </span>
                  </div>
                </div>

                {status.blockers.length > 0 && (
                  <ul className="mt-3 space-y-1">
                    {status.blockers.map((blocker, idx) => (
                      <li
                        key={idx}
                        className="caption-5 flex items-start gap-1.5 text-[var(--pl-badge-warn-text)]"
                      >
                        <AlertTriangleIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{blocker}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {canWrite && status.verifiableCount > 0 && (
                  <div className="mt-3 border-t border-[var(--pl-border)] pt-3">
                    {!confirmVerifyAll ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          disabled={verifyingAll}
                          onClick={() => setConfirmVerifyAll(true)}
                          className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] disabled:opacity-50"
                        >
                          {verifyingAll ? (
                            <RefreshIcon className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <PlayIcon className="h-3.5 w-3.5" />
                          )}
                          {verifyingAll
                            ? t.deliveryVerifyAllRunningBtn
                            : `${t.deliveryVerifyAllBtn} (${status.verifiableCount})`}
                        </button>
                        {verifySummary && (
                          <span className="caption-4 text-[var(--pl-badge-success-text)]">
                            {verifySummary}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3 py-2">
                        <span className="caption-4 text-[var(--pl-badge-warn-text)]">
                          {t.deliveryVerifyAllConfirmPrefix} {status.verifiableCount}{" "}
                          {t.deliveryVerifyAllConfirmSuffix}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setConfirmVerifyAll(false)}
                            className="caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-1 text-[var(--pl-text-secondary)]"
                          >
                            {t.cancel}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRunVerifyAll()}
                            className="caption-4 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-2.5 py-1 font-medium text-[var(--pl-cta-text)]"
                          >
                            {t.deliveryVerifyAllBtn}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* 2. Safe Local Commit */}
              {canWrite && (
                <section className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="caption-3 font-semibold text-[var(--pl-text-primary)]">
                      {t.deliveryCommitSectionTitle}
                    </h3>
                    <span className="caption-5 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-2 py-0.5 text-[var(--pl-badge-success-text)]">
                      {t.deliveryCommitSafetyBadge}
                    </span>
                  </div>

                  {status.uncommittedFiles.length === 0 ? (
                    <p className="caption-5 rounded-lg border border-[var(--pl-border-subtle)] bg-[var(--pl-surface-elevated)] px-3 py-2.5 text-[var(--pl-text-secondary)]">
                      {t.deliveryCommitCleanNote}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-1.5">
                        {status.uncommittedFiles.slice(0, 8).map((f) => (
                          <span
                            key={f.path}
                            className="caption-5 inline-flex items-center gap-1 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0.5 font-mono text-[var(--pl-text-primary)]"
                          >
                            <span className="text-[var(--pl-text-faint)]">{f.status}</span>
                            <span>{f.path}</span>
                          </span>
                        ))}
                        {status.uncommittedFiles.length > 8 && (
                          <span className="caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0.5 text-[var(--pl-text-muted)]">
                            +{status.uncommittedFiles.length - 8} {t.deliveryMoreFilesSuffix}
                          </span>
                        )}
                      </div>

                      <div>
                        <label className="caption-4 mb-1 block text-[var(--pl-text-secondary)]">
                          {t.deliveryCommitMessageLabel}
                        </label>
                        <textarea
                          rows={4}
                          value={commitMessage}
                          onChange={(e) => setCommitMessage(e.target.value)}
                          className="workbench-scroll w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 font-mono text-xs text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                        />
                      </div>

                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={committing || !commitMessage.trim()}
                          onClick={() => void handleCommitLocal()}
                          className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3.5 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {committing ? (
                            <RefreshIcon className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckIcon className="h-3.5 w-3.5" />
                          )}
                          {committing ? t.deliveryCommitSubmittingBtn : t.deliveryCommitSubmitBtn}
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              )}
            </>
          ) : null}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--pl-border)] bg-[var(--pl-surface)] px-6 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!status}
              onClick={() => void handleCopySummary()}
              className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] disabled:opacity-50"
            >
              <CopyIcon className="h-3.5 w-3.5" />
              {t.deliveryCopySummaryBtn}
            </button>
            {canWrite &&
              status &&
              status.aheadCommitCount > 0 &&
              status.uncommittedFiles.length === 0 && (
                <button
                  type="button"
                  disabled={rebasing}
                  onClick={() => void handleStartNextRound()}
                  className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-3 py-1.5 text-[var(--pl-badge-success-text)] hover:border-[var(--pl-badge-success-dot)] disabled:opacity-50"
                >
                  <RefreshIcon className={`h-3.5 w-3.5 ${rebasing ? "animate-spin" : ""}`} />
                  {t.deliveryNextRoundBtn}
                </button>
              )}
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
