// Which parts of a level the clips show. Noclip runs do not count.

import type { Clip } from "./api";
import { runRanges } from "./gdRunGroups";

export interface Part {
  from: number;
  to: number;
  /** The clips that show some of it, longest run first: a click plays the first. */
  clips: Clip[];
}

/** The covered stretches of a level, divided wherever the clip a click would
 *  play changes: the longest run through that point. */
export function coveredParts(clips: Clip[]): Part[] {
  const runs = runRanges(clips).sort((a, b) => b.to - b.from - (a.to - a.from));
  const cuts = [...new Set(runs.flatMap((r) => [r.from, r.to]))].sort((a, b) => a - b);
  const parts: Part[] = [];
  for (let i = 1; i < cuts.length; i++) {
    const [from, to] = [cuts[i - 1], cuts[i]];
    const through = runs.filter((r) => r.from <= from && r.to >= to).map((r) => r.clip);
    if (through.length === 0) continue;
    const last = parts[parts.length - 1];
    if (last && last.to === from && last.clips[0] === through[0]) {
      const both = new Set([...last.clips, ...through]);
      last.to = to;
      last.clips = runs.filter((r) => both.has(r.clip)).map((r) => r.clip);
    } else {
      parts.push({ from, to, clips: through });
    }
  }
  return parts;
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
