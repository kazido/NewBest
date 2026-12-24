import { useCallback, useState } from "react";
import { cleanUpClips, errorMessage, fileUrl, setFavorite, type Clip } from "./api";
import { clipNameInLevel, formatBytes, formatDate, formatRun, isCompletion, plural } from "./format";
import * as mpv from "./mpv";
import { useNotice } from "./Notice";
import { tagStyle } from "./tags";
import { useDialog } from "./useDialog";
import { storageKey } from "./videoEdit";

/** The cleanup left open, with the ticks changed by hand. Watching a clip from
 *  it leaves the page, and coming back finds it as it was. */
let remembered: { levelId: number; ticks: Map<number, boolean> } | null = null;
export const rememberedCleanup = () => remembered?.levelId ?? null;
/** Once back on the front page, it is not opened again by itself. */
export const forgetCleanup = () => void (remembered = null);

/** The completion is never offered up. */
const locked = (c: Clip) => !!c.run && isCompletion(c.run);
/** Ticked unless it is the worst fail, starred to keep, or has a name of its own. */
const offered = (c: Clip) => !c.favorite && !c.titled && !c.tags.includes("Worst fail");

/** A beaten level's clips, to move the ones not worth keeping to the Recycle Bin. */
export function GdCleanup({
  levelId,
  clips,
  hasVideo,
  onOpen,
  onChange,
  onRemoved,
  onClose,
}: {
  levelId: number;
  clips: Clip[];
  /** The level has its finished video linked. */
  hasVideo: boolean;
  onOpen: (clip: Clip) => void;
  onChange: (clip: Clip) => void;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const [ticks, setTicks] = useState(() => (remembered?.levelId === levelId ? remembered.ticks : new Map<number, boolean>()));
  // What was ticked when the move was asked for: nothing joins it after.
  const [confirming, setConfirming] = useState<Clip[] | null>(null);
  const [busy, setBusy] = useState(false);
  const notify = useNotice();
  remembered = { levelId, ticks };

  const close = useCallback(() => {
    if (busy) return;
    remembered = null;
    onClose();
  }, [busy, onClose]);
  useDialog(close);

  const ticked = (c: Clip) => !locked(c) && (ticks.get(c.id) ?? offered(c));
  const chosen = clips.filter(ticked);
  const size = formatBytes(chosen.reduce((sum, c) => sum + c.sizeBytes, 0));
  const tick = (id: number, on: boolean) => {
    setConfirming(null);
    setTicks((old) => new Map(old).set(id, on));
  };
  const star = (c: Clip) => {
    setConfirming(null);
    // The star decides the tick again.
    setTicks((old) => {
      const next = new Map(old);
      next.delete(c.id);
      return next;
    });
    setFavorite(c.id, !c.favorite).then(onChange).catch((e) => notify(errorMessage(e), "bad"));
  };

  const unfinished = (["progress", "runs"] as const).some((t) => localStorage.getItem(storageKey(levelId, t)) !== null);
  const warning = unfinished
    ? "This level has an unfinished video edit, and it uses these clips."
    : hasVideo
      ? null
      : "No finished level video is linked yet, and one would use these clips.";

  async function cleanUp(moving: Clip[]) {
    setBusy(true);
    try {
      // The player may still have a file open, which would block the move.
      const { removed, failed } = await mpv.whileReleased(moving.map((c) => c.path), () => cleanUpClips(moving.map((c) => c.id)));
      if (removed) notify(`${plural(removed, "clip")} moved to the Recycle Bin.`);
      if (failed.length) notify(`${plural(failed.length, "clip")} not moved, so still here. ${failed[0]}`, "bad");
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
    onRemoved();
    remembered = null;
    onClose();
  }

  const best = (c: Clip) => (c.run?.result === "completed" ? 100 : (c.run?.endPercent ?? -1));
  const rows = [...clips].sort((a, b) => Number(locked(b)) - Number(locked(a)) || best(b) - best(a) || b.createdAtMs - a.createdAtMs);

  return (
    <div className="modal-back" onMouseDown={close}>
      <div className="modal gd-cleanup" role="dialog" aria-modal="true" aria-label="Clean up clips" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Clean up clips</h2>
        <p className="muted small">Star a clip to keep it; renamed clips start unticked. The runs stay in the level's history.</p>
        {warning && <p className="small">{warning}</p>}
        <ul className="gd-cleanup-list">
          {rows.map((c) => (
            <li key={c.id}>
              <input type="checkbox" checked={ticked(c)} disabled={locked(c) || busy} onChange={(e) => tick(c.id, e.target.checked)} aria-label={`Remove ${clipNameInLevel(c)}`} />
              <button className="gd-cleanup-thumb" onClick={() => onOpen(c)} disabled={busy} title={`Watch ${clipNameInLevel(c)}`}>
                {c.thumbPath && <img src={fileUrl(c.thumbPath)} alt="" loading="lazy" />}
              </button>
              <span className="gd-cleanup-what">
                <strong>{(c.run && formatRun(c.run)) ?? clipNameInLevel(c)}</strong>
                {c.titled && c.run && <span>{c.title}</span>}
                <span className="muted small">{formatDate(c.createdAtMs)}</span>
                {c.tags.map((t) => (
                  <span key={t} className="gd-tag" style={tagStyle(t)}>
                    {t}
                  </span>
                ))}
              </span>
              <span className="muted small">{formatBytes(c.sizeBytes)}</span>
              <button className="gd-cleanup-star" aria-pressed={c.favorite} onClick={() => star(c)} disabled={busy} title={c.favorite ? "Remove the star" : "Star to keep"}>
                {c.favorite ? "\u2605" : "\u2606"}
              </button>
            </li>
          ))}
        </ul>
        <div className="modal-actions">
          <span className="muted small">
            {confirming ? `Move ${plural(confirming.length, "clip")} to the Recycle Bin?` : `${plural(chosen.length, "clip")}, frees ${size} once the bin is emptied`}
          </span>
          <button onClick={confirming ? () => setConfirming(null) : close} disabled={busy}>
            {confirming ? "Back" : "Cancel"}
          </button>
          {confirming ? (
            <button className="primary" onClick={() => cleanUp(confirming)} disabled={busy}>
              {busy ? "Moving…" : "Yes, move them"}
            </button>
          ) : (
            <button className="primary" onClick={() => setConfirming(chosen)} disabled={!chosen.length}>
              Move to Recycle Bin
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
