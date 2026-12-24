import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { useDialogFocus } from "../dialogFocus";
import { UnsavedPrompt, useLeaveGuard, useUnsaved } from "../drafts";
import { type Locale, MESSAGES, type Messages } from "../i18n";
import { ask, reasonOf } from "../service";
import { fill } from "../statusLines";
import type {
  CompiledContextPacket,
  ContextDriftPolicy,
  ContextSyncIssue,
  ProjectContextConfig,
  ProjectContextSnapshot,
} from "../types";
import { AlertTriangleIcon, CheckIcon, CopyIcon, LayersIcon, RefreshIcon, XIcon } from "./Icons";
import { JournalPanel } from "./JournalPanel";

export interface ContextModalProps {
  open: boolean;
  onClose: () => void;
  apiBase: string;
  mode: { demo: boolean; readonly: boolean };
  locale: Locale;
  nodes: Array<{ id: string; title: string }>;
  /** Changes whenever the project does. */
  refreshKey: unknown;
  onSelectNode: (nodeId: string) => void;
  onCopyText: (text: string) => Promise<boolean>;
  onRefreshState: () => void;
  onToast: (kind: "success" | "error", text: string) => void;
}

type ContextTab = "findings" | "journal" | "packet";

const SETTINGS = ["autoInjectOnDispatch", "tokenBudget", "driftPolicy"] as const;
const TOKEN_BUDGETS = [1500, 2400, 4000, 6000];
const SELECT =
  "caption-4 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none disabled:opacity-60";

const Findings: React.FC<{
  issues: ContextSyncIssue[];
  nodes: ContextModalProps["nodes"];
  locale: Locale;
  onOpenNode: (nodeId: string) => void;
}> = ({ issues, nodes, locale, onOpenNode }) => {
  const t = MESSAGES[locale];
  if (issues.length === 0) {
    return (
      <p className="caption-4 flex items-center gap-2 text-[var(--pl-badge-success-text)]">
        <CheckIcon className="h-4 w-4 shrink-0" />
        {t.contextNoFindings}
      </p>
    );
  }
  return (
    <ul className="space-y-2">
      {issues.map(({ id, title, remediation, severity, nodeIds }) => (
        <li
          key={id}
          className="flex items-start gap-2.5 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-3"
        >
          <AlertTriangleIcon
            className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
              severity === "high"
                ? "text-[var(--pl-badge-danger-text)]"
                : "text-[var(--pl-badge-warn-text)]"
            }`}
          />
          <div className="min-w-0 space-y-1">
            <p className="caption-4 font-semibold text-[var(--pl-text-primary)]">
              {title}{" "}
              {severity === "high" && (
                <span className="caption-5 ml-1 rounded-full border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-2 whitespace-nowrap text-[var(--pl-badge-danger-text)]">
                  {t.contextSerious}
                </span>
              )}
            </p>
            <p className="caption-5 break-words text-[var(--pl-text-secondary)]">{remediation}</p>
            {nodeIds.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {nodeIds.map((nodeId) => (
                  <button
                    key={nodeId}
                    type="button"
                    onClick={() => onOpenNode(nodeId)}
                    className="motion-surface caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  >
                    {nodes.find((node) => node.id === nodeId)?.title ?? nodeId}
                  </button>
                ))}
              </div>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
};

const Settings: React.FC<{
  config: ProjectContextConfig;
  isLocked: boolean;
  onChange: (config: ProjectContextConfig) => void;
  t: Messages;
}> = ({ config, isLocked, onChange, t }) => (
  <div className="space-y-3">
    <label className="caption-4 flex cursor-pointer items-center gap-2 text-[var(--pl-text-primary)]">
      <input
        type="checkbox"
        disabled={isLocked}
        checked={config.autoInjectOnDispatch}
        onChange={(e) => onChange({ ...config, autoInjectOnDispatch: e.target.checked })}
        className="h-4 w-4 shrink-0 accent-[var(--pl-accent)]"
      />
      {t.contextAutoInjectLabel}
    </label>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <label className="caption-5 space-y-1 text-[var(--pl-text-secondary)]">
        <span className="block">{t.contextTokenBudgetLabel}</span>
        <select
          disabled={isLocked}
          value={config.tokenBudget}
          onChange={(e) => onChange({ ...config, tokenBudget: Number(e.target.value) })}
          className={`${SELECT} w-full`}
        >
          {[...new Set([...TOKEN_BUDGETS, config.tokenBudget])].map((budget) => (
            <option key={budget} value={budget}>
              {budget}
            </option>
          ))}
        </select>
      </label>
      <label className="caption-5 space-y-1 text-[var(--pl-text-secondary)]">
        <span className="block">{t.contextDriftPolicyLabel}</span>
        <select
          disabled={isLocked}
          value={config.driftPolicy}
          onChange={(e) =>
            onChange({ ...config, driftPolicy: e.target.value as ContextDriftPolicy })
          }
          className={`${SELECT} w-full`}
        >
          <option value="warn">{t.contextDriftPolicyWarn}</option>
          <option value="block">{t.contextDriftPolicyBlock}</option>
        </select>
      </label>
    </div>
  </div>
);

export const ContextModal: React.FC<ContextModalProps> = ({
  open,
  onClose,
  apiBase,
  mode,
  locale,
  nodes,
  refreshKey,
  onSelectNode,
  onCopyText,
  onRefreshState,
  onToast,
}) => {
  const t = MESSAGES[locale];
  const [tab, setTab] = useState<ContextTab>("findings");
  const [data, setData] = useState<ProjectContextSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Empty for a new request. */
  const [targetNodeId, setTargetNodeId] = useState("");
  const [targetPacket, setTargetPacket] = useState<CompiledContextPacket | null>(null);
  const [draft, setDraft] = useState<ProjectContextConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [hasUnsavedReason, setHasUnsavedReason] = useState(false);

  const dialog = useDialogFocus<HTMLDivElement>(open);

  const packet = targetNodeId ? targetPacket : data?.compiledPacket;
  const settingsChanged =
    data !== null && draft !== null && SETTINGS.some((key) => draft[key] !== data.config[key]);
  const dirty = open && (hasUnsavedReason || settingsChanged);
  useUnsaved(dirty);
  const leaving = useLeaveGuard(() => dirty);
  const requestClose = useCallback(
    (nodeId?: string) =>
      leaving.guard(() => {
        if (nodeId) onSelectNode(nodeId);
        onClose();
      }),
    [leaving.guard, onSelectNode, onClose],
  );

  const canWrite = !mode.demo && !mode.readonly;
  // Saving over a file that cannot be read would wipe the rules in it.
  const canSaveConfig = canWrite && !data?.config.loadError;

  /** Shows the answer unless something else is asked for by then. */
  const read = useCallback(
    (nodeId: string, show: (next: ProjectContextSnapshot) => void) => {
      let isLate = false;
      const query = nodeId ? `?targetNodeId=${encodeURIComponent(nodeId)}` : "";
      setError(null);
      ask<ProjectContextSnapshot>({ apiBase, locale }, `/api/context${query}`).then(
        (next) => {
          if (!isLate) show(next);
        },
        (err: unknown) => {
          if (!isLate) setError(reasonOf(err));
        },
      );
      return () => {
        isLate = true;
      };
    },
    [apiBase, locale],
  );

  useEffect(() => {
    if (!open) return;
    setTab("findings");
    setTargetNodeId("");
    setDraft(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return read("", (next) => {
      setData(next);
      // Switching the language reads again, but must not reset what is being edited.
      setDraft((before) => before ?? next.config);
    });
  }, [open, read]);

  useEffect(() => {
    setTargetPacket(null);
    if (!open || !targetNodeId) return;
    return read(targetNodeId, (next) => setTargetPacket(next.compiledPacket));
  }, [open, read, targetNodeId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") requestClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, requestClose]);

  if (!open) return null;

  const handleSave = async () => {
    if (!draft || !canSaveConfig || saving) return;
    setSaving(true);
    setError(null);
    try {
      // Only the settings are edited here; everything else goes back as it is now.
      const { autoInjectOnDispatch, tokenBudget, driftPolicy } = draft;
      const target = { apiBase, locale };
      const { config } = await ask<ProjectContextSnapshot>(target, "/api/context");
      const next = await ask<ProjectContextSnapshot>(target, "/api/context", {
        ...config,
        ...{ autoInjectOnDispatch, tokenBudget, driftPolicy },
      });
      setData(next);
      setDraft(next.config);
      onRefreshState();
      onToast("success", t.contextSavedToast);
    } catch (err: unknown) {
      const message = `${t.saveFailedPrefix}${reasonOf(err)}`;
      setError(message);
      onToast("error", message);
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (packet && (await onCopyText(packet.markdown))) onToast("success", t.hookCopied);
  };

  const tabs: Array<{ id: ContextTab; label: string; count?: number }> = [
    { id: "findings", label: t.contextTabFindings, count: data?.health.issues.length },
    { id: "journal", label: t.contextTabJournal },
    { id: "packet", label: t.contextTabPacket },
  ];

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="context-modal-title"
      onClick={() => requestClose()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="motion-modal flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-primary)]">
              <LayersIcon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2
                id="context-modal-title"
                className="title-4 font-semibold text-[var(--pl-text-primary)]"
              >
                {t.contextTitle}
              </h2>
              <p className="caption-5 mt-0.5 text-[var(--pl-text-muted)]">{t.contextSubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => requestClose()}
            aria-label={t.homeClosePanel}
            className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-[var(--pl-border)] px-5 pb-3">
          <div
            role="tablist"
            className="inline-flex flex-wrap items-center rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] p-0.5"
          >
            {tabs.map(({ id, label, count = 0 }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`motion-surface caption-4 inline-flex items-center gap-1.5 rounded-lg px-3 py-1 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                  tab === id
                    ? "bg-[var(--pl-surface-elevated)] font-semibold text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                    : "text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                }`}
              >
                {label}
                {count > 0 && (
                  <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 font-mono text-[var(--pl-text-secondary)] tabular-nums">
                    {count}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="workbench-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div className="caption-4 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 text-[var(--pl-badge-danger-text)]">
              {error}
            </div>
          )}

          {/* Stays mounted behind the other tabs, so switching does not drop typed text. */}
          <div hidden={tab !== "journal"}>
            <JournalPanel
              apiBase={apiBase}
              locale={locale}
              canWrite={canWrite}
              nodes={nodes}
              refreshKey={refreshKey}
              onOpenNode={requestClose}
              onCopyText={onCopyText}
              onToast={onToast}
              onUnsavedChange={setHasUnsavedReason}
            />
          </div>

          {tab !== "journal" && !data && !error && (
            <div className="space-y-2">
              <div className="skeleton-block h-16 rounded-xl" />
              <div className="skeleton-block h-16 rounded-xl" />
              <div className="skeleton-block h-32 rounded-xl" />
            </div>
          )}

          {tab === "findings" && data && (
            <Findings
              issues={data.health.issues}
              nodes={nodes}
              locale={locale}
              onOpenNode={requestClose}
            />
          )}
          {tab === "findings" && data && draft && (
            <section className="space-y-3 border-t border-[var(--pl-border)] pt-4">
              <h3 className="caption-3 font-semibold text-[var(--pl-text-primary)]">
                {t.contextSettingsTitle}
              </h3>
              {(data.config.loadError || !canWrite) && (
                <p className="caption-5 text-[var(--pl-text-muted)]">
                  {canWrite ? t.contextRulesUnreadable : t.contextReadonlyNote}
                </p>
              )}
              <Settings
                config={draft}
                isLocked={!canSaveConfig || saving}
                onChange={setDraft}
                t={t}
              />
              {settingsChanged && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave()}
                    className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3.5 py-1.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:opacity-50"
                  >
                    {saving && <RefreshIcon className="h-3.5 w-3.5 animate-spin" />}
                    {saving ? t.contextSavingBtn : t.contextSaveBtn}
                  </button>
                </div>
              )}
            </section>
          )}

          {tab === "packet" && data && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="caption-4 flex min-w-0 flex-wrap items-center gap-2 text-[var(--pl-text-secondary)]">
                  {t.contextTargetLabel}
                  <select
                    value={targetNodeId}
                    onChange={(e) => setTargetNodeId(e.target.value)}
                    className={`${SELECT} max-w-full`}
                  >
                    <option value="">{t.contextTargetNew}</option>
                    {nodes.map(({ id, title }) => (
                      <option key={id} value={id}>
                        {title}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  disabled={!packet}
                  onClick={() => void handleCopy()}
                  className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:opacity-50"
                >
                  <CopyIcon className="h-3.5 w-3.5" />
                  {t.homelessCopyBtn}
                </button>
              </div>
              {packet && (
                <>
                  <pre className="workbench-scroll max-h-[50vh] overflow-auto rounded-xl border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)] p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-[#E5E5E5]">
                    {packet.markdown}
                  </pre>
                  <p className="caption-5 text-[var(--pl-text-muted)] tabular-nums">
                    {fill(packet.truncated ? t.contextSizeCut : t.contextSize, {
                      n: packet.estimatedTokens,
                      max: packet.budgetTokens,
                    })}
                  </p>
                </>
              )}
              {!packet && !error && <div className="skeleton-block h-32 rounded-xl" />}
            </>
          )}
        </div>

        {leaving.asking && (
          <UnsavedPrompt
            t={t}
            onKeep={() => {
              leaving.keep();
              if (settingsChanged) setTab("findings");
            }}
            onDiscard={leaving.discard}
          />
        )}
      </div>
    </div>
  );
};
