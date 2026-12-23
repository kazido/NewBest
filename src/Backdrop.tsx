import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { fileUrl, gdOutlines } from "./api";

/** Small faint outlines behind every page, spread out at three depths: cubes
 *  and ships from the player's own copy of Geometry Dash, each one different,
 *  or plain shapes without the game.
 *  Near the mouse they light up, and they drift a little against it, the near
 *  ones furthest. Nothing runs while the mouse is still. Colors come from the
 *  theme; see styles/backdrop.css. */

const svg = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none" stroke="#fff" stroke-width="7">${body}</svg>`,
  )}`;
const rect = (side: number) =>
  `<rect x="${50 - side / 2}" y="${50 - side / 2}" width="${side}" height="${side}" rx="${side / 16}"/>`;
/** All there is without the game. */
const PLAIN = [svg(rect(92)), svg(rect(92) + rect(48)), svg('<polygon points="50,6 95,86 5,86"/>')];

/** One shape per cell of this grid, so they stay spread out. */
const COLUMNS = 9;
const ROWS = 6;
/** Far, middle and near: how small, how faint, and how much it follows the drift. */
const DEPTHS = [
  { size: [9, 12], opacity: 0.13, follow: 0.35 },
  { size: [18, 26], opacity: 0.17, follow: 0.8 },
  { size: [38, 46], opacity: 0.21, follow: 1.5 },
];

interface Shape {
  /** Position across and down the page, in percent. */
  x: number;
  y: number;
  size: number;
  turn: number;
  /** Its grid cell, which is also its picture. */
  cell: number;
}

function scatter(random: () => number): Shape[][] {
  const layers: Shape[][] = DEPTHS.map(() => []);
  for (let row = 0; row < ROWS; row++) {
    for (let column = 0; column < COLUMNS; column++) {
      const x = ((column + 0.2 + 0.6 * random()) / COLUMNS) * 100;
      const y = ((row + 0.2 + 0.6 * random()) / ROWS) * 100;
      const at = random();
      const depth = at < 0.45 ? 0 : at < 0.8 ? 1 : 2;
      const [least, most] = DEPTHS[depth].size;
      const size = least + random() * (most - least);
      layers[depth].push({ x, y, size, cell: row * COLUMNS + column, turn: Math.round(random() * 60 - 30) });
    }
  }
  return layers;
}
/** The scatter of every page but a level's: the same every time. */
let seed = 7;
const PLAIN_LAYERS = scatter(() => (seed = (seed * 16807) % 2147483647) / 2147483647);

/** Enough outlines that each level's set differs; fetched once and kept for the
 *  run, so opening a page makes and loads nothing. */
const POOL = COLUMNS * ROWS * 3;
/** Blob links, which a CSS mask takes without cross-origin rules getting in the way. */
let pool: string[] = [];
let loading: Promise<string[]> | null = null;
function loadPool(): Promise<string[]> {
  loading ??= gdOutlines(POOL)
    .then((paths) => Promise.all(paths.map(fetchOutline)))
    .catch((): (string | null)[] => [])
    .then((urls) => {
      pool = urls.filter((url): url is string => url !== null);
      if (pool.length === 0) loading = null; // ask again next time: the game may be found later
      return pool;
    });
  return loading;
}

interface Look {
  pictures: string[];
  layers: Shape[][];
}

function shuffled<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A level page's set is drawn at random; every other page has the same one. */
function draw(page: string, found: string[]): Look {
  if (found.length === 0) return { pictures: PLAIN, layers: PLAIN_LAYERS };
  return page ? { pictures: shuffled(found), layers: scatter(Math.random) } : { pictures: found, layers: PLAIN_LAYERS };
}

/** The set last shown, kept for as long as its page: watching a clip and coming
 *  back does not change it. */
let held: { page: string; look: Look } | null = null;

function lookFor(page: string, found: string[]): Look {
  if (held?.page !== page) held = { page, look: draw(page, found) };
  return held.look;
}

/** Null if it can't be read, so the others still show. */
async function fetchOutline(path: string): Promise<string | null> {
  try {
    const response = await fetch(fileUrl(path));
    return response.ok ? URL.createObjectURL(await response.blob()) : null;
  } catch {
    return null;
  }
}

/** How far the middle depth drifts, in pixels, with the mouse at the page's edge. */
const DRIFT = 12;

/** `level` names the level page it is behind, which has a set of its own; empty
 *  for any other page. */
export function Backdrop({ level }: { level: string }) {
  const root = useRef<HTMLDivElement>(null);
  useMouseReaction(root);
  // Null until the outlines are known, so plain shapes don't show for a moment first.
  const [found, setFound] = useState(pool.length > 0 ? pool : null);
  useEffect(() => {
    if (!found) void loadPool().then(setFound);
  }, [found]);
  const look = useMemo(() => found && lookFor(level, found), [level, found]);
  const shapes = useMemo(() => look && <Shapes {...look} />, [look]);
  return (
    <div ref={root} className="backdrop" aria-hidden="true">
      {shapes}
      {/* The light stays put and covers the page; only the shapes inside it move. */}
      <div className="backdrop-light">{shapes}</div>
    </div>
  );
}

/** For a page with no shapes: the next level page draws a new set. */
export function forgetBackdrop() {
  held = null;
}

function Shapes({ pictures, layers }: Look) {
  return (
    <>
      {layers.map((layer, depth) => (
        <div
          key={depth}
          className="backdrop-depth"
          style={{ "--follow": DEPTHS[depth].follow, "--faint": DEPTHS[depth].opacity } as CSSProperties}
        >
          {layer.map((shape, i) => (
            <div
              key={i}
              className="backdrop-shape"
              style={{
                left: `calc(${shape.x}% - ${shape.size / 2}px)`,
                top: `calc(${shape.y}% - ${shape.size / 2}px)`,
                width: shape.size,
                height: shape.size,
                rotate: `${shape.turn}deg`,
                maskImage: `url("${pictures[shape.cell % pictures.length]}")`,
              }}
            />
          ))}
        </div>
      ))}
    </>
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
