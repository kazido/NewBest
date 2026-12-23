// "Best runs in order": each run is a short piece around its death, and a run
// that beat the level plays all the way through.

import type { Clip, JoinItem, PercentCurve } from "./api";
import { spliceRun, timeAt, whole } from "./gdSplice";

/** How long a short piece stays after the death, in seconds. */
const AFTER_DEATH = 1;
/** Kept before the first moment of a run played in full. */
const LEAD_IN = 0.2;
/** A record this far from the run's known percentages is of another attempt. */
const SAME_RUN = 2;
/** Where a saved replay usually dies, counted from its end, when nothing says. */
const GUESS = 3;

/** A real run from 0 to 100. */
export function isCompletion(clip: Clip): boolean {
  const run = clip.run;
  return !!run && run.result === "completed" && !run.startPercent && !run.startPos && !run.practice && !run.noclip;
}

export interface BestPiece {
  clip: Clip;
  full: boolean;
  /** The seconds of the clip it takes. */
  from: number;
  to: number;
  /** When it dies, and whether that was found rather than guessed. */
  death: number;
  found: boolean;
  /** The card on screen. */
  label: string;
}

export interface BestOptions {
  /** Seconds shown before a death. */
  lead: number;
  lastInFull: boolean;
  fulls: ReadonlyMap<number, boolean>;
  deaths: ReadonlyMap<number, number>;
}

export function planBests(clips: Clip[], curves: ReadonlyMap<number, PercentCurve>, options: BestOptions): BestPiece[] {
  return clips.map((clip, i) => {
    const length = clip.durationMs / 1000;
    const curve = curves.get(clip.id);
    const run = curve ? spliceRun(clip, curve) : null;
    // A clip that only knows its level can still show the finish.
    const completed = isCompletion(clip) || (curve?.completed === true && !clip.run?.byHand && run?.from === 0 && !clip.run?.practice && !clip.run?.noclip);
    const end = completed ? 100 : (clip.run?.endPercent ?? null);
    const found = !!run && !run.estimated && (end === null || Math.abs(run.to - end) <= SAME_RUN);
    const death = options.deaths.get(clip.id) ?? (found ? timeAt(run, run.to) : Math.max(length - GUESS, length / 2));
    const full = options.fulls.get(clip.id) ?? (completed || (options.lastInFull && i === clips.length - 1));
    // In full: from where this attempt began, leaving out any before it.
    const from = full ? (found ? Math.max(0, run.points[0][0] - LEAD_IN) : 0) : Math.max(0, death - options.lead);
    const to = full ? length : Math.min(length, death + AFTER_DEATH);
    const shows = found ? `: ${clip.run?.startPercent ?? whole(run.from)}-${whole(run.to)}%` : end !== null ? `: ${clip.run?.startPercent ?? 0}-${end}%` : "";
    return { clip, full, from, to, death, found, label: `Run ${i + 1}${shows}` };
  });
}

/** Every piece fades in from black, and out again into the next. */
export function bestsItems(pieces: BestPiece[]): JoinItem[] {
  return pieces.map((p, i) => ({
    kind: "stretch",
    id: p.clip.id,
    from: p.from,
    to: p.to,
    label: p.label,
    fadeIn: true,
    fadeOut: i < pieces.length - 1,
  }));
}
