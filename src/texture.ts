import { useState } from "react";

// Surface texture on progress bars, and optionally on cards (styles/texture.css).
// Three looks are on trial: drop one by removing its line here and its block there.
export const TEXTURE_OPTIONS = [
  { value: "off", label: "Off" },
  { value: "grain", label: "Grain" },
  { value: "brushed", label: "Brushed" },
  { value: "bevel", label: "Beveled" },
];

function stored(): { texture: string; onCards: boolean } {
  try {
    const texture = localStorage.getItem("texture");
    return {
      texture: TEXTURE_OPTIONS.some((o) => o.value === texture) ? texture! : "grain",
      onCards: localStorage.getItem("textureCards") === "on",
    };
  } catch {
    return { texture: "grain", onCards: false };
  }
}

export function applyTexture({ texture, onCards } = stored()) {
  document.documentElement.dataset.texture = texture;
  document.documentElement.dataset.textureCards = onCards ? "on" : "off";
}

export function useTexture() {
  const [state, setState] = useState(stored);
  const set = (change: Partial<typeof state>) => {
    const next = { ...state, ...change };
    setState(next);
    applyTexture(next);
    try {
      localStorage.setItem("texture", next.texture);
      localStorage.setItem("textureCards", next.onCards ? "on" : "off");
    } catch {
      /* not saved */
    }
  };
  return [state, set] as const;
}
