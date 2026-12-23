import { useState, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

export interface SidePanel {
  id: "closest" | "completions";
  title: string;
  rows: ReactNode;
}

const KEY = "gdSideFirst";

function storedFirst(): SidePanel["id"] {
  try {
    return localStorage.getItem(KEY) === "completions" ? "completions" : "closest";
  } catch {
    return "closest";
  }
}

/** The boxes beside the level list. Drag one by its title (or press the arrow
 *  keys on it) to choose which is on top; the choice is remembered. */
export function GdSidePanels({ panels }: { panels: SidePanel[] }) {
  const [first, setFirst] = useState(storedFirst);
  const [drag, setDrag] = useState<{ id: SidePanel["id"]; from: number; by: number } | null>(null);
  const ordered = [...panels].sort((a, b) => Number(b.id === first) - Number(a.id === first));
  const movable = panels.length > 1;

  const putFirst = (id: SidePanel["id"]) => {
    setFirst(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      // Not saved: Closest to beating is on top next time.
    }
  };
  const swap = () => putFirst(ordered[1].id);

  const drop = (e: PointerEvent<HTMLElement>) => {
    const mine = e.currentTarget.closest("section");
    const other = mine?.parentElement?.querySelector(`:scope > section:not([data-panel="${drag?.id}"])`);
    if (drag && mine && other) {
      // Swap once the dragged box's middle has passed the other's.
      const middle = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
      const down = drag.id === ordered[0].id;
      if (down ? middle(mine) > middle(other) : middle(mine) < middle(other)) swap();
    }
    setDrag(null);
  };

  return (
    <aside className="gd-side">
      {ordered.map((p, i) => (
        <section
          key={p.id}
          data-panel={p.id}
          className={drag?.id === p.id ? "dragging" : undefined}
          style={drag?.id === p.id ? { translate: `0 ${drag.by}px` } : undefined}
        >
          <h2>
            {movable ? (
              <button
                className="gd-side-handle"
                title="Drag to reorder"
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  setDrag({ id: p.id, from: e.clientY, by: 0 });
                }}
                onPointerMove={(e) => drag && setDrag({ ...drag, by: e.clientY - drag.from })}
                onPointerUp={drop}
                onPointerCancel={() => setDrag(null)}
                onLostPointerCapture={() => setDrag(null)}
                onKeyDown={(e) => {
                  if (e.key === (i === 0 ? "ArrowDown" : "ArrowUp")) {
                    e.preventDefault();
                    // Moving the box takes focus off its title, so it is put back.
                    const handle = e.currentTarget;
                    flushSync(swap);
                    handle.focus();
                  }
                }}
              >
                {p.title}
                <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                  <circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" />
                </svg>
              </button>
            ) : (
              p.title
            )}
          </h2>
          {p.rows}
        </section>
      ))}
    </aside>
  );
}
