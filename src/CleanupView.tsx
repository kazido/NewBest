import { useEffect, useRef, useState } from "react";
import * as mpv from "./mpv";
import {
  cleanupBatch,
  cleanupInfo,
  errorMessage,
  fileUrl,
  finishPendingDeletes,
  markPendingDelete,
  resetReviewed,
  setFavorite,
  setReviewed,
  type Clip,
} from "./api";
import { PlayerView } from "./PlayerView";

const SIZES = [5, 10, 20];
const AGES: { days: number | null; label: string }[] = [
  { days: null, label: "Any age" },
  { days: 30, label: "Older than 30 days" },
  { days: 90, label: "Older than 90 days" },
  { days: 180, label: "Older than 180 days" },
  { days: 365, label: "Older than a year" },
];
const NUDGE_KEY = "cleanupNoNudge";

type Decision = "keep" | "delete" | "skip" | null;
interface Snapshot {
  title: string;
  game: string | null;
  tags: string;
  size: number;
  favorite: boolean;
}

const snapshot = (c: Clip): Snapshot => ({ title: c.title, game: c.game, tags: c.tags.join("\u0001"), size: c.sizeBytes, favorite: c.favorite });

/** Has the clip been renamed, tagged, given a game or trimmed since the round began? */
function touched(now: Clip, before: Snapshot | undefined): boolean {
  if (!before) return false;
  const s = snapshot(now);
  return s.title !== before.title || s.game !== before.game || s.tags !== before.tags || s.size !== before.size || s.favorite !== before.favorite;
}

function readNoNudge(): boolean {
  try {
    return localStorage.getItem(NUDGE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * A quick round of clip cleanup: random clips that aren't starred and haven't
 * been looked at yet, one at a time. Deleting only hides a clip; the files go
 * to the Recycle Bin when the round ends (or the app closes), so Back can
 * always undo a choice before then.
 */
export function CleanupView({
  onUnavailable,
  onLeave,
  onPlayingChange,
}: {
  onUnavailable: (reason: string) => void;
  onLeave: () => void;
  /** True while a clip is on screen (the window has to be see-through for the video). */
  onPlayingChange: (playing: boolean) => void;
}) {
  const [size, setSize] = useState(() => {
    try {
      return Number(localStorage.getItem("cleanupSize")) || 10;
    } catch {
      return 10;
    }
  });
  // Only clips older than this many days (set from the Storage page too).
  const [age, setAge] = useState<number | null>(() => {
    try {
      const v = Number(localStorage.getItem("cleanupAge"));
      return v > 0 ? v : null;
    } catch {
      return null;
    }
  });
  const [remaining, setRemaining] = useState<number | null>(null);
  const [round, setRound] = useState<Clip[] | null>(null);
  const [index, setIndex] = useState(0);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [before, setBefore] = useState<Record<number, Snapshot>>({});
  const [done, setDone] = useState<{ kept: number; deleted: number; skipped: number; freed: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [nudge, setNudge] = useState(false);
  const [dontAsk, setDontAsk] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A random clip shown in the example picture (nothing is changed by looking).
  const [sample, setSample] = useState<Clip | null>(null);
  const busyRef = useRef(false);

  const loadInfo = () =>
    cleanupInfo(age)
      .then((i) => setRemaining(i.remaining))
      .catch((e) => setProblem(errorMessage(e)));
  useEffect(() => {
    loadInfo();
  }, [age]);
  useEffect(() => {
    cleanupBatch(1)
      .then((b) => setSample(b[0] ?? null))
      .catch(() => {});
  }, []);

  // Anything still waiting to be deleted when this screen goes away is deleted then.
  const waiting = useRef(0);
  waiting.current = decisions.filter((d) => d === "delete").length;
  useEffect(
    () => () => {
      if (waiting.current > 0) finishPendingDeletes().catch(() => {});
    },
    [],
  );

  async function start() {
    setProblem(null);
    try {
      try {
        localStorage.setItem("cleanupSize", String(size));
      } catch {
        /* not saved */
      }
      try {
        localStorage.setItem("cleanupAge", age === null ? "" : String(age));
      } catch {
        /* not saved */
      }
      const batch = await cleanupBatch(size, age);
      setRound(batch);
      setIndex(0);
      setDecisions(batch.map(() => null));
      setBefore(Object.fromEntries(batch.map((c) => [c.id, snapshot(c)])));
      setDone(null);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  }

  const clip = round && !done && index < round.length ? round[index] : null;
  const playing = clip !== null;
  useEffect(() => {
    onPlayingChange(playing);
  }, [playing]);
  useEffect(() => () => onPlayingChange(false), []);

  function update(updated: Clip) {
    setRound((r) => r && r.map((c) => (c.id === updated.id ? updated : c)));
  }

  /** End the round: carry out the deletions and show the summary. */
  async function finish() {
    if (busyRef.current || !round) return;
    busyRef.current = true;
    setBusy(true);
    try {
      // The player may still have a file open, which would block deleting it.
      if (waiting.current > 0) await mpv.stop().catch(() => {});
      const result = await finishPendingDeletes();
      const count = (d: Decision) => decisions.filter((x) => x === d).length;
      setDone({ kept: count("keep"), deleted: result.count, skipped: count("skip"), freed: result.bytes });
      setNudge(false);
      loadInfo();
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  // A round that runs out of clips ends by itself.
  useEffect(() => {
    if (round && !done && index >= round.length) finish();
  }, [index, round, done]);

  async function decide(action: Exclude<Decision, null>) {
    if (!clip || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setProblem(null);
    try {
      if (action === "keep") await setReviewed(clip.id, true);
      if (action === "delete") await markPendingDelete(clip.id, true);
      setDecisions((d) => d.map((x, i) => (i === index ? action : x)));
      setIndex((i) => i + 1);
      setNudge(false);
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function askKeep() {
    if (clip && !readNoNudge() && !touched(clip, before[clip.id])) {
      setDontAsk(false);
      setNudge(true);
    } else {
      decide("keep");
    }
  }

  /** Go back one clip and undo what was chosen for it. */
  async function back() {
    if (index === 0 || busyRef.current || !round) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const previous = round[index - 1];
      const choice = decisions[index - 1];
      if (choice === "keep") await setReviewed(previous.id, false);
      if (choice === "delete") await markPendingDelete(previous.id, false);
      setDecisions((d) => d.map((x, i) => (i === index - 1 ? null : x)));
      setIndex(index - 1);
      setNudge(false);
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function toggleFavorite() {
    if (!clip || busyRef.current) return;
    try {
      update(await setFavorite(clip.id, !clip.favorite));
    } catch (e) {
      setProblem(errorMessage(e));
    }
  }

  async function leave() {
    if (waiting.current > 0) await finishPendingDeletes().catch(() => {});
    waiting.current = 0;
    onLeave();
  }

  if (clip && round) {
    const kept = decisions.filter((d) => d === "keep").length;
    const toDelete = decisions.filter((d) => d === "delete").length;
    return (
      <div className="cleanup">
        <div className="cleanup-top">
          <strong>
            Clip {index + 1} of {round.length}
          </strong>
          <span className="muted">
            {kept} kept, {toDelete} to delete
          </span>
          <span className="spacer" />
          <button onClick={finish} disabled={busy} title="Stop here: clips you marked for deletion go to the Recycle Bin">
            End session
          </button>
        </div>
        <PlayerView
          clip={clip}
          onChange={update}
          onExported={() => {}}
          onOpenClip={() => {}}
          onClose={leave}
          onUnavailable={onUnavailable}
        />
        <div className="cleanup-actions">
          <button className="back-btn" onClick={back} disabled={busy || index === 0} title="Go back and undo your choice for the previous clip">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3" />
            </svg>
            Back
          </button>
          <button className="big danger" onClick={() => decide("delete")} disabled={busy} title="Hide it now; it goes to the Recycle Bin when the session ends">
            Delete
          </button>
          <button className="big skip" onClick={() => decide("skip")} disabled={busy} title="Leave it for a later round">
            Skip
          </button>
          <button
            className={clip.favorite ? "fav-btn on" : "fav-btn"}
            onClick={toggleFavorite}
            disabled={busy}
            title={clip.favorite ? "Starred: it won't come up in cleanup again. Click to unstar." : "Star it as a favorite. Starred clips are left out of cleanup rounds."}
            aria-label="Favorite"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill={clip.favorite ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
              <path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.2 1.3-6.6L2.5 9.4l6.6-.8z" />
            </svg>
          </button>
          <button className="big keep" onClick={askKeep} disabled={busy}>
            Keep
          </button>
        </div>
        {problem && <div className="bad small cleanup-problem">{problem}</div>}

        {nudge && (
          <div className="modal-back" onMouseDown={() => setNudge(false)}>
            <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
              <h2>Keep it as it is?</h2>
              <p className="muted small">
                You haven't trimmed, renamed or tagged this clip. You can still do that, or keep it anyway.
              </p>
              <label className="trim-mode">
                <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
                Don't ask me again
              </label>
              <div className="modal-actions">
                <button
                  className="primary"
                  onClick={() => {
                    if (dontAsk) {
                      try {
                        localStorage.setItem(NUDGE_KEY, "1");
                      } catch {
                        /* not saved */
                      }
                    }
                    decide("keep");
                  }}
                  autoFocus
                >
                  Keep it
                </button>
                <button onClick={() => setNudge(false)}>Go back to the clip</button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="cleanup-start">
      <div className="cleanup-intro">
        {done ? (
          <>
            <h1>Round done</h1>
            <p>
              {done.kept} kept, {done.deleted} deleted
              {done.skipped > 0 && <>, {done.skipped} skipped</>}
              {done.deleted > 0 && <> ({(done.freed / 1_000_000_000).toFixed(2)} GB freed, in the Recycle Bin)</>}.
            </p>
          </>
        ) : (
          <>
            <h1>Cleanup</h1>
            <p className="muted">
              A quick round through random clips. Keep the good ones, delete the junk, and tidy names and tags as you go.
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
          <label>
            Which clips
            <select value={age ?? ""} onChange={(e) => setAge(e.target.value === "" ? null : Number(e.target.value))}>
              {AGES.map((a) => (
                <option key={a.label} value={a.days ?? ""}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          <button className="primary" onClick={start} disabled={remaining === 0}>
            {done ? "Another round" : "Start"}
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
      {!done && (
        <div className="mock-wrap">
          <CleanupPreview sample={sample} />
        </div>
      )}
    </div>
  );
}

/** A little looping picture of how a round works. */
function CleanupPreview({ sample }: { sample: Clip | null }) {
  return (
    <div className="mock" aria-hidden>
      <div className="mock-bar">
        <strong>Clip 3 of 10</strong>
        <span>2 kept, 1 to delete</span>
        <span className="mock-end">End session</span>
      </div>
      <div
        className="mock-video"
        style={sample?.thumbPath ? { backgroundImage: `linear-gradient(rgba(0,0,0,0.25), rgba(0,0,0,0.55)), url("${fileUrl(sample.thumbPath)}")` } : undefined}
      >
        <div className="mock-play" />
        <div className="mock-title">{sample?.title ?? "Funny moment"}</div>
        <div className="mock-caption c1">Watch it. Rename, tag or trim it if you like.</div>
        <div className="mock-caption c2">Not a keeper? Delete. It only goes to the Recycle Bin when you finish, so Back can undo it.</div>
        <div className="mock-caption c3">A good one? Keep it and it won't come up again.</div>
      </div>
      <div className="mock-actions">
        <span className="mock-btn back">Back</span>
        <span className="mock-btn del">Delete</span>
        <span className="mock-btn skip">Skip</span>
        <span className="mock-btn star">★</span>
        <span className="mock-btn keep">Keep</span>
        <span className="mock-cursor" />
      </div>
    </div>
  );
}
