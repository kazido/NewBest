// Draws a level's YouTube thumbnail, after a Photoshop design called Flat Major: a real
// frame pinched toward the middle, darkened, lens flares and two soft glows, and
// the level's name in bevelled, glowing letters with glints and gold dust.
// Drawn here, so the previews and the saved picture are the same thing.

export const WIDTH = 1920;
export const HEIGHT = 1080;

/** The frame is zoomed this much, all of the extra cut off the top with the game's progress bar. */
const ZOOM = 1.2;
/** How strong the pinch is. */
const PINCH = 0.32;

export const FONTS = [
  { id: "birthstone", name: "Flowing", family: "Thumb Birthstone", weight: 400, tracking: 0, upper: false, tilt: 5 },
  { id: "kaushan", name: "Brush", family: "Thumb Kaushan", weight: 400, tracking: 0, upper: false, tilt: 5 },
  { id: "playfair", name: "Italic", family: "Thumb Playfair", weight: 800, tracking: 0, upper: false, tilt: 3 },
  { id: "cormorant", name: "Serif", family: "Thumb Cormorant", weight: 700, tracking: 0.05, upper: true, tilt: 0 },
  { id: "cinzel", name: "Roman", family: "Thumb Cinzel", weight: 700, tracking: 0.03, upper: true, tilt: 0 },
  { id: "pirata", name: "Gothic", family: "Thumb Pirata", weight: 400, tracking: 0.01, upper: false, tilt: 0 },
  { id: "bebas", name: "Tall", family: "Thumb Bebas", weight: 400, tracking: 0.03, upper: true, tilt: 0 },
  { id: "montserrat", name: "Heavy", family: "Thumb Montserrat", weight: 900, tracking: 0, upper: true, tilt: 0 },
  { id: "jost", name: "Thin", family: "Thumb Jost", weight: 300, tracking: 0.16, upper: true, tilt: 0 },
  { id: "orbitron", name: "Tech", family: "Thumb Orbitron", weight: 800, tracking: 0.04, upper: true, tilt: 0 },
] as const;

export const COLORS = [
  { id: "level", name: "Level color", hue: null },
  { id: "gold", name: "Gold", hue: 40 },
  { id: "ice", name: "Ice", hue: 202 },
  { id: "violet", name: "Violet", hue: 272 },
  { id: "rose", name: "Rose", hue: 338 },
  { id: "silver", name: "Silver", hue: null },
] as const;

export const PLACES = [
  { id: "top", name: "Top", middle: 0.28 },
  { id: "middle", name: "Middle", middle: 0.51 },
  { id: "bottom", name: "Bottom", middle: 0.72 },
] as const;

export type FontId = (typeof FONTS)[number]["id"];
export type ColorId = (typeof COLORS)[number]["id"];
export type PlaceId = (typeof PLACES)[number]["id"];

export interface Look {
  name: string;
  font: FontId;
  color: ColorId;
  place: PlaceId;
  /** 1 is the size picked to fit. */
  size: number;
}

/** A frame ready to draw on, with what is read off it once. */
export interface Frame {
  picture: HTMLCanvasElement;
  /** The level's main color, 0 to 360, and whether it has one at all. */
  hue: number;
  colorful: boolean;
  /** How bright it looks, 0 to 1: a strong red counts, though it is not light. */
  light: number;
}

const GRID_W = 160;
const GRID_H = 90;

function canvas(width: number, height: number) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  return c;
}

const context = (c: HTMLCanvasElement) => c.getContext("2d", { willReadFrequently: true })!;

/** Loads the fonts, which a canvas does not wait for on its own. */
export const loadThumbFonts = () => Promise.all(FONTS.map((f) => document.fonts.load(`${f.weight} 100px "${f.family}"`)));

function sample(source: CanvasImageSource) {
  const ctx = context(canvas(GRID_W, GRID_H));
  ctx.drawImage(source, 0, 0, GRID_W, GRID_H);
  return ctx.getImageData(0, 0, GRID_W, GRID_H).data;
}

/** Pinches the picture toward its middle, leaving the corners where they are. */
function pinch(source: HTMLCanvasElement) {
  const from = context(source).getImageData(0, 0, WIDTH, HEIGHT).data;
  const out = canvas(WIDTH, HEIGHT);
  const ctx = context(out);
  const to = ctx.createImageData(WIDTH, HEIGHT);
  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;
  const corner = Math.hypot(cx, cy);
  /** Past the edge, the picture folds back. */
  const fold = (v: number, size: number) => Math.abs(v < size - 1.001 ? v : 2 * (size - 1.001) - v);
  for (let y = 0, i = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++, i += 4) {
      const r = Math.max(1, Math.hypot(x - cx, y - cy)) / corner;
      const f = Math.sin((Math.PI / 2) * Math.min(1, r)) ** -PINCH;
      const sx = fold(cx + (x - cx) * f, WIDTH);
      const sy = fold(cy + (y - cy) * f, HEIGHT);
      const x0 = sx | 0;
      const y0 = sy | 0;
      const ax = sx - x0;
      const ay = sy - y0;
      const a = (y0 * WIDTH + x0) * 4;
      const b = a + WIDTH * 4;
      for (let c = 0; c < 3; c++) {
        const upper = from[a + c] + (from[a + c + 4] - from[a + c]) * ax;
        const lower = from[b + c] + (from[b + c + 4] - from[b + c]) * ax;
        to.data[i + c] = upper + (lower - upper) * ay;
      }
      to.data[i + 3] = 255;
    }
  }
  ctx.putImageData(to, 0, 0);
  return out;
}

export function readFrame(source: CanvasImageSource, width: number, height: number): Frame {
  const cut = canvas(WIDTH, HEIGHT);
  const cover = Math.max(WIDTH / width, HEIGHT / height) * ZOOM;
  const w = width * cover;
  const h = height * cover;
  context(cut).drawImage(source, (WIDTH - w) / 2, HEIGHT - h, w, h);
  const picture = pinch(cut);

  // Softer toward the edges, as through a lens. The middle stays sharp.
  const soft = canvas(WIDTH, HEIGHT);
  const s = context(soft);
  s.filter = "blur(4px)";
  s.drawImage(picture, 0, 0);
  s.filter = "none";
  s.globalCompositeOperation = "destination-in";
  const edge = s.createRadialGradient(WIDTH / 2, HEIGHT / 2, WIDTH * 0.26, WIDTH / 2, HEIGHT / 2, WIDTH * 0.52);
  edge.addColorStop(0, "rgb(0 0 0 / 0)");
  edge.addColorStop(1, "rgb(0 0 0 / 1)");
  s.fillStyle = edge;
  s.fillRect(0, 0, WIDTH, HEIGHT);
  context(picture).drawImage(soft, 0, 0);

  const data = sample(picture);
  const bins = new Float32Array(36);
  let light = 0;
  let colored = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
    const max = Math.max(r, g, b);
    light += (0.2126 * r + 0.7152 * g + 0.0722 * b + max) / 2;
    const span = max - Math.min(r, g, b);
    if (!span || span / max < 0.35) continue;
    const hue = max === r ? (g - b) / span : max === g ? (b - r) / span + 2 : (r - g) / span + 4;
    const weight = span * max;
    bins[Math.floor(((hue * 60 + 360) % 360) / 10) % 36] += weight;
    colored += weight;
  }
  const pixels = data.length / 4;
  // The most common hue, counted with its neighbors.
  let best = 0;
  let most = -1;
  for (let i = 0; i < 36; i++) {
    const around = bins[(i + 35) % 36] + 2 * bins[i] + bins[(i + 1) % 36];
    if (around > most) [best, most] = [i, around];
  }
  return { picture, hue: best * 10 + 5, colorful: colored / pixels > 0.02, light: light / pixels };
}

/** How well a frame would do as a background: detail and color, not black or washed out. */
export function frameScore(source: CanvasImageSource) {
  const data = sample(source);
  let sum = 0;
  let squares = 0;
  let color = 0;
  let glare = 0;
  const count = GRID_W * GRID_H;
  for (let i = 0; i < count; i++) {
    const [r, g, b] = [data[i * 4] / 255, data[i * 4 + 1] / 255, data[i * 4 + 2] / 255];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += l;
    squares += l * l;
    if (l > 0.7) glare++;
    color += Math.max(r, g, b) - Math.min(r, g, b);
  }
  const mean = sum / count;
  const spread = Math.sqrt(Math.max(0, squares / count - mean * mean));
  return spread + (color / count) * 0.6 - Math.max(0, mean - 0.6) * 1.5 - Math.max(0, 0.12 - mean) * 3 - (glare / count) * 1.5;
}

type Font = (typeof FONTS)[number];

interface Title {
  lines: { text: string; x: number; y: number }[];
  size: number;
  width: number;
  height: number;
}

/** The name fitted to the title's box: one line, or two when that makes it much larger. */
function fit(name: string, font: Font, scale: number): Title {
  const ctx = context(canvas(1, 1));
  const base = 200;
  ctx.font = `${font.weight} ${base}px "${font.family}"`;
  ctx.letterSpacing = `${font.tracking * base}px`;
  const measure = (text: string) => {
    const m = ctx.measureText(text);
    return { text, left: -m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight - font.tracking * base, up: m.actualBoundingBoxAscent, down: m.actualBoundingBoxDescent };
  };
  const step = base * (font.upper ? 0.98 : 0.86);
  const arrange = (texts: string[]) => {
    const lines = texts.map(measure);
    const width = Math.max(...lines.map((l) => l.right - l.left));
    const top = -lines[0].up;
    const bottom = (lines.length - 1) * step + lines[lines.length - 1].down;
    const height = bottom - top;
    const size = Math.min(1500 / width, (lines.length > 1 ? 560 : 430) / height);
    // Each line centred, the block centred on 0,0.
    return { size, width, height, lines: lines.map((l, i) => ({ text: l.text, x: -(l.left + l.right) / 2, y: i * step - (top + bottom) / 2 })) };
  };
  const text = font.upper ? name.toUpperCase() : name;
  let best = arrange([text]);
  const words = text.split(/\s+/);
  for (let i = 1; i < words.length; i++) {
    const two = arrange([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
    if (two.size > best.size * (best.lines.length > 1 ? 1 : 1.3)) best = two;
  }
  const k = best.size * scale;
  return {
    size: base * k,
    width: best.width * k,
    height: best.height * k,
    lines: best.lines.map((l) => ({ text: l.text, x: l.x * k, y: l.y * k })),
  };
}

const hsl = (h: number, s: number, l: number, a = 1) => `hsl(${((h % 360) + 360) % 360} ${Math.min(100, Math.max(0, s))}% ${l}% / ${a})`;

/** The hue and saturation (0 to 1) of a color choice on a frame. */
function tone(color: ColorId, frame: Frame): [number, number] {
  if (color === "silver") return [215, 0.08];
  const fixed = COLORS.find((c) => c.id === color)!.hue;
  if (fixed != null) return [fixed, 1];
  return frame.colorful ? [frame.hue, 1] : [215, 0.08];
}

/** The same random numbers for the same name, so the dust doesn't jump around. */
function random(seed: string) {
  let n = 2166136261;
  for (const c of seed) n = Math.imul(n ^ c.codePointAt(0)!, 16777619);
  return () => {
    n = (n + 0x6d2b79f5) | 0;
    let t = Math.imul(n ^ (n >>> 15), 1 | n);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function drawThumbnail(target: HTMLCanvasElement, frame: Frame, look: Look) {
  const ctx = context(target);
  /** Previews are the same drawing, smaller. Blurs don't follow the transform, so they are scaled by hand. */
  const k = target.width / WIDTH;
  const soften = (c: CanvasRenderingContext2D, px: number) => (c.filter = px ? `blur(${px * k}px)` : "none");
  const [hue, sat] = tone(look.color, frame);
  const vivid = (s: number) => s * sat;

  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  ctx.filter = "saturate(1.08)";
  ctx.drawImage(frame.picture, 0, 0);
  ctx.filter = "none";

  // Darkened, more for a bright frame, with a darker floor and corners.
  const keep = Math.min(0.8, Math.max(0.36, 0.24 / Math.max(frame.light, 0.01)));
  ctx.fillStyle = `rgb(0 0 0 / ${1 - keep})`;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const floor = ctx.createLinearGradient(0, HEIGHT * 0.6, 0, HEIGHT);
  floor.addColorStop(0, "rgb(0 0 0 / 0)");
  floor.addColorStop(1, "rgb(0 0 0 / 0.55)");
  ctx.fillStyle = floor;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const corners = ctx.createRadialGradient(WIDTH / 2, HEIGHT / 2, HEIGHT * 0.45, WIDTH / 2, HEIGHT / 2, WIDTH * 0.62);
  corners.addColorStop(0, "rgb(0 0 0 / 0)");
  corners.addColorStop(1, "rgb(0 0 0 / 0.45)");
  ctx.fillStyle = corners;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // A lens flare: ghosts on a line from the top left to the bottom right.
  ctx.globalCompositeOperation = "screen";
  const ghost = (t: number, r: number, color: string, soft: number, ring = 0) => {
    soften(ctx, soft);
    ctx.beginPath();
    ctx.arc(WIDTH * (-0.02 + 1.04 * t), HEIGHT * (-0.02 + 1.04 * t), r, 0, Math.PI * 2);
    ctx.lineWidth = ring;
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    if (ring) ctx.stroke();
    else ctx.fill();
  };
  ghost(0.11, 90, hsl(hue + 230, vivid(45), 40, 0.22), 14);
  ghost(0.27, 40, hsl(hue, vivid(70), 50, 0.22), 3);
  ghost(0.54, 125, hsl(hue + 8, vivid(70), 45, 0.11), 4);
  ghost(0.6, 75, hsl(hue + 15, vivid(70), 55, 0.1), 3);
  ghost(0.73, 100, hsl(hue + 120, vivid(80), 32, 0.28), 16);
  ghost(0.9, 250, hsl(hue + 60, vivid(80), 27, 0.22), 6);
  ghost(0.9, 250, hsl(hue + 120, vivid(80), 45, 0.3), 4, 8);
  ghost(0.93, 300, hsl(hue + 260, vivid(60), 55, 0.22), 6, 12);
  soften(ctx, 0);

  const name = look.name.trim();
  if (!name) {
    ctx.globalCompositeOperation = "source-over";
    return;
  }
  const font = FONTS.find((f) => f.id === look.font)!;
  const title = fit(name, font, look.size);
  const tilt = (-font.tilt * Math.PI) / 180;
  // Room for the tilt, so the letters stay on the picture.
  const reach = (title.height * Math.cos(tilt) + title.width * Math.sin(-tilt)) / 2 + 30;
  const cx = WIDTH / 2 + 20;
  const cy = Math.min(HEIGHT - reach, Math.max(reach, PLACES.find((p) => p.id === look.place)!.middle * HEIGHT));

  // On a bright or busy frame, a soft shade under the name so it stands clear.
  const depth0 = Math.min(0.55, Math.max(0, frame.light - 0.2) * 1.2);
  if (depth0) {
    ctx.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(title.width * 0.75, title.height * 0.95);
    const under = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    under.addColorStop(0, `rgb(0 0 0 / ${depth0})`);
    under.addColorStop(0.6, `rgb(0 0 0 / ${depth0 * 0.7})`);
    under.addColorStop(1, "rgb(0 0 0 / 0)");
    ctx.fillStyle = under;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
    ctx.globalCompositeOperation = "screen";
  }

  // Two soft glows behind the name.
  for (const dx of [-0.29, 0.24]) {
    const x = cx + dx * title.width;
    const g = ctx.createRadialGradient(x, cy, 0, x, cy, 430);
    g.addColorStop(0, hsl(hue, vivid(95), 24, 0.85));
    g.addColorStop(0.45, hsl(hue, vivid(95), 22, 0.4));
    g.addColorStop(1, "rgb(0 0 0 / 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
  }
  ctx.globalCompositeOperation = "source-over";

  const layer = () => {
    const l = context(canvas(target.width, target.height));
    l.setTransform(k, 0, 0, k, 0, 0);
    return l;
  };
  /** The letters' shape, moved by dx, dy, `grow` wider all round. */
  const letters = (l: CanvasRenderingContext2D, style: string | CanvasGradient, grow = 0, dx = 0, dy = 0) => {
    l.save();
    l.translate(cx + dx, cy + dy);
    l.rotate(tilt);
    l.font = `${font.weight} ${title.size}px "${font.family}"`;
    l.letterSpacing = `${font.tracking * title.size}px`;
    l.fillStyle = style;
    l.strokeStyle = style;
    l.lineWidth = grow * 2;
    l.lineJoin = "round";
    for (const line of title.lines) {
      if (grow) l.strokeText(line.text, line.x, line.y);
      l.fillText(line.text, line.x, line.y);
    }
    l.restore();
  };
  const lay = (from: CanvasRenderingContext2D, soft = 0, alpha = 1, mode: GlobalCompositeOperation = "source-over") => {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = mode;
    soften(ctx, soft);
    ctx.drawImage(from.canvas, 0, 0);
    ctx.restore();
  };

  // Drop shadow, outer glow, then a thin dark outline.
  const shadow = layer();
  letters(shadow, "#000", 6, 6, 10);
  lay(shadow, 10, 0.9);
  const glow = layer();
  letters(glow, hsl(hue + 4, vivid(100), 50), 7);
  lay(glow, 20, 0.6, "lighter");
  lay(glow, 44, 0.45, "lighter");
  const stroke = layer();
  letters(stroke, hsl(hue - 3, vivid(100), 10), Math.max(2.5, title.size * 0.012));
  lay(stroke);

  // The face: a gradient, deepest at the foot and white at the very top.
  // Reds, pinks, blues and violets are paled so the name still reads.
  const pale = hue > 215 || hue < 22 ? 14 : 0;
  const face = layer();
  // Measured from the middle of the name: letters() moves and tilts the page.
  const fill = face.createLinearGradient(0, title.height / 2, 0, -title.height / 2);
  fill.addColorStop(0, hsl(hue - 6, vivid(100), 46 + pale));
  fill.addColorStop(0.19, hsl(hue + 4, vivid(100), 50 + pale));
  fill.addColorStop(0.5, hsl(hue + 14, vivid(100), 66 + pale / 2));
  fill.addColorStop(0.73, hsl(hue + 8, vivid(100), 56 + pale));
  fill.addColorStop(1, hsl(hue + 14, vivid(100), 90));
  letters(face, fill);

  // A subtle bevel: light on the upper left edges, shade on the lower right.
  const depth = Math.max(1.5, title.size * 0.0075);
  const rim = (color: string, dx: number, dy: number, alpha: number) => {
    const r = layer();
    letters(r, color);
    r.globalCompositeOperation = "destination-out";
    soften(r, depth * 0.5);
    letters(r, "#000", 0, dx, dy);
    face.save();
    face.setTransform(1, 0, 0, 1, 0, 0);
    face.globalCompositeOperation = "source-atop";
    face.globalAlpha = alpha;
    face.drawImage(r.canvas, 0, 0);
    face.restore();
  };
  rim(hsl(hue + 18, vivid(100), 94), depth * 0.6, depth, 0.6);
  rim(hsl(hue - 8, vivid(100), 24), -depth * 0.6, -depth, 0.7);
  lay(face);

  // Where the letters are, on a small grid, to hang the glints and dust on.
  const small = context(canvas(WIDTH / 4, HEIGHT / 4));
  small.scale(0.25, 0.25);
  letters(small, "#000");
  const alpha = small.getImageData(0, 0, WIDTH / 4, HEIGHT / 4).data;
  const solid = (x: number, y: number) => x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT && alpha[((y >> 2) * (WIDTH / 4) + (x >> 2)) * 4 + 3] > 127;
  const points: [number, number][] = [];
  for (let y = 0; y < HEIGHT; y += 4) for (let x = 0; x < WIDTH; x += 4) if (solid(x, y)) points.push([x, y]);
  if (!points.length) return;

  ctx.globalCompositeOperation = "screen";
  // Glints on the highest point of the letters in each third.
  const left = points.reduce((m, p) => Math.min(m, p[0]), WIDTH);
  const third = (points.reduce((m, p) => Math.max(m, p[0]), 0) + 4 - left) / 3;
  [120, 160, 110].forEach((length, i) => {
    const inside = points.filter((p) => p[0] >= left + third * i && p[0] < left + third * (i + 1));
    if (!inside.length) return;
    const [x, y] = inside.reduce((a, b) => (b[1] < a[1] ? b : a));
    const spot = (rx: number, ry: number, a: number) => {
      ctx.save();
      ctx.translate(x, y + 10);
      ctx.rotate(tilt);
      ctx.scale(rx, ry);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, `rgb(255 250 235 / ${a})`);
      g.addColorStop(1, "rgb(255 250 235 / 0)");
      ctx.fillStyle = g;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    };
    spot(length, 4, 1);
    spot(16, 16, 0.9);
  });

  // Dust: under and beside the letters, and gathered in the corners.
  const rand = random(name);
  const mote = (x: number, y: number, r: number, a: number) => {
    ctx.fillStyle = hsl(hue + 17, vivid(100), 75, a);
    ctx.shadowColor = hsl(hue + 8, vivid(100), 50);
    ctx.shadowBlur = 9 * k;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  for (let n = 0, tries = 0; n < 150 && tries < 3000; tries++) {
    const [px, py] = points[Math.floor(rand() * points.length)];
    const x = Math.round(px + (rand() - 0.35) * 130);
    const y = Math.round(py + (rand() - 0.2) * 130);
    if (solid(x, y) || solid(x - 8, y) || solid(x + 8, y) || solid(x, y - 8) || solid(x, y + 8)) continue;
    mote(x, y, 0.8 + rand() ** 2 * 2.4, 0.4 + rand() * 0.6);
    n++;
  }
  // A few large, soft specks in front of everything.
  for (let n = 0; n < 14; n++) {
    const [px, py] = points[Math.floor(rand() * points.length)];
    const x = px + (rand() - 0.5) * 520;
    const y = py + (rand() - 0.4) * 380;
    if (solid(Math.round(x), Math.round(y))) continue;
    soften(ctx, 1.5 + rand() * 3);
    mote(x, y, 3 + rand() * 6, 0.35 + rand() * 0.45);
  }
  soften(ctx, 0);
  for (const [x, y, count] of [[0, 0, 30], [WIDTH, 0, 10], [0, HEIGHT, 20], [WIDTH, HEIGHT, 35]]) {
    for (let n = 0; n < count; n++) {
      const spread = () => Math.abs(rand() + rand() - 1) * 240;
      mote(Math.abs(x - spread()), Math.abs(y - spread()), 0.8 + rand() ** 2 * 2.6, 0.4 + rand() * 0.6);
    }
  }
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.globalCompositeOperation = "source-over";
}

/** YouTube takes thumbnails up to 2 MB. */
const LIMIT = 2_000_000;

export async function thumbnailJpeg(frame: Frame, look: Look): Promise<Blob> {
  const full = canvas(WIDTH, HEIGHT);
  drawThumbnail(full, frame, look);
  for (let quality = 0.95; ; quality -= 0.07) {
    const blob = await new Promise<Blob>((done, fail) =>
      full.toBlob((b) => (b ? done(b) : fail(new Error("Couldn't make the picture."))), "image/jpeg", quality),
    );
    if (blob.size < LIMIT || quality < 0.5) return blob;
  }
}

export function thumbnailPng(frame: Frame, look: Look): HTMLCanvasElement {
  const full = canvas(WIDTH, HEIGHT);
  drawThumbnail(full, frame, look);
  return full;
}
