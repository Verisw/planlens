import { useEffect, useMemo, useRef, useState } from "react";
import type { Locale } from "./i18n";
import { oneAtATime } from "./oneAtATime";
import { ask } from "./service";
import type { ContextHealthReport, ProjectContextSnapshot } from "./types";

/**
 * The findings of the health check. Working them out costs as much as the whole state, so they are
 * only asked for while something on the screen shows them. A new `refreshKey` means a new state.
 */
export function useContextHealth(options: {
  apiBase: string;
  locale: Locale;
  isShown: boolean;
  refreshKey: unknown;
}): ContextHealthReport | null {
  const { apiBase, locale, isShown, refreshKey } = options;
  const [found, setFound] = useState<{ apiBase: string; health: ContextHealthReport } | null>(null);
  const target = useRef(options);
  target.current = options;
  const read = useMemo(
    () =>
      oneAtATime(async () => {
        const { apiBase, locale } = target.current;
        try {
          const { health } = await ask<ProjectContextSnapshot>({ apiBase, locale }, "/api/context");
          setFound({ apiBase, health });
        } catch {
          // The one from before stays, and what is wrong shows at the top.
        }
      }),
    [],
  );
  useEffect(() => {
    if (isShown && refreshKey) void read();
  }, [read, isShown, refreshKey, apiBase, locale]);
  return found?.apiBase === apiBase ? found.health : null;
}
