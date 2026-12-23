import { formatRoughDate, roughDateEndMs, roughDateMs } from "./format";
// How a level page arranges its clips: a section shows only its best runs until
// it is opened. Nothing is left out or removed.

import type { Clip } from "./api";

export interface RunGroup {
  title: string;
  /** Every clip of the section, in the order shown when it is open. */
  all: Clip[];
  /** What shows while it is closed. */
  best: Clip[];
}

interface Run {
  clip: Clip;
  /** Null when the run began at a start position that was not recorded. */
  from: number | null;
  to: number;
  practice: boolean;
  noclip: boolean;
  /** Played from 0 in normal mode: what counts as progress on the level. */
  whole: boolean;
}

function readRun(clip: Clip): Run | null {
  const run = clip.run;
  const to = run?.result === "completed" ? 100 : (run?.endPercent ?? null);
  if (!run || to === null) return null;
  const from = run.startPercent ?? (run.startPos ? null : 0);
  const whole = from === 0 && !run.startPos && !run.practice && !run.noclip;
  return { clip, from, to, practice: run.practice, noclip: run.noclip, whole };
}

const newestFirst = (a: Run, b: Run) => b.clip.createdAtMs - a.clip.createdAtMs;
const furthestFirst = (a: Run, b: Run) => b.to - a.to || (a.from ?? 101) - (b.from ?? 101) || newestFirst(a, b);
const clipsOf = (runs: Run[]) => runs.map((r) => r.clip);

export function groupRuns(clips: Clip[]): RunGroup[] {
  const read = clips.map((clip) => ({ clip, run: readRun(clip) }));
  const runs = read.flatMap((c) => (c.run ? [c.run] : [])).sort(furthestFirst);
  const other = read.filter((c) => !c.run).map((c) => c.clip);
  const progress = clipsOf(runs.filter((r) => r.whole));
  const partial = runs.filter((r) => !r.whole && !r.noclip);
  const noclip = clipsOf(runs.filter((r) => r.noclip));
  const inFull = (title: string, all: Clip[]): RunGroup => ({ title, all, best: all });
  return [
    { title: "Progress from 0", all: progress, best: progress.slice(0, 1) },
    { title: "Start positions and practice", all: clipsOf(partial), best: clipsOf(widestRanges(partial)) },
    inFull("Noclip", noclip),
    inFull(runs.length > 0 ? "Other clips" : "Clips", other),
  ].filter((g) => g.all.length > 0);
}

/** The runs whose range does not fit inside another's. A practice run never
 *  stands in for a real one. */
function widestRanges(runs: Run[]): Run[] {
  const span = (r: Run) => (r.from === null ? 0 : r.to - r.from);
  // Widest first, so whatever can hold a run is placed before it.
  const widest = [...runs].sort((a, b) => span(b) - span(a) || Number(a.practice) - Number(b.practice) || newestFirst(a, b));
  const holds = (outer: Run, inner: Run) =>
    outer.from !== null && inner.from !== null && outer.from <= inner.from && outer.to >= inner.to && (!outer.practice || inner.practice);
  const kept: Run[] = [];
  for (const run of widest) {
    if (!kept.some((top) => holds(top, run))) kept.push(run);
  }
  return kept.sort(furthestFirst);
}

export interface ProgressStep {
  /** Missing for a completion dated by hand without a video of it. */
  clip?: Clip;
  ms: number;
  percent: number;
  /** The date as given, when it may be rough. */
  date?: string;
}

/** Each new best from 0, oldest first. Practice, start-position and noclip runs
 *  do not count. */
export function progressTimeline(clips: Clip[], beatenDate: string | null = null): ProgressStep[] {
  const runs = clips.flatMap((c) => readRun(c) ?? []).filter((r) => r.whole);
  const steps: ProgressStep[] = [];
  let best = 0;
  for (const run of runs.sort((a, b) => a.clip.createdAtMs - b.clip.createdAtMs)) {
    if (run.to <= best) continue;
    best = run.to;
    steps.push({ clip: run.clip, ms: run.clip.createdAtMs, percent: run.to });
  }
  if (!beatenDate) return steps;
  // The 100% goes on the day given, and nothing after it was a new best.
  const end = roughDateEndMs(beatenDate);
  const done = steps.find((s) => s.percent === 100);
  const before = steps.filter((s) => s.percent < 100 && s.ms <= end);
  const ms = Math.max(roughDateMs(beatenDate), before[before.length - 1]?.ms ?? 0);
  return [...before, { clip: done?.clip, ms, percent: 100, date: formatRoughDate(beatenDate) }];
}

/** The stretch of the level each clip shows, where its start is known. */
export function runRanges(clips: Clip[]): { clip: Clip; from: number; to: number }[] {
  return clips.flatMap((c) => {
    const run = readRun(c);
    return run && !run.noclip && run.from !== null && run.to > run.from ? [{ clip: c, from: run.from, to: run.to }] : [];
  });
}

/** A level's clips, best first: furthest from 0, then other runs, then the rest.
 *  Noclip runs are left out. */
export function bestFirst(clips: Clip[]): Clip[] {
  const runs = clips.flatMap((c) => readRun(c) ?? []).filter((r) => !r.noclip);
  const ranked = clipsOf(runs.sort((a, b) => Number(b.whole) - Number(a.whole) || furthestFirst(a, b)));
  return [...ranked, ...clips.filter((c) => !readRun(c))];
}
