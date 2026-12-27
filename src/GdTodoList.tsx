import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Clip, GdLevelSummary } from "./api";
import { glide, sortDrag } from "./gdCardDrag";
import { GdRowPicture } from "./GdRowPicture";
import { Grip } from "./GdSidePanels";
import { ThreeRows } from "./GdThreeRows";

/** The wishlist: levels you hope to beat. Drag a row (or Alt and the arrow keys) to reorder. */
export function GdTodoList({
  levels,
  clips,
  onOpen,
  onAdd,
  onRemove,
  onOrder,
}: {
  levels: GdLevelSummary[];
  /** For the picture of a level that has none of its own. */
  clips: Clip[];
  onOpen: (levelId: number) => void;
  onAdd: () => void;
  onRemove: (levelId: number) => void;
  onOrder: (levelIds: number[]) => void;
}) {
  // Letting go of a dragged row must not also open it.
  const dragged = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const ids = levels.map((l) => l.level.levelId);
  // The order under the pointer while a ticket is dragged; saved once, on drop.
  const [held, setHeld] = useState<number[] | null>(null);
  const holding = useRef<number[] | null>(null);
  const shown = held ? held.flatMap((id) => levels.find((l) => l.level.levelId === id) ?? []) : levels;

  const moved = (from: number[], id: number, to: number) => {
    const next = from.filter((other) => other !== id);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
    return next;
  };
  const save = (next: number[]) => {
    if (next.some((other, i) => other !== ids[i])) onOrder(next);
  };
  const hold = (id: number, to: number) => setHeld((holding.current = moved(holding.current ?? ids, id, to)));
  const drop = () => {
    // Saved first: the list takes the new order before the held one is let go.
    if (holding.current) save(holding.current);
    holding.current = null;
    setHeld(null);
  };

  return (
    <>
      <ThreeRows boxRef={box}>
        {shown.map(({ level, bestPercent }, index) => (
          <div key={level.levelId} className="gd-ticket" data-sort data-tilt>
            <GdRowPicture levelId={level.levelId} clips={clips.filter((c) => c.run?.level.levelId === level.levelId)} />
            <button
              className="gd-ticket-open"
              onPointerDown={(e) => {
                dragged.current = false;
                const row = e.currentTarget.parentElement!;
                sortDrag(e, row, (to) => hold(level.levelId, to), () => (dragged.current = true), drop);
              }}
              onClick={(e) => {
                // A key press (detail 0) always opens.
                if (e.detail === 0 || !dragged.current) onOpen(level.levelId);
              }}
              onKeyDown={(e) => {
                const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                if (!e.altKey || !step) return;
                e.preventDefault();
                // Moving the row takes focus off it, so it is put back.
                const row = e.currentTarget;
                glide(box.current, () => flushSync(() => save(moved(ids, level.levelId, index + step))));
                row.focus();
              }}
            >
              <b>{index + 1}</b>
              {/* The name has the line to itself; rank and best go under it. */}
              <span className="gd-ticket-text">
                <span className="gd-side-name">{level.name}</span>
                {(level.aredlRank != null || bestPercent !== null) && (
                  <span className="gd-ticket-sub">
                    {level.aredlRank != null && <span>#{level.aredlRank}</span>}
                    {bestPercent !== null && <span>{bestPercent}%</span>}
                  </span>
                )}
              </span>
              <Grip />
            </button>
            <button className="gd-todo-remove" title="Remove" aria-label={`Remove ${level.name}`} onClick={() => onRemove(level.levelId)}>
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        ))}
      </ThreeRows>
      <button className="gd-todo-add" onClick={onAdd}>
        + Add level
      </button>
    </>
  );
}
