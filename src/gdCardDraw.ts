// Draws the two shareable profile cards on a canvas, so what is shown is exactly
// the picture that gets shared. A stat with no data is left out.

import { formatPlaytime } from "./format";
import { ACCENT, glyphs, LETTER, LOGO_WIDTH, MARK_N, MARK_SCALE, MARK_TIP, PEN, WORD_AT } from "./logoShapes";
import type { CardLevel, GdCard } from "./api";

/** Everything a card shows. Pictures that could not be had are null or left out. */
export interface CardData {
  name: string;
  /** The player's icons from their game, the cube first. */
  icons: CanvasImageSource[];
  stars: number | null;
  moons: number | null;
  starIcon: CanvasImageSource | null;
  moonIcon: CanvasImageSource | null;
  /** The game's demon faces, in the order of `stats.tiers`. */
  tierIcons: (CanvasImageSource | null)[];
  /** The hardest level's picture, and the favorite's. */
  art: CanvasImageSource | null;
  favoriteArt: CanvasImageSource | null;
  stats: GdCard;
}

/** What the card for a beaten level shows. */
export interface BeatenData {
  /** The player's name; empty if not known. */
  name: string;
  levelName: string;
  creator: string;
  attempts: number;
  /** 0 unless it covers all the attempts. */
  playedMs: number;
  art: CanvasImageSource | null;
  icons: CanvasImageSource[];
}

/** Where on a card the favorite level is, in the picture's own pixels. */
export interface Spot {
  x: number;
  y: number;
  w: number;
  h: number;
}

const WIDTH = 1200;
const HEIGHT = 675;

export const CARDS = [
  { id: "hardest", name: "Hardest", width: WIDTH, height: HEIGHT, draw: drawHardest },
  { id: "demons", name: "Demons", width: WIDTH, height: HEIGHT, draw: drawDemons },
] as const;

const FAMILY = '"Card Heros"';
const font = (size: number) => `italic 700 ${size}px ${FAMILY}, Arial, sans-serif`;

/** Waits for the card's font, which a canvas will not load by itself. */
export async function loadCardFont() {
  await Promise.all([document.fonts.load(font(40)), document.fonts.load("400 40px Pusab")]);
}

const BG = "#0e0f13";
const PANEL = "#14161c";
const BORDER = "#262a35";
const TEXT = "#f4f6fa";
const SOFT = "#cfd3dc";
const MUTED = "#8b91a1";
const GREEN = "#4fd18b";
const GOLD = "#ffc857";
const LILAC = "#b9a6ff";

type Ctx = CanvasRenderingContext2D;

interface TextStyle {
  color?: string;
  align?: "left" | "center" | "right";
  /** The widest it may be; it shrinks, then is cut short. */
  max?: number;
  /** Without the soft dark edge that lifts it off a picture. */
  flat?: boolean;
}

/** Writes one line and says how wide it came out. */
function text(ctx: Ctx, value: string, x: number, y: number, size: number, style: TextStyle = {}): number {
  const { color = TEXT, align = "left", max = Infinity, flat = false } = style;
  const smallest = Math.max(18, size * 0.55);
  let at = size;
  ctx.font = font(at);
  while (at > smallest && ctx.measureText(value).width > max) ctx.font = font(--at);
  let shown = value;
  // By whole characters, so an emoji is never split.
  const chars = [...value];
  while (chars.length > 1 && ctx.measureText(shown).width > max) {
    chars.pop();
    shown = `${chars.join("").trimEnd()}…`;
  }
  const { width } = ctx.measureText(shown);
  const left = align === "center" ? x - width / 2 : align === "right" ? x - width : x;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  if (!flat) {
    ctx.fillStyle = "rgba(0,0,0,0.5)";
    ctx.fillText(shown, left + 1, y + size * 0.07);
  }
  ctx.fillStyle = color;
  ctx.fillText(shown, left, y);
  return width;
}

function rounded(ctx: Ctx, x: number, y: number, w: number, h: number, radius = 14) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
}

function outline(ctx: Ctx, x: number, y: number, w: number, h: number) {
  rounded(ctx, x, y, w, h);
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function panel(ctx: Ctx, x: number, y: number, w: number, h: number) {
  rounded(ctx, x, y, w, h);
  ctx.fillStyle = PANEL;
  ctx.fill();
  outline(ctx, x, y, w, h);
}

const sizeOf = (image: CanvasImageSource) => {
  const { width, height } = image as { width: number; height: number };
  return { width, height };
};

/** Fills the area with the picture, cropping what does not fit. */
function cover(ctx: Ctx, image: CanvasImageSource, x: number, y: number, w: number, h: number) {
  const from = sizeOf(image);
  const scale = Math.max(w / from.width, h / from.height);
  const sw = w / scale;
  const sh = h / scale;
  ctx.drawImage(image, (from.width - sw) / 2, (from.height - sh) / 2, sw, sh, x, y, w, h);
}

/** The whole picture inside a square around a point. */
function fit(ctx: Ctx, image: CanvasImageSource | null, cx: number, cy: number, box: number) {
  if (!image) return;
  const { width, height } = sizeOf(image);
  const scale = box / Math.max(width, height, 1);
  ctx.drawImage(image, cx - (width * scale) / 2, cy - (height * scale) / 2, width * scale, height * scale);
}

/** A shade running from one point to another, over an area. */
function fade(ctx: Ctx, [x, y, w, h]: number[], [x0, y0, x1, y1]: number[], stops: [number, string][]) {
  const shade = ctx.createLinearGradient(x0, y0, x1, y1);
  for (const [at, color] of stops) shade.addColorStop(at, color);
  ctx.fillStyle = shade;
  ctx.fillRect(x, y, w, h);
}

const CLEAR = "rgba(14,15,19,0)";
const shaded = (alpha: number) => `rgba(14,15,19,${alpha})`;

/** The game cuts each icon to what is drawn, so they share the cube's scale. */
function iconRow(ctx: Ctx, icons: CanvasImageSource[], x: number, cy: number, cube: number, max: number, gap = 12) {
  if (icons.length === 0) return;
  const unit = cube / Math.max(sizeOf(icons[0]).width, 1);
  const sizes = icons.map((image) => ({ image, w: sizeOf(image).width * unit, h: sizeOf(image).height * unit }));
  // The pictures are far bigger than drawn here.
  ctx.imageSmoothingQuality = "high";
  const scale = Math.min(1, max / sizes.reduce((sum, i) => sum + i.w + gap, -gap));
  let at = x;
  for (const { image, w, h } of sizes) {
    ctx.drawImage(image, at, cy - (h * scale) / 2, w * scale, h * scale);
    at += (w + gap) * scale;
  }
}

/** The logo, `height` high, centered on a point. */
function logo(ctx: Ctx, cx: number, cy: number, height: number) {
  const k = height / 40;
  ctx.save();
  ctx.translate(cx - (LOGO_WIDTH * k) / 2, cy - 16 * k);
  ctx.scale(k, k);
  ctx.save();
  ctx.scale(MARK_SCALE, MARK_SCALE);
  ctx.fillStyle = TEXT;
  ctx.fill(new Path2D(MARK_N));
  ctx.fillStyle = ACCENT;
  ctx.fill(new Path2D(MARK_TIP));
  ctx.restore();

  ctx.translate(WORD_AT, 1);
  ctx.scale(LETTER, LETTER);
  ctx.lineWidth = PEN;
  ctx.lineCap = "round";
  for (const { at, accent, strokes } of glyphs) {
    ctx.save();
    ctx.translate(at, 0);
    ctx.strokeStyle = accent ? ACCENT : TEXT;
    ctx.stroke(new Path2D(strokes));
    ctx.restore();
  }
  ctx.restore();
}

const number = (n: number) => n.toLocaleString("en-US");
const demonTotal = (stats: GdCard) => stats.tiers.reduce((sum, t) => sum + t.count, 0);
const NOWHERE: Spot = { x: 0, y: 0, w: 0, h: 0 };

/** The hardest level is the picture; the game's totals sit under it. */
function drawHardest(ctx: Ctx, data: CardData, _inviting: boolean): Spot {
  const { stats } = data;
  const level = stats.hardest;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (data.art) {
    cover(ctx, data.art, 260, 0, 940, 520);
    fade(ctx, [260, 0, 740, 520], [260, 0, 1000, 0], [[0, BG], [0.35, shaded(0.9)], [1, CLEAR]]);
    fade(ctx, [0, 400, WIDTH, 120], [0, 400, 0, 520], [[0, CLEAR], [1, BG]]);
  }

  if (data.name) text(ctx, data.name, 48, 82, 44, { max: 700 });
  iconRow(ctx, data.icons, 48, data.name ? 128 : 80, 44, 600);
  if (!level) text(ctx, "No hardest level yet", 50, 310, 44, { color: SOFT });
  if (level) {
    text(ctx, "Hardest", 50, 232, 28, { color: LILAC });
    text(ctx, level.name, 46, 310, 76, { max: 760 });
    if (level.creator) text(ctx, `by ${level.creator}`, 50, 356, 28, { color: SOFT, max: 700 });
    let y = 434;
    if (level.rank !== null) {
      text(ctx, `#${level.rank}`, 50, y, 50, { color: LILAC });
      y += 50;
    }
    if (stats.attempts !== null) {
      text(ctx, `${number(stats.attempts)} ${stats.attempts === 1 ? "attempt" : "attempts"}`, 50, y, 28, { color: SOFT });
    }
  }

  panel(ctx, 24, 532, 1152, 119);
  const extreme = stats.tiers.length - 1;
  const totals = [
    { value: stats.tiers[extreme]?.count, label: "Extreme", icon: data.tierIcons[extreme], size: 74 },
    { value: demonTotal(stats), label: "Demons", icon: data.tierIcons[2], size: 74 },
    { value: data.stars, label: "Stars", icon: data.starIcon, size: 66 },
    { value: data.moons, label: "Moons", icon: data.moonIcon, size: 60 },
  ].filter((t) => t.value);
  totals.forEach((t, i) => {
    const x = 56 + i * 218;
    fit(ctx, t.icon ?? null, x + 32, 591, t.size);
    text(ctx, number(t.value!), x + 80, 592, 40, { max: 134 });
    text(ctx, t.label, x + 80, 625, 20, { color: MUTED });
  });
  ctx.fillStyle = BORDER;
  ctx.fillRect(925, 552, 1.5, 79);
  logo(ctx, (926.5 + 1176) / 2, 591.5, 32);
  return NOWHERE;
}

const INVITE = "Pick your favorite level";

/** The empty favorite's place, shown in the app only and never shared. */
function invite(ctx: Ctx, { x, y, w, h }: Spot) {
  panel(ctx, x, y, w, h);
  ctx.save();
  ctx.setLineDash([12, 10]);
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 2;
  rounded(ctx, x, y, w, h);
  ctx.stroke();
  ctx.restore();
  text(ctx, `★  ${INVITE}`, x + w / 2, y + h / 2 + 10, 28, { color: GOLD, align: "center", max: w - 32 });
}

/** A level with its picture behind it. */
function tile(ctx: Ctx, spot: Spot, label: string, color: string, level: CardLevel, art: CanvasImageSource | null) {
  const { x, y, w, h } = spot;
  ctx.save();
  rounded(ctx, x, y, w, h);
  ctx.clip();
  ctx.fillStyle = PANEL;
  ctx.fillRect(x, y, w, h);
  if (art) {
    cover(ctx, art, x, y, w, h);
    fade(ctx, [x, y, w, 70], [0, y, 0, y + 70], [[0, shaded(0.85)], [1, CLEAR]]);
    // Black under the names, over the lower half.
    fade(ctx, [x, y + h * 0.4, w, h * 0.6], [0, y + h * 0.4, 0, y + h], [[0, "rgba(0,0,0,0)"], [0.45, "rgba(0,0,0,0.82)"], [1, "rgba(0,0,0,0.96)"]]);
  }
  ctx.restore();
  outline(ctx, x, y, w, h);

  const bottom = y + h;
  text(ctx, label, x + 22, y + 35, 23, { color, flat: true });
  text(ctx, level.name, x + 22, bottom - 50, 36, { max: w - 44, flat: true });
  const rank = level.rank === null ? 0 : text(ctx, `#${level.rank}`, x + w - 22, bottom - 17, 30, { align: "right", flat: true }) + 16;
  if (level.creator) text(ctx, `by ${level.creator}`, x + 22, bottom - 17, 21, { color: SOFT, max: w - 44 - rank, flat: true });
}

/** Demons beaten by difficulty, over the hardest and the all-time favorite. */
function drawDemons(ctx: Ctx, data: CardData, inviting: boolean): Spot {
  const { stats } = data;
  const { hardest, favorite } = stats;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  const [cube] = data.icons;
  fit(ctx, cube ?? null, 70, 58, 52);
  let x = cube ? 110 : 46;
  if (data.name) x += text(ctx, data.name, x, 70, 32, { max: 520 }) + 28;
  const total = demonTotal(stats);
  text(ctx, total > 0 ? `${number(total)} ${total === 1 ? "Demon" : "Demons"}` : "Demons", x, 70, 32, { color: GREEN });
  logo(ctx, 1158 - (LOGO_WIDTH * 0.8) / 2, 58, 32);

  const tiles = hardest !== null || favorite !== null || inviting;
  // Alone, the faces take the middle of the card.
  const top = tiles ? 110 : 234;
  panel(ctx, 24, top, 1152, 263);
  stats.tiers.forEach((tier, i) => {
    const cx = 24 + (1152 / stats.tiers.length) * (i + 0.5);
    const face = data.tierIcons[i];
    if (face) ctx.drawImage(face, cx - 72, top + 12, 144, 129.6);
    text(ctx, number(tier.count), cx, top + 196, 50, { align: "center" });
    text(ctx, tier.name, cx, top + 235, 21, { color: MUTED, align: "center" });
  });
  if (!tiles) return NOWHERE;

  const both = hardest !== null && (favorite !== null || inviting);
  const whole = { x: 24, y: 389, w: 1152, h: 262 };
  const left = both ? { ...whole, w: 568 } : whole;
  const right = both ? { ...whole, x: 608, w: 568 } : whole;
  if (hardest) tile(ctx, left, "Hardest", LILAC, hardest, data.art);
  if (favorite) tile(ctx, right, "All-time favorite", GOLD, favorite, data.favoriteArt);
  else if (inviting) invite(ctx, right);
  return favorite || inviting ? right : NOWHERE;
}

export const BEATEN_CARD = { width: WIDTH, height: HEIGHT };

/** The beaten card's lettering: the game's title font. */
const gameFont = (size: number) => `400 ${size}px Pusab, ${FAMILY}, Arial, sans-serif`;
const OFF_WHITE = "#f4f2ef";
const BLACK = (alpha: number) => `rgba(10,10,11,${alpha})`;

/** One line of the beaten card, shrunk to `max`, its ink starting exactly at x.
 *  `face` is its font, the game's unless given. `gold` shades it like the
 *  game's golden lettering. */
function inkText(ctx: Ctx, value: string, x: number, y: number, size: number, { color = OFF_WHITE, max = Infinity, gold = false, face = gameFont } = {}) {
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  let at = size;
  const measure = () => {
    ctx.font = face(at);
    // The game font's own space is very wide.
    ctx.wordSpacing = face === gameFont ? `${-0.2 * at}px` : "0px";
    return ctx.measureText(value);
  };
  let m = measure();
  while (at > 20 && m.actualBoundingBoxLeft + m.actualBoundingBoxRight > max) {
    at--;
    m = measure();
  }
  const left = x + m.actualBoundingBoxLeft;
  if (gold) {
    ctx.lineJoin = "round";
    ctx.lineWidth = at * 0.11;
    ctx.strokeStyle = "#000";
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    const drop = at * 0.055;
    ctx.strokeText(value, left + drop, y + drop);
    ctx.fillText(value, left + drop, y + drop);
    ctx.strokeText(value, left, y);
    const shade = ctx.createLinearGradient(0, y - m.actualBoundingBoxAscent, 0, y);
    shade.addColorStop(0, "#fff789");
    shade.addColorStop(0.45, "#ffd52e");
    shade.addColorStop(1, "#ff8c00");
    ctx.fillStyle = shade;
  } else ctx.fillStyle = color;
  ctx.fillText(value, left, y);
  ctx.restore();
  return { width: m.actualBoundingBoxLeft + m.actualBoundingBoxRight, size: at, ascent: m.actualBoundingBoxAscent };
}

/** A level just beaten: black on the left fading into its picture, its name and
 *  a golden "100%", and who did it. */
export function drawBeaten(ctx: Ctx, data: BeatenData) {
  const left = 64;
  ctx.fillStyle = BLACK(1);
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (data.art) {
    const from = 440;
    const w = WIDTH - from;
    ctx.save();
    ctx.beginPath();
    ctx.rect(from, 0, w, HEIGHT);
    ctx.clip();
    ctx.filter = "brightness(1.3)";
    // A little larger than its place: many pictures have black edges.
    cover(ctx, data.art, from - w * 0.08, -HEIGHT * 0.08, w * 1.16, HEIGHT * 1.16);
    ctx.restore();
    // Eased, so no edge shows where the fade starts or ends.
    const stops = Array.from({ length: 17 }, (_, i): [number, string] => {
      const t = i / 16;
      return [t, BLACK(1 - t * t * (3 - 2 * t))];
    });
    fade(ctx, [from, 0, w, HEIGHT], [from, 0, 1000, 0], stops);
  }

  // Both lines start under the same top margin, however long the name is.
  const size = 104;
  ctx.save();
  ctx.font = gameFont(size);
  const cap = ctx.measureText("H").actualBoundingBoxAscent;
  ctx.restore();
  const top = left + cap;
  inkText(ctx, data.levelName, left, top, size, { max: 660 });
  if (data.creator) inkText(ctx, `by ${data.creator}`, left, top + 52, 30, { color: "#a5a5aa", max: 600, face: font });
  inkText(ctx, "100%", left, top + 146, 88, { gold: true });
  let took = data.attempts > 0 ? `${number(data.attempts)} ${data.attempts === 1 ? "attempt" : "attempts"}` : "";
  if (data.playedMs > 0) took += `${took ? "   " : ""}${formatPlaytime(data.playedMs)}`;
  if (took) inkText(ctx, took, left, top + 204, 32, { color: "#a5a5aa", max: 600, face: font });

  const base = 611;
  let x = left;
  let middle = base - 12;
  if (data.name) {
    const who = inkText(ctx, data.name, left, base, 34, { max: 400 });
    x += who.width + 24;
    middle = base - who.ascent / 2;
  }
  iconRow(ctx, data.icons, x, middle, 34, 460, 11);

  cornerMark(ctx, WIDTH - left - 40, base - 40, 43);
}

/** The mark alone over the picture: black where all of it behind is bright,
 *  else white, with a faint soft shade if parts of it are bright. */
function cornerMark(ctx: Ctx, x: number, y: number, size: number) {
  const pixels = ctx.getImageData(x, y, size, size).data;
  const light: number[] = [];
  const linear = (v: number) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  for (let i = 0; i < pixels.length; i += 4) light.push(0.2126 * linear(pixels[i]) + 0.7152 * linear(pixels[i + 1]) + 0.0722 * linear(pixels[i + 2]));
  light.sort((a, b) => a - b);
  const at = (part: number) => light[Math.floor(part * (light.length - 1))];
  // 0.18 is where black and white stand out equally well.
  const black = at(0.1) > 0.18;
  if (!black && at(0.9) > 0.18) {
    const middle = size / 2;
    const shade = ctx.createRadialGradient(x + middle, y + middle, 0, x + middle, y + middle, size * 1.6);
    shade.addColorStop(0, BLACK(0.5));
    shade.addColorStop(0.45, BLACK(0.32));
    shade.addColorStop(1, BLACK(0));
    ctx.fillStyle = shade;
    ctx.fillRect(x - size * 1.2, y - size * 1.2, size * 3.4, size * 3.4);
  }
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 240, size / 240);
  ctx.fillStyle = black ? BLACK(1) : OFF_WHITE;
  ctx.fill(new Path2D(MARK_N));
  ctx.fill(new Path2D(MARK_TIP));
  ctx.restore();
}
