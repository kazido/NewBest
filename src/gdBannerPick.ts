// The pictures and colours of the Geometry Dash pages, taken from the clips.

import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { clipBanner, clipColor, fileUrl, hasPickedThumbnail, type Clip } from "./api";
import { levelPicture } from "./gdLevelPictures";
import { bestFirst } from "./gdRunGroups";

const MIN_BIT_RATE = 20_000_000;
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
// For what shows colours of many levels and takes them as they are worked out.
const listeners = new Set<() => void>();
let changes = 0;
const listen = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useLevelColorChanges = () => useSyncExternalStore(listen, () => changes);

async function workOutColor(clips: Clip[]): Promise<Color | null> {
  for (const clip of clips.slice(0, COLOR_TRIES)) {
    const color = await colorOf(clip);
    if (color) return color;
  }
  return null;
}

export async function prepareLevelColors(clips: Clip[]) {
  const levels = new Map<number, Clip[]>();
  for (const clip of clips) {
    if (!clip.run) continue;
    const id = clip.run.level.levelId;
    const list = levels.get(id);
    if (list) list.push(clip);
    else levels.set(id, [clip]);
  }
  for (const [id, mine] of levels) {
    const color = await workOutColor(bestFirst(mine));
    // The same clip gives the same array, so only a real change renders.
    if (levelColors.get(id) === color) continue;
    levelColors.set(id, color);
    changes++;
    listeners.forEach((told) => told());
  }
}

export const knownLevelColor = (levelId: number) => levelColors.get(levelId) ?? null;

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

function sharpest(clips: Clip[]): Clip[] {
  for (const height of [1440, 1080]) {
    const sharp = clips.filter((c) => c.height >= height && (c.bitRate ?? 0) >= MIN_BIT_RATE);
    if (sharp.length > 0) return sharp;
  }
  return clips;
}

const randomOf = <T,>(items: T[]) => items[Math.floor(Math.random() * items.length)];

export interface BannerPick {
  level: number;
  url: string;
}

// The level and clip each page showed last, so the next visit shows another.
const last = new Map<string, { level: number; clip: number }>();

const levelOf = (clip: Clip) => clip.run?.level.levelId ?? 0;

async function draw(clips: Clip[], levelIds: number[], key: string): Promise<BannerPick | null> {
  const before = last.get(key);
  const linked = [...new Set([...levelIds, ...clips.filter((c) => c.run).map(levelOf)])];
  // Clips with no level only when there is nothing else.
  let left = linked.length > 0 ? linked : [0];
  if (left.length > 1) left = left.filter((l) => l !== before?.level);
  while (left.length > 0) {
    const level = randomOf(left);
    left = left.filter((l) => l !== level);
    const mine = clips.filter((c) => levelOf(c) === level);
    const picked = mine.filter(hasPickedThumbnail);
    if (picked.length === 0 && level > 0) {
      const url = await levelPicture(level);
      if (url) {
        last.set(key, { level, clip: 0 });
        return { level, url };
      }
    }
    if (mine.length === 0) continue;
    const pool = picked.length > 0 ? picked : sharpest(mine);
    const fresh = pool.filter((c) => c.id !== before?.clip);
    const clip = randomOf(fresh.length > 0 ? fresh : pool);
    try {
      const url = fileUrl(await clipBanner(clip.id));
      last.set(key, { level, clip: clip.id });
      return { level, url };
    } catch {
      // Its file would not give a picture: another level.
    }
  }
  return null;
}

export function useBannerPick(clips: Clip[], levelIds: number[], key: string): BannerPick | null {
  const [shown, setShown] = useState<{ key: string; pick: BannerPick } | null>(null);
  const held = shown?.key === key ? shown.pick : null;
  // Kept for the whole visit, unless its level is gone.
  const stays = held !== null && (held.level === 0 || levelIds.includes(held.level) || clips.some((c) => levelOf(c) === held.level));
  const any = clips.length > 0 || levelIds.length > 0;
  useEffect(() => {
    if (stays || !any) return;
    let live = true;
    draw(clips, levelIds, key).then((pick) => live && pick && setShown({ key, pick }));
    return () => {
      live = false;
    };
  }, [key, stays, any]);
  return stays ? held : null;
}
