import { useEffect, useRef, useState } from "react";
import { errorMessage, exportTrim, type Clip, type Filmstrip } from "./api";
import { StripFrames } from "./FramePreview";
import { Select } from "./Select";

const MODES = [
  { value: "lossless", label: "Lossless" },
  { value: "precise", label: "Precise (re-encode)" },
] as const;

export interface TrimState {
  start: number;
  end: number;
  precise: boolean;
}

/** 1:23.450 */
export function clock(seconds: number): string {
  const safe = Math.round(Math.max(seconds, 0) * 1000) / 1000;
  const m = Math.floor(safe / 60);
  return `${m}:${(safe - m * 60).toFixed(3).padStart(6, "0")}`;
}

/** Whether the clip's keyframes (needed for a lossless cut) have arrived. */
export type KeyframeStatus = "loading" | "ready" | "failed";

/** The start a lossless cut will really use: the keyframe at or before it. */
export function effectiveStart(trim: TrimState, keyframes: number[]): number {
  if (trim.precise || keyframes.length === 0) return trim.start;
  let best = keyframes[0];
  for (const k of keyframes) {
    if (k <= trim.start + 1e-9) best = k;
    else break;
  }
  return Math.min(best, trim.start);
}

/** The trimming controls: a range bar with two handles, and the save button. */
export function TrimPanel({
  clip,
  duration,
  time,
  keyframes,
  keyframeStatus,
  strip,
  trim,
  onTrim,
  scrubTrim,
  onClose,
  onExported,
  onOpenClip,
  onBeforeReplace,
  onReplaced,
  onReplaceFailed,
}: {
  clip: Clip;
  duration: number;
  time: number;
  keyframes: number[];
  keyframeStatus: KeyframeStatus;
  /** Tiny frames along the clip, drawn under the range once they have been made. */
  strip: Filmstrip | null;
  trim: TrimState;
  onTrim: (trim: TrimState) => void;
  /** `final` is true for the last seek of a drag, which should be exact. */
  scrubTrim: (seconds: number, final: boolean, fine: boolean) => void;
  onClose: () => void;
  onExported: (clip: Clip) => void;
  onOpenClip: (clip: Clip) => void;
  /** Called before the original is replaced, so the player can let go of the file. */
  onBeforeReplace: () => Promise<void>;
  /** The clip now is the trimmed version. */
  onReplaced: (clip: Clip) => void;
  onReplaceFailed: () => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<Clip | null>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const total = Math.max(duration, 0.1);
  const start = effectiveStart(trim, keyframes);
  // A lossless cut must know the real keyframes, or the saved start would differ from the one shown.
  const losslessBlocked = !trim.precise && keyframeStatus !== "ready";
  const pct = (t: number) => `${Math.min(Math.max(t / total, 0), 1) * 100}%`;
  // A few hundred ticks are plenty to see where the keyframes are.
  const ticks = keyframes.filter((_, i) => i % Math.ceil(keyframes.length / 400 || 1) === 0);

  const frame = clip.fpsNum > 0 && clip.fpsDen > 0 && Number.isFinite(clip.fpsDen / clip.fpsNum)
    ? clip.fpsDen / clip.fpsNum : 1 / 30;
  const blocked = saving || losslessBlocked || trim.end - trim.start < 0.1 - 1e-9 || duration < 0.1;
  type Edge = "start" | "end";
  function clamp(edge: Edge, value: number) {
    return edge === "start" ? Math.max(0, Math.min(value, trim.end - 0.1))
      : Math.min(duration, Math.max(value, trim.start + 0.1));
  }

  function drag(edge: Edge, e: React.PointerEvent<HTMLDivElement>) {
    const width = track.current?.getBoundingClientRect().width ?? 0;
    if (!width || active.current || saving || e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.focus();
    const id = e.pointerId;
    el.setPointerCapture(id);
    const controller = new AbortController();
    active.current = controller;
    const options = { signal: controller.signal };
    let x = e.clientX, anchor = x, last = trim[edge], origin = last;
    let shift = e.shiftKey, moved = false, stamp = e.timeStamp;
    function reanchor(next: boolean) {
      if (shift === next) return;
      shift = next;
      anchor = x;
      origin = last;
      if (shift && moved) scrubTrim(last, false, true);
    }
    function move(ev: PointerEvent) {
      if (ev.pointerId !== id) return;
      reanchor(ev.shiftKey);
      if (ev.clientX === x) return;
      const slow = Math.abs(ev.clientX - x) <= 0.2 * (ev.timeStamp - stamp);
      stamp = ev.timeStamp;
      x = ev.clientX;
      const delta = x - anchor;
      last = clamp(edge, origin + (shift ? Math.trunc(delta / 4) * frame : delta * total / width));
      moved = true;
      onTrim({ ...trim, [edge]: last });
      scrubTrim(last, false, shift || slow);
    }
    function finish(ev: Event) {
      if (ev instanceof PointerEvent && ev.pointerId !== id) return;
      if (ev instanceof PointerEvent && ev.type === "pointerup") move(ev);
      controller.abort();
      active.current = null;
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id);
      if (moved) scrubTrim(last, true, true);
    }
    el.addEventListener("pointermove", move, options);
    for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
      el.addEventListener(name, finish, options);
    window.addEventListener("blur", finish, options);
    window.addEventListener("keydown", ev => reanchor(ev.shiftKey), options);
    window.addEventListener("keyup", ev => reanchor(ev.shiftKey), options);
  }

  function handle(edge: Edge) {
    return (
      <div className={"trim-handle " + edge} style={{ left: pct(trim[edge]) }}
        role="slider" tabIndex={saving ? -1 : 0} aria-label={"Trim " + edge}
        aria-valuemin={edge === "start" ? 0 : trim.start + 0.1}
        aria-valuemax={edge === "end" ? total : trim.end - 0.1}
        aria-valuenow={trim[edge]} aria-valuetext={clock(trim[edge])}
        title="Drag to trim. Shift-drag or use Left/Right for frame steps (approximate with variable frame rate)."
        onPointerDown={e => drag(edge, e)}
        onKeyDown={e => {
          if (e.ctrlKey || e.metaKey || e.altKey || saving || active.current) return;
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          e.stopPropagation();
          const value = clamp(edge, trim[edge] + (e.key === "ArrowRight" ? frame : -frame));
          onTrim({ ...trim, [edge]: value });
          scrubTrim(value, true, true);
        }} />
    );
  }

  async function save(keepOriginal: boolean) {
    if (blocked) return;

    setSaving(true);
    setProblem(null);
    setSaved(null);
    try {
      if (!keepOriginal) await onBeforeReplace();
      const made = await exportTrim(clip.id, start, trim.end, trim.precise, keepOriginal);
      if (keepOriginal) {
        setSaved(made);
        onExported(made);
      } else {
        onReplaced(made);
      }
    } catch (e) {
      setProblem(errorMessage(e));
      if (!keepOriginal) onReplaceFailed();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="trim-panel">
      <div className="trim-track" ref={track}>
        {strip && <StripFrames strip={strip} duration={total} />}
        <div className="trim-shade" style={{ left: 0, width: pct(trim.start) }} />
        <div className="trim-shade" style={{ left: pct(trim.end), right: 0 }} />
        <div className="trim-range" style={{ left: pct(trim.start), width: pct(trim.end - trim.start) }} />
        {!losslessBlocked && start < trim.start && (
          <div className="trim-extra" style={{ left: pct(start), width: pct(trim.start - start) }} />
        )}
        {ticks.map((k) => (
          <i key={k} className="trim-tick" style={{ left: pct(k) }} />
        ))}
        <div className="trim-playhead" style={{ left: pct(time) }} />
        {handle("start")}
        {handle("end")}
      </div>

      <div className="trim-row">
        <button
          className="trim-time"
          onClick={() => onTrim({ ...trim, start: clamp("start", time) })}
          title="Click to set the start to where the video is now (I)"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 4H5v16h4M5 12h14M15 8l4 4-4 4" />
          </svg>
          Start <strong>{clock(trim.start)}</strong>
        </button>
        <button
          className="trim-time"
          onClick={() => onTrim({ ...trim, end: clamp("end", time) })}
          title="Click to set the end to where the video is now (O)"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 4h4v16h-4M19 12H5M9 8l-4 4 4 4" />
          </svg>
          End <strong>{clock(trim.end)}</strong>
        </button>
        <span
          className="muted trim-length"
          title={start < trim.start
            ? `A lossless cut starts on a keyframe, so it is saved from ${clock(start)} (${Math.round((trim.start - start) * 1000)} ms earlier, striped on the bar).`
            : undefined}
        >
          Length {clock(trim.end - start)}
        </span>

        <Select aria-label="Trim mode" disabled={saving} options={[...MODES]}
          value={trim.precise ? "precise" : "lossless"}
          onChange={mode => onTrim({ ...trim, precise: mode === "precise" })} />
        <span className="spacer" />
        <button className="primary" disabled={blocked} onClick={() => confirmation.current?.showModal()}>
          {saving ? "Saving..." : "Replace clip"}
        </button>
        <button disabled={blocked} onClick={() => save(true)}>Save as new</button>
        <dialog ref={confirmation} className="trim-confirm" aria-label="Replace clip" aria-modal="true">
          <p>Replace this clip with the trim? The original will go to the Windows Recycle Bin.</p>
          <button autoFocus onClick={() => confirmation.current?.close()}>Cancel</button>
          <button className="primary" onClick={() => { confirmation.current?.close(); void save(false); }}>Replace clip</button>
        </dialog>
        <button className="text-btn" onClick={onClose} disabled={saving}>
          Close
        </button>
      </div>
      {losslessBlocked && (
        <div className="muted small">
          {keyframeStatus === "loading" ? (
            "Finding keyframes…"
          ) : (
            <>
              Couldn’t read this clip’s keyframes, so a lossless cut isn’t safe.{" "}
              <button className="link" onClick={() => onTrim({ ...trim, precise: true })}>
                Use precise cut
              </button>
            </>
          )}
        </div>
      )}
      {saved && (
        <div className="good small">
          Saved “{saved.title}” as a new clip next to the original.{" "}
          <button className="link" onClick={() => onOpenClip(saved)}>
            Open it
          </button>
        </div>
      )}
      {problem && <div className="bad small">{problem}</div>}
    </div>
  );
}
