import { useRef, type ReactNode } from "react";
import { flushSync } from "react-dom";

const EASE = "cubic-bezier(0.2, 0.7, 0.2, 1)";

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";

/** A level page's section. With `onToggle`, its heading opens and closes it, and
 *  the cards marked `data-extra` are laid out or put away. */
export function GdSection({
  title,
  count,
  open,
  onToggle,
  bar,
  children,
}: {
  title: string;
  count?: number;
  open: boolean;
  onToggle?: () => void;
  /** Shown beside the heading. */
  bar?: ReactNode;
  children: ReactNode;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const extras = () => [...(grid.current?.querySelectorAll<HTMLElement>("[data-extra]") ?? [])];

  async function toggle() {
    const box = grid.current;
    if (!onToggle || !box || busy.current) return;
    if (still()) return onToggle();
    busy.current = true;
    try {
      if (open) {
        const away = extras().map((el) => el.animate({ opacity: [1, 0], translate: ["0 0", "0 -8px"] }, { duration: 140, fill: "forwards" }));
        await Promise.all(away.map((a) => a.finished));
      }
      const from = box.offsetHeight;
      flushSync(onToggle);
      const to = box.offsetHeight;
      if (!open) {
        extras().forEach((el, i) =>
          el.animate({ opacity: [0, 1], translate: ["0 -10px", "0 0"] }, { duration: 260, delay: Math.min(i * 35, 280), easing: EASE, fill: "backwards" }),
        );
      }
      await box.animate({ height: [`${from}px`, `${to}px`], overflow: ["clip", "clip"] }, { duration: 260, easing: EASE }).finished;
    } finally {
      busy.current = false;
    }
  }

  const heading = (
    <>
      {title} <span className="muted small">{count}</span>
    </>
  );
  return (
    <section className="gd-group">
      <div className="gd-group-head">
      <h2>
        {onToggle ? (
          <button className="gd-group-toggle" onClick={toggle} aria-expanded={open} title={open ? "Show only the best" : "Show every clip"}>
            {heading}
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 6l6 6-6 6" />
            </svg>
          </button>
        ) : (
          heading
        )}
      </h2>
        {bar}
      </div>
      <div ref={grid} className="gd-clips">
        {children}
      </div>
    </section>
  );
}
