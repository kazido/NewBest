// "Best runs in order": each run that died starts just before its death and
// plays to the end of the clip, and a run that beat the level plays in full.

import type { Clip, JoinItem, PercentCurve } from "./api";
import { spliceRun, whole } from "./gdSplice";

/** The fade out of a run that died, and of the winning run, in seconds. */
const DEATH_FADE = 0.5;
const WIN_FADE = 0.35;
/** The fade is no longer than what follows the death, but at least this. */
const SHORTEST_FADE = 0.15;
/** A percentage read off the video has stopped, so the run is dead, once it has held this long. */
const HELD = 0.5;
/** The video is read every quarter second, so it stopped up to that long before
 *  the reading that first shows it: take the middle. */
const READ_LAG = 0.125;
/** Kept before the first moment of a run played in full. */
const LEAD_IN = 0.2;
/** A record this far from the run's known percentages is of another attempt. */
const SAME_RUN = 2;
/** Where the picture for setting a death by hand starts, counted from the end. */
const GUESS = 3;

/** A real run from 0 to 100. */
export function isCompletion(clip: Clip): boolean {
  const run = clip.run;
  return !!run && run.result === "completed" && !run.startPercent && !run.startPos && !run.practice && !run.noclip;
}

/** When the clip shows its run dying, or null when nothing says so for sure:
 *  the mod records the moment itself, and a percentage with decimals read off
 *  the video stops changing at it. Whole percentages stay up too long to tell. */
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
  /** The seconds of the clip it takes. */
  from: number;
  to: number;
  /** The run beat the level. */
  completed: boolean;
  /** When it dies, and whether that is known. Without it the clip isn't trimmed. */
  death: number;
  found: boolean;
  /** Seconds of fade at the end. */
  fadeOut: number;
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
    const read = !!run && !run.estimated && (end === null || Math.abs(run.to - end) <= SAME_RUN);
    const known = options.deaths.get(clip.id) ?? (completed || !curve ? null : deathAt(clip, curve));
    const found = known !== null;
    const death = known ?? Math.max(length - GUESS, length / 2);
    const full = options.fulls.get(clip.id) ?? (completed || (options.lastInFull && i === clips.length - 1));
    // In full: from where this attempt began, leaving out any before it.
    const from = full ? (read ? Math.max(0, run.points[0][0] - LEAD_IN) : 0) : found ? Math.max(0, death - options.lead) : 0;
    const fadeOut = completed
      ? i < clips.length - 1 ? WIN_FADE : 0
      : found ? Math.min(DEATH_FADE, Math.max(SHORTEST_FADE, length - death)) : DEATH_FADE;
    const shows = read ? `: ${clip.run?.startPercent ?? whole(run.from)}-${whole(run.to)}%` : end !== null ? `: ${clip.run?.startPercent ?? 0}-${end}%` : "";
    return { clip, full, completed, from, to: length, death, found, fadeOut, label: `Run ${i + 1}${shows}` };
  });
}

/** A run that died fades out into the next; the winning run also fades in. */
export function bestsItems(pieces: BestPiece[]): JoinItem[] {
  return pieces.map((p) => ({
    kind: "stretch",
    id: p.clip.id,
    from: p.from,
    to: p.to,
    label: p.label,
    fadeIn: p.completed,
    fadeOut: p.fadeOut,
  }));
}
