import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { type Locale, MESSAGES } from "../i18n";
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

    fetch("/api/orca/status", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as OrcaStatusResponse;
      })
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
          setError(err instanceof Error ? err.message : t.unknownError);
          setTab("attach");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, t.unknownError]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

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
      const res = await fetch("/api/projects/attach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: wtPath }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { workspaceId: string; label?: string };
      onProjectReady({ workspaceId: data.workspaceId, label: data.label || label });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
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
      const res = await fetch("/api/projects/browse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        path: string | null;
        cancelled?: boolean;
        supported?: boolean;
      };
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
      setError(err instanceof Error ? err.message : t.unknownError);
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
      const res = await fetch("/api/projects/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "orca-worktree",
          repoId,
          name: wtName.trim(),
          ...(wtGoal.trim() ? { goal: wtGoal.trim() } : {}),
          ...(wtAgent ? { agent: wtAgent } : {}),
          ...(wtAgent && wtModel.trim() ? { model: wtModel.trim() } : {}),
          ...(wtPrompt.trim() ? { initialPrompt: wtPrompt.trim() } : {}),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { workspaceId: string };
      onProjectReady({ workspaceId: data.workspaceId, label: wtName.trim() });
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t.unknownError);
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
      const res = await fetch("/api/projects/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "local-folder",
          parentDir: parentDir.trim(),
          name: folderName.trim(),
          title: localTitle.trim() || folderName.trim(),
          ...(localGoal.trim() ? { goal: localGoal.trim() } : {}),
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { workspaceId: string };
      onProjectReady({
        workspaceId: data.workspaceId,
        label: localTitle.trim() || folderName.trim(),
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
      aria-labelledby="launch-project-modal-title"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="motion-modal w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[var(--pl-border)] px-6 py-4">
          <div>
            <div className="flex items-center gap-2">
              <h2
                id="launch-project-modal-title"
                className="title-3 font-semibold text-[var(--pl-text-primary)]"
              >
                {t.launchModalTitle}
              </h2>
              {status?.available && status.appVersion && (
                <span className="caption-4 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-2 py-0 font-mono text-[var(--pl-badge-success-text)]">
                  Orca v{status.appVersion}
                </span>
              )}
            </div>
            <p className="caption-5 mt-0.5 text-[var(--pl-text-muted)]">{t.launchModalSubtitle}</p>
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
                                    {wt.liveTerminalCount} {t.orcaTerminalsSuffix}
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
                                  onProjectReady({
                                    workspaceId: wt.attachedWorkspaceId,
                                    label: wt.displayName,
                                  });
                                  onClose();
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
                {t.launchOrcaUnavailable}
              </div>
            ) : (
              <form
                id="launch-orca-new-form"
                onSubmit={(e) => void handleCreateOrca(e)}
                className="space-y-3"
              >
                <div>
                  <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                    {t.launchRepoLabel}
                  </label>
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
                </div>
                <div>
                  <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                    {t.launchWorktreeNameLabel}
                  </label>
                  <input
                    type="text"
                    required
                    value={wtName}
                    onChange={(e) => setWtName(e.target.value)}
                    placeholder={t.launchWorktreeNamePlaceholder}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                </div>
                <div>
                  <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                    {t.launchProjectGoalLabel}
                  </label>
                  <input
                    type="text"
                    value={wtGoal}
                    onChange={(e) => setWtGoal(e.target.value)}
                    placeholder={t.launchProjectGoalPlaceholder}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                </div>
                <div>
                  <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                    {t.launchInitialAgentLabel}
                  </label>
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
                </div>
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
                    <div>
                      <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                        {t.launchInitialPromptLabel}
                      </label>
                      <textarea
                        rows={2}
                        value={wtPrompt}
                        onChange={(e) => setWtPrompt(e.target.value)}
                        placeholder={t.launchInitialPromptPlaceholder}
                        className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                      />
                    </div>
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
                <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                  {t.launchParentDirLabel}
                </label>
                <div className="flex items-center gap-2">
                  <input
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
                <div>
                  <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                    {t.launchFolderNameLabel}
                  </label>
                  <input
                    type="text"
                    required
                    value={folderName}
                    onChange={(e) => setFolderName(e.target.value)}
                    placeholder="my-new-tool"
                    className="w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 font-mono text-xs text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                </div>
                <div>
                  <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                    {t.launchProjectTitleLabel}
                  </label>
                  <input
                    type="text"
                    value={localTitle}
                    onChange={(e) => setLocalTitle(e.target.value)}
                    placeholder={folderName || "My Tool"}
                    className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                  />
                </div>
              </div>
              <div>
                <label className="caption-4 mb-1.5 block text-[var(--pl-text-secondary)]">
                  {t.launchProjectGoalLabel}
                </label>
                <input
                  type="text"
                  value={localGoal}
                  onChange={(e) => setLocalGoal(e.target.value)}
                  placeholder={t.launchProjectGoalPlaceholder}
                  className="caption-2 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-3 py-2 text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:border-[var(--pl-ring-focus)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                />
              </div>
            </form>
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
    </div>
  );
};
