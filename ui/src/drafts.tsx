import type React from "react";
import { useEffect, useId, useState } from "react";
import type { Messages } from "./i18n";

// Every box holding text that is not saved yet registers here, so that whatever
// would throw it away (switching project, closing the page) can ask first.
const unsaved = new Set<string>();
/** Text that outlives the component it was typed in, by what it is about. */
const kept = new Map<string, unknown>();

export const hasUnsavedText = () => unsaved.size > 0 || kept.size > 0;

export const keptDrafts: ReadonlyMap<string, unknown> = kept;

/** For when the owner agreed to lose it, all of it or one. */
export function dropKeptDrafts(key?: string): void {
  if (key === undefined) kept.clear();
  else kept.delete(key);
}

export function useUnsaved(dirty: boolean): void {
  const id = useId();
  useEffect(() => {
    if (!dirty) return;
    unsaved.add(id);
    return () => {
      unsaved.delete(id);
    };
  }, [dirty, id]);
}

/** A draft that is still there when the owner looks at something else and comes back. */
export function useKeptDraft<T>(key: string, isDirty: (draft: T) => boolean) {
  const [draft, setDraft] = useState<T | null>(() => (kept.get(key) as T | undefined) ?? null);
  useEffect(() => {
    if (draft !== null && isDirty(draft)) kept.set(key, draft);
    else kept.delete(key);
  }, [key, draft]);
  return [draft, setDraft] as const;
}

/** Runs an action that loses text only after the owner agrees to lose it. */
export function useLeaveGuard(isDirty: () => boolean) {
  const [pending, setPending] = useState<(() => void) | null>(null);
  return {
    asking: pending !== null,
    guard: (action: () => void) => {
      if (isDirty()) setPending(() => action);
      else action();
    },
    keep: () => setPending(null),
    discard: () => {
      setPending(null);
      pending?.();
    },
  };
}

export const UnsavedPrompt: React.FC<{
  t: Messages;
  onKeep: () => void;
  onDiscard: () => void;
}> = ({ t, onKeep, onDiscard }) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onKeep();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onKeep]);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"
      onClick={(e) => e.stopPropagation()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={t.unsavedWarn}
        className="w-full max-w-sm space-y-3 rounded-xl border border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface-elevated)] p-4 shadow-[var(--pl-shadow-modal)]"
      >
        <p className="caption-4 text-[var(--pl-text-primary)]">{t.unsavedWarn}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onDiscard}
            className="motion-surface button-xsm rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            {t.unsavedDiscard}
          </button>
          <button
            type="button"
            ref={(el) => el?.focus()}
            onClick={onKeep}
            className="motion-surface button-xsm rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-1.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            {t.unsavedKeep}
          </button>
        </div>
      </div>
    </div>
  );
};
