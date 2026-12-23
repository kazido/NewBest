// Who the player card shows: what the game says, else what was typed here.

import { useState } from "react";

/** The player as the game knows them. */
export interface GdProfile {
  name: string;
  /** Pictures of the equipped icons, made on this PC from the game's own files. */
  iconPaths: string[];
  /** The hardest level beaten, by name. */
  hardest: string | null;
}

/** Null until the game has sent it. The mod does not yet; read it here. */
export function useGdProfile(): GdProfile | null {
  return null;
}

const KEY = "gdPlayerName";

function stored(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function useTypedName() {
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
