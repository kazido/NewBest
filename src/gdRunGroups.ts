import { formatRoughDate, roughDateEndMs, roughDateMs } from "./format";
// How a level page arranges its clips: a section shows only its best runs until
// it is opened. Nothing is left out or removed.

import type { Clip, GdPlay, GdPlays } from "./api";

export interface RunGroup {
  title: string;
  all: Clip[];
  best: Clip[];
  plays: GdPlay[];
}

interface Run {
  clip?: Clip;
  play?: GdPlay;
  atMs: number;
  from: number | null;
  to: number;
  noclip: boolean;
  whole: boolean;
}

function readRun(clip: Clip): Run | null {
  const run = clip.run;
  const to = run?.result === "completed" ? 100 : (run?.endPercent ?? null);
  if (!run || to === null) return null;
  const from = run.startPercent ?? (run.startPos ? null : 0);
  const whole = from === 0 && !run.startPos && !run.practice && !run.noclip;
  return { clip, atMs: clip.createdAtMs, from, to, noclip: run.noclip, whole };
}

function playRun(play: GdPlay): Run {
  const whole = play.from === 0 && !play.startPos;
  return { play, atMs: play.atMs, from: play.from, to: play.to, noclip: false, whole };
}

const newestFirst = (a: Run, b: Run) => b.atMs - a.atMs;
const clipFirst = (a: Run, b: Run) => Number(!a.clip) - Number(!b.clip);
const furthestFirst = (a: Run, b: Run) => b.to - a.to || (a.from ?? 101) - (b.from ?? 101) || clipFirst(a, b) || newestFirst(a, b);
const clipsOf = (runs: Run[]) => runs.flatMap((r) => r.clip ?? []);
const playsOf = (runs: Run[]) => runs.flatMap((r) => r.play ?? []);

function quietRuns(plays: GdPlays | null, clipped: Run[]): Run[] {
  if (!plays) return [];
  const shown = (p: Run) => clipped.some((c) => c.from === p.from && c.to === p.to && c.whole === p.whole && !c.noclip);
  const clippedBest = Math.max(0, ...clipped.filter((c) => c.whole).map((c) => c.to));
  // A run from 0 also has to be far enough in to say something.
  const listed = plays.best.filter((p) => p.from > 0 || p.startPos || p.progress);
  const furthest = listed.map(playRun).filter((r) => !r.whole || r.to > clippedBest);
  const newBests = plays.newBests.map(playRun);
  const same = (a: Run) => newBests.some((b) => a.whole && b.to === a.to);
  return [...newBests, ...furthest.filter((r) => !same(r))].filter((r) => !shown(r));
}

export const PROGRESS = "Progress from 0";
export const OPENED = "Start positions";

export function groupRuns(clips: Clip[], plays: GdPlays | null = null, best: number | null = null): RunGroup[] {
  const read = clips.map((clip) => ({ clip, run: readRun(clip) }));
  const clipped = read.flatMap((c) => (c.run ? [c.run] : [])).sort(furthestFirst);
  const quiet = quietRuns(plays, clipped).sort(furthestFirst);
  const other = read.filter((c) => !c.run).map((c) => c.clip);
  const whole = (runs: Run[]) => runs.filter((r) => r.whole);
  const partial = (runs: Run[]) => runs.filter((r) => !r.whole && !r.noclip);
  const progress = clipsOf(whole(clipped));
  const noclip = clipsOf(clipped.filter((r) => r.noclip));
  const inFull = (title: string, all: Clip[]): RunGroup => ({ title, all, best: all, plays: [] });
  return [
    { title: PROGRESS, all: progress, best: progress.slice(0, 1), plays: playsOf(whole(quiet)) },
    {
      title: OPENED,
      all: clipsOf(partial(clipped)),
      best: clipsOf(widestRanges(partial(clipped))),
      // Only the best of the runs without a clip.
      plays: playsOf(widestRanges(partial([...clipped, ...quiet]))),
    },
    inFull("Noclip", noclip),
    inFull(clipped.length > 0 ? "Other clips" : "Clips", other),
  ].filter((g) => g.all.length > 0 || g.plays.length > 0 || (g.title === PROGRESS && !!best));
}

function widestRanges(runs: Run[]): Run[] {
  const span = (r: Run) => (r.from === null ? 0 : r.to - r.from);
  // Widest first, so whatever can hold a run is placed before it.
  const widest = [...runs].sort(
    (a, b) => span(b) - span(a) || clipFirst(a, b) || newestFirst(a, b),
  );
  const holds = (outer: Run, inner: Run) =>
    outer.from !== null && inner.from !== null && outer.from <= inner.from && outer.to >= inner.to;
  const kept: Run[] = [];
  for (const run of widest) {
    if (!kept.some((top) => holds(top, run))) kept.push(run);
  }
  return kept.sort(furthestFirst);
}

export interface ProgressStep {
  clip?: Clip;
  ms: number;
  percent: number;
  date?: string;
}

export function progressTimeline(clips: Clip[], beatenDate: string | null = null, plays: GdPlay[] = []): ProgressStep[] {
  const runs = [...clips.flatMap((c) => readRun(c) ?? []), ...plays.map(playRun)].filter((r) => r.whole);
  const steps: ProgressStep[] = [];
  let best = 0;
  for (const run of runs.sort((a, b) => a.atMs - b.atMs || clipFirst(a, b))) {
    if (run.to <= best) continue;
    best = run.to;
    steps.push({ clip: run.clip, ms: run.atMs, percent: run.to });
  }
  if (!beatenDate) return steps;
  // The 100% goes on the day given, and nothing after it was a new best.
  const end = roughDateEndMs(beatenDate);
  const done = steps.find((s) => s.percent === 100);
  const before = steps.filter((s) => s.percent < 100 && s.ms <= end);
  const ms = Math.max(roughDateMs(beatenDate), before[before.length - 1]?.ms ?? 0);
  return [...before, { clip: done?.clip, ms, percent: 100, date: formatRoughDate(beatenDate) }];
}

export function runRanges(clips: Clip[]): { clip: Clip; from: number; to: number }[] {
  return clips.flatMap((c) => {
    const run = readRun(c);
    return run && !run.noclip && run.from !== null && run.to > run.from ? [{ clip: c, from: run.from, to: run.to }] : [];
  });
}

export function bestFirst(clips: Clip[]): Clip[] {
  const runs = clips.flatMap((c) => readRun(c) ?? []).filter((r) => !r.noclip);
  const ranked = clipsOf(runs.sort((a, b) => Number(b.whole) - Number(a.whole) || furthestFirst(a, b)));
  return [...ranked, ...clips.filter((c) => !readRun(c))];
}
