// Draws the three shareable profile cards on a canvas, so what is shown is
// exactly the picture that gets shared. A stat with no data is left out, or
// another takes its place.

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
  /** The hardest level's picture. */
  art: CanvasImageSource | null;
  /** The favorite level's picture. */
  favoriteArt: CanvasImageSource | null;
  stats: GdCard;
}

/** Where on a card the favorite level is, in the picture's own pixels. */
export interface Spot {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CARDS = [
  { id: "hardest", name: "Hardest", width: 1200, height: 675, draw: drawHardest },
  { id: "card", name: "Card", width: 900, height: 1200, draw: drawTall },
  { id: "moments", name: "Moments", width: 1080, height: 1080, draw: drawMoments },
] as const;

const INVITE = "Pick your favorite level";

/** The empty favorite's place, shown in the app only and never shared. */
function invite(ctx: Ctx, { x, y, w, h }: Spot) {
  ctx.save();
  ctx.setLineDash([12, 10]);
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 3;
  box(ctx, x, y, w, h, "rgba(14,15,19,0.85)", 16);
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 16);
  ctx.stroke();
  text(ctx, `★  ${INVITE}`, x + w / 2, y + h / 2 + 10, { size: 30, weight: 700, color: GOLD, align: "center", max: w - 32 });
  ctx.restore();
}

/** Waits for the card's font, which a canvas will not load by itself. */
export async function loadCardFont() {
  await Promise.all([500, 700, 900].map((w) => document.fonts.load(`${w} 40px ${FAMILY}`)));
}

const FAMILY = "Geist";
const BG = "#0e0f13";
const PANEL = "#14161c";
const TRACK = "#1c1f28";
const LINE = "#262a35";
const TEXT = "#f2f4f8";
const SOFT = "#c3c7d1";
const MUTED = "#9aa0ae";
const GREEN = "#4fd18b";
const RED = "#ff6b5e";
const BLUE = "#5fc7ff";
const GOLD = "#ffd34d";
const PURPLE = "#b58cff";
const TIER_COLORS: Record<string, string> = { Easy: BLUE, Medium: PURPLE, Hard: "#ff8a5c", Insane: "#ff5c9a", Extreme: "#ff4a4a" };

type Ctx = CanvasRenderingContext2D;

interface TextStyle {
  size: number;
  weight?: number;
  color?: string;
  align?: CanvasTextAlign;
  /** The widest it may be; it shrinks to `min`, then is cut short. */
  max?: number;
  min?: number;
}

/** Writes one line and says how wide it came out. */
function text(ctx: Ctx, value: string, x: number, y: number, style: TextStyle): number {
  const { weight = 500, color = TEXT, align = "left", max = Infinity } = style;
  const min = style.min ?? Math.min(style.size, Math.max(20, style.size * 0.55));
  let size = style.size;
  const set = () => (ctx.font = `${weight} ${size}px ${FAMILY}, system-ui, sans-serif`);
  set();
  while (size > min && ctx.measureText(value).width > max) {
    size -= 2;
    set();
  }
  let shown = value;
  // By whole characters, so an emoji is never split.
  const chars = [...value];
  while (chars.length > 1 && ctx.measureText(shown).width > max) {
    chars.pop();
    shown = `${chars.join("").trimEnd()}…`;
  }
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(shown, x, y);
  return ctx.measureText(shown).width;
}

function box(ctx: Ctx, x: number, y: number, w: number, h: number, color: string, radius = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, radius);
  ctx.fill();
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

/** The game cuts each icon to what is drawn, so they share the cube's scale. */
function iconSizes(icons: CanvasImageSource[], cube: number) {
  const unit = cube / Math.max(sizeOf(icons[0]).width, 1);
  return icons.map((image) => {
    const { width, height } = sizeOf(image);
    return { image, w: width * unit, h: height * unit };
  });
}

/** A row of icons centered on `cy`, shrunk to fit `max`. Returns nothing drawn
 *  as 0 width. */
function iconRow(ctx: Ctx, icons: CanvasImageSource[], x: number, cy: number, cube: number, gap: number, max: number, centered = false) {
  if (icons.length === 0) return;
  const sizes = iconSizes(icons, cube);
  const total = sizes.reduce((sum, i) => sum + i.w, 0) + gap * (sizes.length - 1);
  const scale = Math.min(1, max / total);
  let at = centered ? x - (total * scale) / 2 : x;
  for (const { image, w, h } of sizes) {
    ctx.drawImage(image, at, cy - (h * scale) / 2, w * scale, h * scale);
    at += (w + gap) * scale;
  }
}

const number = (n: number) => n.toLocaleString("en-US");
const count = (n: number, word: string) => `${number(n)} ${word}${n === 1 ? "" : "s"}`;
const demonTotal = (stats: GdCard) => stats.tiers.reduce((sum, t) => sum + t.count, 0);
const extremes = (stats: GdCard) => stats.tiers.find((t) => t.name === "Extreme")?.count ?? 0;

function mark(ctx: Ctx, x: number, y: number, size: number, align: CanvasTextAlign = "right") {
  text(ctx, "ClipDeck", x, y, { size, weight: 800, color: GREEN, align });
}

/** The picture's strongest hue, bright enough to read on the card; red without one. */
function accentOf(image: CanvasImageSource | null): string {
  if (!image) return RED;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 24;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return RED;
  ctx.drawImage(image, 0, 0, 24, 24);
  const data = ctx.getImageData(0, 0, 24, 24).data;
  // Hues in twelve slices, weighted by how colorful each pixel is.
  const slices = Array.from({ length: 12 }, () => ({ weight: 0, x: 0, y: 0 }));
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    if (chroma < 0.15) continue;
    let hue = max === r ? (g - b) / chroma : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
    hue = (hue * 60 + 360) % 360;
    const slice = slices[Math.floor(hue / 30) % 12];
    slice.weight += chroma;
    slice.x += Math.cos((hue * Math.PI) / 180) * chroma;
    slice.y += Math.sin((hue * Math.PI) / 180) * chroma;
  }
  const best = slices.reduce((a, b) => (b.weight > a.weight ? b : a));
  if (best.weight < 8) return RED;
  return `hsl(${Math.round((Math.atan2(best.y, best.x) * 180) / Math.PI + 360) % 360} 90% 68%)`;
}

/** 1200 × 675: the hardest level is the picture and the color. */
function drawHardest(ctx: Ctx, data: CardData, inviting: boolean): Spot {
  const { stats } = data;
  const level = stats.hardest;
  const accent = accentOf(data.art);
  box(ctx, 0, 0, 1200, 675, BG);
  if (data.art) {
    cover(ctx, data.art, 300, 0, 900, 520);
    const fade = ctx.createLinearGradient(300, 0, 1000, 0);
    fade.addColorStop(0, BG);
    fade.addColorStop(0.38, "rgba(14,15,19,0.9)");
    fade.addColorStop(1, "rgba(14,15,19,0)");
    ctx.fillStyle = fade;
    ctx.fillRect(300, 0, 700, 520);
  }

  // A shadow keeps the writing readable over a bright picture.
  ctx.save();
  ctx.shadowColor = "rgba(0,0,0,0.75)";
  ctx.shadowBlur = 14;
  if (data.name) text(ctx, data.name, 56, 88, { size: 52, weight: 800, max: 700 });
  iconRow(ctx, data.icons, 56, data.name ? 144 : 90, 54, 14, 600);
  if (level) {
    text(ctx, "Hardest", 56, 252, { size: 34, weight: 700, color: accent });
    text(ctx, level.name, 52, 338, { size: 96, weight: 900, max: 820, min: 48 });
    if (level.creator) text(ctx, `by ${level.creator}`, 56, 386, { size: 32, color: SOFT, max: 700 });
    let y = 456;
    if (level.rank !== null) {
      const wide = text(ctx, `#${level.rank}`, 56, y, { size: 64, weight: 900, color: accent });
      text(ctx, "on the demon list", 56 + wide + 18, y - 2, { size: 30, color: SOFT });
      y += 46;
    }
    if (level.attempts !== null) text(ctx, count(level.attempts, "attempt"), 56, y, { size: 34, weight: 600 });
  }
  const spot = { x: 700, y: 412, w: 470, h: 90 };
  const { favorite } = stats;
  ctx.restore();
  if (favorite) {
    // Its own backing: the picture can be white here.
    ctx.font = `900 40px ${FAMILY}`;
    const wide = Math.min(430, Math.max(150, ctx.measureText(favorite.level.name).width));
    box(ctx, 1150 - wide - 20, 404, wide + 40, 104, "rgba(14,15,19,0.82)", 16);
    text(ctx, "★ Favorite", 1150, 440, { size: 28, weight: 700, color: GOLD, align: "right" });
    text(ctx, favorite.level.name, 1150, 488, { size: 40, weight: 900, align: "right", max: 430, min: 28 });
  }
  if (!favorite && inviting) invite(ctx, spot);

  box(ctx, 0, 520, 1200, 155, PANEL);
  box(ctx, 0, 520, 1200, 4, accent);
  const totals: [number, string][] = [
    [extremes(stats), "Extreme demons"],
    [demonTotal(stats), "Demons"],
    [data.stars ?? 0, "Stars"],
    [data.moons ?? 0, "Moons"],
  ];
  let x = 56;
  for (const [value, label] of totals.filter(([value]) => value > 0)) {
    text(ctx, number(value), x, 603, { size: 62, weight: 900, max: 230 });
    text(ctx, label, x, 646, { size: 28, color: MUTED });
    x += 262;
  }
  mark(ctx, 1150, 646, 28);
  return spot;
}

/** 900 × 1200: the collectible card. */
function drawTall(ctx: Ctx, data: CardData, inviting: boolean): Spot {
  const { stats } = data;
  box(ctx, 0, 0, 900, 1200, GREEN, 36);
  box(ctx, 14, 14, 872, 1172, BG, 26);

  box(ctx, 40, 40, 820, 330, PANEL, 18);
  if (data.icons.length > 0) {
    const [cube] = iconSizes(data.icons, 210);
    const others = data.icons.length > 1;
    ctx.drawImage(cube.image, 450 - cube.w / 2, (others ? 160 : 205) - cube.h / 2, cube.w, cube.h);
    if (others) {
      // The rest under the cube, to the cube's scale but smaller.
      const rest = iconSizes(data.icons, 74).slice(1);
      const total = rest.reduce((sum, i) => sum + i.w, 0) + 18 * (rest.length - 1);
      const scale = Math.min(1, 780 / total);
      let x = 450 - (total * scale) / 2;
      for (const { image, w, h } of rest) {
        ctx.drawImage(image, x, 318 - (h * scale) / 2, w * scale, h * scale);
        x += (w + 18) * scale;
      }
    }
  } else {
    mark(ctx, 450, 232, 90, "center");
  }

  let y = 450;
  if (data.name) {
    text(ctx, data.name, 450, y, { size: 78, weight: 900, align: "center", max: 800 });
    y += 64;
  }
  const totals = [
    { value: data.stars, icon: data.starIcon, label: "stars" },
    { value: data.moons, icon: data.moonIcon, label: "moons" },
  ].filter((t) => t.value);
  ctx.font = `700 42px ${FAMILY}`;
  const widths = totals.map((t) => ctx.measureText(number(t.value!) + (t.icon ? "" : ` ${t.label}`)).width + (t.icon ? 54 : 0));
  let x = 450 - (widths.reduce((a, b) => a + b, 0) + 80 * Math.max(totals.length - 1, 0)) / 2;
  totals.forEach((t, i) => {
    if (t.icon) {
      const { width, height } = sizeOf(t.icon);
      const scale = 44 / Math.max(width, height, 1);
      ctx.drawImage(t.icon, x + 22 - (width * scale) / 2, y - 15 - (height * scale) / 2, width * scale, height * scale);
    }
    text(ctx, number(t.value!) + (t.icon ? "" : ` ${t.label}`), x + (t.icon ? 54 : 0), y, { size: 42, weight: 700 });
    x += widths[i] + 80;
  });

  box(ctx, 40, 550, 820, 2, LINE);
  const total = demonTotal(stats);
  if (total > 0) {
    text(ctx, "Demons beaten", 56, 610, { size: 40, weight: 700 });
    text(ctx, number(total), 844, 610, { size: 52, weight: 900, color: GREEN, align: "right" });
    const most = Math.max(...stats.tiers.map((t) => t.count));
    stats.tiers.forEach((tier, i) => {
      const row = 640 + i * 62;
      text(ctx, tier.name, 56, row + 36, { size: 34, color: SOFT });
      box(ctx, 250, row + 8, 490, 32, TRACK, 8);
      if (tier.count > 0) box(ctx, 250, row + 8, Math.max(16, (490 * tier.count) / most), 32, TIER_COLORS[tier.name] ?? GREEN, 8);
      text(ctx, number(tier.count), 844, row + 36, { size: 36, weight: 800, align: "right" });
    });
  }

  const tiles: { label: string; color: string; name: string; detail: string; empty?: boolean }[] = [];
  const { hardest, favorite, grind, closest } = stats;
  if (hardest) {
    const detail = hardest.rank !== null ? `List #${hardest.rank}` : hardest.difficulty;
    tiles.push({ label: "Hardest", color: RED, name: hardest.name, detail });
  }
  if (favorite) {
    const { level, rating } = favorite;
    tiles.push({ label: "★ Favorite", color: GOLD, name: level.name, detail: rating !== null ? `${rating} / 10` : level.difficulty });
  } else if (inviting) {
    // Second place, so it shows with or without a hardest.
    tiles.splice(1, 0, { label: "", color: GOLD, name: "", detail: "", empty: true });
  }
  if (grind) tiles.push({ label: "Longest grind", color: BLUE, name: grind.name, detail: count(grind.attempts ?? 0, "attempt") });
  if (closest) tiles.push({ label: "Closest to beating", color: PURPLE, name: closest.level.name, detail: `${closest.percent}%` });
  const shown = tiles.slice(0, 2);
  const width = shown.length === 1 ? 820 : 400;
  // Without bars above them they take the middle of the card.
  const top = total > 0 ? 960 : 720;
  let spot = { x: 40, y: top, w: width, h: 170 };
  shown.forEach((tile, i) => {
    const left = 40 + i * 420;
    if (tile.empty || tile.color === GOLD) spot = { x: left, y: top, w: width, h: 170 };
    if (tile.empty) return invite(ctx, spot);
    box(ctx, left, top, width, 170, PANEL, 16);
    text(ctx, tile.label, left + 24, top + 46, { size: 30, weight: 700, color: tile.color });
    text(ctx, tile.name, left + 24, top + 102, { size: 46, weight: 900, max: width - 48, min: 30 });
    text(ctx, tile.detail, left + 24, top + 147, { size: 34, color: MUTED, max: width - 48 });
  });
  mark(ctx, 450, 1170, 30, "center");
  return spot;
}

interface Moment {
  label: string;
  color: string;
  big: string;
  /** Null for the favorite's empty place. */
  level: CardLevel | null;
  detail: string;
}

/** The stories worth a tile, best first; the card shows the first four. */
function moments(stats: GdCard, inviting: boolean): Moment[] {
  const { choke, fluke, grind, favorite, closest, mostClipped, hardest } = stats;
  const found: (Moment | false | null)[] = [
    choke && {
      label: "Worst choke",
      color: RED,
      big: `${choke.percent}%`,
      level: choke.level,
      detail:
        choke.daysToBeat !== null
          ? choke.daysToBeat === 0
            ? "Beaten the same day"
            : `Beaten ${count(choke.daysToBeat, "day")} later`
          : choke.beaten
            ? "Beaten since"
            : "Still unbeaten",
    },
    fluke && { label: "Biggest fluke", color: GREEN, big: `${fluke.from}→100`, level: fluke.level, detail: `Best was only ${fluke.from}%` },
    grind && { label: "Longest grind", color: BLUE, big: number(grind.attempts ?? 0), level: grind, detail: "attempts" },
    favorite
      ? {
          label: "★ Favorite",
          color: GOLD,
          big: favorite.rating !== null ? `${favorite.rating}/10` : "★",
          level: favorite.level,
          detail: favorite.level.difficulty,
        }
      : inviting && { label: "", color: GOLD, big: "", level: null, detail: "" },
    // These step in for a story that has not happened yet.
    hardest !== null &&
      hardest.rank !== null && { label: "Hardest", color: RED, big: `#${hardest.rank}`, level: hardest, detail: "on the demon list" },
    mostClipped && { label: "Most clipped", color: PURPLE, big: number(mostClipped[1]), level: mostClipped[0], detail: "clips" },
  ];
  const shown = found.filter((m): m is Moment => !!m).slice(0, 4);
  // Closest to beating has the foot of the card, unless a tile is free.
  if (shown.length < 4 && closest) {
    shown.push({ label: "Closest to beating", color: PURPLE, big: `${closest.percent}%`, level: closest.level, detail: "best so far" });
  }
  return shown;
}

/** 1080 × 1080: four stories. */
function drawMoments(ctx: Ctx, data: CardData, inviting: boolean): Spot {
  const { stats } = data;
  box(ctx, 0, 0, 1080, 1080, BG);

  let left = 44;
  if (data.icons.length > 0) {
    const [cube] = iconSizes(data.icons, 120);
    ctx.drawImage(cube.image, 44, 102 - cube.h / 2, cube.w, cube.h);
    left = 44 + cube.w + 24;
  }
  const total = demonTotal(stats);
  const extreme = extremes(stats);
  const sub = [total > 0 && count(total, "demon"), extreme > 0 && `${number(extreme)} extreme`].filter(Boolean).join(" · ");
  if (data.name) text(ctx, data.name, left, sub ? 100 : 122, { size: 58, weight: 900, max: 830 - left });
  if (sub) text(ctx, sub, left, data.name ? 148 : 114, { size: 34, color: MUTED });
  mark(ctx, 1036, 100, 34);

  const tiles = moments(stats, inviting);
  let spot = { x: 0, y: 0, w: 0, h: 0 };
  const rows = Math.ceil(tiles.length / 2);
  tiles.forEach((tile, i) => {
    // An odd one out takes its whole row; a single row sits in the middle.
    const wide = i === tiles.length - 1 && tiles.length % 2 === 1;
    const width = wide ? 1000 : 488;
    const x = i % 2 === 0 ? 40 : 552;
    const y = (rows === 1 ? 408 : 196) + Math.floor(i / 2) * 424;
    if (tile.color === GOLD) spot = { x, y, w: width, h: 400 };
    if (!tile.level) return invite(ctx, spot);
    box(ctx, x, y, width, 400, PANEL, 22);
    box(ctx, x, y, width, 8, tile.color, 4);
    const max = width - 64;
    text(ctx, tile.label, x + 32, y + 70, { size: 38, weight: 800, color: tile.color, max });
    if (tile.color === GOLD && data.favoriteArt) {
      // The level's own picture says more than a number.
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x + 32, y + 94, max, 160, 12);
      ctx.clip();
      cover(ctx, data.favoriteArt, x + 32, y + 94, max, 160);
      ctx.restore();
    } else text(ctx, tile.big, x + 30, y + 220, { size: 136, weight: 900, max, min: 70 });
    text(ctx, tile.level.name, x + 32, y + 306, { size: 44, weight: 700, max, min: 30 });
    text(ctx, tile.detail, x + 32, y + 362, { size: 34, color: MUTED, max });
  });

  const { closest } = stats;
  if (closest && !tiles.some((t) => t.label === "Closest to beating")) {
    text(ctx, `Closest to beating: ${closest.level.name}, ${closest.percent}%`, 540, 1054, { size: 28, color: SOFT, align: "center", max: 1000 });
  }
  return spot;
}
