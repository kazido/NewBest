import { useEffect, useRef, useState } from "react";
import { useNotice } from "./Notice";
import * as mpv from "./mpv";
import { errorMessage, moveClips, pickFolder, type Clip } from "./api";

export function useClipMoves(rootDir: string, currentDir: string, selected: Set<number>, onMoved: () => void) {
  const [drag, setDrag] = useState<{ count: number; x: number; y: number } | null>(null);
  const notify = useNotice();
  const cancelDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelDrag.current?.(), []);

  function startDrag(clip: Clip, e: React.MouseEvent) {
    if (e.button !== 0 || (e.target as HTMLElement).closest("input, button, a")) return;
    cancelDrag.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const ids = selected.has(clip.id) ? [...selected] : [clip.id];
    let started = false;
    let over: Element | null = null;
    const targetAt = (ev: MouseEvent) => document.elementFromPoint(ev.clientX, ev.clientY)?.closest("[data-drop-dir]") ?? null;
    const onMove = (ev: MouseEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        started = true;
        document.body.classList.add("dragging-clips");
      }
      setDrag({ count: ids.length, x: ev.clientX, y: ev.clientY });
      const t = targetAt(ev);
      if (t !== over) {
        over?.classList.remove("drop-target");
        t?.classList.add("drop-target");
        over = t;
      }
    };
    const clear = () => {
      window.removeEventListener("blur", clear);
      cancelDrag.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (!started) return;
      document.body.classList.remove("dragging-clips");
      over?.classList.remove("drop-target");
      setDrag(null);
    };
    cancelDrag.current = clear;
    window.addEventListener("blur", clear);
    const onUp = (ev: MouseEvent) => {
      clear();
      if (!started) return;
      // The click that follows letting go must not open the clip.
      const swallow = (c: MouseEvent) => (c.stopPropagation(), c.preventDefault());
      window.addEventListener("click", swallow, true);
      setTimeout(() => window.removeEventListener("click", swallow, true), 80);
      const dest = (targetAt(ev) as HTMLElement | null)?.dataset.dropDir;
      if (dest) void moveInto(ids, dest);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  /** Ask for a folder with Windows' own folder window, then move the clips there. */
  async function chooseAndMove(list: Clip[]) {
    try {
      const dest = await pickFolder(currentDir || rootDir);
      if (!dest) return;
      if (!insideRoot(rootDir, dest)) {
        notify("Pick a folder inside your clips folder.", "bad");
        return;
      }
      await mpv.whileReleased(list.map((c) => c.path), () => moveInto(list.map((c) => c.id), dest));
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  async function moveInto(ids: number[], dest: string) {
    try {
      const moved = await moveClips(ids, dest);
      onMoved();
      if (moved.length > 0) {
        const name = dest.split(/[\\/]/).filter(Boolean).pop() ?? dest;
        notify(moved.length === 1 ? `Moved 1 clip to ${name}.` : `Moved ${moved.length} clips to ${name}.`);
      }
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  return { drag, startDrag, chooseAndMove, moveInto };
}

function insideRoot(root: string, dest: string) {
  const normalize = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  const base = normalize(root);
  const path = normalize(dest);
  return !!base && (path === base || path.startsWith(base + "/"));
}
