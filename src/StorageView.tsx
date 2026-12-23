import { useEffect, useState } from "react";
import {
  errorMessage,
  storageOverview,
  type Clip,
  type Storage,
  type Usage,
} from "./api";
import { clipName, formatBytes, plural } from "./format";
import { holdTransition } from "./navigation";

/** Where the space goes: by game, by month, the biggest clips, and old clips worth reviewing. */
export function StorageView({
  onOpenClip,
  onReview,
}: {
  onOpenClip: (clip: Clip) => void;
  onReview: (days: number) => void;
}) {
  const [data, setData] = useState<Storage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    // A page transition waits for this, so the scroll position can be restored.
    const release = holdTransition();
    storageOverview()
      .then(setData)
      .catch((e) => setProblem(errorMessage(e)))
      .finally(release);
    return release;
  }, []);

  if (problem)
    return (
      <div className="storage">
        <p className="bad">{problem}</p>
      </div>
    );
  if (!data)
    return (
      <div className="storage">
        <p className="muted">Counting…</p>
      </div>
    );

  const aged = data.aged.filter((a) => a.clips > 0);
  const monthLabel = (m: string | null) => {
    if (!m) return "Unknown";
    const [y, mo] = m.split("-").map(Number);
    return new Date(y, mo - 1, 1).toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });
  };

  return (
    <div className="storage">
      <h1>Storage</h1>
      <p className="page-sub">
        {data.totalClips} clips take up{" "}
        <strong>{formatBytes(data.totalBytes)}</strong>.
      </p>

      <section>
        <h2 data-hint="Clips you haven't starred. Click a group to review it in a cleanup round and free up space.">
          Older clips
          <span className="hint-mark">?</span>
        </h2>
        {aged.length === 0 ? (
          <p className="muted small">
            No old clips without a star. Nothing to review.
          </p>
        ) : (
          <div className="age-cards">
            {aged.map((a) => (
              <button
                key={a.days}
                className="age-card"
                aria-label={`Review ${plural(a.clips, "clip")} ${a.days === 365 ? "over a year" : `over ${a.days} days`} old`}
                onClick={() => onReview(a.days)}
              >
                <span className="age-days">
                  {a.days === 365
                    ? "Over a year old"
                    : `Over ${a.days} days old`}
                </span>
                <span className="age-size">{formatBytes(a.bytes)}</span>
                <span className="muted small">
                  {plural(a.clips, "clip")} · Review
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      <div className="storage-grid">
        <section>
          <h2>By game</h2>
          <Bars
            rows={data.byGame}
            total={data.totalBytes}
            label={(u) => u.name ?? "No game"}
            muted={(u) => !u.name}
          />
        </section>

        <section>
          <h2>By month</h2>
          <Bars
            rows={data.byMonth}
            total={data.totalBytes}
            label={(u) => monthLabel(u.name)}
          />
        </section>

        <section>
          <h2>Largest clips</h2>
          {data.largest.length === 0 && (
            <p className="muted small">No clips yet.</p>
          )}
          <ol className="largest">
            {data.largest.map((c) => (
              <li key={c.id}>
                <span className="largest-title">{clipName(c)}</span>
                {c.game && <span className="muted small">{c.game}</span>}
                <span className="largest-size">{formatBytes(c.sizeBytes)}</span>
                <button onClick={() => onOpenClip(c)}>Open</button>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  );
}

function Bars({
  rows,
  total,
  label,
  muted,
}: {
  rows: Usage[];
  total: number;
  label: (u: Usage) => string;
  /** Rows drawn grey instead of in the accent, such as clips with no game. */
  muted?: (u: Usage) => boolean;
}) {
  if (rows.length === 0) return <p className="muted small">No clips yet.</p>;
  return (
    <div className="bars">
      {rows.map((u, i) => (
        <div className="bar-row" key={`${u.name}-${i}`}>
          <span className="bar-label">{label(u)}</span>
          <span className="bar-track">
            <span
              className={muted?.(u) ? "bar-fill none" : "bar-fill"}
              style={{
                width: `${total > 0 ? Math.max((u.bytes / total) * 100, 0.5) : 0}%`,
              }}
            />
          </span>
          <span className="bar-value">
            {formatBytes(u.bytes)}{" "}
            <span className="muted small">({u.clips})</span>
          </span>
        </div>
      ))}
    </div>
  );
}
