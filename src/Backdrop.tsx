/** Faint outline shapes and a soft glow behind every page. Still on purpose.
 *  Colors come from the theme; see styles/backdrop.css. */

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

export function Backdrop() {
  return (
    <div className="backdrop" aria-hidden="true">
      <svg>
        {SHAPES.map((s, i) => (
          <svg key={i} x={`${s.x}%`} y={`${s.y}%`} overflow="visible">
            <g transform={`rotate(${s.turn})`} opacity={s.opacity}>
              <Outline kind={s.kind} size={s.size} />
            </g>
          </svg>
        ))}
      </svg>
    </div>
  );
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
