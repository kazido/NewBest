// Which parts of a level the clips show. Noclip runs do not count.

import type { Clip } from "./api";
import { runRanges } from "./gdRunGroups";

export interface Part {
  from: number;
  to: number;
  /** The clips that show it (or most of it, where slivers were joined), longest run first. */
  clips: Clip[];
}

/** A narrower piece is joined to the one beside it: too thin to click. */
const SLIVER = 3;

/** The level cut wherever a run starts or ends, keeping the pieces some clip covers. */
export function coveredParts(clips: Clip[]): Part[] {
  const runs = runRanges(clips).sort((a, b) => b.to - b.from - (a.to - a.from));
  const cuts = [...new Set(runs.flatMap((r) => [r.from, r.to]))].sort((a, b) => a - b);
  const parts: Part[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [from, to] = [cuts[i - 1], cuts[i]];
    const through = runs.filter((r) => r.from <= from && r.to >= to).map((r) => r.clip);
    if (through.length === 0) continue;
    const last = parts[parts.length - 1];
    if (last && last.to === from && (to - from < SLIVER || last.to - last.from < SLIVER)) {
      const both = new Set([...last.clips, ...through]);
      last.to = to;
      last.clips = runs.filter((r) => both.has(r.clip)).map((r) => r.clip);
    } else {
      parts.push({ from, to, clips: through });
    }
  }
  return parts;
}

export const partName = ({ from, to }: { from: number; to: number }) => `${from}\u2013${to}%`;
