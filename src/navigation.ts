// In-app navigation that behaves like a web browser's.
//
// Every place the user goes (a page, a folder, an open clip) is a step in the
// window's history. Back and forward - the mouse side buttons, Alt+Left and
// Alt+Right - then work without any extra code, and new pages get them for
// free. Escape is different: it always goes "up" one level, towards the top
// of the library.

import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

export type View = "gd" | "library" | "settings" | "cleanup" | "storage" | "guide";

/** In the Geometry Dash section: a level's ID, "none" for GD clips without a
 *  level, "import" for linking those clips to levels, or "challenges" for the
 *  list of challenge levels. */
export type GdPage = number | "none" | "import" | "challenges";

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

// ----- The page ClipDeck opens on (Settings > App) -----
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
    // Not saved: ClipDeck opens on the Geometry Dash section.
  }
}

export const startPlace = (): Place => (storedStartPage() === "library" ? HOME : GD_HOME);

const same = (a: Place, b: Place) =>
  a.view === b.view && a.folder === b.folder && a.clipId === b.clipId && (a.level ?? null) === (b.level ?? null);

/** The place one level up from `place`, or null at the top of the library or GD section. */
export function parentOf(place: Place, rootDir: string | null, start: Place = HOME): Place | null {
  if (place.clipId !== null) return { ...place, clipId: null };
  if (place.view === "gd") return (place.level ?? null) === null ? null : { ...place, level: null };
  if (place.view !== "library") return start.view === "gd" ? start : { view: "library", folder: place.folder, clipId: null };
  if (place.folder === null) return null;
  const cut = Math.max(place.folder.lastIndexOf("\\"), place.folder.lastIndexOf("/"));
  const parent = cut > 0 ? place.folder.slice(0, cut) : null;
  const insideRoot = parent !== null && rootDir !== null && parent.length > rootDir.length;
  return { ...place, folder: insideRoot ? parent : null };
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
  if (current.view === "gd" && next.view === "gd") return (current.level ?? null) !== null && (next.level ?? null) === null;
  if (current.view !== "library" || next.view !== "library" || current.folder === null) return false;
  return next.folder === null || current.folder.startsWith(next.folder + "\\") || current.folder.startsWith(next.folder + "/");
}

let latestTransition = 0;

function transition(update: () => void, direction: Direction) {
  const root = document.documentElement;
  if (!("startViewTransition" in document) || root.dataset.motion === "off") return update();
  const id = ++latestTransition;
  root.dataset.nav = direction;
  const t = document.startViewTransition(async () => {
    flushSync(update);
    await waitForHolds();
  });
  t.finished.finally(() => {
    if (id === latestTransition) delete root.dataset.nav;
  });
}

export function useNavigation() {
  const [start] = useState(startPlace);
  const [place, setPlace] = useState<Place>(start);
  // Our own record of the history steps we created, so "up" can tell whether
  // the previous step is the place it wants (and simply go back to it).
  const steps = useRef<Place[]>([start]);
  const position = useRef(0);

  useEffect(() => {
    window.history.replaceState({ position: 0, place: start }, "");

    const onPopState = (e: PopStateEvent) => {
      const next: Place | undefined = e.state?.place;
      const nextPosition = next ? (e.state.position ?? 0) : 0;
      const direction: Direction = nextPosition < position.current ? "back" : "forward";
      position.current = nextPosition;
      transition(() => setPlace(next ?? start), direction);
    };
    // Some setups deliver the mouse side buttons as plain clicks instead.
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) window.history.back();
      else if (e.button === 4) window.history.forward();
      else return;
      e.preventDefault();
    };
    window.addEventListener("popstate", onPopState);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [start]);

  /** Go somewhere new, as a fresh history step. */
  const go = useCallback((next: Place) => {
    const current = steps.current[position.current] ?? start;
    if (same(current, next)) return;
    position.current += 1;
    steps.current = [...steps.current.slice(0, position.current), next];
    window.history.pushState({ position: position.current, place: next }, "");
    // Going up a level (Escape, or a parent folder) slides like going back.
    transition(() => setPlace(next), isUp(current, next) ? "back" : "forward");
  }, [start]);

  /** Go up one level (Escape). Does nothing at the top of the library or GD section. */
  const up = useCallback(
    (rootDir: string | null) => {
      const current = steps.current[position.current] ?? start;
      const target = parentOf(current, rootDir, start);
      if (!target) return;
      const previous = steps.current[position.current - 1];
      // Leaving Settings, Cleanup, ... goes back to the section you came from.
      const leavingPage = current.view !== "library" && current.view !== "gd" && current.clipId === null;
      const backToSection = leavingPage && previous && previous.clipId === null && (previous.view === "library" || previous.view === "gd");
      // A challenge level was opened from the challenges list: go back there.
      const backToChallenges =
        typeof current.level === "number" && current.clipId === null && previous?.level === "challenges" && previous.clipId === null;
      if (previous && (same(previous, target) || backToSection || backToChallenges)) window.history.back();
      else go(target);
    },
    [go, start],
  );

  /** Forget the history and start again at `next` (e.g. after changing the clips folder). */
  const reset = useCallback((next: Place) => {
    steps.current[position.current] = next;
    window.history.replaceState({ position: position.current, place: next }, "");
    setPlace(next);
  }, []);

  return { place, go, up, reset };
}
