import { useState, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";

export interface SidePanel {
  id: "closest" | "completions" | "todo";
  title: string;
  rows: ReactNode;
}

const KEY = "gdSideOrder";
const IDS: SidePanel["id"][] = ["closest", "completions", "todo"];

function storedOrder(): SidePanel["id"][] {
  let saved: string[] = [];
  try {
    // "gdSideFirst" is from when there were only two boxes.
    saved = (localStorage.getItem(KEY) ?? localStorage.getItem("gdSideFirst") ?? "").split(",");
  } catch {
    // The usual order.
  }
  const known = saved.filter((id): id is SidePanel["id"] => (IDS as string[]).includes(id));
  return [...known, ...IDS.filter((id) => !known.includes(id))];
}

/** The boxes beside the level list. Drag one by its title (or press the arrow
 *  keys on it) to choose their order, which is remembered. */
export function GdSidePanels({ panels }: { panels: SidePanel[] }) {
  const [order, setOrder] = useState(storedOrder);
  const [drag, setDrag] = useState<{ id: SidePanel["id"]; from: number; by: number } | null>(null);
  const ordered = [...panels].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const movable = panels.length > 1;

  /** Move a box to a place among those shown; hidden ones keep their places. */
  const move = (id: SidePanel["id"], to: number) => {
    const shown: SidePanel["id"][] = ordered.map((p) => p.id).filter((other) => other !== id);
    shown.splice(Math.max(0, Math.min(to, shown.length)), 0, id);
    let i = 0;
    const next = order.map((other) => (shown.includes(other) ? shown[i++] : other));
    setOrder(next);
    try {
      localStorage.setItem(KEY, next.join(","));
    } catch {
      // Not saved: the usual order next time.
    }
  };

  const drop = (e: PointerEvent<HTMLElement>) => {
    const mine = e.currentTarget.closest("section");
    if (drag && mine?.parentElement) {
      // It goes after every other box whose middle its own has passed.
      const middle = (el: Element) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2;
      const others = [...mine.parentElement.querySelectorAll(":scope > section")].filter((el) => el !== mine);
      move(drag.id, others.filter((el) => middle(el) < middle(mine)).length);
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
                  const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                  if (!step) return;
                  e.preventDefault();
                  // Moving the box takes focus off its title, so it is put back.
                  const handle = e.currentTarget;
                  flushSync(() => move(p.id, i + step));
                  handle.focus();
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
