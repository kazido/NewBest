import { useLayoutEffect, useRef, useState } from "react";
import type { GdPlay } from "./api";
import { formatDate } from "./format";

/** Recorded runs without a clip: nothing to play, so just named, on one line
 *  that opens to the rest. */
export function GdPlayList({ plays }: { plays: GdPlay[] }) {
  const list = useRef<HTMLUListElement>(null);
  const [columns, setColumns] = useState(plays.length);
  const [open, setOpen] = useState(false);

  // How many fit is the window's say.
  useLayoutEffect(() => {
    const ul = list.current!;
    const measure = () => setColumns(getComputedStyle(ul).gridTemplateColumns.split(" ").length);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(ul);
    return () => watch.disconnect();
  }, []);

  const over = plays.length > columns;
  // The button takes the last place of the first row.
  const shown = over ? columns - 1 : plays.length;
  const rows = open && over ? Math.ceil((plays.length + 1) / columns) : 1;

  return (
    <div className="gd-plays">
      <span>No clip</span>
      <ul ref={list} aria-label="Runs without a clip" style={{ height: `calc(var(--row) * ${rows})` }}>
        {over && (
          <li className="gd-plays-more">
            <button aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? "Less" : `+${plays.length - shown}`}
            </button>
          </li>
        )}
        {plays.map((play, i) => (
          <li
            key={`${play.atMs}-${play.from}-${play.to}`}
            data-hidden={(!open && i >= shown) || undefined}
            title={[play.attempt != null && `Attempt ${play.attempt}`, formatDate(play.atMs)].filter(Boolean).join(" · ")}
          >
            {play.from === 0 && !play.startPos ? `${play.to}%` : `${play.from}-${play.to}%`}
          </li>
        ))}
      </ul>
    </div>
  );
}
