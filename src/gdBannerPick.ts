// The front page banner's picture: a sharp clip picked at random, passing over
// frames with little to look at.

import { useEffect, useState } from "react";
import { clipBanner, fileUrl, type Clip } from "./api";

const MIN_BIT_RATE = 20_000_000;
/** Full frames made before settling for the first one: each takes FFmpeg a moment. */
const TRIES = 3;

export interface BannerPick {
  clip: Clip;
  url: string;
}

// What each page showed, so it stays the same while the app runs.
const chosen = new Map<string, BannerPick>();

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

/** Too dark, or too flat: hardly any edges. Measured on a small grey copy. */
function isDull(img: HTMLImageElement): boolean {
  const [w, h] = [64, 36];
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const draw = canvas.getContext("2d", { willReadFrequently: true });
  if (!draw) return false;
  draw.imageSmoothingQuality = "high";
  draw.drawImage(img, 0, 0, w, h);
  const { data } = draw.getImageData(0, 0, w, h);
  const grey = (i: number) => 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  let light = 0;
  let edges = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      light += grey(y * w + x);
      if (x > 0) edges += Math.abs(grey(y * w + x) - grey(y * w + x - 1));
    }
  }
  return light / (w * h) < 16 || edges / ((w - 1) * h) < 8;
}

async function load(path: string) {
  const img = new Image();
  img.crossOrigin = "anonymous"; // so its pixels can be read
  img.src = fileUrl(path);
  await img.decode();
  return img;
}

/** False only when the small thumbnail already shows there is little to see. */
async function worthAFrame(clip: Clip): Promise<boolean> {
  if (!clip.thumbPath) return true;
  try {
    return !isDull(await load(clip.thumbPath));
  } catch {
    return true;
  }
}

async function frame(clip: Clip) {
  const img = await load(await clipBanner(clip.id));
  return { found: { clip, url: img.src }, img };
}

/** `wanted` turns false once another pick has taken over, which stops the work. */
async function pick(candidates: Clip[], key: string, wanted: () => boolean): Promise<BannerPick | null> {
  // The one already shown stays, and is not judged again.
  const before = candidates.find((c) => c.id === chosen.get(key)?.clip.id);
  let fallback: BannerPick | null = null;
  let tries = 0;
  for (const clip of before ? [before] : shuffled(candidates)) {
    if (!before && !(await worthAFrame(clip))) continue;
    if (!wanted()) return null;
    try {
      const { found, img } = await frame(clip);
      fallback ??= found;
      if (before || !isDull(img)) return found;
    } catch {
      // No frame from this one (the file is gone or unreadable): try the next.
    }
    if (++tries >= TRIES) break;
  }
  // Every thumbnail is dull: better any picture than none.
  if (!fallback && candidates.length > 0 && wanted()) fallback = (await frame(candidates[0])).found;
  return fallback;
}

/** `key` names the page; `clips` are all it could show. Null until one is ready. */
export function useBannerPick(clips: Clip[], key: string): BannerPick | null {
  // The last one shown is there at once on the way back to the page.
  const [shown, setShown] = useState(() => ({ key, pick: chosen.get(key) ?? null }));
  const candidates = sharpest(clips);
  // Changes when a clip comes, goes or is trimmed.
  const version = candidates.map((c) => `${c.id}:${c.sizeBytes}`).join();
  useEffect(() => {
    let live = true;
    pick(candidates, key, () => live)
      .then((found) => {
        if (!live) return;
        if (found) chosen.set(key, found);
        setShown({ key, pick: found });
      })
      .catch(() => live && setShown({ key, pick: null }));
    return () => {
      live = false;
    };
  }, [key, version]);
  const held = shown.key === key ? shown.pick : (chosen.get(key) ?? null);
  // The clip as it is now (renamed, moved, starred), or nothing once it is gone.
  const clip = held && clips.find((c) => c.id === held.clip.id);
  return held && clip ? { clip, url: held.url } : null;
}

// Whether each thumbnail looked at so far is worth showing.
const judged = new Map<string, boolean>();
const ROW_TRIES = 4;

/** The first of `clips` whose thumbnail is not dull, or the first if they all
 *  are. Null while they are being looked at. */
export function useFirstWorthShowing(clips: Clip[]): Clip | null {
  const [found, setFound] = useState<Clip | null>(null);
  useEffect(() => {
    let live = true;
    const look = async () => {
      const shots = clips.filter((c) => c.thumbPath);
      for (const clip of shots.slice(0, ROW_TRIES)) {
        // A trim keeps the thumbnail's name, so the size is part of the key.
        const key = `${clip.id}:${clip.sizeBytes}`;
        let worth = judged.get(key);
        if (worth === undefined) {
          try {
            worth = !isDull(await load(clip.thumbPath!));
          } catch {
            continue; // no picture to show; try again another time
          }
          judged.set(key, worth);
        }
        if (worth) return clip;
      }
      return shots[0] ?? null;
    };
    look().then((clip) => live && setFound(clip));
    return () => {
      live = false;
    };
  }, [clips]);
  return found;
}
