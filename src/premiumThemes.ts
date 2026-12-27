import type { ComponentType } from "react";
import type { FxQuality, ThemeEntry, ThemeName } from "./useTheme";
import type { SelectOption } from "./Select";

export interface PremiumThemes {
  themes: ThemeEntry[];
  replaced: Record<string, ThemeName>;
  themeHint: string;
  qualityHint: string;
  qualityOptions: SelectOption<FxQuality>[];
  Background: ComponentType<{
    theme: ThemeName;
    motion: boolean;
    paused: boolean;
    quality: FxQuality;
    onSlow: (lower: FxQuality) => void;
  }>;
  popupBurst: (canvas: HTMLCanvasElement, theme: string, durationMs: number) => (() => void) | undefined;
}

// The folder is optional: without it this list is empty and only the basic themes exist.
const found = import.meta.glob<PremiumThemes>("./premium/index.ts", { eager: true, import: "default" });

export const premium: PremiumThemes | undefined = Object.values(found)[0];
