export const THEME_STORAGE_KEY = "subsense-theme";

/**
 * Reads saved theme preference from localStorage.
 * Defaults to "light" (Premium Purple & Lavender FinTech theme).
 * @returns {"light" | "dark"}
 */
export function getInitialTheme() {
  try {
    if (typeof window !== "undefined") {
      const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === "light" || saved === "dark") {
        return saved;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return "light";
}

/**
 * Applies theme attributes and color-scheme on the root document element.
 * @param {"light" | "dark"} nextTheme
 */
export function applyThemeToDocument(nextTheme) {
  if (typeof document === "undefined") return;
  const resolved = nextTheme === "dark" ? "dark" : "light";
  const root = document.documentElement;
  root.setAttribute("data-theme", resolved);
  root.classList.remove("theme-light", "theme-dark");
  root.classList.add(`theme-${resolved}`);
  root.style.colorScheme = resolved;

  const metaThemeColor = document.querySelector('meta[name="theme-color"]');
  if (metaThemeColor) {
    metaThemeColor.setAttribute("content", resolved === "dark" ? "#0a0e1a" : "#FFFFFF");
  }
}
