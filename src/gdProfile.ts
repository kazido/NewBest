// Who the player card shows: what the game says, else what was typed here.

import { useEffect, useState } from "react";
import { gdProfile, type GdProfile } from "./api";

/** Null until the game has sent it. Read again on coming back to the window. */
export function useGdProfile(): GdProfile | null {
  const [profile, setProfile] = useState<GdProfile | null>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      gdProfile()
        .then((found) => live && setProfile(found))
        .catch(() => {});
    read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, []);
  return profile;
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
