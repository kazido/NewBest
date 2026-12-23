// The pictures of the Geometry Dash pages: frames with a lot going on, found
// by the core (clipArt) in the clips themselves.

import { useEffect, useState } from "react";
import { clipArt, clipBanner, fileUrl, type Clip } from "./api";

const MIN_BIT_RATE = 20_000_000;
/** A frame this busy is good enough to stop looking at more clips. */
const GOOD = 20;
/** Clips looked at before settling for the busiest of them. */
const BANNER_TRIES = 4;
const ROW_TRIES = 3;

export interface BannerPick {
  clip: Clip;
  url: string;
}

interface Art {
  clip: Clip;
  path: string;
  score: number;
  color: [number, number, number] | null;
}

// Asked for once per clip while the app runs; a trimmed clip counts as new.
const known = new Map<string, Promise<Art>>();

function artOf(clip: Clip): Promise<Art> {
  const key = `${clip.id}:${clip.sizeBytes}`;
  let found = known.get(key);
  if (!found) {
    // A failure is kept too, so an unreadable file is not tried on every redraw.
    found = clipArt(clip.id).then((art) => ({ clip, ...art }));
    known.set(key, found);
  }
  return found;
}

/** The first of `clips` that is busy enough, else the busiest looked at.
 *  `wanted` turns false once the answer no longer matters, which stops the work. */
async function busiest(clips: Clip[], tries: number, wanted: () => boolean): Promise<Art | null> {
  let best: Art | null = null;
  for (const clip of clips) {
    if (tries <= 0 || !wanted()) break;
    try {
      const art = await artOf(clip);
      if (!best || art.score > best.score) best = art;
      if (art.score >= GOOD) break;
      tries--;
    } catch {
      // The file is gone or unreadable: it does not count as a try.
    }
  }
  return best;
}

/** The picture of a level's row, from the first of `clips` (best first) with
 *  enough to see. Null until it is found. */
export function useLevelArt(clips: Clip[]): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    busiest(clips, ROW_TRIES, () => live).then((art) => live && setUrl(art && fileUrl(art.path)));
    return () => {
      live = false;
    };
  }, [clips]);
  return url;
}

/** While a level page is open, gives the app that level's colour (from the same
 *  clip as its row picture) as --level-accent and --level-accent-rgb. Without a
 *  clear colour the theme's stays. `clips` are the level's, best first. */
export function useLevelAccent(clips: Clip[]) {
  useEffect(() => {
    let live = true;
    const root = document.documentElement;
    busiest(clips, ROW_TRIES, () => live).then((art) => {
      if (!live || !art?.color) return;
      root.style.setProperty("--level-accent", `rgb(${art.color.join(" ")})`);
      root.style.setProperty("--level-accent-rgb", art.color.join(" "));
      root.dataset.levelAccent = "";
    });
    return () => {
      live = false;
      root.style.removeProperty("--level-accent");
      root.style.removeProperty("--level-accent-rgb");
      delete root.dataset.levelAccent;
    };
  }, [clips]);
}

/** Clips that will not look soft stretched across the page: 1440p, else 1080p, else any. */
function sharpest(clips: Clip[]): Clip[] {
  for (const height of [1440, 1080]) {
    const sharp = clips.filter((c) => c.height >= height && (c.bitRate ?? 0) >= MIN_BIT_RATE);
    if (sharp.length > 0) return sharp;
  }
  return clips;
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// What each page showed last, so the next visit shows something else.
const last = new Map<string, number>();

async function pick(clips: Clip[], key: string, wanted: () => boolean): Promise<BannerPick | null> {
  const fresh = clips.filter((c) => c.id !== last.get(key));
  const art = await busiest(shuffled(fresh.length > 0 ? fresh : clips), BANNER_TRIES, wanted);
  if (!art || !wanted()) return null;
  return { clip: art.clip, url: fileUrl(await clipBanner(art.clip.id)) };
}

/** A different picture on every visit to the page `key`; `clips` are all it
 *  could show. Null until one is ready. */
export function useBannerPick(clips: Clip[], key: string): BannerPick | null {
  const [shown, setShown] = useState<{ key: string; pick: BannerPick } | null>(null);
  const held = shown?.key === key ? shown.pick : null;
  // Kept for the whole visit, unless its clip is removed or trimmed.
  const stays = held !== null && clips.some((c) => c.id === held.clip.id && c.sizeBytes === held.clip.sizeBytes);
  const any = clips.length > 0;
  useEffect(() => {
    if (stays || !any) return;
    let live = true;
    pick(sharpest(clips), key, () => live)
      .then((found) => {
        if (!live || !found) return;
        last.set(key, found.clip.id);
        setShown({ key, pick: found });
      })
      .catch(() => {}); // the banner stays plain
    return () => {
      live = false;
    };
  }, [key, stays, any]);
  return stays ? held : null;
}
