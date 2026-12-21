export type StudioTheme = "dark" | "light";

export const THEME_STORAGE_KEY = "planlens:theme";

export function resolveInitialTheme(stored?: string | null): StudioTheme {
  return stored === "light" ? "light" : "dark";
}

export function loadInitialTheme(): StudioTheme {
  try {
    return resolveInitialTheme(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "dark";
  }
}

export function applyTheme(theme: StudioTheme): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

export function persistTheme(theme: StudioTheme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors (e.g., private browsing restrictions)
  }
}
