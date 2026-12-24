// What the level video editor holds: its two templates, a saved unfinished edit,
// and where each clip is drawn on the timeline.

import type { Clip, JoinItem, JoinText, PercentCurve } from "./api";
import { clipNameInLevel } from "./format";
import { planBests } from "./gdBests";
import { progressTimeline } from "./gdRunGroups";
import { planSplice, spliceItems, spliceRun } from "./gdSplice";

export type Template = "progress" | "runs";
export interface Txt extends JoinText {
  key: number;
}
export interface Piece {
  key: number;
  /** The clip, or null for a black card. */
  id: number | null;
  /** The seconds of the clip it takes. */
  from: number;
  to: number;
  /** The progress template couldn't find this run's death. */
  untrimmed?: boolean;
  texts: Txt[];
}
export interface Edit {
  name: string;
  fades: boolean;
  pieces: Piece[];
  /** Taken out of the video by hand, with where each was. The saved clips are untouched. */
  removed?: { piece: Piece; at: number }[];
}

export const SIZES = { Small: 0.04, Medium: 0.06, Large: 0.1 };
export const MIN_SECONDS = 0.5;
export const FADE = 0.4;
const CARD_SECONDS = 1.5;

let lastKey = Date.now();
export const newKey = () => ++lastKey;

export const length = (p: Piece) => p.to - p.from;
export const total = (pieces: Piece[]) => pieces.reduce((n, p) => n + length(p), 0);
export const startOf = (pieces: Piece[], i: number) => total(pieces.slice(0, i));
/** The piece on screen at `time`, and how far into it. */
export function locate(pieces: Piece[], time: number) {
  let start = 0;
  for (let i = 0; i < pieces.length; i++) {
    if (time < start + length(pieces[i]) || i === pieces.length - 1) return { i, at: Math.min(time - start, length(pieces[i])) };
    start += length(pieces[i]);
  }
  return { i: 0, at: 0 };
}

/** The clips whose percentages a template needs read before it can be laid out. */
export function templateClips(tpl: Template, clips: Clip[]): Clip[] {
  if (tpl === "runs") return clips.filter((c) => c.run && !c.run.noclip && !c.run.practice);
  const ids = progressTimeline(clips).flatMap((s) => s.clip?.id ?? []);
  return ids.flatMap((id) => clips.find((c) => c.id === id) ?? []);
}

export function build(tpl: Template, clips: Clip[], curves: ReadonlyMap<number, PercentCurve>, levelName: string): Edit {
  const used = templateClips(tpl, clips);
  if (tpl === "progress") {
    const planned = planBests(used, curves);
    const pieces = planned.map((p) => ({
      key: newKey(), id: p.clip.id, from: p.from, to: p.to, untrimmed: !p.full && !p.found, texts: [],
    }));
    return { name: `${levelName} progress`, fades: true, pieces };
  }
  const runs = used.flatMap((c) => spliceRun(c, curves.get(c.id)!) ?? []);
  const pieces = spliceItems(planSplice(runs, new Map()), new Map()).map((item): Piece =>
    item.kind === "stretch"
      ? { key: newKey(), id: item.id, from: item.from, to: item.to, texts: (item.texts ?? []).map((t) => ({ ...t, key: newKey() })) }
      : {
          key: newKey(), id: null, from: 0, to: CARD_SECONDS,
          texts: item.kind === "gap" ? item.texts.map((t) => ({ ...t, key: newKey() })) : [],
        },
  );
  // A card on its own is not a video.
  return { name: `${levelName} in runs`, fades: true, pieces: pieces.some((p) => p.id !== null) ? pieces : [] };
}

export function toItems({ pieces, fades }: Edit): JoinItem[] {
  return pieces.map((p, i) => {
    const texts = p.texts.filter((t) => t.value.trim()).map(({ value, x, y, size }) => ({ value, x, y, size }));
    if (p.id === null) return { kind: "gap", texts };
    return {
      kind: "stretch", id: p.id, from: p.from, to: p.to, texts,
      fadeIn: fades && i > 0, fadeOut: fades && i < pieces.length - 1 ? FADE : 0,
    };
  });
}

export const storageKey = (level: number, tpl: Template) => `video-edit:${level}:${tpl}`;

/** Progress edits saved before the template lost its run tags still hold them.
 *  A bare "Run 2" counts only where the tag sat, so typed text stays. */
const isOldTag = (t: Txt) =>
  /^Run \d+: [\d.]+-[\d.]+%$/.test(t.value) || (/^Run \d+$/.test(t.value) && t.x === 0.14 && t.y === 0.92);

/** A saved edit, unless one of its clips has gone. */
export function load(key: string, clips: Clip[]): Edit | null {
  try {
    const edit = JSON.parse(localStorage.getItem(key) ?? "null") as Edit | null;
    const fits = (p: Piece) => p.id === null || clips.some((c) => c.id === p.id && p.to <= c.durationMs / 1000 + 0.05);
    if (!edit) return null;
    const all = [...edit.pieces, ...(edit.removed ?? []).map((r) => r.piece)];
    if (!all.length || !all.every(fits)) return null;
    if (key.endsWith(":progress")) for (const p of all) p.texts = p.texts.filter((t) => !isOldTag(t));
    return edit;
  } catch {
    return null;
  }
}

export const pieceName = (p: Piece, clips: Clip[]) => {
  const clip = clips.find((c) => c.id === p.id);
  return clip ? clipNameInLevel(clip) : "Card";
};

export interface Box {
  x: number;
  w: number;
}
const GAP = 2;
export const EDGE = 6;

/** Where each piece is drawn. "Fit all" gives each a floor and shares the rest by length. */
export function layout(pieces: Piece[], room: number, fit: boolean): Box[] {
  const all = total(pieces);
  const floor = Math.min(26, room / pieces.length - GAP);
  const spare = Math.max(0, room - (floor + GAP) * pieces.length);
  const perSecond = Math.max(14, Math.min(60, room / all));
  let x = EDGE;
  return pieces.map((p) => {
    const w = fit ? floor + (spare * length(p)) / all : Math.max(44, length(p) * perSecond);
    const box = { x, w };
    x += w + GAP;
    return box;
  });
}

/** While a piece is dragged: where it would land, and where everything is drawn. */
export function dragged(boxes: Box[], from: number, left: number): { to: number; boxes: Box[] } {
  const held = boxes[from].w;
  let x = EDGE;
  const rest = boxes.filter((_, i) => i !== from).map(({ w }) => {
    const box = { x, w };
    x += w + GAP;
    return box;
  });
  const at = Math.max(EDGE, Math.min(x, left));
  let to = rest.findIndex((b) => at + held / 2 < b.x + b.w / 2 + held / 2);
  if (to < 0) to = rest.length;
  const shown = rest.map((b, j) => ({ x: b.x + (j >= to ? held + GAP : 0), w: b.w }));
  shown.splice(from, 0, { x: at, w: held });
  return { to, boxes: shown };
}

export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
