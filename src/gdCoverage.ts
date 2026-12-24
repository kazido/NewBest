// Which parts of a level the clips show. Noclip runs do not count.

import type { Clip } from "./api";
import { runRanges } from "./gdRunGroups";

export interface Part {
  from: number;
  to: number;
  /** The clips that show some of it. The first is the one chosen for it: a click plays it. */
  clips: Clip[];
}

/** Runs closer together than this, in percent, count as meeting. */
export const TOUCH = 0.5;

export interface Range {
  from: number;
  to: number;
}

export interface Step<T> {
  from: number;
  to: number;
  /** The runs that could take over here, best first. None where nothing shows the level. */
  options: T[];
  run?: T;
}

/** Covers 0 to 100 as far as the runs reach, with as few of them as possible:
 *  taking the one that gets furthest each time gives the fewest. The progress
 *  bar and the level video both choose through this, so they agree. `better`
 *  puts the furthest first; `chosen` may swap in another for the nth run. */
export function cover<T extends Range>(
  runs: T[],
  better: (a: T, b: T) => number,
  chosen: (n: number, options: T[]) => T | undefined = () => undefined,
): Step<T>[] {
  const steps: Step<T>[] = [];
  let at = 0;
  let n = 0;
  while (at < 100 - TOUCH) {
    const options = runs.filter((r) => r.from <= at + TOUCH && r.to > at + TOUCH).sort(better);
    const run = options.length > 0 ? (chosen(n++, options) ?? options[0]) : undefined;
    const to = run ? run.to : Math.min(100, ...runs.filter((r) => r.from > at && r.to > r.from).map((r) => r.from));
    steps.push({ from: at, to, options, run });
    at = to;
  }
  return steps;
}

/** The covered stretches of a level, one for each run the video would use.
 *  Practice runs are left out, as they are from the video. The game's popup
 *  makes the same choice (`bar` in gd_ingame.rs): change both together. */
export function coveredParts(clips: Clip[]): Part[] {
  const runs = runRanges(clips).filter((r) => !r.clip.run?.practice);
  const furthest = (a: (typeof runs)[number], b: (typeof runs)[number]) => b.to - a.to || b.clip.createdAtMs - a.clip.createdAtMs;
  return cover(runs, furthest).flatMap(({ from, to, run }) => {
    if (!run) return [];
    const others = runs.filter((r) => r !== run && r.from < to && r.to > from).sort(furthest);
    return [{ from, to, clips: [run, ...others].map((r) => r.clip) }];
  });
}

/** The stretches between them, which no clip shows. */
export function gaps(parts: Part[]): { from: number; to: number }[] {
  const out = [];
  let seen = 0;
  for (const { from, to } of [...parts, { from: 100, to: 100 }]) {
    if (from > seen) out.push({ from: seen, to: from });
    seen = to;
  }
  return out;
}

export const partName = ({ from, to }: { from: number; to: number }) => `${from}\u2013${to}%`;
