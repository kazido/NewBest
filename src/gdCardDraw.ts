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
  difficulty: string;
  attempts: number;
  /** 0 unless it covers all the attempts. */
  playedMs: number;
  art: CanvasImageSource | null;
  face: CanvasImageSource | null;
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
  await document.fonts.load(font(40));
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

/** The name without the mark, centered on a point; `k` is the logo's scale. */
function wordmark(ctx: Ctx, cx: number, cy: number, k: number) {
  ctx.save();
  ctx.translate(cx - ((LOGO_WIDTH - WORD_AT) * k) / 2, cy - 17 * k);
  ctx.scale(k, k);
  letters(ctx);
  ctx.restore();
}

/** The mark on a triangle that covers the top right corner. */
function cornerMark(ctx: Ctx) {
  const side = 168;
  ctx.beginPath();
  ctx.moveTo(WIDTH - side, 0);
  ctx.lineTo(WIDTH, 0);
  ctx.lineTo(WIDTH, side);
  ctx.closePath();
  ctx.fillStyle = PANEL;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(WIDTH - side, 0);
  ctx.lineTo(WIDTH, side);
  ctx.strokeStyle = BORDER;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.save();
  ctx.translate(WIDTH - 72, 26);
  mark(ctx, 48 / 240);
  ctx.restore();
}

/** The logo, `height` high, centered on a point. */
function logo(ctx: Ctx, cx: number, cy: number, height: number) {
  const k = height / 40;
  ctx.save();
  ctx.translate(cx - (LOGO_WIDTH * k) / 2, cy - 16 * k);
  ctx.scale(k, k);
  mark(ctx, MARK_SCALE);
  ctx.translate(WORD_AT, 1);
  letters(ctx);
  ctx.restore();
}

/** The Split mark from its top left corner. */
function mark(ctx: Ctx, scale: number) {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = TEXT;
  ctx.fill(new Path2D(MARK_N));
  ctx.fillStyle = ACCENT;
  ctx.fill(new Path2D(MARK_TIP));
  ctx.restore();
}

/** "newbest", from the top left of the logo's lettering. */
function letters(ctx: Ctx) {
  ctx.save();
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

/** A level just beaten: its picture, and what it took. */
export function drawBeaten(ctx: Ctx, data: BeatenData) {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  if (data.art) {
    cover(ctx, data.art, 260, 0, 940, 520);
    fade(ctx, [260, 0, 740, 520], [260, 0, 1000, 0], [[0, BG], [0.35, shaded(0.9)], [1, CLEAR]]);
    fade(ctx, [0, 400, WIDTH, 120], [0, 400, 0, 520], [[0, CLEAR], [1, BG]]);
  }
  cornerMark(ctx);
  text(ctx, data.levelName, 46, 112, 76, { max: 820 });
  if (data.creator) text(ctx, `by ${data.creator}`, 50, 158, 28, { color: SOFT, max: 700 });
  // What says it was beaten, to anyone the card is sent to.
  text(ctx, "100%", 46, 302, 128, { color: GREEN });

  panel(ctx, 24, 532, 1152, 119);
  if (data.difficulty) {
    fit(ctx, data.face, 88, 591, 74);
    text(ctx, data.difficulty, data.face ? 136 : 56, 601, 30, { max: 200 });
  }
  const time = data.playedMs > 0 ? formatPlaytime(data.playedMs) : null;
  if (data.attempts > 0) {
    // Alone, it takes the middle of the room the two share.
    const x = time ? 372 : 446;
    text(ctx, number(data.attempts), x, 592, 40, { max: 130 });
    text(ctx, data.attempts === 1 ? "Attempt" : "Attempts", x, 625, 20, { color: MUTED });
  }
  if (time) {
    text(ctx, time, 520, 592, 40, { max: 130 });
    text(ctx, "Time played", 520, 625, 20, { color: MUTED });
  }
  ctx.fillStyle = BORDER;
  ctx.fillRect(672, 552, 1.5, 79);
  ctx.fillRect(1004, 552, 1.5, 79);
  if (data.name) text(ctx, data.name, 696, 583, 30, { max: 290 });
  iconRow(ctx, data.icons, 696, data.name ? 617 : 591, 27, 290, 7);
  wordmark(ctx, 1090, 591.5, 0.76);
}
