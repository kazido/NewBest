import { useCallback, useEffect, useState } from "react";
import { localFont } from "./api";
import { premium } from "./premiumThemes";

/** Premium themes add their own names (see premiumThemes.ts). */
export type ThemeName = string;

/** Themes that were taken out, and the closest one that stayed. */
const REPLACED: Record<string, ThemeName> = {
  midnight: "slate", dash: "slate", dracula: "slate", storm: "black", ...premium?.replaced,
};

export const THEME_GROUPS = ["Basic", "Premium"] as const;

export interface ThemeEntry {
  key: ThemeName;
  label: string;
  group: (typeof THEME_GROUPS)[number];
  /** Colors the theme's name in the lists. Keep it light; pale themes darken it. */
  tint: string;
}

export const THEMES: ThemeEntry[] = [
  { key: "slate", label: "Slate", group: "Basic", tint: "#d6dbe6" },
  { key: "black", label: "Black", group: "Basic", tint: "#ffffff" },
  { key: "nord", label: "Nord", group: "Basic", tint: "#a5d3e0" },
  { key: "mint", label: "Mint", group: "Basic", tint: "#a8ecd0" },
  { key: "rose", label: "Rose", group: "Basic", tint: "#ffbfd2" },
  ...(premium?.themes ?? []),
];

/** The themes as choices for a list. */
export const THEME_OPTIONS = THEME_GROUPS.flatMap((group) =>
  THEMES.filter((t) => t.group === group).map((t) => ({ value: t.key, label: t.label, group, tint: t.tint })),
);

export function storedTheme(): ThemeName {
  try {
    const saved = localStorage.getItem("theme") ?? "";
    const v = REPLACED[saved] ?? saved;
    return THEMES.some((t) => t.key === v) ? (v as ThemeName) : "slate";
  } catch {
    return "slate";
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
