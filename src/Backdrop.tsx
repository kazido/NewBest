import { useEffect, useRef, type RefObject } from "react";

/** Faint outline shapes and a soft glow behind every page. Near the mouse the
 *  shapes light up, and they drift a little against it. Nothing runs while the
 *  mouse is still. Colors come from the theme; see styles/backdrop.css. */

interface Shape {
  kind: "squares" | "triangle" | "square";
  /** Position across and down the page, in percent. */
  x: number;
  y: number;
  size: number;
  turn: number;
  opacity: number;
}

// Strong at the left and right edges, faint where the content is.
const SHAPES: Shape[] = [
  { kind: "squares", x: 3, y: 14, size: 150, turn: 12, opacity: 0.2 },
  { kind: "triangle", x: 9, y: 52, size: 90, turn: -14, opacity: 0.15 },
  { kind: "square", x: 2, y: 80, size: 120, turn: 28, opacity: 0.17 },
  { kind: "triangle", x: 15, y: 94, size: 140, turn: 8, opacity: 0.12 },
  { kind: "square", x: 30, y: 8, size: 54, turn: -20, opacity: 0.08 },
  { kind: "triangle", x: 47, y: 72, size: 70, turn: 22, opacity: 0.05 },
  { kind: "square", x: 66, y: 34, size: 46, turn: 40, opacity: 0.05 },
  { kind: "squares", x: 74, y: 91, size: 100, turn: -10, opacity: 0.11 },
  { kind: "triangle", x: 93, y: 10, size: 120, turn: 18, opacity: 0.18 },
  { kind: "square", x: 98, y: 43, size: 90, turn: -30, opacity: 0.15 },
  { kind: "squares", x: 94, y: 72, size: 170, turn: 20, opacity: 0.2 },
];

/** How far the shapes drift, in pixels, with the mouse at the page's edge. */
const DRIFT = 14;

export function Backdrop() {
  const root = useRef<HTMLDivElement>(null);
  useMouseReaction(root);
  return (
    <div ref={root} className="backdrop" aria-hidden="true">
      {/* Keeps both copies out of the top left, where page titles and controls are. */}
      <div className="backdrop-field">
        <Shapes />
        {/* The light stays put and covers the page; only the shapes inside it move. */}
        <div className="backdrop-light">
          <Shapes />
        </div>
      </div>
    </div>
  );
}

function Shapes() {
  return (
    <svg className="backdrop-shapes">
      {SHAPES.map((s, i) => (
        <svg key={i} x={`${s.x}%`} y={`${s.y}%`} overflow="visible">
          <g transform={`rotate(${s.turn})`} opacity={s.opacity}>
            <Outline kind={s.kind} size={s.size} />
          </g>
        </svg>
      ))}
    </svg>
  );
}

/** Hands the mouse position to the style sheet, at most 60 times a second
 *  (fast screens would repaint far more often) and without re-rendering. */
function useMouseReaction(root: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let x = 0;
    let y = 0;
    let drawn = 0;

    const draw = (now: number) => {
      if (now - drawn < 15) {
        frame = requestAnimationFrame(draw);
        return;
      }
      drawn = now;
      frame = 0;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || !document.hasFocus()) return; // hidden, or in the background
      const still = reduced.matches || document.documentElement.dataset.motion === "off";
      // -1 at one edge of the page, 1 at the other.
      const drift = (at: number, size: number) =>
        still ? 0 : -DRIFT * Math.max(-1, Math.min(1, (at / size) * 2 - 1));
      const left = x - box.left;
      const top = y - box.top;
      el.style.setProperty("--drift-x", `${drift(left, box.width)}px`);
      el.style.setProperty("--drift-y", `${drift(top, box.height)}px`);
      el.style.setProperty("--light-x", `${left}px`);
      el.style.setProperty("--light-y", `${top}px`);
      el.classList.add("lit");
    };
    const move = (e: PointerEvent) => {
      x = e.clientX;
      y = e.clientY;
      frame ||= requestAnimationFrame(draw);
    };
    const leave = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      el.classList.remove("lit");
    };

    window.addEventListener("pointermove", move);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", leave);
    return () => {
      leave();
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", leave);
    };
  }, [root]);
}

/** One shape, centred on the origin. */
function Outline({ kind, size }: { kind: Shape["kind"]; size: number }) {
  const square = (side: number) => (
    <rect key={side} x={-side / 2} y={-side / 2} width={side} height={side} rx={side / 16} />
  );
  if (kind === "square") return square(size);
  if (kind === "squares") return <>{[1, 0.66, 0.32].map((k) => square(size * k))}</>;
  const half = size / 2;
  return <polygon points={`0,${-half} ${half},${half * 0.73} ${-half},${half * 0.73}`} />;
}
