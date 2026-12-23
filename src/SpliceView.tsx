// The "full level" half of Make level video: which run covers which stretch of
// the level, and where each hands over to the next.

import { useEffect, useMemo, useRef, useState } from "react";
import { clipPercent, errorMessage, fileUrl, type Clip, type JoinItem, type PercentCurve } from "./api";
import { clipNameInLevel, formatDate } from "./format";
import {
  cutRange,
  gapText,
  NO_NUDGE,
  planSplice,
  seconds,
  spliceItems,
  spliceRun,
  type Nudge,
  type Piece,
} from "./gdSplice";
import { Select } from "./Select";

type RunPiece = Piece & { kind: "run" };

/** Reads each run's percentages, lays out the splice and hands it to the dialog. */
export function SpliceView({ clips, onItems }: { clips: Clip[]; onItems: (items: JoinItem[]) => void }) {
  const [practice, setPractice] = useState(false);
  // Noclip runs show a level that was never played.
  const usable = useMemo(
    () => clips.filter((c) => c.run && !c.run.noclip && (practice || !c.run.practice)),
    [clips, practice],
  );
  const curves = useCurves(usable);
  const [chosen, setChosen] = useState<ReadonlyMap<number, number>>(new Map());
  const [cuts, setCuts] = useState<ReadonlyMap<string, number>>(new Map());
  const [nudges, setNudges] = useState<ReadonlyMap<number, Nudge>>(new Map());

  const reading = usable.filter((c) => !curves.has(c.id)).length;
  const runs = useMemo(
    () => (reading ? [] : usable.flatMap((c) => spliceRun(c, curves.get(c.id)!) ?? [])),
    [usable, curves, reading],
  );
  const pieces = useMemo(() => withCuts(planSplice(runs, chosen), cuts), [runs, chosen, cuts]);
  const items = useMemo(() => spliceItems(pieces, nudges), [pieces, nudges]);
  // Nothing to make until every run has been read.
  useEffect(() => onItems(reading ? [] : items), [items, reading, onItems]);

  const runPieces = pieces.filter((p): p is RunPiece => p.kind === "run");
  const covered = runPieces.reduce((n, p) => n + p.to - p.from, 0);
  const unknown = usable.length - runs.length;

  return (
    <div>
      <label className="join-check" title="Practice runs are only used when this is ticked">
        <input type="checkbox" checked={practice} onChange={(e) => setPractice(e.target.checked)} />
        Use practice runs too
      </label>
      {reading > 0 ? (
        <p className="muted small" role="status">
          Reading the percentage off your runs: {usable.length - reading} of {usable.length}…
        </p>
      ) : (
        <>
          <p className="muted small">
            {Math.floor(covered)}% of the level in {runPieces.length} {runPieces.length === 1 ? "run" : "runs"}.
            {unknown > 0 && ` ${unknown} left out: no percentage known.`}
          </p>
          <div className="splice-bar" aria-hidden="true">
            {pieces.map((p) => (
              <span key={p.from} className={p.kind} style={{ left: `${p.from}%`, width: `${p.to - p.from}%` }} />
            ))}
          </div>
          <ol className="splice-list">
            {pieces.map((piece) => {
              if (piece.kind === "gap") {
                return (
                  <li key={`gap-${piece.from}`} className="splice-gap muted small">
                    Card: {gapText(piece.from, piece.to)}
                  </li>
                );
              }
              const n = runPieces.indexOf(piece);
              const next = runPieces[n + 1];
              const joined = next && next.from === piece.to ? next : null;
              const { options } = piece;
              const clipId = piece.run.clip.id;
              const nudge = nudges.get(clipId) ?? NO_NUDGE;
              const times = seconds(piece, n === 0, n === runPieces.length - 1, nudge);
              // Kept as what took effect, so pressing on past an end doesn't pile up.
              const move = (side: "in" | "out", by: number) => {
                const moved = seconds(piece, n === 0, n === runPieces.length - 1, { ...nudge, [side]: nudge[side] + by });
                const took = side === "in" ? moved.from - times.from : moved.to - times.to;
                setNudges(new Map(nudges).set(clipId, { ...nudge, [side]: nudge[side] + took }));
              };
              const range = cutRange(pieces, pieces.indexOf(piece));
              return (
                <li key={`${clipId}-${n}`} className="splice-piece">
                  <div className="splice-head">
                    <strong>Run {n + 1}</strong>
                    <span className="muted small">
                      {Math.round(piece.from)}-{Math.round(piece.to)}%
                    </span>
                    {options.length > 1 ? (
                      <Select
                        aria-label={`Clip for run ${n + 1}`}
                        value={String(clipId)}
                        options={options.map((r) => ({
                          value: String(r.clip.id),
                          label: `${clipNameInLevel(r.clip)} · ${formatDate(r.clip.createdAtMs)}`,
                        }))}
                        onChange={(v) => setChosen(swapped(chosen, n, Number(v)))}
                      />
                    ) : (
                      <span className="join-label">{clipNameInLevel(piece.run.clip)}</span>
                    )}
                  </div>
                  {piece.run.estimated && (
                    <p className="small splice-warn">The percentage can't be read on this clip. Check the pictures and move them.</p>
                  )}
                  <div className="splice-frames">
                    <Frame clip={piece.run.clip} time={times.from} label="Starts" onMove={(by) => move("in", by)} />
                    <Frame clip={piece.run.clip} time={times.to} label="Ends" onMove={(by) => move("out", by)} />
                  </div>
                  {joined && range && (
                    <label className="splice-cut" title="Where this run hands over to the next">
                      Switch at {piece.to.toFixed(1)}%
                      <input
                        type="range"
                        min={range[0]}
                        max={range[1]}
                        step={0.1}
                        value={piece.to}
                        onChange={(e) => setCuts(new Map(cuts).set(cutKey(piece, joined), Number(e.target.value)))}
                      />
                    </label>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}

/** A swap changes what comes after it, so later choices are dropped. */
function swapped(chosen: ReadonlyMap<number, number>, n: number, clipId: number) {
  return new Map([...chosen].filter(([i]) => i < n)).set(n, clipId);
}

const cutKey = (before: RunPiece, after: RunPiece) => `${before.run.clip.id}-${after.run.clip.id}`;

/** The plan with the switching points that were moved by hand. */
function withCuts(pieces: Piece[], cuts: ReadonlyMap<string, number>): Piece[] {
  const out = pieces.map((p) => ({ ...p }));
  for (let i = 0; i + 1 < out.length; i++) {
    const before = out[i];
    const after = out[i + 1];
    if (before.kind !== "run" || after.kind !== "run") continue;
    const cut = cuts.get(cutKey(before, after));
    const range = cutRange(out, i);
    if (cut === undefined || !range) continue;
    before.to = after.from = Math.min(range[1], Math.max(range[0], cut));
  }
  return out;
}

/** The curves of these clips, read one at a time and kept while the dialog is open. */
export function useCurves(clips: Clip[]) {
  const [curves, setCurves] = useState<ReadonlyMap<number, PercentCurve>>(new Map());
  const next = clips.find((c) => !curves.has(c.id));
  useEffect(() => {
    if (!next) return;
    let current = true;
    clipPercent(next.id)
      .catch((e): PercentCurve => {
        console.error(errorMessage(e));
        return { source: "none", points: [] };
      })
      .then((curve) => current && setCurves((all) => new Map(all).set(next.id, curve)));
    return () => {
      current = false;
    };
  }, [next?.id]);
  return curves;
}

/** One frame of a clip, with buttons to step it. */
export function Frame({ clip, time, label, onMove }: { clip: Clip; time: number; label: string; onMove: (by: number) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const show = () => {
    if (video.current) video.current.currentTime = time;
  };
  useEffect(show, [time]);
  return (
    <figure>
      <video ref={video} src={fileUrl(clip.path)} muted preload="metadata" onLoadedMetadata={show} />
      <figcaption>
        <button className="text-btn" onClick={() => onMove(-0.25)} title="A quarter second earlier" aria-label={`${label} earlier`}>
          ◀
        </button>
        <span className="muted small">
          {label} {time.toFixed(1)}s
        </span>
        <button className="text-btn" onClick={() => onMove(0.25)} title="A quarter second later" aria-label={`${label} later`}>
          ▶
        </button>
      </figcaption>
    </figure>
  );
}
