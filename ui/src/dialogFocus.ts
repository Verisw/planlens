import { useEffect, useRef } from "react";

/** Takes the focus into a dialog when it opens, and back to where it was when it closes. */
export function useDialogFocus<T extends HTMLElement>(isOpen: boolean) {
  const dialog = useRef<T | null>(null);
  useEffect(() => {
    if (!isOpen) return;
    const before = document.activeElement;
    const target = dialog.current?.querySelector<HTMLElement>("[data-first-focus]");
    (target ?? dialog.current)?.focus({ preventScroll: !target });
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [isOpen]);
  return dialog;
}
