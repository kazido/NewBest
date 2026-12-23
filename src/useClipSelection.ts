import { useEffect, useRef, useState } from "react";
import { useCopyClips, useNotice } from "./Notice";
import { errorMessage, gdSetNoclip, gdSetPractice, getClip, setFavorite, type Clip } from "./api";
import { useClipMoves } from "./useClipMoves";

/** What the cards need to take part in selecting clips. */
export interface Selection {
  ids: Set<number>;
  click: (clip: Clip, e: React.MouseEvent) => void;
  toggle: (clip: Clip) => void;
  askDelete: (clip: Clip) => void;
  /** Ask where to move this clip (or the whole selection, if it is part of it). */
  askMove: (clip: Clip) => void;
  /** Ask which Geometry Dash level this clip (or the selection) belongs to. */
  askLevel: (clip: Clip) => void;
  /** Always the one clip: each run has its own. */
  askPercent: (clip: Clip) => void;
  /** Set noclip or practice on this run (or the selected ones). */
  setMark: (clip: Clip, mark: RunMark, on: boolean) => Promise<void>;
  /** Whether every run `setMark` would change has the mark. */
  marked: (clip: Clip, mark: RunMark) => boolean;
  /** Begin dragging this clip (or the whole selection) towards a folder. */
  startDrag: (clip: Clip, e: React.MouseEvent) => void;
}

export type RunMark = "noclip" | "practice";

export function useClipSelection(shownClips: Clip[], rootDir: string, currentDir: string,
  onOpen: (clip: Clip) => void, onClipChange: (clip: Clip) => void, onRefresh: () => void) {
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const [toDelete, setToDelete] = useState<Clip[] | null>(null);
  const [toLevel, setToLevel] = useState<Clip[] | null>(null);
  const [toPercent, setToPercent] = useState<Clip | null>(null);
  const chosen = shownClips.filter((c) => selected.has(c.id));
  const copyClips = useCopyClips();
  const notify = useNotice();

  const allMarked = (clips: Clip[], mark: RunMark) => clips.every((c) => !c.run || c.run[mark]);

  /** Clips with no run are left alone. Throws, so a switch can flip back. */
  async function markRuns(clips: Clip[], mark: RunMark, on: boolean) {
    const ids = clips.filter((c) => c.run).map((c) => c.id);
    if (ids.length === 0) return;
    try {
      await (mark === "noclip" ? gdSetNoclip : gdSetPractice)(ids, on);
      for (const id of ids) onClipChange(await getClip(id));
      // Bests and completions change with it.
      onRefresh();
    } catch (e) {
      notify(errorMessage(e), "bad");
      throw e;
    }
  }
  /** Marks all of them, unless they are all marked already. */
  const markNoclip = (clips: Clip[]) => markRuns(clips, "noclip", !allMarked(clips, "noclip")).catch(() => {});
  const targets = (clip: Clip) => (selected.has(clip.id) ? chosen : [clip]);

  const { drag, startDrag, chooseAndMove, moveInto } = useClipMoves(rootDir, currentDir, selected, () => {
    setSelected(new Set());
    onRefresh();
  });

  // Selections only ever hold clips that are still on screen.
  useEffect(() => {
    setSelected((old) => {
      const here = new Set(shownClips.map((c) => c.id));
      const next = new Set([...old].filter((id) => here.has(id)));
      return next.size === old.size ? old : next;
    });
    // Nor does a delete question outlive its clips (leaving the page with it open).
    setToDelete((old) => (old?.every((c) => shownClips.some((s) => s.id === c.id)) ? old : null));
  }, [shownClips]);

  const toggle = (clip: Clip) => {
    anchor.current = clip.id;
    setSelected((old) => {
      const next = new Set(old);
      if (!next.delete(clip.id)) next.add(clip.id);
      return next;
    });
  };
  const click = (clip: Clip, e: React.MouseEvent) => {
    if (e.shiftKey && anchor.current !== null) {
      const ids = shownClips.map((c) => c.id);
      const a = ids.indexOf(anchor.current);
      const b = ids.indexOf(clip.id);
      if (a >= 0 && b >= 0) {
        setSelected((old) => new Set([...old, ...ids.slice(Math.min(a, b), Math.max(a, b) + 1)]));
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || selected.size > 0) toggle(clip);
    else onOpen(clip);
  };
  const selection: Selection = {
    ids: selected,
    click,
    toggle,
    askDelete: (clip) => setToDelete(selected.has(clip.id) ? chosen : [clip]),
    askMove: (clip) => chooseAndMove(selected.has(clip.id) ? chosen : [clip]),
    askLevel: (clip) => setToLevel(selected.has(clip.id) ? chosen : [clip]),
    askPercent: setToPercent,
    setMark: (clip, mark, on) => markRuns(targets(clip), mark, on),
    marked: (clip, mark) => allMarked(targets(clip), mark),
    startDrag,
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLSelectElement;
      // defaultPrevented: that Escape already closed a menu or dialog.
      if (e.defaultPrevented || typing || selected.size === 0) return;
      if (document.querySelector('.modal, [aria-modal="true"], dialog[open]')) return; // the dialog has the keys
      if (e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "c" && !window.getSelection()?.toString()) {
        e.preventDefault();
        copyClips(chosen.map((c) => c.id));
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSelected(new Set());
      } else if (e.key === "Delete") {
        e.preventDefault();
        setToDelete(chosen);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function favoriteSelected() {
    const make = !chosen.every((c) => c.favorite);
    for (const clip of chosen) {
      if (clip.favorite !== make) onClipChange(await setFavorite(clip.id, make));
    }
  }

  return { selected, setSelected, chosen, selection, drag, chooseAndMove, moveInto,
    toDelete, setToDelete, toLevel, setToLevel, toPercent, setToPercent, favoriteSelected, markNoclip };
}
