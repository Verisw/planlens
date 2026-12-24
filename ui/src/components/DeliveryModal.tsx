import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { listNames } from "../../../src/engine/standing.js";
import { useDialogFocus } from "../dialogFocus";
import { UnsavedPrompt, useLeaveGuard, useUnsaved } from "../drafts";
import { changeExamples } from "../exampleChanges";
import { type Locale, MESSAGES } from "../i18n";
import { ask, reasonOf, ServiceError } from "../service";
import { fill } from "../statusLines";
import type { DeliveryStatus } from "../types";
import { AlertTriangleIcon, CheckIcon, CopyIcon, PlayIcon, RefreshIcon, XIcon } from "./Icons";
import { SMALL_BUTTON } from "./JournalPanel";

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
  /** The message as it was filled in, to tell it apart from one the owner rewrote. */
  const [suggestedMessage, setSuggestedMessage] = useState("");
  const wasOpen = useRef(false);
  const dialog = useDialogFocus<HTMLDivElement>(open);
  const [committing, setCommitting] = useState(false);
  const [verifyingAll, setVerifyingAll] = useState(false);
  const [confirmVerifyAll, setConfirmVerifyAll] = useState(false);
  const [checked, setChecked] = useState<{ ran: number; failed: number } | null>(null);
  const [rebasing, setRebasing] = useState(false);
  const [isRunningExamples, setIsRunningExamples] = useState(false);
  /** Why the first click did not commit. The next one does it anyway. */
  const [doubts, setDoubts] = useState<string[] | null>(null);
  /** What has changed since the owner looked at the list. */
  const [newFiles, setNewFiles] = useState<string[]>([]);
  const [keptBase, setKeptBase] = useState<string | null>(null);

  const loadStatus = useCallback(
    async (prefillMessage = false) => {
      setLoading(true);
      setError(null);
      try {
        const data = await ask<DeliveryStatus>({ apiBase, locale }, "/api/delivery/status");
        setStatus(data);
        setDoubts(null);
        setNewFiles([]);
        if (prefillMessage) {
          setCommitMessage(data.suggestedCommitMessage);
          setSuggestedMessage(data.suggestedCommitMessage);
        }
      } catch (err: unknown) {
        setError(reasonOf(err));
      } finally {
        setLoading(false);
      }
    },
    [apiBase, locale],
  );

  useEffect(() => {
    // Switching language reads again but keeps what the owner wrote.
    const justOpened = open && !wasOpen.current;
    wasOpen.current = open;
    if (!open) return;
    if (justOpened) {
      setConfirmVerifyAll(false);
      setChecked(null);
      setKeptBase(null);
    }
    void loadStatus(justOpened);
  }, [open, loadStatus]);

  const dirty = open && commitMessage !== suggestedMessage;
  useUnsaved(dirty);
  const leaving = useLeaveGuard(() => dirty);
  const requestClose = () => leaving.guard(onClose);
  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!open) return null;

  const canWrite = !mode.demo && !mode.readonly;

  const handleRunVerifyAll = async () => {
    if (!canWrite || verifyingAll) return;
    setConfirmVerifyAll(false);
    setVerifyingAll(true);
    setError(null);
    setChecked(null);
    try {
      const data = await ask<{ ranCount: number; failedCount: number }>(
        { apiBase, locale },
        "/api/verify/all",
        {},
      );
      setChecked({ ran: data.ranCount, failed: data.failedCount });
      onRefreshState();
      await loadStatus(false);
    } catch (err: unknown) {
      setError(`${t.checkNotRun}${reasonOf(err)}`);
    } finally {
      setVerifyingAll(false);
    }
  };

  const handleRunExamples = async (ids: string[]) => {
    setIsRunningExamples(true);
    setError(null);
    const { refusal } = await changeExamples({ apiBase, locale }, { action: "run", ids });
    setIsRunningExamples(false);
    onRefreshState();
    await loadStatus(false);
    if (refusal) setError(refusal.text);
  };

  const handleCommitLocal = async () => {
    if (!canWrite || !status || committing || !commitMessage.trim()) return;
    const seen = status.uncommittedFiles.map(({ path }) => path);
    setCommitting(true);
    setError(null);
    setNewFiles([]);
    try {
      const data = await ask<{
        commitSha: string;
        delivery?: DeliveryStatus;
        keptBase?: string;
      }>({ apiBase, locale }, "/api/delivery/commit", {
        message: commitMessage.trim(),
        files: seen,
        locale,
        anyway: doubts !== null,
      });
      setDoubts(null);
      setKeptBase(data.keptBase ?? null);
      onToast("success", `${t.deliveryCommitToastOk} ${data.commitSha.slice(0, 7)}`);
      if (data.delivery) {
        setStatus(data.delivery);
      } else {
        await loadStatus(false);
      }
      onRefreshState();
    } catch (err: unknown) {
      const { doubts: found, files } = err instanceof ServiceError ? err.answer : {};
      if (found) setDoubts(found);
      else if (files) {
        setStatus({ ...status, uncommittedFiles: files });
        setNewFiles(files.map(({ path }) => path).filter((path) => !seen.includes(path)));
      } else setError(reasonOf(err));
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
      await ask({ apiBase, locale }, "/api/scope/rebase", {});
      onToast("success", t.deliveryNextRoundToastOk);
      onRefreshState();
      await loadStatus(false);
    } catch (err: unknown) {
      setError(reasonOf(err));
    } finally {
      setRebasing(false);
    }
  };

  const blockersTotal = status?.blockers.length ?? 0;

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delivery-modal-title"
      onClick={requestClose}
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
            onClick={requestClose}
            aria-label={t.homeClosePanel}
            className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="workbench-scroll max-h-[76vh] space-y-4 overflow-y-auto px-6 py-4">
          {error && (
            <div className="caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 break-words whitespace-pre-line text-[var(--pl-badge-danger-text)]">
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
                    {status.branch || t.detachedHead}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="flex items-center justify-between rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2">
                    <span className="caption-5 text-[var(--pl-text-secondary)]">
                      {t.deliveryCheckDone}
                    </span>
                    <span
                      className={`caption-4 font-mono font-medium tabular-nums ${
                        status.totalNodes > 0 && status.doneCount === status.totalNodes
                          ? "text-[var(--pl-badge-success-text)]"
                          : "text-[var(--pl-badge-warn-text)]"
                      }`}
                    >
                      {status.doneCount}/{status.totalNodes}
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
                {canWrite && status.examplesToRun && status.examplesToRun.length > 0 && (
                  <button
                    type="button"
                    disabled={isRunningExamples}
                    onClick={() => void handleRunExamples(status.examplesToRun ?? [])}
                    className={`${SMALL_BUTTON} mt-2`}
                  >
                    {isRunningExamples ? t.exRunning : t.deliveryRunExamplesBtn}
                  </button>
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
                            ? t.exRunning
                            : `${t.deliveryVerifyAllBtn} (${status.verifiableCount})`}
                        </button>
                        {checked && (
                          <span
                            className={`caption-4 ${
                              checked.failed > 0
                                ? "text-[var(--pl-badge-danger-text)]"
                                : "text-[var(--pl-badge-success-text)]"
                            }`}
                          >
                            {fill(checked.failed > 0 ? t.rerunFailed : t.rerunPassed, {
                              all: checked.ran,
                              n: checked.failed,
                            })}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3 py-2">
                        <span className="caption-4 text-[var(--pl-badge-warn-text)]">
                          {fill(t.rerunAsk, { n: status.verifiableCount })}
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
                            {t.rerunStart}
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
                      {keptBase && (
                        <span className="mt-1 block">
                          {fill(t.deliveryKeptBase, { why: keptBase })}
                        </span>
                      )}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-1.5">
                        {status.uncommittedFiles.slice(0, 8).map((f) => (
                          <span
                            key={f.path}
                            className="caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0.5 font-mono break-all text-[var(--pl-text-primary)]"
                          >
                            {f.path}
                          </span>
                        ))}
                        {status.uncommittedFiles.length > 8 && (
                          <span className="caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0.5 text-[var(--pl-text-muted)]">
                            +{status.uncommittedFiles.length - 8} {t.deliveryMoreFilesSuffix}
                          </span>
                        )}
                      </div>

                      <label className="caption-4 block space-y-1 text-[var(--pl-text-secondary)]">
                        <span className="block">{t.deliveryCommitMessageLabel}</span>
                        <textarea
                          rows={4}
                          value={commitMessage}
                          onChange={(e) => setCommitMessage(e.target.value)}
                          className="workbench-scroll w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 font-mono text-xs text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                        />
                      </label>

                      {doubts && (
                        <div
                          role="alert"
                          className="caption-5 space-y-1 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3 py-2 text-[var(--pl-badge-warn-text)]"
                        >
                          <p>{t.deliveryDoubtsTitle}</p>
                          {doubts.map((doubt) => (
                            <p key={doubt} className="break-words">
                              {doubt}
                            </p>
                          ))}
                        </div>
                      )}

                      {newFiles.length > 0 && (
                        <p
                          role="alert"
                          className="caption-5 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3 py-2 break-words text-[var(--pl-badge-warn-text)]"
                        >
                          {fill(t.deliveryNewFiles, {
                            names: listNames(newFiles, locale === "zh"),
                          })}
                        </p>
                      )}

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
                          {committing
                            ? t.deliveryCommitSubmittingBtn
                            : doubts
                              ? t.deliveryCommitAnywayBtn
                              : t.deliveryCommitSubmitBtn}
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
            onClick={requestClose}
            className="motion-surface button-xsm rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-text-secondary)] hover:text-[var(--pl-text-primary)]"
          >
            {t.done}
          </button>
        </div>
      </div>
      {leaving.asking && <UnsavedPrompt t={t} onKeep={leaving.keep} onDiscard={leaving.discard} />}
    </div>
  );
};
