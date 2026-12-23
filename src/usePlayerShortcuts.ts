import { useEffect, useRef } from "react";
import { type Clip } from "./api";
import { useCopyClips } from "./Notice";
import { type TrimState } from "./TrimPanel";
import * as mpv from "./mpv";

interface Shortcuts {
  clip: Clip;
  state: mpv.PlayerState;
  trim: TrimState | null;
  setTrim: (value: TrimState) => void;
  confirmDelete: Clip | null;
  onPrev?: () => void;
  onNext?: () => void;
  togglePlay: () => void;
  stepFrame: (direction: 1 | -1) => void;
  run: (action: Promise<unknown>) => void;
}

export function usePlayerShortcuts({ clip, state, trim, setTrim, confirmDelete, onPrev, onNext, togglePlay, stepFrame, run }: Shortcuts) {
  const copyClips = useCopyClips();
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    // An open dialog or dropdown list owns the keyboard.
    if (e.defaultPrevented || document.querySelector('dialog[open], [role="listbox"]')) return;
    if (e.target instanceof Element && e.target.closest('[role="menu"], [role="menuitem"]')) return;
    if (e.key.startsWith("Arrow") && e.target instanceof Element && e.target.closest('button, [role="slider"]')) return;
    const typing =
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLTextAreaElement ||
      (e.target instanceof HTMLInputElement && e.target.type !== "range" && e.target.type !== "checkbox");
    // Ctrl+C copies the clip itself, unless some text is selected to copy.
    if (!typing && e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "c" && !window.getSelection()?.toString()) {
      copyClips([clip.id]);
      e.preventDefault();
      return;
    }
    // Ctrl + arrow keys move to the previous or next clip (not while a delete is being confirmed).
    if (!typing && !confirmDelete && e.ctrlKey && !e.altKey && !e.metaKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const go = e.key === "ArrowLeft" ? onPrev : onNext;
      if (go) go();
      e.preventDefault();
      return;
    }
    if (typing || e.ctrlKey || e.altKey || e.metaKey) return;
    // A confirmation or other dialog on top keeps its own keys.
    if (confirmDelete || document.querySelector('.modal, [aria-modal="true"], dialog[open]')) return;
    // A focused control keeps the keys it uses itself: Space presses buttons and ticks boxes, arrows move sliders.
    const t = e.target;
    if (e.key === " " && (t instanceof HTMLButtonElement || t instanceof HTMLInputElement)) return;
    if (e.key.startsWith("Arrow") && t instanceof HTMLInputElement && t.type === "range") return;
    const digit = /^[1-9]$/.test(e.key) ? Number(e.key) : null;
    if (e.key === " ") togglePlay();
    else if (e.key === "ArrowLeft") run(mpv.seekBy(-5));
    else if (e.key === "ArrowRight") run(mpv.seekBy(5));
    else if (e.key === ",") stepFrame(-1);
    else if (e.key === ".") stepFrame(1);
    else if (trim && e.key.toLowerCase() === "i") setTrim({ ...trim, start: Math.max(0, Math.min(state.time, trim.end - 0.1)) });
    else if (trim && e.key.toLowerCase() === "o") setTrim({ ...trim, end: Math.min(state.duration, Math.max(state.time, trim.start + 0.1)) });
    else if (e.key.toLowerCase() === "m") run(mpv.setMuted(!state.muted));
    else if (digit !== null) run(mpv.seekToPercent(digit * 10));
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
