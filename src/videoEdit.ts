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
  id: number;
  /** Seconds of black, silent picture before it. */
  gap: number;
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
  /** Seconds over which the whole video fades out at its end. */
  endFade: number;
  /** Taken out of the video by hand, with where each was. The saved clips are untouched. */
  removed?: { piece: Piece; at: number }[];
}

export const SIZES = { Small: 0.04, Medium: 0.06, Large: 0.1 };
export const MIN_SECONDS = 0.5;
export const FADE = 0.4;
export const MAX_FADE = 3;
export const MAX_END_FADE = 5;
export const TEXT_SECONDS = 3;
/** Black left by the level in runs template where no run covers the level. */
const MISSING_SECONDS = 1.5;
/** How far past the last clip text can be taken. */
export const MAX_OUTRO = 60;

let lastKey = Date.now();
export const newKey = () => ++lastKey;

export const length = (p: Piece) => p.to - p.from;
/** Where the clips end, black before each included. */
export const clipsEnd = (pieces: Piece[]) => pieces.reduce((n, p) => n + p.gap + length(p), 0);
export const startOf = (pieces: Piece[], i: number) => clipsEnd(pieces.slice(0, i)) + pieces[i].gap;
/** The whole video: text past the last clip carries it on in black. */
export const durationOf = ({ pieces, texts }: Edit) => (pieces.length ? Math.max(clipsEnd(pieces), ...texts.map((t) => t.end)) : 0);

/** A stretch of the video: a clip, or black. */
export interface Segment {
  piece: Piece | null;
  /** The clip shown, or the next one while it is black. */
  i: number;
  start: number;
  length: number;
}
export function segments(edit: Edit): Segment[] {
  const list: Segment[] = [];
  let start = 0;
  const add = (piece: Piece | null, i: number, seconds: number) => {
    if (seconds > 0.001) list.push({ piece, i, start, length: seconds });
    start += seconds;
  };
  edit.pieces.forEach((p, i) => {
    add(null, i, p.gap);
    add(p, i, length(p));
  });
  add(null, edit.pieces.length, durationOf(edit) - start);
  return list;
}
/** What is on screen at `time`, and how far into it. */
export function locate(list: Segment[], time: number) {
  const segment = list.find((s) => time < s.start + s.length) ?? list[list.length - 1];
  return { segment, at: segment ? Math.max(0, Math.min(time - segment.start, segment.length)) : 0 };
}

/** The end fade fits inside the last stretch of the video. */
export const endFadeOf = (edit: Edit) => {
  const last = segments(edit).pop();
  return last ? Math.min(edit.endFade, last.length) : 0;
};
/** A stretch's fades as the render makes them. A clip's own take at most half of
 *  it, and where the video ends the end fade stands in for its fade out. */
export function fadesOf(edit: Edit, s: Segment) {
  const half = s.length / 2;
  const last = s.start + s.length >= durationOf(edit) - 0.001;
  return {
    into: s.piece ? Math.min(s.piece.fadeIn, half) : 0,
    out: last ? Math.min(edit.endFade, s.length) : s.piece ? Math.min(s.piece.fadeOut, half) : 0,
  };
}
export const fadeOf = (p: Piece, side: "fadeIn" | "fadeOut") => Math.min(p[side], length(p) / 2);
/** When a text shows. */
export function shownAt(t: Txt) {
  const start = Math.max(0, t.start);
  return { start, end: Math.max(t.end, start + MIN_SECONDS) };
}
/** The quick switch: a short fade at every cut, or none anywhere. */
export const withFades = (pieces: Piece[], on: boolean): Piece[] =>
  pieces.map((p, i) => ({
    ...p,
    fadeIn: on && i > 0 ? FADE : 0,
    fadeOut: on ? FADE : 0,
  }));

/** The clips whose percentages a template needs read before it can be laid out. */
export function templateClips(tpl: Template, clips: Clip[]): Clip[] {
  // Practice footage has checkpoint markers and often other music.
  if (tpl === "runs") return clips.filter((c) => c.run && !c.run.noclip && !c.run.practice);
  const ids = progressTimeline(clips).flatMap((s) => s.clip?.id ?? []);
  return ids.flatMap((id) => clips.find((c) => c.id === id) ?? []);
}

export function build(tpl: Template, clips: Clip[], curves: ReadonlyMap<number, PercentCurve>, levelName: string): Edit {
  const used = templateClips(tpl, clips);
  if (tpl === "progress") {
    const pieces = planBests(used, curves).map((p) => ({
      key: newKey(), id: p.clip.id, gap: 0, from: p.from, to: p.to, untrimmed: !p.full && !p.found, fadeIn: 0, fadeOut: 0, volume: 1,
    }));
    return { name: `${levelName} progress`, pieces: withFades(pieces, true), texts: [], endFade: 0 };
  }
  const runs = used.flatMap((c) => spliceRun(c, curves.get(c.id)!) ?? []);
  // Where no run covers the level the video goes black, with a text saying so.
  const pieces: Piece[] = [];
  const texts: Txt[] = [];
  let time = 0;
  let black = 0;
  for (const item of spliceItems(planSplice(runs, new Map()), new Map())) {
    if (item.kind === "whole") continue;
    const seconds = item.kind === "gap" ? MISSING_SECONDS : item.to - item.from;
    texts.push(...(item.texts ?? []).map(({ value, x, y, size }) => ({ key: newKey(), value, x, y, size, start: time, end: time + seconds })));
    time += seconds;
    if (item.kind === "gap") black += seconds;
    else {
      pieces.push({ key: newKey(), id: item.id, gap: black, from: item.from, to: item.to, fadeIn: 0, fadeOut: 0, volume: 1 });
      black = 0;
    }
  }
  // Black on its own is not a video.
  return { name: `${levelName} in runs`, pieces: withFades(pieces, true), texts: pieces.length ? texts : [], endFade: 0 };
}

/** Text that covered whole clips, as blocks on the text track. */
function onTrack(pieces: Piece[], texts: Styled[][]): Txt[] {
  return pieces.flatMap((p, i) => texts[i].map((t) => ({ ...t, start: startOf(pieces, i), end: startOf(pieces, i) + length(p) })));
}

export function toItems(edit: Edit): JoinItem[] {
  return segments(edit).map((s) => {
    // Each text is handed to every stretch it is on screen with.
    const texts = edit.texts.flatMap((t) => {
      const { start, end } = shownAt(t);
      const from = Math.max(0, start - s.start);
      const to = Math.min(s.length, end - s.start);
      const { value, x, y, size } = t;
      return value.trim() && to - from > 0.001 ? [{ value, x, y, size, from, to }] : [];
    });
    const { into, out } = fadesOf(edit, s);
    const p = s.piece;
    if (!p) return { kind: "gap", seconds: s.length, texts, fadeOut: out };
    return { kind: "stretch", id: p.id, from: p.from, to: p.to, texts, fadeIn: into, fadeOut: out, volume: p.volume };
  });
}

export const storageKey = (level: number, tpl: Template) => `video-edit:${level}:${tpl}`;

/** Progress edits saved before the template lost its run tags still hold them.
 *  A bare "Run 2" counts only where the tag sat, so typed text stays. */
const isOldTag = (t: Styled) =>
  /^Run \d+: [\d.]+-[\d.]+%$/.test(t.value) || (/^Run \d+$/.test(t.value) && t.x === 0.14 && t.y === 0.92);

/** An edit saved before the text track: text belonged to clips, and fades were one switch. */
function upgradeTexts(old: Edit & { fades?: boolean }): Edit {
  if (old.texts) return old;
  const { fades = true, ...edit } = old;
  const fresh = (p: Piece) => ({ ...p, fadeIn: 0, fadeOut: 0, volume: 1 });
  const pieces = withFades(edit.pieces.map((p) => ({ ...fresh(p), gap: 0 })), fades);
  return {
    ...edit,
    texts: onTrack(pieces, pieces.map((p) => p.texts ?? [])),
    pieces: pieces.map(({ texts: _, ...p }) => p),
    removed: edit.removed?.map((r) => ({ ...r, piece: { ...fresh(r.piece), fadeIn: fades ? FADE : 0, fadeOut: fades ? FADE : 0 } })),
  };
}

/** An edit saved before there were gaps: black cards were clips of their own. */
function upgradeCards(edit: Edit): Edit {
  const pieces: Piece[] = [];
  let black = 0;
  for (const p of edit.pieces) {
    if ((p.id as number | null) === null) black += length(p);
    else {
      pieces.push({ ...p, gap: (p.gap ?? 0) + black });
      black = 0;
    }
  }
  const removed = edit.removed?.filter((r) => r.piece.id !== null).map((r) => ({ ...r, piece: { ...r.piece, gap: r.piece.gap ?? 0 } }));
  return { ...edit, pieces, removed, endFade: edit.endFade ?? 0 };
}

/** A saved edit, unless one of its clips has gone. */
export function load(key: string, clips: Clip[]): Edit | null {
  try {
    const edit = JSON.parse(localStorage.getItem(key) ?? "null") as Edit | null;
    const fits = (p: Piece) => (p.id as number | null) === null || clips.some((c) => c.id === p.id && p.to <= c.durationMs / 1000 + 0.05);
    if (!edit) return null;
    const all = [...edit.pieces, ...(edit.removed ?? []).map((r) => r.piece)];
    if (!all.length || !all.every(fits)) return null;
    if (key.endsWith(":progress")) for (const p of all) p.texts = p.texts?.filter((t) => !isOldTag(t));
    return upgradeCards(upgradeTexts(edit));
  } catch {
    return null;
  }
}

export const pieceName = (p: Piece, clips: Clip[]) => {
  const clip = clips.find((c) => c.id === p.id);
  return clip ? clipNameInLevel(clip) : "Clip";
};

export interface Box {
  x: number;
  w: number;
}
export const EDGE = 6;
const SPACE = 2;

/** How wide things are drawn. A clip is `base` plus its length, at least `least`. */
export interface Scale {
  perSecond: number;
  base: number;
  least: number;
}
/** "Fit all" gives each clip a floor and shares the rest by length. */
export function scaleFor(edit: Edit, room: number, fit: boolean): Scale {
  const all = durationOf(edit) || 1;
  if (!fit) return { perSecond: Math.max(14, Math.min(60, room / all)), base: 0, least: 44 };
  const floor = Math.min(26, room / Math.max(1, edit.pieces.length) - SPACE);
  const spare = Math.max(0, room - (floor + SPACE) * edit.pieces.length);
  return { perSecond: spare / all, base: floor, least: floor };
}

/** Where the clips are drawn, and how time runs along the timeline: clips have a
 *  least width, so it isn't one scale throughout. */
export function layout(edit: Edit, { perSecond, base, least }: Scale) {
  const boxes: Box[] = [];
  const spans: { t0: number; t1: number; x0: number; x1: number }[] = [];
  let x = EDGE;
  for (const s of segments(edit)) {
    const w = s.piece ? Math.max(least, base + s.length * perSecond) : Math.max(8, s.length * perSecond);
    spans.push({ t0: s.start, t1: s.start + s.length, x0: x, x1: x + w });
    if (s.piece) boxes.push({ x, w });
    x += w + SPACE;
  }
  const xAt = (t: number) => {
    const s = spans.find((s) => t < s.t1) ?? spans[spans.length - 1];
    if (!s) return EDGE;
    // Past the end, text being dragged out carries on at the usual scale.
    if (t > s.t1) return s.x1 + (t - s.t1) * perSecond;
    return s.x0 + (s.x1 - s.x0) * Math.max(0, (t - s.t0) / (s.t1 - s.t0));
  };
  const timeAt = (at: number) => {
    const s = spans.find((s) => at < s.x1 + SPACE) ?? spans[spans.length - 1];
    if (!s) return 0;
    if (at > s.x1) return s.t1 + (at - s.x1) / (perSecond || 1);
    return s.t0 + (s.t1 - s.t0) * Math.max(0, (at - s.x0) / (s.x1 - s.x0));
  };
  return { boxes, xAt, timeAt, end: x };
}

export function moved<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
/** Swap clips about. The black stays where it was, so an intro stays an intro. */
export const reorder = (pieces: Piece[], from: number, to: number) =>
  moved(pieces, from, to).map((p, i) => ({ ...p, gap: pieces[i].gap }));

/** Its own black is kept before whatever follows. */
export const without = (pieces: Piece[], i: number) =>
  pieces.flatMap((p, j) => (j === i ? [] : [j === i + 1 ? { ...p, gap: p.gap + pieces[i].gap } : p]));
/** Where it was, taking back the black it left behind. */
export const withBack = (pieces: Piece[], piece: Piece, at: number) => {
  const next = pieces.map((p, i) => (i === at ? { ...p, gap: Math.max(0, p.gap - piece.gap) } : p));
  next.splice(at, 0, piece);
  return next;
};
