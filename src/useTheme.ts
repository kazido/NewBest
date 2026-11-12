import { useCallback, useState } from "react";

export type ThemeName = "midnight" | "black" | "light" | "cappuccino" | "mocha" | "rose" | "mint" | "lavender";

export const THEMES: { key: ThemeName; label: string }[] = [
  { key: "midnight", label: "Midnight (blue)" },
  { key: "black", label: "Black (black and white)" },
  { key: "light", label: "Light" },
  { key: "cappuccino", label: "Cappuccino (warm cream)" },
  { key: "mocha", label: "Mocha (dark coffee)" },
  { key: "rose", label: "Rose (pastel pink)" },
  { key: "mint", label: "Mint (pastel green)" },
  { key: "lavender", label: "Lavender (pastel purple)" },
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

/** Animations on or off, remembered between runs. */
export function storedMotion(): boolean {
  try {
    return localStorage.getItem("motion") !== "off";
  } catch {
    return true;
  }
}

export function applyMotion(on: boolean) {
  document.documentElement.dataset.motion = on ? "on" : "off";
}

export function useMotion(): [boolean, (on: boolean) => void] {
  const [on, setState] = useState<boolean>(storedMotion);
  const set = useCallback((next: boolean) => {
    setState(next);
    applyMotion(next);
    try {
      localStorage.setItem("motion", next ? "on" : "off");
    } catch {
      /* not saved */
    }
  }, []);
  return [on, set];
}
