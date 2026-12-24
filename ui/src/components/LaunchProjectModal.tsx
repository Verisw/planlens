import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDialogFocus } from "../dialogFocus";
import { UnsavedPrompt, useLeaveGuard, useUnsaved } from "../drafts";
import { type Locale, MESSAGES } from "../i18n";
import { ask, reasonOf } from "../service";
import { fill } from "../statusLines";
import type { OrcaStatusResponse } from "../types";
import { XIcon } from "./Icons";

export interface LaunchProjectModalProps {
  open: boolean;
  onClose: () => void;
  onProjectReady: (params: { workspaceId: string; label: string }) => void;
  locale: Locale;
}

type ModalTab = "attach" | "orca-new" | "local-new";

export const LaunchProjectModal: React.FC<LaunchProjectModalProps> = ({
  open,
  onClose,
  onProjectReady,
  locale,
}) => {
  const t = MESSAGES[locale];
  const [tab, setTab] = useState<ModalTab>("attach");
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<OrcaStatusResponse | null>(null);
  const [search, setSearch] = useState("");
  const [attachingPath, setAttachingPath] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialog = useDialogFocus<HTMLDivElement>(open);

  // Local attach form (works standalone without Orca)
  const [localAttachPath, setLocalAttachPath] = useState("");
  const [browsingFor, setBrowsingFor] = useState<"attach" | "parent" | null>(null);
  const [browseNotice, setBrowseNotice] = useState<string | null>(null);

  // Orca new worktree form
  const [repoId, setRepoId] = useState("");
  const [wtName, setWtName] = useState("");
  const [wtGoal, setWtGoal] = useState("");
  const [wtAgent, setWtAgent] = useState("");
  const [wtModel, setWtModel] = useState("");
  const [wtCustomModel, setWtCustomModel] = useState(false);
  const [wtPrompt, setWtPrompt] = useState("");

  // Local folder form
  const [parentDir, setParentDir] = useState("");
  const [folderName, setFolderName] = useState("");
  const [localTitle, setLocalTitle] = useState("");
  const [localGoal, setLocalGoal] = useState("");

  // Read through a ref, so that switching language does not clear the forms.
  const localeRef = useRef(locale);
  localeRef.current = locale;
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setSearch("");
    setLocalAttachPath("");
    setBrowsingFor(null);
    setBrowseNotice(null);
    setWtName("");
    setWtGoal("");
    setWtAgent("");
    setWtModel("");
    setWtCustomModel(false);
    setWtPrompt("");
    setFolderName("");
    setLocalTitle("");
    setLocalGoal("");

    ask<OrcaStatusResponse>({ locale: localeRef.current }, "/api/orca/status")
      .then((data) => {
        if (cancelled) return;
        setStatus(data);
        if (data.repos.length > 0) {
          setRepoId((prev) => prev || data.repos[0]!.id);
        }
        if (data.defaultParentDir) {
          setParentDir((prev) => prev || data.defaultParentDir!);
        }
        setTab("attach");
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(reasonOf(err));
          setTab("attach");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const dirty =
    open &&
    [wtName, wtGoal, wtPrompt, folderName, localTitle, localGoal, localAttachPath].some(
      (value) => value.trim() !== "",
    );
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

  const filteredWorktrees = useMemo(() => {
    const list = status?.worktrees ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (w) =>
        w.displayName.toLowerCase().includes(q) ||
        w.branch.toLowerCase().includes(q) ||
        w.path.toLowerCase().includes(q),
    );
  }, [status, search]);

  if (!open) return null;

  const handleAttach = async (wtPath: string, label: string) => {
    if (attachingPath) return;
    setAttachingPath(wtPath);
    setError(null);
    try {
      const data = await ask<{ workspaceId: string; label?: string }>(
        { locale },
        "/api/projects/attach",
        { path: wtPath },
      );
      onProjectReady({ workspaceId: data.workspaceId, label: data.label || label });
      onClose();
    } catch (err: unknown) {
      setError(reasonOf(err));
    } finally {
      setAttachingPath(null);
    }
  };

  const handleBrowseFolder = async (target: "attach" | "parent") => {
    if (browsingFor) return;
    setBrowsingFor(target);
    setBrowseNotice(null);
    setError(null);
    try {
      const data = await ask<{ path: string | null; supported?: boolean }>(
        { locale },
        "/api/projects/browse",
        {},
      );
      if (data.path) {
        if (target === "attach") {
          setLocalAttachPath(data.path);
        } else {
          setParentDir(data.path);
        }
      } else if (data.supported === false) {
        setBrowseNotice(t.launchLocalBrowseUnsupported);
      }
    } catch (err: unknown) {
      setError(reasonOf(err));
    } finally {
      setBrowsingFor(null);
    }
  };

  const handleAttachLocalPath = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = localAttachPath.trim();
    if (!trimmed || attachingPath) return;
    const label =
      trimmed
        .replace(/[\\/]+$/, "")
        .split(/[\\/]/)
        .pop() || trimmed;
    void handleAttach(trimmed, label);
  };

  const handleCreateOrca = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !repoId || !wtName.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const { workspaceId } = await ask<{ workspaceId: string }>(
        { locale },
        "/api/projects/create",
        {
          mode: "orca-worktree",
          locale,
          repoId,
          name: wtName.trim(),
          ...(wtGoal.trim() ? { goal: wtGoal.trim() } : {}),
          ...(wtAgent ? { agent: wtAgent } : {}),
          ...(wtAgent && wtModel.trim() ? { model: wtModel.trim() } : {}),
          ...(wtPrompt.trim() ? { initialPrompt: wtPrompt.trim() } : {}),
        },
      );
      onProjectReady({ workspaceId, label: wtName.trim() });
      onClose();
    } catch (err: unknown) {
      setError(reasonOf(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateLocal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || !parentDir.trim() || !folderName.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const label = localTitle.trim() || folderName.trim();
      const { workspaceId } = await ask<{ workspaceId: string }>(
        { locale },
        "/api/projects/create",
        {
          mode: "local-folder",
          parentDir: parentDir.trim(),
          name: folderName.trim(),
          title: label,
          ...(localGoal.trim() ? { goal: localGoal.trim() } : {}),
        },
      );
      onProjectReady({ workspaceId, label });
      onClose();
    } catch (err: unknown) {
      setError(reasonOf(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      ref={dialog}
      tabIndex={-1}
      className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-labelledby="launch-project-modal-title"
      onClick={requestClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="motion-modal w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--pl-border)] px-6 py-4">
          <div>
            <h2
              id="launch-project-modal-title"
              className="title-3 font-semibold text-[var(--pl-text-primary)]"
            >
              {t.launchModalTitle}
            </h2>
            <p className="caption-5 mt-0.5 text-[var(--pl-text-muted)]">{t.launchModalSubtitle}</p>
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

        {/* 3-Tab Switcher */}
        <div className="border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-6 py-2.5">
          <div className="inline-flex items-center gap-1 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] p-0.5">
            {(
              [
                { id: "attach", label: t.launchTabOrcaAttach },
                { id: "orca-new", label: t.launchTabOrcaNew },
                { id: "local-new", label: t.launchTabLocalNew },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setError(null);
                }}
                className={`motion-surface caption-4 rounded-lg px-3 py-1 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                  tab === item.id
                    ? "bg-[var(--pl-surface-elevated)] font-semibold text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                    : "text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="workbench-scroll max-h-[68vh] overflow-y-auto px-6 py-4">
          {error && (
            <div className="caption-4 mb-3 rounded-lg border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-3 py-2 text-[var(--pl-badge-danger-text)]">
              {error}
            </div>
          )}

          {loading ? (
            <div className="space-y-2 py-4">
              <div className="skeleton-block h-10 w-full rounded-lg" />
              <div className="skeleton-block h-16 w-full rounded-xl" />
              <div className="skeleton-block h-16 w-full rounded-xl" />
            </div>
          ) : tab === "attach" ? (
            <div className="space-y-4">
              {/* Standalone local folder attach (works with or without Orca) */}
              <form
                onSubmit={handleAttachLocalPath}
                className="space-y-2.5 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4"
              >
                <div>
                  <h3 className="caption-3 font-semibold text-[var(--pl-text-primary)]">
                    {t.launchLocalAttachTitle}
                  </h3>
                  <p className="caption-5 mt-0.5 text-[var(--pl-text-muted)]">
                    {t.launchLocalAttachDesc}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={localAttachPath}
                    onChange={(e) => setLocalAttachPath(e.target.value)}
                    placeholder={t.launchLocalAttachPlaceholder}
                    className="min-w-[200px] flex-1 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 font-mono text-xs text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                  <button
                    type="button"
                    disabled={Boolean(browsingFor) || Boolean(attachingPath)}
                    onClick={() => void handleBrowseFolder("attach")}
                    className="motion-surface button-xsm shrink-0 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2 text-[var(--pl-text-secondary)] whitespace-nowrap hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] disabled:opacity-50"
                  >
                    {browsingFor === "attach" ? t.launchLocalBrowsingBtn : t.launchLocalBrowseBtn}
                  </button>
                  <button
                    type="submit"
                    disabled={!localAttachPath.trim() || Boolean(attachingPath)}
                    className="motion-surface button-xsm shrink-0 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] whitespace-nowrap hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {attachingPath && attachingPath === localAttachPath.trim()
                      ? t.launchOrcaAttachingBtn
                      : t.launchOrcaAttachBtn}
                  </button>
                </div>
                {browseNotice && (
                  <p className="caption-5 text-[var(--pl-badge-warn-text)]">{browseNotice}</p>
                )}
              </form>

              {/* Optional Orca worktree quick-attach */}
              {!status?.available ? (
                <div className="caption-5 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-4 py-3 text-[var(--pl-text-muted)]">
                  {t.launchOrcaUnavailable}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="caption-4 font-semibold text-[var(--pl-text-secondary)]">
                      {t.launchOrcaSectionTitle}
                    </h3>
                  </div>
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t.launchOrcaSearchPlaceholder}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                  {filteredWorktrees.length === 0 ? (
                    <div className="caption-5 py-6 text-center text-[var(--pl-text-muted)]">
                      {t.launchOrcaNoWorktrees}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {filteredWorktrees.map((wt) => {
                        const alreadyIn = Boolean(wt.attachedWorkspaceId);
                        const isBusy = attachingPath === wt.path;
                        return (
                          <div
                            key={wt.id}
                            className="motion-surface flex items-center justify-between gap-3 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] px-4 py-3 hover:border-[var(--pl-border-strong)]"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="title-4 truncate font-semibold text-[var(--pl-text-primary)]">
                                  {wt.displayName}
                                </span>
                                {alreadyIn && (
                                  <span className="caption-4 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-2 py-0 text-[var(--pl-badge-success-text)]">
                                    {t.launchOrcaAttachedBadge}
                                  </span>
                                )}
                                {wt.liveTerminalCount > 0 && (
                                  <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-0 font-mono text-[var(--pl-text-muted)] tabular-nums">
                                    {fill(t.orcaTerminalsOpen, { n: wt.liveTerminalCount })}
                                  </span>
                                )}
                                {wt.liveAgents.map((ag) => (
                                  <span
                                    key={ag}
                                    className="caption-4 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0 text-[var(--pl-badge-info-text)]"
                                  >
                                    {ag}
                                  </span>
                                ))}
                              </div>
                              <div className="caption-5 mt-0.5 truncate font-mono text-[var(--pl-text-faint)]">
                                {wt.path}
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={Boolean(attachingPath)}
                              onClick={() => {
                                if (alreadyIn && wt.attachedWorkspaceId) {
                                  const params = {
                                    workspaceId: wt.attachedWorkspaceId,
                                    label: wt.displayName,
                                  };
                                  leaving.guard(() => {
                                    onProjectReady(params);
                                    onClose();
                                  });
                                } else {
                                  void handleAttach(wt.path, wt.displayName);
                                }
                              }}
                              className={`motion-surface button-xsm shrink-0 rounded-lg border px-3 py-1.5 whitespace-nowrap active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                                alreadyIn
                                  ? "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)]"
                                  : "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)]"
                              }`}
                            >
                              {isBusy
                                ? t.launchOrcaAttachingBtn
                                : alreadyIn
                                  ? t.launchOrcaOpenExistingBtn
                                  : t.launchOrcaAttachBtn}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : tab === "orca-new" ? (
            !status?.available ? (
              <div className="caption-2 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-4 text-[var(--pl-text-secondary)]">
                {t.launchOrcaMissing}
              </div>
            ) : (
              <form
                id="launch-orca-new-form"
                onSubmit={(e) => void handleCreateOrca(e)}
                className="space-y-3"
              >
                <label className="caption-4 block space-y-1.5 text-[var(--pl-text-secondary)]">
                  <span className="block">{t.launchRepoLabel}</span>
                  <select
                    value={repoId}
                    onChange={(e) => setRepoId(e.target.value)}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  >
                    {status.repos.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.displayName} ({r.path})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="caption-4 block space-y-1.5 text-[var(--pl-text-secondary)]">
                  <span className="block">{t.launchWorktreeNameLabel}</span>
                  <input
                    type="text"
                    required
                    value={wtName}
                    onChange={(e) => setWtName(e.target.value)}
                    placeholder={t.launchWorktreeNamePlaceholder}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                </label>
                <label className="caption-4 block space-y-1.5 text-[var(--pl-text-secondary)]">
                  <span className="block">{t.launchProjectGoalLabel}</span>
                  <input
                    type="text"
                    value={wtGoal}
                    onChange={(e) => setWtGoal(e.target.value)}
                    placeholder={t.launchProjectGoalPlaceholder}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                </label>
                <label className="caption-4 block space-y-1.5 text-[var(--pl-text-secondary)]">
                  <span className="block">{t.launchInitialAgentLabel}</span>
                  <select
                    value={wtAgent}
                    onChange={(e) => {
                      setWtAgent(e.target.value);
                      setWtModel("");
                      setWtCustomModel(false);
                    }}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  >
                    <option value="">{t.launchInitialAgentNone}</option>
                    <option value="claude">Claude Code</option>
                    <option value="codex">Codex CLI</option>
                    <option value="antigravity">Antigravity</option>
                  </select>
                </label>
                {wtAgent && (
                  <>
                    <div>
                      <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                        {t.runnerModelLabel}
                      </label>
                      <select
                        value={wtCustomModel ? "__custom__" : wtModel}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === "__custom__") {
                            setWtCustomModel(true);
                            if (
                              (status?.agentModels?.[wtAgent] ?? []).some((m) => m.id === wtModel)
                            ) {
                              setWtModel("");
                            }
                          } else {
                            setWtCustomModel(false);
                            setWtModel(val);
                          }
                        }}
                        aria-label={t.runnerModelLabel}
                        className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                      >
                        <option value="">{t.runnerModelDefaultOption}</option>
                        {(status?.agentModels?.[wtAgent] ?? []).map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                            {m.label !== m.id ? ` (${m.id})` : ""}
                            {m.isDefault ? ` · ${t.runnerModelDefaultBadge}` : ""}
                          </option>
                        ))}
                        <option value="__custom__">{t.runnerModelCustomOption}</option>
                      </select>
                      {wtCustomModel && (
                        <input
                          type="text"
                          value={wtModel}
                          onChange={(e) => setWtModel(e.target.value)}
                          placeholder={t.runnerModelCustomPlaceholder}
                          className="caption-4 mt-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-1.5 font-mono text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                        />
                      )}
                    </div>
                    <label className="caption-4 block space-y-1.5 text-[var(--pl-text-secondary)]">
                      <span className="block">{t.launchInitialPromptLabel}</span>
                      <textarea
                        rows={2}
                        value={wtPrompt}
                        onChange={(e) => setWtPrompt(e.target.value)}
                        placeholder={t.launchInitialPromptPlaceholder}
                        className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                      />
                    </label>
                  </>
                )}
              </form>
            )
          ) : (
            <form
              id="launch-local-new-form"
              onSubmit={(e) => void handleCreateLocal(e)}
              className="space-y-3"
            >
              <div>
                <label
                  htmlFor="launch-parent-dir"
                  className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]"
                >
                  {t.launchParentDirLabel}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="launch-parent-dir"
                    type="text"
                    required
                    value={parentDir}
                    onChange={(e) => setParentDir(e.target.value)}
                    className="min-w-0 flex-1 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 font-mono text-xs text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                  <button
                    type="button"
                    disabled={Boolean(browsingFor)}
                    onClick={() => void handleBrowseFolder("parent")}
                    className="motion-surface button-xsm shrink-0 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2 text-[var(--pl-text-secondary)] whitespace-nowrap hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] disabled:opacity-50"
                  >
                    {browsingFor === "parent" ? t.launchLocalBrowsingBtn : t.launchLocalBrowseBtn}
                  </button>
                </div>
                {browseNotice && (
                  <p className="caption-5 mt-1 text-[var(--pl-badge-warn-text)]">{browseNotice}</p>
                )}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="caption-4 block space-y-1.5 text-[var(--pl-text-secondary)]">
                  <span className="block">{t.launchFolderNameLabel}</span>
                  <input
                    type="text"
                    required
                    value={folderName}
                    onChange={(e) => setFolderName(e.target.value)}
                    placeholder="my-new-tool"
                    className="w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 font-mono text-xs text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                </label>
                <label className="caption-4 block space-y-1.5 text-[var(--pl-text-secondary)]">
                  <span className="block">{t.launchProjectTitleLabel}</span>
                  <input
                    type="text"
                    value={localTitle}
                    onChange={(e) => setLocalTitle(e.target.value)}
                    placeholder={folderName || "My Tool"}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                </label>
              </div>
              <label className="caption-4 block space-y-1.5 text-[var(--pl-text-secondary)]">
                <span className="block">{t.launchProjectGoalLabel}</span>
                <input
                  type="text"
                  value={localGoal}
                  onChange={(e) => setLocalGoal(e.target.value)}
                  placeholder={t.launchProjectGoalPlaceholder}
                  className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                />
              </label>
            </form>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--pl-border)] bg-[var(--pl-surface)] px-6 py-4">
          <button
            type="button"
            onClick={requestClose}
            className="motion-surface button-xsm rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-2 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            {t.cancel}
          </button>
          {tab === "orca-new" && status?.available && (
            <button
              type="submit"
              form="launch-orca-new-form"
              disabled={submitting || !repoId || !wtName.trim()}
              className="motion-surface button-xsm rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? t.launchCreatingBtn : t.launchCreateSubmitBtn}
            </button>
          )}
          {tab === "local-new" && (
            <button
              type="submit"
              form="launch-local-new-form"
              disabled={submitting || !parentDir.trim() || !folderName.trim()}
              className="motion-surface button-xsm rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? t.launchCreatingBtn : t.launchCreateSubmitBtn}
            </button>
          )}
        </div>
      </div>
      {leaving.asking && <UnsavedPrompt t={t} onKeep={leaving.keep} onDiscard={leaving.discard} />}
    </div>
  );
};
