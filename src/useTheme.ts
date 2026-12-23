import { useCallback, useEffect, useState } from "react";
import { localFont } from "./api";

export type ThemeName =
  | "midnight" | "dash" | "black" | "nord" | "dracula" | "obsidian" | "mocha"
 ;

export const THEME_GROUPS = ["Dark", "Premium"] as const;

/** `tint` colors the theme's name in the lists. It is shown on every theme's menu, so keep it light. */
export const THEMES: { key: ThemeName; label: string; group: (typeof THEME_GROUPS)[number]; tint: string }[] = [
  { key: "midnight", label: "Midnight", group: "Dark", tint: "#9dbcff" },
  { key: "dash", label: "Dash", group: "Dark", tint: "#a4ee6c" },
  { key: "black", label: "Black", group: "Dark", tint: "#ffffff" },
  { key: "nord", label: "Nord", group: "Dark", tint: "#a5d3e0" },
  { key: "dracula", label: "Dracula", group: "Dark", tint: "#d6bcff" },
  { key: "obsidian", label: "Obsidian", group: "Dark", tint: "#e9c95a" },
  { key: "mocha", label: "Mocha", group: "Dark", tint: "#e8bb8b" },
];

/** The themes as choices for a list. */
export const THEME_OPTIONS = THEME_GROUPS.flatMap((group) =>
  THEMES.filter((t) => t.group === group).map((t) => ({ value: t.key, label: t.label, group, tint: t.tint })),
);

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

/** The color theme, remembered between runs. */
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

/** How much work the premium theme effects do: High is sharpest, Balanced is lighter on the graphics card, Light is lightest. */
export type FxQuality = "high" | "balanced" | "light";

export function storedFxQuality(): FxQuality {
  try {
    const v = localStorage.getItem("fxQuality");
    return v === "high" || v === "light" ? v : "balanced";
  } catch {
    return "balanced";
  }
}

export function useFxQuality(): [FxQuality, (q: FxQuality) => void] {
  const [quality, setState] = useState<FxQuality>(storedFxQuality);
  const set = useCallback((next: FxQuality) => {
    setState(next);
    try {
      localStorage.setItem("fxQuality", next);
    } catch {
      /* not saved */
    }
  }, []);
  return [quality, set];
}

interface Font {
  key: string;
  label: string;
  stack: string;
  /** Headings, level names and big percentages only: too heavy for small text. */
  headings?: boolean;
  gold?: boolean;
  /** Only offered when the file is on this PC. */
  local?: boolean;
}

const GD = { stack: "Pusab, Geist, sans-serif", headings: true };
const BRY = { stack: '"Bry Local", Geist, sans-serif', headings: true, local: true };

/** Fonts the person can choose in place of each theme's own. Pusab comes with
 *  ClipDeck and Bry is a local file; the rest come with Windows. */
export const FONTS: Font[] = [
  { key: "theme", label: "Each theme's own", stack: "" },
  { key: "gd", label: "Geometry Dash (headings)", ...GD },
  { key: "gd-gold", label: "Geometry Dash, gold (headings)", ...GD, gold: true },
  { key: "bry", label: "Bry Pack (headings)", ...BRY },
  { key: "bry-gold", label: "Bry Pack, gold (headings)", ...BRY, gold: true },
  { key: "segoe", label: "Segoe UI", stack: '"Segoe UI Variable", "Segoe UI", sans-serif' },
  { key: "arial", label: "Arial", stack: "Arial, Helvetica, sans-serif" },
  { key: "calibri", label: "Calibri", stack: "Calibri, Candara, sans-serif" },
  { key: "candara", label: "Candara", stack: "Candara, Calibri, sans-serif" },
  { key: "bahnschrift", label: "Bahnschrift", stack: 'Bahnschrift, "Segoe UI", sans-serif' },
  { key: "verdana", label: "Verdana", stack: "Verdana, Geneva, sans-serif" },
  { key: "tahoma", label: "Tahoma", stack: "Tahoma, Geneva, sans-serif" },
  { key: "trebuchet", label: "Trebuchet MS", stack: '"Trebuchet MS", sans-serif' },
  { key: "georgia", label: "Georgia (serif)", stack: "Georgia, serif" },
  { key: "palatino", label: "Palatino (serif)", stack: '"Palatino Linotype", Palatino, serif' },
  { key: "consolas", label: "Consolas (monospace)", stack: "Consolas, monospace" },
  { key: "cascadia", label: "Cascadia Code (monospace)", stack: '"Cascadia Code", "Cascadia Mono", Consolas, monospace' },
  { key: "comic", label: "Comic Sans", stack: '"Comic Sans MS", "Comic Neue", cursive' },
];

export function storedFont(): string {
  try {
    const v = localStorage.getItem("font");
    return FONTS.some((f) => f.key === v) ? (v as string) : "theme";
  } catch {
    return "theme";
  }
}

export function applyFont(key: string) {
  const root = document.documentElement;
  const font = FONTS.find((f) => f.key === key);
  root.toggleAttribute("data-gold", font?.gold === true);
  if (!font || key === "theme") {
    delete root.dataset.font;
    root.style.removeProperty("--font-override");
  } else {
    root.dataset.font = font.headings ? "headings" : "custom";
    root.style.setProperty("--font-override", font.stack);
  }
}

let localFontLoad: Promise<boolean> | null = null;

/** Make the local font usable, once per window. False when there is none. */
export function loadLocalFont(): Promise<boolean> {
  localFontLoad ??= localFont()
    .then(async (bytes) => {
      if (bytes.byteLength === 0) return false;
      document.fonts.add(await new FontFace("Bry Local", bytes, { weight: "100 900" }).load());
      return true;
    })
    .catch(() => false);
  return localFontLoad;
}

/** The fonts that can be chosen on this PC. */
export function useFontChoices(): Font[] {
  const [hasLocal, setHasLocal] = useState(false);
  useEffect(() => {
    loadLocalFont().then(setHasLocal);
  }, []);
  return FONTS.filter((f) => !f.local || hasLocal || f.key === storedFont());
}

/** The font used everywhere, or "theme" to let each theme pick its own. */
export function useFont(): [string, (key: string) => void] {
  const [font, setState] = useState<string>(storedFont);
  const set = useCallback((next: string) => {
    setState(next);
    applyFont(next);
    try {
      localStorage.setItem("font", next);
    } catch {
      /* not saved */
    }
  }, []);
  return [font, set];
}
