// Which runs to splice so that as much of the level as possible is shown, in as
// few runs as possible, and where to cut from one to the next.

import type { Clip, JoinItem, PercentCurve } from "./api";

/** A run that can lend a stretch to the splice. */
export interface SpliceRun {
  clip: Clip;
  /** The percentages it shows. */
  from: number;
  to: number;
  /** [seconds, percent] through the clip. */
  points: [number, number][];
  /** The times are a guess from where the run began and ended. */
  estimated: boolean;
}

export type Piece =
  /** `options`: the runs that could be used here instead, this one included. */
  | { kind: "run"; run: SpliceRun; options: SpliceRun[]; from: number; to: number }
  | { kind: "gap"; from: number; to: number };

/** Runs closer together than this, in percent, count as meeting. */
const TOUCH = 0.5;
/** Gaps smaller than this are not worth a card. */
const SMALLEST_GAP = 1;
/** Kept either side of the video's first and last moments, in seconds. */
const LEAD_IN = 0.2;
const TAIL = 1.5;
/** How long before a run's death the video leaves it, in seconds. */
const BEFORE_DEATH = 0.7;

/** How far a curve may be from percentages set by hand and still be used. */
const BY_HAND_SLACK = 5;

/** A run with its percentages, or null when the clip says nothing about them. */
export function spliceRun(clip: Clip, curve: PercentCurve): SpliceRun | null {
  const run = clip.run;
  const start = run?.startPercent ?? (run?.startPos ? null : 0);
  const byHand = run?.byHand === true;
  const completed = run?.result === "completed" || (!byHand && curve.completed === true);
  const end = completed ? 100 : (run?.endPercent ?? null);
  let points = curve.points;
  if (points.length > 1) {
    let from = points[0][1];
    let to = points[points.length - 1][1];
    // A curve covering little of the run was misread.
    // A finish seen only on screen says nothing of where the run began.
    const told = run?.result === "completed" ? 100 : (run?.endPercent ?? null);
    // A player who set the percentages may be correcting a misread, so then both ends must agree.
    const believable = byHand
      ? Math.abs(from - (start ?? from)) <= BY_HAND_SLACK && Math.abs(to - (told ?? to)) <= BY_HAND_SLACK
      : start === null || told === null || to - from >= (told - start) * 0.6;
    if (believable) {
      // The number on screen can stop a few percent short at the finish.
      if (end === 100) {
        const finish = points.findIndex(([, p]) => p >= to);
        points = [...points.slice(0, finish), [points[finish][0], 100]];
        to = 100;
      }
      // The first and last readings come a moment inside the run.
      if (start === 0 && from < 3) from = 0;
      return { clip, from, to, points, estimated: false };
    }
  }
  if (start === null || end === null || end <= start) return null;
  const seconds = clip.durationMs / 1000;
  const guess: [number, number][] = [
    [Math.min(1.5, seconds / 4), start],
    [Math.max(seconds - 3, seconds / 2), end],
  ];
  return { clip, from: start, to: end, points: guess, estimated: true };
}

/** When the clip shows `percent`, in seconds. */
export function timeAt(run: SpliceRun, percent: number): number {
  const points = run.points;
  const after = points.findIndex(([, p]) => p >= percent);
  if (after === 0) return points[0][0];
  if (after < 0) return points[points.length - 1][0];
  const [t0, p0] = points[after - 1];
  const [t1, p1] = points[after];
  return t0 + ((t1 - t0) * (percent - p0)) / (p1 - p0);
}

/** The percentage the clip shows `seconds` in. */
function percentAt(run: SpliceRun, seconds: number): number {
  const points = run.points;
  const after = points.findIndex(([t]) => t >= seconds);
  if (after === 0) return points[0][1];
  if (after < 0) return points[points.length - 1][1];
  const [t0, p0] = points[after - 1];
  const [t1, p1] = points[after];
  return p0 + ((p1 - p0) * (seconds - t0)) / (t1 - t0);
}

const covers = (run: SpliceRun, at: number) => run.from <= at + TOUCH && run.to > at + TOUCH;

/** Furthest first; then a run whose times are known, a real one, the newest. */
const better = (a: SpliceRun, b: SpliceRun) =>
  b.to - a.to ||
  Number(a.estimated) - Number(b.estimated) ||
  Number(a.clip.run?.practice) - Number(b.clip.run?.practice) ||
  b.clip.createdAtMs - a.clip.createdAtMs;

/** The runs that could take over at `percent`, best first. */
export function choicesAt(runs: SpliceRun[], percent: number): SpliceRun[] {
  return runs.filter((r) => covers(r, percent)).sort(better);
}

/**
 * Cover 0 to 100 with as few runs as possible. Taking the run that reaches
 * furthest each time gives the fewest. `chosen` swaps in another run for the
 * run piece of that number (counting from 0).
 */
export function planSplice(runs: SpliceRun[], chosen: ReadonlyMap<number, number>): Piece[] {
  const stretches: { run: SpliceRun; options: SpliceRun[]; start: number }[] = [];
  const gaps: Piece[] = [];
  let at = 0;
  while (at < 100 - TOUCH) {
    const options = choicesAt(runs, at);
    if (options.length === 0) {
      const next = Math.min(100, ...runs.filter((r) => r.from > at && r.to > r.from).map((r) => r.from));
      gaps.push({ kind: "gap", from: at, to: next });
      at = next;
      continue;
    }
    const wanted = chosen.get(stretches.length);
    const run = options.find((r) => r.clip.id === wanted) ?? options[0];
    stretches.push({ run, options, start: at });
    at = run.to;
  }

  // Where runs overlap, stay on each until just before it dies.
  const pieces: Piece[] = stretches.map(({ run, options, start }) => ({ kind: "run", run, options, from: start, to: run.to }));
  for (let i = 1; i < pieces.length; i++) {
    const before = pieces[i - 1];
    const after = pieces[i];
    if (before.kind !== "run" || after.kind !== "run" || after.run.from > before.to + TOUCH) continue;
    if (after.from !== before.to) continue; // a gap lies between them
    const cut = defaultCut(before.run, after.run, before.from);
    before.to = cut;
    after.from = cut;
  }
  return [...pieces, ...gaps.filter((g) => g.to - g.from >= SMALLEST_GAP)].sort((a, b) => a.from - b.from);
}

/** The percentages at which the video can go from one run to the next. */
export function overlap(before: SpliceRun, after: SpliceRun): [number, number] {
  const low = Math.max(before.from, after.from);
  return [Math.min(low, before.to), before.to];
}

/** Just before `before` dies, but never earlier than the middle of the overlap,
 *  so that a short overlap isn't cut right at the next run's respawn. */
function defaultCut(before: SpliceRun, after: SpliceRun, start: number): number {
  const [low, high] = overlap(before, after);
  const alive = percentAt(before, timeAt(before, before.to) - BEFORE_DEATH);
  return Math.min(high, Math.max(alive, (low + high) / 2, start + SHORTEST_PERCENT));
}

/** The shortest piece, in percent and in seconds, that hand edits can leave. */
const SHORTEST_PERCENT = 1;
const SHORTEST_SECONDS = 0.5;

/** The percentages the switch after `pieces[i]` can be moved between: where
 *  both runs show the level, leaving something of each piece. Null when the two
 *  don't overlap. */
export function cutRange(pieces: Piece[], i: number): [number, number] | null {
  const before = pieces[i];
  const after = pieces[i + 1];
  if (before?.kind !== "run" || after?.kind !== "run" || before.to !== after.from) return null;
  const [low, high] = overlap(before.run, after.run);
  const from = Math.max(low, before.from + SHORTEST_PERCENT);
  const to = Math.min(high, after.to - SHORTEST_PERCENT);
  return to > from ? [from, to] : null;
}

/** Seconds added to a run's two ends by hand. */
export interface Nudge {
  in: number;
  out: number;
}
export const NO_NUDGE: Nudge = { in: 0, out: 0 };

/** The seconds of its clip a run piece takes. */
export function seconds(piece: Piece & { kind: "run" }, first: boolean, last: boolean, nudge: Nudge) {
  const length = piece.run.clip.durationMs / 1000;
  const clamp = (t: number, low: number, high: number) => Math.min(high, Math.max(low, t));
  const from = clamp(timeAt(piece.run, piece.from) - (first ? LEAD_IN : 0) + nudge.in, 0, length - SHORTEST_SECONDS);
  const to = clamp(timeAt(piece.run, piece.to) + (last ? TAIL : 0) + nudge.out, from + SHORTEST_SECONDS, length);
  return { from, to };
}

/** A percentage as the game shows it: rounded down, so 99.9 is not 100. */
export const whole = (percent: number) => Math.floor(percent + 1e-6);

export const gapText = (from: number, to: number) => `${whole(from)} to ${whole(to)}% missing`;

/** What the video is made of. */
export function spliceItems(pieces: Piece[], nudges: ReadonlyMap<number, Nudge>): JoinItem[] {
  const runs = pieces.filter((p) => p.kind === "run");
  return pieces.map((piece) => {
    if (piece.kind === "gap") return { kind: "gap", text: gapText(piece.from, piece.to) };
    const n = runs.indexOf(piece);
    const nudge = nudges.get(piece.run.clip.id) ?? NO_NUDGE;
    const { from, to } = seconds(piece, n === 0, n === runs.length - 1, nudge);
    return { kind: "stretch", id: piece.run.clip.id, from, to, label: `Run ${n + 1}: ${whole(piece.from)}-${whole(piece.to)}%` };
  });
}
