// "Best runs in order": each run that died starts just before its death and
// plays to the end of the clip, and a run that beat the level plays in full.

import type { Clip, PercentCurve } from "./api";
import { spliceRun } from "./gdSplice";

const LEAD = 1;
const HELD = 0.5;
const READ_LAG = 0.125;
const LEAD_IN = 0.2;
const SAME_RUN = 2;
const GUESS = 3;

export function isCompletion(clip: Clip): boolean {
  const run = clip.run;
  return !!run && run.result === "completed" && !run.startPercent && !run.startPos && !run.practice && !run.noclip;
}

export function deathAt(clip: Clip, curve: PercentCurve): number | null {
  const run = clip.run;
  const last = curve.points[curve.points.length - 1];
  if (!run || !last || (run.result !== null && run.result !== "died")) return null;
  const [end, percent] = last;
  // A record that stops short of where the run ended doesn't reach the death.
  if (run.endPercent !== null && Math.abs(percent - run.endPercent) > SAME_RUN) return null;
  const first = curve.points.find(([, p]) => p >= percent)![0];
  if (curve.source === "mod") return run.result === "died" ? first : null;
  return !Number.isInteger(percent) && end - first >= HELD ? Math.max(0, first - READ_LAG) : null;
}

export interface BestPiece {
  clip: Clip;
  full: boolean;
  from: number;
  to: number;
  completed: boolean;
  death: number;
  found: boolean;
}

export function planBests(clips: Clip[], curves: ReadonlyMap<number, PercentCurve>): BestPiece[] {
  return clips.map((clip) => {
    const length = clip.durationMs / 1000;
    const curve = curves.get(clip.id);
    const run = curve ? spliceRun(clip, curve) : null;
    // A clip that only knows its level can still show the finish.
    const completed = isCompletion(clip) || (curve?.completed === true && !clip.run?.byHand && run?.from === 0 && !clip.run?.practice && !clip.run?.noclip);
    const end = completed ? 100 : (clip.run?.endPercent ?? null);
    const read = !!run && !run.estimated && (end === null || Math.abs(run.to - end) <= SAME_RUN);
    const known = (completed || !curve ? null : deathAt(clip, curve));
    const found = known !== null;
    const death = known ?? Math.max(length - GUESS, length / 2);
    const full = completed;
    // In full: from where this attempt began, leaving out any before it.
    const from = full ? (read ? Math.max(0, run.points[0][0] - LEAD_IN) : 0) : found ? Math.max(0, death - LEAD) : 0;
    return { clip, full, completed, from, to: length, death, found };
  });
}
