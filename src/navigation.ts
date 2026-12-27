// In-app navigation.
//
// Back goes *up* the app, never through history: a clip closes to the page it
// was opened from, a page goes to the one that leads to it, and everything
// else goes home (the page New Best opens on), where back stops. Escape, the
// mouse back button, Alt+Left and the on-screen buttons are all this one step.
// Forward (the mouse button, Alt+Right) only undoes the back steps just made,
// and is forgotten as soon as something else is opened.

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { gdOverview, getClip, listFolders } from "./api";

export type View = "gd" | "library" | "settings" | "cleanup" | "storage" | "guide" | "setup";

/** In the Geometry Dash section: a level's ID, "none" for GD clips without a
 *  level, or "import" for linking those clips to levels. */
export type GdPage = number | "none" | "import";

export interface Place {
  view: View;
  /** Subfolder being browsed in the library. Null is the top of the clips folder. */
  folder: string | null;
  /** The clip that is open, if any. */
  clipId: number | null;
  /** The level page open in the Geometry Dash section. Unset is its front page. */
  level?: GdPage | null;
}

/** The top of the general clips library. */
export const HOME: Place = { view: "library", folder: null, clipId: null };
/** The front page of the Geometry Dash section. */
export const GD_HOME: Place = { view: "gd", folder: null, clipId: null, level: null };

// ----- The page New Best opens on (Settings > App) -----
export type StartPage = "gd" | "library";
const START_KEY = "startPage";

export function storedStartPage(): StartPage {
  try {
    return localStorage.getItem(START_KEY) === "library" ? "library" : "gd";
  } catch {
    return "gd";
  }
}

export function storeStartPage(page: StartPage) {
  try {
    localStorage.setItem(START_KEY, page);
  } catch {
    // Not saved: New Best opens on the Geometry Dash section.
  }
}

export const startPlace = (): Place => (storedStartPage() === "library" ? HOME : GD_HOME);

const same = (a: Place, b: Place) =>
  a.view === b.view && a.folder === b.folder && a.clipId === b.clipId && (a.level ?? null) === (b.level ?? null);

/** The place one level up from `place`, or null at home. */
export function parentOf(place: Place, rootDir: string | null, home: Place): Place | null {
  if (place.clipId !== null) return { ...place, clipId: null };
  if (place.view === "gd" && (place.level ?? null) !== null) return { ...place, level: null };
  if (place.view === "library" && place.folder !== null) {
    const parent = folderAbove(place.folder);
    // A folder read besides the clips folder goes back to the start of the library.
    const insideRoot = parent !== null && rootDir !== null && parent.toLowerCase().startsWith(`${rootDir.toLowerCase()}\\`);
    return { ...place, folder: insideRoot ? parent : null };
  }
  return same(place, home) ? null : home;
}

function folderAbove(folder: string): string | null {
  const cut = Math.max(folder.lastIndexOf("\\"), folder.lastIndexOf("/"));
  return cut > 0 ? folder.slice(0, cut) : null;
}

/** Whether there is still something to show at `place`: not a deleted clip, or an emptied level or folder. */
async function stillThere(place: Place): Promise<boolean> {
  if (place.clipId !== null) return getClip(place.clipId).then((c) => c.status !== "missing", () => false);
  try {
    if (place.view === "gd" && (typeof place.level === "number" || place.level === "none")) {
      const overview = await gdOverview();
      return place.level === "none" ? overview.unlinked > 0 : [...overview.levels, ...overview.others].some((l) => l.level.levelId === place.level);
    }
    const above = place.view === "library" && place.folder !== null ? folderAbove(place.folder) : null;
    if (above !== null) return (await listFolders(above, true)).some((f) => f.path === place.folder);
  } catch {
    // Could not ask: go there and let the page report the problem.
  }
  return true;
}

// ----- Scroll positions, so back and forward return to where you were -----
const SCROLLERS = ".content :is(.grid-scroll, .gd, .settings, .guide, .storage)";
/** The level list and the cards, which scroll inside their page. */
const INNER = [".content .gd-rows", ".content .gd-side"];
const scrolled = new Map<string, number[]>();
const pageKey = (p: Place) => JSON.stringify([p.view, p.folder, p.level ?? null]);
const scrollers = () => [SCROLLERS, ...INNER].map((selector) => document.querySelector(selector));

function rememberScroll(place: Place) {
  // With a clip open the page behind it is gone, and was remembered on the way in.
  if (place.clipId !== null) return;
  scrolled.set(pageKey(place), scrollers().map((el) => el?.scrollTop ?? 0));
}

function restoreScroll(place: Place) {
  const tops = place.clipId === null ? scrolled.get(pageKey(place)) : undefined;
  if (!tops) return;
  scrollers().forEach((el, i) => {
    if (el && tops[i]) el.scrollTop = tops[i];
  });
}

// ----- Transitions between places -----
// The old screen is kept as a picture while the new one is put in place, then
// one slides out as the other slides in (see motion.css). If the new place is
// still loading (a folder's clips), the old picture waits for it, briefly.

/** Longest the old screen waits for the new place to finish loading. */
const MAX_WAIT_MS = 600;
let holds = 0;
/** Transitions waiting for the holds to end. */
const waiters = new Set<() => void>();

/**
 * Call when the page starts loading what a place shows; call the returned
 * function when it is on screen. A transition in progress waits for it.
 */
export function holdTransition(): () => void {
  holds += 1;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    holds -= 1;
    if (holds === 0) for (const wake of [...waiters]) wake();
  };
}

/** Once everything has loaded, and a moment more for it to be drawn. */
async function settled() {
  await waitForHolds();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function waitForHolds(): Promise<void> {
  return new Promise((resolve) => {
    // Let effects started by the new place begin their loads first.
    setTimeout(() => {
      if (holds === 0) return resolve();
      const finish = () => {
        clearTimeout(timer);
        waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, MAX_WAIT_MS);
      waiters.add(finish);
    }, 0);
  });
}

type Direction = "forward" | "back";

/** Whether `next` is above `current`: closing a clip, or a parent folder. */
function isUp(current: Place, next: Place): boolean {
  if (current.clipId !== null && next.clipId === null) return current.view === next.view && current.folder === next.folder;
  if (current.view === "gd" && next.view === "gd") {
    return (current.level ?? null) !== null && (next.level ?? null) === null;
  }
  if (current.view !== "library" || next.view !== "library" || current.folder === null) return false;
  return next.folder === null || current.folder.startsWith(next.folder + "\\") || current.folder.startsWith(next.folder + "/");
}

let latestTransition = 0;

/** Puts a new place on screen. `arrived` runs once it has loaded. */
function transition(update: () => void, direction: Direction, arrived?: () => void) {
  const root = document.documentElement;
  if (!("startViewTransition" in document) || root.dataset.motion === "off") {
    flushSync(update);
    if (arrived) void settled().then(arrived);
    return;
  }
  const id = ++latestTransition;
  root.dataset.nav = direction;
  const t = document.startViewTransition(async () => {
    flushSync(update);
    if (arrived) {
      await settled();
      arrived();
    } else await waitForHolds();
  });
  t.finished.finally(() => {
    if (id === latestTransition) delete root.dataset.nav;
  });
}

/** The back button is Escape, so it also closes menus and dialogs first, and Cleanup can ask before leaving. */
function pressBack() {
  // A browser dialog only closes itself for a real Escape.
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]");
  if (dialog) return dialog.close();
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

export function useNavigation() {
  const [place, setPlace] = useState<Place>(startPlace);
  // The place being shown or about to be: `place` lags behind during a transition.
  const here = useRef(place);
  // Places left by going back, for forward. The nearest is last.
  const ahead = useRef<Place[]>([]);
  // Back and forward may have to ask the backend; presses take their turn.
  const queue = useRef(Promise.resolve());

  const show = useCallback((next: Place, direction: Direction, returning = false) => {
    const from = here.current;
    rememberScroll(from);
    here.current = next;
    // Closing a clip in the library, the grid finds that clip itself.
    if (from.clipId !== null && next.view === "library") returning = false;
    transition(() => setPlace(next), direction, returning ? () => restoreScroll(next) : undefined);
  }, []);

  /** Go somewhere new. */
  const go = useCallback(
    (next: Place) => {
      const current = here.current;
      if (same(current, next)) return;
      ahead.current = [];
      // Going up a level (a parent folder, say) slides like going back.
      show(next, isUp(current, next) ? "back" : "forward");
    },
    [show],
  );

  /** Go up one level. Does nothing at home. */
  const back = useCallback(
    (rootDir: string | null) => {
      queue.current = queue.current.then(async () => {
        const from = here.current;
        const home = startPlace();
        let target = parentOf(from, rootDir, home);
        while (target && !(await stillThere(target))) target = parentOf(target, rootDir, home);
        if (!target || here.current !== from) return;
        ahead.current.push(from);
        show(target, "back", true);
      });
    },
    [show],
  );

  const forward = useCallback(() => {
    queue.current = queue.current.then(async () => {
      const from = here.current;
      let next: Place | undefined;
      // Anything deleted since is skipped. `go` empties the list, which ends this too.
      while ((next = ahead.current.pop())) {
        if (!(await stillThere(next))) continue;
        if (here.current === from) show(next, "forward", true);
        return;
      }
    });
  }, [show]);

  useEffect(() => {
    const goForward = () => {
      if (!document.querySelector('.modal, [aria-modal="true"], dialog[open]')) forward();
    };
    // The mouse side buttons.
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) pressBack();
      else if (e.button === 4) goForward();
      else return;
      e.preventDefault();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      // A hotkey being recorded may well be one of these.
      if (document.querySelector(".hotkey.recording")) return;
      // Before the player sees the arrow and seeks.
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (e.key === "ArrowLeft") pressBack();
      else goForward();
    };
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mouseup", onMouseUp);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [forward]);

  /** Forget where you have been and start again at `next` (e.g. after changing the clips folder). */
  const reset = useCallback((next: Place) => {
    ahead.current = [];
    scrolled.clear();
    here.current = next;
    setPlace(next);
  }, []);

  return { place, go, back, reset };
}
