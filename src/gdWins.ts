// What a running celebration asks of the rest of the app: which levels still
// show as unbeaten, which one is on stage, and no input until it is over.

import { useSyncExternalStore } from "react";
import type { GdOverview, GdWin } from "./api";

/** `tab` is where the list is made to look; unset, the tab the level is leaving. */
export type WinStage = { levelId: number; tab?: "working" | "beaten" };

/** Levels still shown as they were, with the best they had. */
type Held = ReadonlyMap<number, number>;

let held: Held = new Map();
let stage: WinStage | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const changed = () => listeners.forEach((l) => l());

export const useHeldWins = () => useSyncExternalStore(subscribe, () => held);
export const useWinStage = () => useSyncExternalStore(subscribe, () => stage);

export function setStage(next: WinStage | null, stillHeld: Held = held) {
  stage = next;
  held = stillHeld;
  changed();
}

/** The overview with held levels not yet beaten. Only what is shown changes. */
export function holdWins(overview: GdOverview, waiting: Held): GdOverview {
  if (waiting.size === 0) return overview;
  return {
    ...overview,
    levels: overview.levels.map((l) => {
      const from = waiting.get(l.level.levelId);
      if (from === undefined) return l;
      return { ...l, bestPercent: from, completions: 0, beatenDate: null, working: l.workingChosen ?? true };
    }),
  };
}

// ----- Levels not yet looked at in Completed, newest last -----

const FRESH = "gdFreshWins";

export function freshWins(): number[] {
  try {
    return JSON.parse(localStorage.getItem(FRESH) ?? "[]");
  } catch {
    return [];
  }
}

function saveFresh(ids: number[]) {
  try {
    localStorage.setItem(FRESH, JSON.stringify(ids));
  } catch {
    // Only the glow is lost.
  }
}

export const addFreshWins = (ids: number[]) => saveFresh([...freshWins().filter((id) => !ids.includes(id)), ...ids]);
export const dropFreshWins = (ids: number[]) => saveFresh(freshWins().filter((id) => !ids.includes(id)));

// ----- Replaying one, which touches no saved data -----

let replay: ((win: GdWin) => void) | null = null;
export const onReplay = (handler: typeof replay) => void (replay = handler);
export const replayWin = (levelId: number, again = false) => replay?.({ levelId, fromPercent: again ? 100 : 0, atMs: 0, again });

// ----- No input while it plays -----

let skip: (() => void) | null = null;
/** Block input until given null. Escape calls `onSkip`. */
export const blockInput = (onSkip: (() => void) | null) => void (skip = onSkip);

// Listening from the start puts these ahead of every other shortcut.
for (const type of ["keydown", "keyup", "mousedown", "mouseup", "wheel", "contextmenu"] as const) {
  window.addEventListener(
    type,
    (e) => {
      if (!skip) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e instanceof KeyboardEvent && e.type === "keydown" && e.key === "Escape") skip();
    },
    { capture: true, passive: false },
  );
}
