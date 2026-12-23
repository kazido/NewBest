import { useRef, useState, type PointerEvent } from "react";
import { flushSync } from "react-dom";
import type { GdLevelSummary } from "./api";
import { Difficulty, type Faces } from "./GdDifficulty";

/** Pointer travel before a press on a row becomes a drag. */
const SLOP = 5;

/** The wish list: levels you hope to beat. Drag a row (or Alt and the arrow keys) to reorder. */
export function GdTodoList({
  levels,
  faces,
  onOpen,
  onAdd,
  onRemove,
  onOrder,
}: {
  levels: GdLevelSummary[];
  faces: Faces | null;
  onOpen: (levelId: number) => void;
  onAdd: () => void;
  onRemove: (levelId: number) => void;
  onOrder: (levelIds: number[]) => void;
}) {
  const [drag, setDrag] = useState<{ id: number; from: number; by: number } | null>(null);
  // Letting go of a dragged row must not also open it.
  const dragged = useRef(false);
  const ids = levels.map((l) => l.level.levelId);

  const move = (id: number, to: number) => {
    const next = ids.filter((other) => other !== id);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
    if (next.some((other, i) => other !== ids[i])) onOrder(next);
  };

  const drop = (e: PointerEvent<HTMLElement>) => {
    const mine = e.currentTarget.parentElement;
    if (drag && dragged.current && mine?.parentElement) {
      // It goes after every other row whose middle it has passed.
      const middle = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
      const rows = [...mine.parentElement.querySelectorAll(":scope > .gd-todo-row")].filter((row) => row !== mine);
      move(drag.id, rows.filter((row) => middle(row) < middle(mine)).length);
    }
    setDrag(null);
  };

  return (
    <>
      {levels.map(({ level, bestPercent }, index) => (
        <div
          key={level.levelId}
          className={drag?.id === level.levelId && dragged.current ? "gd-todo-row dragging" : "gd-todo-row"}
          style={drag?.id === level.levelId ? { translate: `0 ${drag.by}px` } : undefined}
        >
          <button
            className="gd-side-row"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              dragged.current = false;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ id: level.levelId, from: e.clientY, by: 0 });
            }}
            onPointerMove={(e) => {
              if (!drag) return;
              const by = e.clientY - drag.from;
              if (Math.abs(by) > SLOP) dragged.current = true;
              if (dragged.current) setDrag({ ...drag, by });
            }}
            onPointerUp={drop}
            onPointerCancel={() => setDrag(null)}
            onLostPointerCapture={() => setDrag(null)}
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
              flushSync(() => move(level.levelId, index + step));
              row.focus();
            }}
          >
            <Difficulty name={level.difficulty} faces={faces} />
            <span className="gd-side-text">
              <span className="gd-side-name">{level.name}</span>
              {bestPercent !== null && (
                <span className="gd-best-track">
                  <span className="gd-best-fill" style={{ width: `${bestPercent}%` }} />
                </span>
              )}
            </span>
            {bestPercent !== null && <span className="gd-best-label">{bestPercent}%</span>}
          </button>
          <button className="gd-todo-remove" title="Remove" aria-label={`Remove ${level.name}`} onClick={() => onRemove(level.levelId)}>
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
      ))}
      <button className="gd-todo-add" onClick={onAdd}>
        + Add level
      </button>
    </>
  );
}
