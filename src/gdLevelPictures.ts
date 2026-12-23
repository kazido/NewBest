// Level pictures from the Level Thumbnails service, asked for once per level.

import { useEffect, useState } from "react";
import { fileUrl, gdLevelPicture } from "./api";

const asked = new Map<number, Promise<string | null>>();
const known = new Map<number, string | null>();

/** The address of a level's picture, or null if there is none. */
export function levelPicture(levelId: number): Promise<string | null> {
  let found = asked.get(levelId);
  if (!found) {
    found = gdLevelPicture(levelId)
      .then((path) => {
        const url = path && fileUrl(path);
        known.set(levelId, url);
        // No picture may only mean offline: ask again next time.
        if (!url) asked.delete(levelId);
        return url;
      })
      // Also an app not yet restarted.
      .catch(() => {
        asked.delete(levelId);
        return null;
      });
    asked.set(levelId, found);
  }
  return found;
}

/** Undefined while it is being looked up. */
export function useLevelPicture(levelId: number): string | null | undefined {
  const [, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    levelPicture(levelId).then(() => live && setTick((t) => t + 1));
    return () => {
      live = false;
    };
  }, [levelId]);
  return known.get(levelId);
}
