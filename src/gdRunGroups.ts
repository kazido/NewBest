// How a level page arranges its clips: only the best runs show, the rest are
// tucked under them. Nothing is left out or removed.

import type { Clip } from "./api";

/** A run that shows, and the runs tucked under it. */
export interface RunStack {
  best: Clip;
  rest: Clip[];
}

export interface RunGroup {
  title: string;
  stacks: RunStack[];
}

interface Run {
  clip: Clip;
  /** Null when the run began at a start position that was not recorded. */
  from: number | null;
  to: number;
  practice: boolean;
}

const newestFirst = (a: Run, b: Run) => b.clip.createdAtMs - a.clip.createdAtMs;

export function groupRuns(clips: Clip[]): RunGroup[] {
  const fromZero: Run[] = [];
  const partial: Run[] = [];
  const other: Clip[] = [];
  // Never a best, so never tucked or tucking: listed on their own.
  const noclip: Run[] = [];
  for (const clip of clips) {
    const run = clip.run;
    const to = run?.result === "completed" ? 100 : (run?.endPercent ?? null);
    if (!run || to === null) {
      other.push(clip);
      continue;
    }
    const from = run.startPercent ?? (run.startPos ? null : 0);
    const whole = from === 0 && !run.startPos && !run.practice;
    (run.noclip ? noclip : whole ? fromZero : partial).push({ clip, from, to, practice: run.practice });
  }

  const furthestFirst = (a: Run, b: Run) => b.to - a.to || newestFirst(a, b);
  fromZero.sort(furthestFirst);
  noclip.sort(furthestFirst);
  const alone = (best: Clip): RunStack => ({ best, rest: [] });
  const groups: RunGroup[] = [
    { title: "Progress from 0", stacks: fromZero.length ? [{ best: fromZero[0].clip, rest: fromZero.slice(1).map((r) => r.clip) }] : [] },
    { title: "Start positions and practice", stacks: stackByRange(partial) },
    { title: "Noclip", stacks: noclip.map((r) => alone(r.clip)) },
    { title: fromZero.length + partial.length + noclip.length > 0 ? "Other clips" : "Clips", stacks: other.map(alone) },
  ];
  return groups.filter((g) => g.stacks.length > 0);
}

/** Tucks a run under another when its range fits inside the other's. A practice
 *  run never hides a real one. */
function stackByRange(runs: Run[]): RunStack[] {
  const span = (r: Run) => (r.from === null ? 0 : r.to - r.from);
  // Widest first, so whatever can hold a run is placed before it.
  const widest = [...runs].sort((a, b) => span(b) - span(a) || Number(a.practice) - Number(b.practice) || newestFirst(a, b));
  const holds = (outer: Run, inner: Run) =>
    outer.from !== null && inner.from !== null && outer.from <= inner.from && outer.to >= inner.to && (!outer.practice || inner.practice);
  const stacks: { top: Run; rest: Run[] }[] = [];
  for (const run of widest) {
    const under = stacks.find((s) => holds(s.top, run));
    if (under) under.rest.push(run);
    else stacks.push({ top: run, rest: [] });
  }
  return stacks
    .sort((a, b) => b.top.to - a.top.to || (a.top.from ?? 101) - (b.top.from ?? 101))
    .map((s) => ({ best: s.top.clip, rest: s.rest.map((r) => r.clip) }));
}

/** Open if any of its clips was the one opened, so a new best or a deleted one
 *  does not close it. */
export const isOpen = (s: RunStack, opened: ReadonlySet<number>) => opened.has(s.best.id) || s.rest.some((c) => opened.has(c.id));

/** The clips on screen, in order: each shown run, then what is opened under it. */
export function visibleClips(groups: RunGroup[], opened: ReadonlySet<number>): Clip[] {
  return groups.flatMap((g) => g.stacks.flatMap((s) => (isOpen(s, opened) ? [s.best, ...s.rest] : [s.best])));
}
