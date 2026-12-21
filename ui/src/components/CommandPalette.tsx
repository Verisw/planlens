import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getDemoNodeTitle, getHumanStateLabel, type Locale, MESSAGES } from "../i18n";
import type { StudioTheme } from "../theme";
import {
  type FleetServerStatus,
  HUMAN_STATE_META,
  type HumanNodeState,
  type ReconciledNode,
} from "../types";
import {
  ActivityIcon,
  ArrowRightIcon,
  CopyIcon,
  LayersIcon,
  MoonIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparklesIcon,
  SunIcon,
} from "./Icons";

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  nodes: ReconciledNode[];
  effectiveStates: Map<string, HumanNodeState>;
  fleet: FleetServerStatus[];
  activeWorkspaceId: string | null;
  viewMode: "fleet" | "map" | "focus";
  theme: StudioTheme;
  locale: Locale;
  isDemo: boolean;
  canMutate: boolean;
  onSelectNode: (nodeId: string) => void;
  onSelectWorkspace: (workspaceId: string) => void;
  onChangeViewMode: (mode: "fleet" | "map" | "focus") => void;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onOpenNewRequest?: () => void;
  onOpenDelivery?: () => void;
  onCopyPrompt?: () => void;
  onJumpNextAttention?: () => void;
}

interface PaletteItem {
  id: string;
  group: "actions" | "nodes" | "workspaces";
  label: string;
  sublabel?: string;
  shortcut?: string;
  dotColor?: string;
  icon?: React.ReactNode;
  activeBadge?: string;
  onSelect: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  onClose,
  nodes,
  effectiveStates,
  fleet,
  activeWorkspaceId,
  viewMode,
  theme,
  locale,
  isDemo,
  canMutate,
  onSelectNode,
  onSelectWorkspace,
  onChangeViewMode,
  onToggleTheme,
  onToggleLocale,
  onOpenNewRequest,
  onOpenDelivery,
  onCopyPrompt,
  onJumpNextAttention,
}) => {
  const t = MESSAGES[locale];
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const items: PaletteItem[] = [
      {
        id: "act-fleet",
        group: "actions",
        label: t.cmdPaletteActionFleet,
        sublabel: viewMode === "fleet" ? t.fleetCurrentBadge : undefined,
        shortcut: "1",
        icon: <ActivityIcon className="h-3.5 w-3.5" />,
        onSelect: () => onChangeViewMode("fleet"),
      },
      {
        id: "act-map",
        group: "actions",
        label: t.cmdPaletteActionMap,
        sublabel: viewMode === "map" ? t.fleetCurrentBadge : undefined,
        shortcut: "2",
        icon: <LayersIcon className="h-3.5 w-3.5" />,
        onSelect: () => onChangeViewMode("map"),
      },
      {
        id: "act-focus",
        group: "actions",
        label: t.cmdPaletteActionFocus,
        sublabel: viewMode === "focus" ? t.fleetCurrentBadge : undefined,
        shortcut: "3",
        icon: <SparklesIcon className="h-3.5 w-3.5" />,
        onSelect: () => onChangeViewMode("focus"),
      },
      {
        id: "act-theme",
        group: "actions",
        label: t.cmdPaletteActionTheme,
        sublabel: theme === "dark" ? t.themeNameDark : t.themeNameLight,
        icon:
          theme === "dark" ? (
            <SunIcon className="h-3.5 w-3.5" />
          ) : (
            <MoonIcon className="h-3.5 w-3.5" />
          ),
        onSelect: onToggleTheme,
      },
      {
        id: "act-lang",
        group: "actions",
        label: t.cmdPaletteActionLang,
        sublabel: locale === "zh" ? "中文" : "EN",
        onSelect: onToggleLocale,
      },
    ];

    if (onJumpNextAttention) {
      items.push({
        id: "act-next",
        group: "actions",
        label: t.cmdPaletteActionNextAttention,
        shortcut: "]",
        icon: <ArrowRightIcon className="h-3.5 w-3.5" />,
        onSelect: onJumpNextAttention,
      });
    }

    if (canMutate && onOpenNewRequest) {
      items.push({
        id: "act-new-req",
        group: "actions",
        label: t.cmdPaletteActionNewReq,
        icon: <PlusIcon className="h-3.5 w-3.5" />,
        onSelect: onOpenNewRequest,
      });
    }

    if (onOpenDelivery) {
      items.push({
        id: "act-delivery",
        group: "actions",
        label: t.cmdPaletteActionDelivery,
        icon: <ShieldCheckIcon className="h-3.5 w-3.5" />,
        onSelect: onOpenDelivery,
      });
    }

    if (onCopyPrompt) {
      items.push({
        id: "act-copy",
        group: "actions",
        label: t.cmdPaletteActionCopyPrompt,
        icon: <CopyIcon className="h-3.5 w-3.5" />,
        onSelect: onCopyPrompt,
      });
    }

    for (const node of nodes) {
      const st = effectiveStates.get(node.id) ?? node.humanState;
      const meta = HUMAN_STATE_META[st];
      const hasImpl = node.matchedFiles.length > 0 || node.latestEvidence !== null;
      items.push({
        id: `node-${node.id}`,
        group: "nodes",
        label: getDemoNodeTitle(node.id, node.title, isDemo, locale),
        sublabel: node.id,
        dotColor: meta.dotColor,
        activeBadge: getHumanStateLabel(st, locale, hasImpl),
        onSelect: () => {
          onSelectNode(node.id);
          if (viewMode === "fleet") onChangeViewMode("map");
        },
      });
    }

    for (const ws of fleet) {
      items.push({
        id: `ws-${ws.workspaceId}`,
        group: "workspaces",
        label: ws.blueprintTitle || ws.name,
        sublabel: ws.branch ? `${ws.branch} · :${ws.port}` : `:${ws.port}`,
        activeBadge:
          ws.workspaceId === activeWorkspaceId
            ? t.fleetCurrentBadge
            : ws.attentionCount > 0
              ? `${ws.attentionCount} ${t.fleetNeedsAttentionSuffix}`
              : undefined,
        dotColor:
          ws.attentionCount > 0 ? "var(--pl-badge-warn-dot)" : "var(--pl-badge-success-dot)",
        onSelect: () => onSelectWorkspace(ws.workspaceId),
      });
    }

    return items;
  }, [
    t,
    viewMode,
    theme,
    locale,
    nodes,
    effectiveStates,
    fleet,
    activeWorkspaceId,
    isDemo,
    canMutate,
    onSelectNode,
    onSelectWorkspace,
    onChangeViewMode,
    onToggleTheme,
    onToggleLocale,
    onOpenNewRequest,
    onOpenDelivery,
    onCopyPrompt,
    onJumpNextAttention,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.sublabel?.toLowerCase().includes(q) ?? false) ||
        (item.activeBadge?.toLowerCase().includes(q) ?? false),
    );
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) =>
          filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
        );
      } else if (e.key === "Enter" && filtered[activeIndex]) {
        e.preventDefault();
        const chosen = filtered[activeIndex]!;
        onClose();
        chosen.onSelect();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, filtered, activeIndex, onClose]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (!open) return null;

  const groups: Array<{
    key: PaletteItem["group"];
    title: string;
    items: Array<{ item: PaletteItem; flatIndex: number }>;
  }> = [
    { key: "actions", title: t.cmdPaletteGroupActions, items: [] },
    { key: "nodes", title: t.cmdPaletteGroupNodes, items: [] },
    { key: "workspaces", title: t.cmdPaletteGroupWorkspaces, items: [] },
  ];

  filtered.forEach((item, flatIndex) => {
    const bucket = groups.find((g) => g.key === item.group);
    if (bucket) bucket.items.push({ item, flatIndex });
  });

  return (
    <div
      className="motion-backdrop fixed inset-0 z-50 flex items-start justify-center bg-[var(--pl-backdrop)] px-4 pt-20 pb-8 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t.cmdPaletteOpenLabel}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="motion-modal w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
      >
        <div className="flex items-center gap-3 border-b border-[var(--pl-border)] px-4 py-3.5">
          <SearchIcon className="h-4 w-4 shrink-0 text-[var(--pl-text-muted)]" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.cmdPalettePlaceholder}
            className="body-6 w-full bg-transparent text-[var(--pl-text-primary)] placeholder:text-[var(--pl-text-faint)] focus:outline-none"
          />
          <kbd className="caption-5 shrink-0 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 font-mono text-[var(--pl-text-muted)]">
            Esc
          </kbd>
        </div>

        <div ref={listRef} className="workbench-scroll max-h-80 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="caption-5 py-10 text-center text-[var(--pl-text-muted)]">
              {t.cmdPaletteEmpty}
            </div>
          ) : (
            <div className="space-y-3">
              {groups
                .filter((g) => g.items.length > 0)
                .map((group) => (
                  <div key={group.key}>
                    <div className="caption-4 px-2.5 pb-1 text-[var(--pl-text-faint)]">
                      {group.title}
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map(({ item, flatIndex }) => {
                        const isActive = flatIndex === activeIndex;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            data-palette-index={flatIndex}
                            onMouseEnter={() => setActiveIndex(flatIndex)}
                            onClick={() => {
                              onClose();
                              item.onSelect();
                            }}
                            className={`motion-surface flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left focus:outline-none ${
                              isActive
                                ? "bg-[var(--pl-surface-hover)] text-[var(--pl-text-primary)]"
                                : "text-[var(--pl-text-secondary)] hover:bg-[var(--pl-surface-hover)]"
                            }`}
                          >
                            <span className="flex min-w-0 items-center gap-2.5">
                              {item.dotColor ? (
                                <span
                                  className="inline-block h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: item.dotColor }}
                                />
                              ) : (
                                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-muted)]">
                                  {item.icon ?? <ArrowRightIcon className="h-3 w-3" />}
                                </span>
                              )}
                              <span className="min-w-0">
                                <span className="body-5 block truncate text-[var(--pl-text-primary)]">
                                  {item.label}
                                </span>
                                {item.sublabel && (
                                  <span className="caption-5 block truncate font-mono text-[var(--pl-text-faint)]">
                                    {item.sublabel}
                                  </span>
                                )}
                              </span>
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              {item.activeBadge && (
                                <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 text-[var(--pl-text-muted)]">
                                  {item.activeBadge}
                                </span>
                              )}
                              {item.shortcut && (
                                <kbd className="caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 font-mono text-[var(--pl-text-muted)]">
                                  {item.shortcut}
                                </kbd>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>

        <div className="caption-5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--pl-border)] bg-[var(--pl-surface)] px-4 py-2 text-[var(--pl-text-faint)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-1.5 py-0 font-mono text-[var(--pl-text-muted)]">
                ↑↓
              </kbd>
              {t.cmdPaletteHintNavigate}
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-1.5 py-0 font-mono text-[var(--pl-text-muted)]">
                ↵
              </kbd>
              {t.cmdPaletteHintSelect}
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="rounded border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-1.5 py-0 font-mono text-[var(--pl-text-muted)]">
                Esc
              </kbd>
              {t.cmdPaletteHintClose}
            </span>
          </div>
          <span className="font-mono text-[var(--pl-text-faint)]">⌘K</span>
        </div>
      </div>
    </div>
  );
};
