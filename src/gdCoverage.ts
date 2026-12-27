// Which parts of a level the clips show. Noclip runs do not count.

import type { Clip, GdPlay } from "./api";
import { runRanges } from "./gdRunGroups";

export interface Part {
  from: number;
  to: number;
  /** The clips that show some of it. The first is the one chosen for it: a click
   *  plays it. None where the run chosen for it has no clip. */
  clips: Clip[];
}

/** Runs closer together than this, in percent, count as meeting. */
export const TOUCH = 0.5;

export interface Range {
  from: number;
  to: number;
}

export interface Section<T> {
  from: number;
  to: number;
  run: T;
}

/** Shows as much of 0 to 100 as the runs reach, with as few of them as
 *  possible, and of equally few the longest. The run that reaches 100 is shown
 *  whole, then longer runs before shorter ones, which only fill what is left.
 *  The progress bar and the level video both choose through this, so they agree.
 *  `better` breaks ties, best first. */
export function cover<T extends Range>(runs: T[], better: (a: T, b: T) => number): Section<T>[] {
  const picked = pick(runs, better);
  const finishes = (r: Range) => Number(r.to >= 100 - TOUCH);
  const first = [...picked].sort(
    (a, b) => finishes(b) - finishes(a) || b.to - b.from - (a.to - a.from) || better(a, b),
  );
  const taken: Section<T>[] = [];
  for (const run of first) {
    let { from, to } = run;
    for (const other of taken) {
      if (other.to <= from || other.from >= to) continue;
      if (other.from <= from) from = other.to;
      else to = other.from;
    }
    if (to > from) taken.push({ from, to, run });
  }
  const sections = taken.sort((a, b) => a.from - b.from);
  // Runs that only just meet leave no sliver between them.
  let end = 0;
  for (const section of sections) {
    if (section.from - end <= TOUCH) section.from = end;
    end = section.to;
  }
  return sections;
}

/** The fewest runs that reach everything any run reaches. */
function pick<T extends Range>(runs: T[], better: (a: T, b: T) => number): T[] {
  // A run inside another is never needed, which leaves few to compare.
  const useful: T[] = [];
  let reach = 0;
  for (const run of [...runs].sort((a, b) => a.from - b.from || b.to - a.to || better(a, b))) {
    if (run.to > reach && run.to > run.from) {
      useful.push(run);
      reach = run.to;
    }
  }
  useful.sort(better);

  interface Chain {
    count: number;
    length: number;
    runs: T[];
  }
  const known = new Map<number, Chain>();
  const after = (at: number): Chain => {
    let best = known.get(at);
    if (best) return best;
    for (const run of useful) {
      if (run.from > at + TOUCH || run.to <= at + TOUCH) continue;
      const rest = after(run.to);
      const count = rest.count + 1;
      const length = rest.length + run.to - run.from;
      if (!best || count < best.count || (count === best.count && length > best.length + 1e-9)) {
        best = { count, length, runs: [run, ...rest.runs] };
      }
    }
    if (!best) {
      const next = Math.min(...useful.filter((r) => r.from > at && r.to > at + TOUCH).map((r) => r.from));
      best = next < 100 - TOUCH ? after(next) : { count: 0, length: 0, runs: [] };
    }
    known.set(at, best);
    return best;
  };
  return after(0).runs;
}

/** The covered stretches of a level, one for each run the video would use, plus
 *  what only recorded runs without a clip reach. Of equal choices, one with a
 *  clip is taken. */
export function coveredParts(clips: Clip[], plays: GdPlay[] = []): Part[] {
  type Run = Range & { clip?: Clip; atMs: number };
  const runs: Run[] = [
    ...runRanges(clips).map((r) => ({ ...r, atMs: r.clip.createdAtMs })),
    ...plays,
  ];
  const furthest = (a: Run, b: Run) => b.to - a.to || Number(!!b.clip) - Number(!!a.clip) || b.atMs - a.atMs;
  return cover(runs, furthest).map(({ from, to, run }) => {
    if (!run.clip) return { from, to, clips: [] };
    const others = runs.filter((r) => r !== run && r.from < to && r.to > from).sort(furthest);
    return { from, to, clips: [run, ...others].flatMap((r) => r.clip ?? []) };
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
