import type React from "react";
import { useDialogFocus } from "../dialogFocus";
import { XIcon } from "./Icons";

/**
 * Details over the right part of the page; on a narrow screen it covers all of it. The header stays
 * free, because saving happens there. Escape is handled by the page, which knows what lies on top.
 *
 * <SidePanel label={title} closeLabel={t.homeClosePanel} onClose={close}>…</SidePanel>
 */
export const SidePanel: React.FC<{
  label: string;
  closeLabel: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ label, closeLabel, onClose, children }) => {
  const panel = useDialogFocus<HTMLElement>(true);
  return (
    <div className="absolute inset-0 z-30 flex justify-end">
      <div
        aria-hidden="true"
        className="motion-backdrop absolute inset-0 bg-[var(--pl-backdrop)]"
        onClick={onClose}
      />
      <section
        ref={panel}
        role="dialog"
        aria-label={label}
        tabIndex={-1}
        className="motion-panel relative flex h-full w-full max-w-3xl flex-col border-l border-[var(--pl-border-strong)] bg-[var(--pl-canvas)] shadow-[var(--pl-shadow-modal)] focus:outline-none"
      >
        <div className="flex shrink-0 justify-end px-4 pt-2.5">
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            title={closeLabel}
            className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 px-4 pt-1.5 pb-4">{children}</div>
      </section>
    </div>
  );
};
