import { useEffect, useRef, useState } from "react";
import {
  cleanupBatch,
  cleanupInfo,
  deleteClips,
  errorMessage,
  resetReviewed,
  setReviewed,
  type Clip,
} from "./api";
import * as mpv from "./mpv";
import { PlayerView } from "./PlayerView";

const SIZES = [5, 10, 20];

/**
 * A quick round of clip cleanup: random clips that aren't starred and haven't
 * been looked at yet, one at a time, with big Keep and Delete buttons. Rename
 * and tag from the clip's header as usual. Deleted clips go to the Recycle Bin.
 */
export function CleanupView({ onUnavailable, onLeave }: { onUnavailable: (reason: string) => void; onLeave: () => void }) {
  const [size, setSize] = useState(() => {
    try {
      return Number(localStorage.getItem("cleanupSize")) || 10;
    } catch {
      return 10;
    }
  });
  const [remaining, setRemaining] = useState<number | null>(null);
  const [round, setRound] = useState<Clip[] | null>(null);
  const [index, setIndex] = useState(0);
  const [kept, setKept] = useState(0);
  const [deleted, setDeleted] = useState(0);
  const [freed, setFreed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const busyRef = useRef(false);

  const loadInfo = () =>
    cleanupInfo()
      .then((i) => setRemaining(i.remaining))
      .catch((e) => setProblem(errorMessage(e)));
  useEffect(() => {
    loadInfo();
  }, []);

  async function start() {
    setProblem(null);
    try {
      try {
        localStorage.setItem("cleanupSize", String(size));
      } catch {
        /* not saved */
      }
      const batch = await cleanupBatch(size);
      setRound(batch);
      setIndex(0);
      setKept(0);
      setDeleted(0);
      setFreed(0);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  }

  const clip = round && index < round.length ? round[index] : null;
  const finished = round !== null && index >= round.length;
  useEffect(() => {
    if (finished) loadInfo();
  }, [finished]);

  function update(updated: Clip) {
    setRound((r) => r && r.map((c) => (c.id === updated.id ? updated : c)));
  }

  async function decide(action: "keep" | "delete" | "skip") {
    if (!clip || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setProblem(null);
    try {
      if (action === "keep") {
        await setReviewed(clip.id, true);
        setKept((n) => n + 1);
      } else if (action === "delete") {
        // Windows won't remove a file that is still open in the player.
        await mpv.stop().catch(() => {});
        await deleteClips([clip.id]);
        setDeleted((n) => n + 1);
        setFreed((n) => n + clip.sizeBytes);
      }
      setIndex((i) => i + 1);
    } catch (e) {
      setProblem(errorMessage(e));
      if (action === "delete") mpv.loadFile(clip.path).catch(() => {});
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const decideRef = useRef(decide);
  decideRef.current = decide;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing =
        e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
      if (typing || e.ctrlKey || e.altKey || e.metaKey) return;
      const key = e.key.toLowerCase();
      if (key === "k" || key === "enter") decideRef.current("keep");
      else if (key === "d" || key === "delete") decideRef.current("delete");
      else if (key === "s") decideRef.current("skip");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (clip) {
    return (
      <div className="cleanup">
        <div className="cleanup-top">
          <strong>
            Clip {index + 1} of {round!.length}
          </strong>
          <span className="muted">{kept} kept, {deleted} deleted</span>
          <span className="spacer" />
          <span className="muted small">K keep, D delete, S skip</span>
        </div>
        <PlayerView
          clip={clip}
          onChange={update}
          onExported={() => {}}
          onOpenClip={() => {}}
          onClose={onLeave}
          onUnavailable={onUnavailable}
        />
        <div className="cleanup-actions">
          <button className="big danger" onClick={() => decide("delete")} disabled={busy}>
            Delete
          </button>
          <button className="big skip" onClick={() => decide("skip")} disabled={busy} title="Leave it for now (S)">
            Skip
          </button>
          <button className="big keep" onClick={() => decide("keep")} disabled={busy}>
            Keep
          </button>
        </div>
        {problem && <div className="bad small cleanup-problem">{problem}</div>}
      </div>
    );
  }

  return (
    <div className="cleanup-start">
      {finished ? (
        <>
          <h1>Round done</h1>
          <p>
            {kept} kept, {deleted} deleted
            {deleted > 0 && <> ({(freed / 1_000_000_000).toFixed(2)} GB freed)</>}.
          </p>
          {deleted === 0 && round && round.length === 0 && <p className="muted">There are no clips left to review.</p>}
        </>
      ) : (
        <>
          <h1>Cleanup</h1>
          <p className="muted">
            A quick round through random clips. Keep the good ones, delete the junk, and rename or tag as you go.
            Starred clips and clips you already kept are left out.
          </p>
        </>
      )}
      <div className="setting-row">
        <label>
          Clips per round
          <select value={size} onChange={(e) => setSize(Number(e.target.value))}>
            {SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <button className="primary" onClick={start} disabled={remaining === 0}>
          {finished ? "Another round" : "Start"}
        </button>
      </div>
      {remaining !== null && (
        <p className="muted small">
          {remaining} clip{remaining === 1 ? "" : "s"} left to review.{" "}
          {remaining === 0 && (
            <button className="link" onClick={() => resetReviewed().then(loadInfo).catch((e) => setProblem(errorMessage(e)))}>
              Let kept clips come up again
            </button>
          )}
        </p>
      )}
      {problem && <p className="bad small">{problem}</p>}
    </div>
  );
}
