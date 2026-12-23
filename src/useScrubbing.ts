import { useEffect, useRef, useState } from "react";
import { type Clip } from "./api";
import * as mpv from "./mpv";

export function useScrubbing(clip: Clip, state: mpv.PlayerState, run: (action: Promise<unknown>) => void, askForStrip: () => void) {
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const scrubbing = useRef(false);
  // True from the start of a drag until the player has landed on the exact frame.
  const [dragging, setDragging] = useState(false);
  const [dragTime, setDragTime] = useState(0);
  // Set when a drag paused playback that should carry on afterwards. It stays
  // set until playback really resumes (or the user plays or pauses by hand),
  // so quick back-to-back drags can't lose it.
  const resumeAfter = useRef(false);
  // True while playback is stopped because the user stopped it, as opposed to
  // the clip having reached its end.
  const userPaused = useRef(false);
  const settleTimer = useRef<number | undefined>(undefined);
  // Delayed steps of a drag. Switching clips bumps the generation, so steps
  // still waiting from the old clip do nothing.
  const scrubGen = useRef(0);
  const scrubTimers = useRef(new Set<number>());
  useEffect(() => {
    trimming.current = false;
    // A new clip starts playing by itself; forget anything left over from a drag.
    cancelScrub();
    scrubbing.current = false;
    resumeAfter.current = false;
    userPaused.current = false;
    setDragging(false);
    setScrubTime(null);
  }, [clip.id, clip.sizeBytes]);
  function togglePlay() {
    resumeAfter.current = false;
    userPaused.current = !state.paused && !state.ended;
    if (state.ended) run(mpv.seekTo(0).then(() => mpv.setPaused(false)));
    else run(mpv.togglePause());
  }

  function stepFrame(direction: 1 | -1) {
    resumeAfter.current = false;
    userPaused.current = true;
    run(mpv.stepFrame(direction));
  }

  function later(fn: () => void, ms: number) {
    const gen = scrubGen.current;
    const id = window.setTimeout(() => {
      scrubTimers.current.delete(id);
      if (gen === scrubGen.current) fn();
    }, ms);
    scrubTimers.current.add(id);
    return id;
  }
  function clearScrubTimers() {
    scrubTimers.current.forEach((id) => window.clearTimeout(id));
    scrubTimers.current.clear();
    window.clearTimeout(settleTimer.current);
  }
  function cancelScrub() {
    scrubGen.current++;
    clearScrubTimers();
    seekNext.current = null;
  }
  const lastScrub = useRef(0);
  const latest = useRef(state);
  latest.current = state;

  // Seeks go out one at a time, keeping only the newest one waiting. Callbacks
  // of waiting seeks that get replaced are kept and run when the next one ends.
  const seekBusy = useRef(false);
  const seekNext = useRef<{ t: number; fast: boolean; dones: (() => void)[] } | null>(null);
  function seekSmooth(t: number, fast: boolean, done?: () => void) {
    if (seekBusy.current) {
      const dones = [...(seekNext.current?.dones ?? []), ...(done ? [done] : [])];
      seekNext.current = { t, fast, dones };
      return;
    }
    seekBusy.current = true;
    const gen = scrubGen.current;
    // A seek that never answers (for example while the clip is still loading)
    // must not block the ones after it.
    Promise.race([mpv.seekTo(t, fast), new Promise((resolve) => setTimeout(resolve, 2000))])
      .catch(() => {})
      .finally(() => {
        seekBusy.current = false;
        if (gen === scrubGen.current) done?.();
        const next = seekNext.current;
        seekNext.current = null;
        if (next) {
          const [first, ...rest] = next.dones;
          seekSmooth(next.t, next.fast, () => {
            first?.();
            rest.forEach((d) => d());
          });
        }
      });
  }

  function resumePlayback() {
    if (!resumeAfter.current) return;
    resumeAfter.current = false;
    const gen = scrubGen.current;
    run(
      mpv.setPaused(false).then(async () => {
        // Make sure it really is playing; if something paused it again, resume once more.
        await new Promise((r) => setTimeout(r, 400));
        if (gen === scrubGen.current && !scrubbing.current && (await mpv.isPausedNow()) && gen === scrubGen.current && !userPaused.current) await mpv.setPaused(false);
      }),
    );
  }

  // Called for every move of a drag (final = false) and once on release (final = true).
  const trimming = useRef(false);
  function scrubTrim(seconds: number, final: boolean, fine: boolean) {
    cancelScrub();
    scrubbing.current = false;
    resumeAfter.current = false;
    if (!trimming.current) {
      run(mpv.setPaused(true));
      if (!final) askForStrip();
    }
    trimming.current = !final;
    setScrubTime(final ? null : seconds);
    setDragTime(seconds);
    // Keep the stand-in picture until mpv has really landed on the exact frame,
    // so a coarse keyframe picture never flashes in between.
    const exact = () => seekSmooth(seconds, false, () => setDragging(false));
    if (fine || final) exact();
    else {
      setDragging(true);
      seekSmooth(seconds, true);
      settleTimer.current = later(exact, 90);
    }
  }

  function scrub(seconds: number, final: boolean) {
    if (!scrubbing.current) cancelScrub();
    trimming.current = false;
    setScrubTime(final ? null : seconds);
    window.clearTimeout(settleTimer.current);
    lastScrub.current = seconds;
    if (!final) {
      setDragTime(seconds);
      if (!scrubbing.current) {
        scrubbing.current = true;
        // Leftover steps from the previous drag must not end this one.
        clearScrubTimers();
        setDragging(true);
        askForStrip();
        const s = latest.current;
        // A clip that played to the end counts as playing: mpv pauses it there
        // itself, and dragging back should carry on, unless the user had paused
        // it before reaching the end. Keep an unfinished "resume"
        // from an earlier drag: the player may still report paused from it.
        if (!s.paused) userPaused.current = false;
        else if (!s.ended && !resumeAfter.current) userPaused.current = true;
        if (!s.paused || (s.ended && !userPaused.current)) {
          resumeAfter.current = true;
          run(mpv.setPaused(true));
        }
      }
      seekSmooth(seconds, true);
      settleTimer.current = later(() => seekSmooth(seconds, false), 90);
      return;
    }
    setDragTime(seconds);
    scrubbing.current = false;
    seekSmooth(seconds, false, () => {
      // The player is on the exact frame now: swap the stand-in picture away.
      later(() => setDragging(false), 80);
      resumePlayback();
    });
    // Even if that seek is slow or lost, playback must not stay paused.
    later(() => {
      if (!scrubbing.current) {
        setDragging(false);
        resumePlayback();
      }
    }, 3000);
  }

  useEffect(() => () => cancelScrub(), []);

  // A drag that ends outside the slider (or is interrupted) must still end.
  useEffect(() => {
    const end = () => {
      if (scrubbing.current) scrub(lastScrub.current, true);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
    };
  });

  return { scrubTime, dragging, dragTime, scrub, scrubTrim, togglePlay, stepFrame };
}
