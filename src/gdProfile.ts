// Who the player card shows: what the game says, else what was typed here.

import { useEffect, useState } from "react";
import { gdProfile, type GdProfile } from "./api";

// The last one read, so the card does not change under the eyes on each return.
let known: GdProfile | null = null;

export function useGdProfile(): GdProfile | null {
  const [profile, setProfile] = useState(known);
  useEffect(() => {
    let live = true;
    const read = () =>
      gdProfile()
        .then((found) => {
          known = found;
          if (live) setProfile(found);
        })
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

export function storedName(): string {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function useTypedName() {
  const [name, setName] = useState(storedName);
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
