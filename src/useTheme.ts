import { useCallback, useState } from "react";

export type ThemeName = "midnight" | "black";

export const THEMES: { key: ThemeName; label: string }[] = [
  { key: "midnight", label: "Midnight (blue)" },
  { key: "black", label: "Black (black and white)" },
];

export function storedTheme(): ThemeName {
  try {
    const v = localStorage.getItem("theme");
    return THEMES.some((t) => t.key === v) ? (v as ThemeName) : "midnight";
  } catch {
    return "midnight";
  }
}

export function applyTheme(theme: ThemeName) {
  document.documentElement.dataset.theme = theme;
}

/** The colour theme, remembered between runs. */
export function useTheme(): [ThemeName, (theme: ThemeName) => void] {
  const [theme, setState] = useState<ThemeName>(storedTheme);
  const set = useCallback((next: ThemeName) => {
    setState(next);
    applyTheme(next);
    try {
      localStorage.setItem("theme", next);
    } catch {
      /* not saved */
    }
  }, []);
  return [theme, set];
}
