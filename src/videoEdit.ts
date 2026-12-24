// What the level video editor holds: its two templates, a saved unfinished edit,
// and where each clip is drawn on the timeline.

import type { Clip, JoinItem, PercentCurve } from "./api";
import { clipNameInLevel } from "./format";
import { planBests } from "./gdBests";
import { progressTimeline } from "./gdRunGroups";
import { planSplice, spliceItems, spliceRun } from "./gdSplice";

export type Template = "progress" | "runs";
/** A block on the text track. */
export interface Txt {
  key: number;
  value: string;
  x: number;
  y: number;
  size: number;
  /** When it is on screen, in seconds of the finished video. */
  start: number;
  end: number;
}
type Styled = Omit<Txt, "start" | "end">;
export interface Piece {
  key: number;
  /** The clip, or null for a black card. */
  id: number | null;
  /** The seconds of the clip it takes. */
  from: number;
  to: number;
  /** The progress template couldn't find this run's death. */
  untrimmed?: boolean;
  /** Seconds. */
  fadeIn: number;
  fadeOut: number;
  /** 0 to 1. */
  volume: number;
  /** Only on a removed clip saved before there was a text track: its text, added when it is put back. */
  texts?: Styled[];
}
export interface Edit {
  name: string;
  pieces: Piece[];
  texts: Txt[];
  /** Taken out of the video by hand, with where each was. The saved clips are untouched. */
  removed?: { piece: Piece; at: number }[];
}

export const SIZES = { Small: 0.04, Medium: 0.06, Large: 0.1 };
export const MIN_SECONDS = 0.5;
export const FADE = 0.4;
export const MAX_FADE = 3;
export const TEXT_SECONDS = 3;
const CARD_SECONDS = 1.5;

let lastKey = Date.now();
export const newKey = () => ++lastKey;

export const length = (p: Piece) => p.to - p.from;
export const total = (pieces: Piece[]) => pieces.reduce((n, p) => n + length(p), 0);
export const startOf = (pieces: Piece[], i: number) => total(pieces.slice(0, i));
/** A fade takes at most half its clip, as the render does it. */
export const fadeOf = (p: Piece, side: "fadeIn" | "fadeOut") => Math.min(p[side], length(p) / 2);
/** When a text shows: what runs past the end of the video is held inside it. */
export function shownAt(t: Txt, duration: number) {
  const start = Math.max(0, Math.min(t.start, duration - MIN_SECONDS));
  return { start, end: Math.min(duration, Math.max(t.end, start + MIN_SECONDS)) };
}
/** The quick switch: a short fade at every cut, or none anywhere. */
export const withFades = (pieces: Piece[], on: boolean): Piece[] =>
  pieces.map((p, i) => ({
    ...p,
    fadeIn: on && i > 0 && p.id !== null ? FADE : 0,
    fadeOut: on && i < pieces.length - 1 && p.id !== null ? FADE : 0,
  }));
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
    const pieces = planBests(used, curves).map((p) => ({
      key: newKey(), id: p.clip.id, from: p.from, to: p.to, untrimmed: !p.full && !p.found, fadeIn: 0, fadeOut: 0, volume: 1,
    }));
    return { name: `${levelName} progress`, pieces: withFades(pieces, true), texts: [] };
  }
  const runs = used.flatMap((c) => spliceRun(c, curves.get(c.id)!) ?? []);
  const items = spliceItems(planSplice(runs, new Map()), new Map());
  const plain = { fadeIn: 0, fadeOut: 0, volume: 1 };
  const pieces = items.map((item): Piece =>
    item.kind === "stretch"
      ? { key: newKey(), id: item.id, from: item.from, to: item.to, ...plain }
      : { key: newKey(), id: null, from: 0, to: CARD_SECONDS, ...plain },
  );
  // A card on its own is not a video.
  if (!pieces.some((p) => p.id !== null)) return { name: `${levelName} in runs`, pieces: [], texts: [] };
  const tags = items.map((item) => (item.kind === "whole" ? [] : (item.texts ?? []).map(({ value, x, y, size }) => ({ key: newKey(), value, x, y, size }))));
  return { name: `${levelName} in runs`, pieces: withFades(pieces, true), texts: onTrack(pieces, tags) };
}

/** Text that covered whole clips, as blocks on the text track. */
function onTrack(pieces: Piece[], texts: Styled[][]): Txt[] {
  return pieces.flatMap((p, i) => texts[i].map((t) => ({ ...t, start: startOf(pieces, i), end: startOf(pieces, i) + length(p) })));
}

export function toItems({ pieces, texts }: Edit): JoinItem[] {
  const duration = total(pieces);
  return pieces.map((p, i) => {
    const begins = startOf(pieces, i);
    // Each text is handed to every clip it is on screen with.
    const on = texts.flatMap(({ value, x, y, size, ...t }) => {
      const { start, end } = shownAt({ ...t, value, x, y, size }, duration);
      const from = Math.max(0, start - begins);
      const to = Math.min(length(p), end - begins);
      return value.trim() && to - from > 0.001 ? [{ value, x, y, size, from, to }] : [];
    });
    if (p.id === null) return { kind: "gap", texts: on };
    return {
      kind: "stretch", id: p.id, from: p.from, to: p.to, texts: on,
      fadeIn: fadeOf(p, "fadeIn"), fadeOut: fadeOf(p, "fadeOut"), volume: p.volume,
    };
  });
}

export const storageKey = (level: number, tpl: Template) => `video-edit:${level}:${tpl}`;

/** Progress edits saved before the template lost its run tags still hold them.
 *  A bare "Run 2" counts only where the tag sat, so typed text stays. */
const isOldTag = (t: Styled) =>
  /^Run \d+: [\d.]+-[\d.]+%$/.test(t.value) || (/^Run \d+$/.test(t.value) && t.x === 0.14 && t.y === 0.92);

/** An edit saved before the text track: text belonged to clips, and fades were one switch. */
function upgrade(old: Edit & { fades?: boolean }): Edit {
  if (old.texts) return old;
  const { fades = true, ...edit } = old;
  const fresh = (p: Piece) => ({ ...p, fadeIn: 0, fadeOut: 0, volume: 1 });
  const pieces = withFades(edit.pieces.map(fresh), fades);
  return {
    ...edit,
    texts: onTrack(pieces, pieces.map((p) => p.texts ?? [])),
    pieces: pieces.map(({ texts: _, ...p }) => p),
    removed: edit.removed?.map((r) => ({ ...r, piece: { ...fresh(r.piece), fadeIn: fades ? FADE : 0, fadeOut: fades ? FADE : 0 } })),
  };
}

/** A saved edit, unless one of its clips has gone. */
export function load(key: string, clips: Clip[]): Edit | null {
  try {
    const edit = JSON.parse(localStorage.getItem(key) ?? "null") as Edit | null;
    const fits = (p: Piece) => p.id === null || clips.some((c) => c.id === p.id && p.to <= c.durationMs / 1000 + 0.05);
    if (!edit) return null;
    const all = [...edit.pieces, ...(edit.removed ?? []).map((r) => r.piece)];
    if (!all.length || !all.every(fits)) return null;
    if (key.endsWith(":progress")) for (const p of all) p.texts = p.texts?.filter((t) => !isOldTag(t));
    return upgrade(edit);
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
