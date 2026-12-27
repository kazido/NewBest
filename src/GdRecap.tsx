import { GdName } from "./GdName";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { errorMessage, gdSessions, type Clip, type GdLevelSummary, type GdRecapLevel, type GdRecapRun, type GdSession } from "./api";
import { formatDate, formatPlaytime, plural } from "./format";
import { Difficulty, type Faces } from "./GdDifficulty";
import { useNotice } from "./Notice";
import { useDialog } from "./useDialog";

interface Props {
  /** Changes when the game has told something new. */
  version: number;
  levels: GdLevelSummary[];
  /** The clips a run can play. */
  clips: Clip[];
  faces: Faces | null;
  onOpenLevel: (levelId: number) => void;
  /** `list` is what the player's previous/next walk. */
  onOpenClip: (clip: Clip, list: Clip[]) => void;
}

// The session being looked at, so coming back from a level or a clip shows it again.
let rememberedAt: number | null = null;

const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const newBests = (s: GdSession) => s.levels.filter((l) => l.newBestFrom !== null).length;

/** The latest session on one line of the front page; it opens the recap, from
 *  which earlier ones are a click away. */
export function GdRecap(props: Props) {
  const [sessions, setSessions] = useState<GdSession[]>([]);
  // The open session's start, which stays put as new ones arrive.
  const [at, setAt] = useState(rememberedAt);
  const notify = useNotice();
  useEffect(() => {
    let current = true;
    gdSessions()
      .then((found) => current && setSessions(found))
      .catch((e) => notify(errorMessage(e), "bad"));
    return () => {
      current = false;
    };
  }, [props.version, notify]);

  const open = (start: number | null) => setAt((rememberedAt = start));
  const latest = sessions[0];
  if (!latest) return null;
  const shown = at === null ? -1 : sessions.findIndex((s) => s.startMs === at);
  const bests = newBests(latest);
  return (
    <>
      <button className="gd-recap-line" onClick={() => open(latest.startMs)}>
        <strong>Last session</strong>
        <span className="muted">{formatDate(latest.startMs)}</span>
        <span className="muted">{formatPlaytime(latest.playedMs)}</span>
        <span className="muted">{plural(latest.attempts, "attempt")}</span>
        {bests > 0 && <span className="gd-recap-new">{plural(bests, "new best")}</span>}
        <Chevron />
      </button>
      {/* On the page itself: the player bar would hold it under what follows. */}
      {shown >= 0 && createPortal(
        <Recap
          {...props}
          session={sessions[shown]}
          onEarlier={shown + 1 < sessions.length ? () => open(sessions[shown + 1].startMs) : undefined}
          onLater={shown > 0 ? () => open(sessions[shown - 1].startMs) : undefined}
          onClose={() => open(null)}
        />,
        document.body,
      )}
    </>
  );
}

function Recap({
  session,
  levels,
  clips,
  faces,
  onOpenLevel,
  onOpenClip,
  onEarlier,
  onLater,
  onClose,
}: Props & { session: GdSession; onEarlier?: () => void; onLater?: () => void; onClose: () => void }) {
  useDialog(onClose);
  const clipOf = (run: GdRecapRun | null) => (run?.clipId == null ? undefined : clips.find((c) => c.id === run.clipId));
  const playable = session.levels.flatMap((l) => [clipOf(l.best), clipOf(l.startRun)].filter((c): c is Clip => !!c));
  const summaryOf = (l: GdRecapLevel) => levels.find((s) => s.level.levelId === l.levelId);
  const openLevel = (levelId: number) => {
    // Coming back shows the front page, not the recap over it.
    onClose();
    onOpenLevel(levelId);
  };
  const run = (label: string, r: GdRecapRun) => {
    const clip = clipOf(r);
    const value = r.from > 0 ? `${r.from}-${r.to}%` : `${r.to}%`;
    const body = (
      <>
        <span className="muted small">{label}</span>
        <span className="gd-recap-value">{value}</span>
      </>
    );
    return clip ? (
      <button className="gd-recap-run" title="Play the clip" onClick={() => onOpenClip(clip, playable)}>
        {body}
        <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
          <path d="M7 4v16l13-8z" />
        </svg>
      </button>
    ) : (
      <span className="gd-recap-run">{body}</span>
    );
  };
  const worst = session.worst;
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal gd-recap" role="dialog" aria-label="Session" onMouseDown={(e) => e.stopPropagation()}>
        <header>
          <button className="gd-recap-step" aria-label="Earlier session" title="Earlier session" disabled={!onEarlier} onClick={onEarlier}>
            <Chevron back />
          </button>
          <div>
            <h2>{formatDate(session.startMs)}</h2>
            <span className="muted small">
              {time(session.startMs)} {"\u2013"} {time(session.endMs)}
            </span>
          </div>
          <button className="gd-recap-step" aria-label="Later session" title="Later session" disabled={!onLater} onClick={onLater}>
            <Chevron />
          </button>
        </header>
        <dl className="gd-recap-totals">
          <Total label="Playtime" value={formatPlaytime(session.playedMs)} />
          <Total label="Attempts" value={session.attempts.toLocaleString()} />
          <Total label={session.levels.length === 1 ? "Level" : "Levels"} value={String(session.levels.length)} />
        </dl>
        <ul>
          {session.levels.map((l) => {
            const summary = summaryOf(l);
            const name = (
              <>
                {summary && <Difficulty name={summary.level.difficulty} faces={faces} />}
                <GdName name={l.name} rank={summary?.level.aredlRank} />
              </>
            );
            return (
              <li key={`${l.levelId}-${l.name}`} className={l.newBestFrom !== null ? "best" : undefined}>
                <div className="gd-recap-head">
                  {summary ? (
                    <button className="gd-recap-name" onClick={() => openLevel(summary.level.levelId)}>
                      {name}
                    </button>
                  ) : (
                    <span className="gd-recap-name">{name}</span>
                  )}
                  <span className="muted small">{plural(l.attempts, "attempt")}</span>
                </div>
                <div className="gd-recap-runs">
                  {l.best && run(l.newBestFrom !== null ? "New best" : "Best", l.best)}
                  {l.newBestFrom !== null && l.newBestFrom > 0 && <span className="muted small">was {l.newBestFrom}%</span>}
                  {l.startRun && run("Start position", l.startRun)}
                </div>
                {l.best && (
                  <span className="gd-recap-bar">
                    {l.newBestFrom !== null && <i style={{ width: `${l.best.to}%` }} />}
                    <i style={{ width: `${l.newBestFrom ?? l.best.to}%` }} />
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        {worst && (
          <p className="gd-recap-worst">
            <span className="muted small">Worst spot</span>
            <span className="gd-recap-value">{worst.percent}%</span>
            <span>
              {session.levels[worst.level].name} <span className="muted">{"\u00d7"}{worst.count}</span>
            </span>
          </p>
        )}
      </div>
    </div>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="muted small">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Chevron({ back }: { back?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={back ? "M15 6l-6 6 6 6" : "M9 6l6 6-6 6"} />
    </svg>
  );
}
