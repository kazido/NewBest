// The spike at the tip of a progress bar: the player's own game's, else drawn.

import { useEffect, useState } from "react";
import { fileUrl, gdSpike } from "./api";

// Asked for once. Undefined until answered; null without the game.
let found: string | null | undefined;
let asking: Promise<void> | null = null;

function useSpikeArt() {
  const [url, setUrl] = useState(found);
  useEffect(() => {
    if (found !== undefined) return setUrl(found);
    let current = true;
    asking ??= gdSpike()
      .then((path) => {
        found = path ? fileUrl(path) : null;
      })
      .catch(() => {
        asking = null; // asked again by the next bar
      });
    asking.then(() => current && setUrl(found ?? null));
    return () => {
      current = false;
    };
  }, []);
  return url;
}

/** How wide a filled part is when the spike stands at its end. With the slanted
 *  cut of `.to-spike` it stops along the spike's near side, so none of it shows
 *  behind. */
export const upToSpike = (percent: number) => `max(0px, calc(${percent}% - 3px))`;

/** Stands at `percent` of the bar it is put beside. */
export function GdSpike({ percent }: { percent: number }) {
  const art = useSpikeArt();
  if (art === undefined) return null;
  return (
    <span className={art ? "gd-spike" : "gd-spike drawn"} style={{ left: `${percent}%` }} aria-hidden="true">
      {art && <img src={art} alt="" />}
    </span>
  );
}
