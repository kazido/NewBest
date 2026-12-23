// The player's name on the Geometry Dash pages, as they typed it.

import { useState } from "react";

const KEY = "gdPlayerName";

function stored(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function usePlayerName() {
  const [name, setName] = useState(stored);
  const rename = (next: string) => {
    setName(next.trim());
    try {
      localStorage.setItem(KEY, next.trim());
    } catch {
      // Not saved: it has to be typed again next time.
    }
  };
  return [name, rename] as const;
}
