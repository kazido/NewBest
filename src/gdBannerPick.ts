// The pictures and colours of the Geometry Dash pages, taken from the clips.

import { useEffect, useLayoutEffect, useState } from "react";
import { clipBanner, clipColor, fileUrl, type Clip } from "./api";
import { bestFirst } from "./gdRunGroups";

const MIN_BIT_RATE = 20_000_000;
/** Clips looked at before giving up on a level having a clear colour. */
const COLOR_TRIES = 3;

export type Color = [number, number, number];

// Asked for once per clip while the app runs; a trimmed clip counts as new.
const colors = new Map<string, Promise<Color | null>>();

function colorOf(clip: Clip): Promise<Color | null> {
  const key = `${clip.id}:${clip.sizeBytes}`;
  let found = colors.get(key);
  if (!found) {
    // A failure is kept too, so an unreadable file is not tried on every visit.
    found = clipColor(clip.id).catch(() => null);
    colors.set(key, found);
  }
  return found;
}

// Each level's colour as last worked out, so a level page has it the moment it opens.
const levelColors = new Map<number, Color | null>();

/** A level's colour: that of the first of `clips` (best first) with a clear one. */
async function workOutColor(clips: Clip[]): Promise<Color | null> {
  for (const clip of clips.slice(0, COLOR_TRIES)) {
    const color = await colorOf(clip);
    if (color) return color;
  }
  return null;
}

/** Works out the colours of the levels in `clips` ahead of time, one after
 *  another in the background. A clip already looked at costs nothing. */
export async function prepareLevelColors(clips: Clip[]) {
  const levels = new Map<number, Clip[]>();
  for (const clip of clips) {
    if (!clip.run) continue;
    const id = clip.run.level.levelId;
    const list = levels.get(id);
    if (list) list.push(clip);
    else levels.set(id, [clip]);
  }
  for (const [id, mine] of levels) levelColors.set(id, await workOutColor(bestFirst(mine)));
}

/** The level's colour if it is ready; null for none, or not worked out yet. */
export const knownLevelColor = (levelId: number) => levelColors.get(levelId) ?? null;

/** Gives the app a level's colour as --level-accent and --level-accent-rgb, in
 *  the same frame as the page it belongs to. Without one the theme's stays. */
export function useLevelAccent(color: Color | null) {
  useLayoutEffect(() => {
    if (!color) return;
    const root = document.documentElement;
    root.style.setProperty("--level-accent", `rgb(${color.join(" ")})`);
    root.style.setProperty("--level-accent-rgb", color.join(" "));
    root.dataset.levelAccent = "";
    return () => {
      root.style.removeProperty("--level-accent");
      root.style.removeProperty("--level-accent-rgb");
      delete root.dataset.levelAccent;
    };
  }, [color]);
}

/** Clips that will not look soft stretched across the page: 1440p, else 1080p, else any. */
function sharpest(clips: Clip[]): Clip[] {
  for (const height of [1440, 1080]) {
    const sharp = clips.filter((c) => c.height >= height && (c.bitRate ?? 0) >= MIN_BIT_RATE);
    if (sharp.length > 0) return sharp;
  }
  return clips;
}

const randomOf = <T,>(items: T[]) => items[Math.floor(Math.random() * items.length)];

export interface BannerPick {
  clip: Clip;
  url: string;
}

// The level and clip each page showed last, so the next visit shows another.
const last = new Map<string, { level: number; clip: number }>();

const levelOf = (clip: Clip) => clip.run?.level.levelId ?? 0;

/** A random level, then a random one of its clips: every level is as likely as
 *  any other, however many clips it has. Never the same level twice in a row. */
function draw(clips: Clip[], key: string): Clip {
  const before = last.get(key);
  // Clips with no level only when there is nothing else.
  const linked = clips.filter((c) => c.run);
  const pool = linked.length > 0 ? linked : clips;
  const levels = [...new Set(pool.map(levelOf))];
  const level = randomOf(levels.length > 1 ? levels.filter((l) => l !== before?.level) : levels);
  const mine = sharpest(pool.filter((c) => levelOf(c) === level));
  const fresh = mine.filter((c) => c.id !== before?.clip);
  return randomOf(fresh.length > 0 ? fresh : mine);
}

/** A different picture on every visit to the page `key`; `clips` are all it
 *  could show. Null until one is ready. */
export function useBannerPick(clips: Clip[], key: string): BannerPick | null {
  const [shown, setShown] = useState<{ key: string; pick: BannerPick } | null>(null);
  // Clips whose file would not give a picture.
  const [failed, setFailed] = useState<ReadonlySet<number>>(new Set());
  const held = shown?.key === key ? shown.pick : null;
  // Kept for the whole visit, unless its clip is removed or trimmed.
  const stays = held !== null && clips.some((c) => c.id === held.clip.id && c.sizeBytes === held.clip.sizeBytes);
  const any = clips.some((c) => !failed.has(c.id));
  useEffect(() => {
    if (stays || !any) return;
    let live = true;
    const clip = draw(clips.filter((c) => !failed.has(c.id)), key);
    clipBanner(clip.id)
      .then((path) => {
        if (!live) return;
        last.set(key, { level: levelOf(clip), clip: clip.id });
        setShown({ key, pick: { clip, url: fileUrl(path) } });
      })
      .catch(() => live && setFailed((old) => new Set(old).add(clip.id)));
    return () => {
      live = false;
    };
  }, [key, stays, any, failed]);
  return stays ? held : null;
}
