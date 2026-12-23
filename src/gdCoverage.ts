// Which parts of a level the clips show. Noclip runs do not count.

import type { Clip } from "./api";
import { runRanges } from "./gdRunGroups";

export interface Part {
  from: number;
  to: number;
  /** The clips that pass through the whole of it. */
  clips: Clip[];
}

/** The level cut wherever a run starts or ends, keeping the pieces some clip covers. */
export function coveredParts(clips: Clip[]): Part[] {
  const runs = runRanges(clips);
  const cuts = [...new Set(runs.flatMap((r) => [r.from, r.to]))].sort((a, b) => a - b);
  return cuts.slice(1).flatMap((to, i) => {
    const from = cuts[i];
    const through = runs.filter((r) => r.from <= from && r.to >= to).map((r) => r.clip);
    return through.length > 0 ? [{ from, to, clips: through }] : [];
  });
}

export const partName = ({ from, to }: { from: number; to: number }) => `${from}\u2013${to}%`;
