import { FormEvent, useCallback, useEffect, useState } from "react";
import { errorMessage, gdLevelStats, gdSetAttempts, gdSetCopy, type GdCopy, type GdLevelStats } from "./api";
import { formatPlaytime, plural } from "./format";
import { useDialog } from "./useDialog";
import { useNotice } from "./Notice";

/** A level's attempts and playtime, with its copies behind a button. */
export function GdStats({ levelId, clips, onLinked }: { levelId: number; clips: number; onLinked: () => void }) {
  const [stats, setStats] = useState<GdLevelStats | null>(null);
  const [open, setOpen] = useState(false);
  const notify = useNotice();

  const load = useCallback(
    () =>
      gdLevelStats(levelId)
        .then(setStats)
        .catch((e) => notify(errorMessage(e), "bad")),
    [levelId, notify],
  );
  useEffect(() => void load(), [load, clips]);

  if (!stats) return null;
  const copies = stats.copies.length;
  const maybe = stats.suggestions.length;
  return (
    <>
      <button
        type="button"
        className="gd-stats"
        title="Attempts include linked copies. Playtime is counted by the ClipDeck game mod, without pauses."
        onClick={() => setOpen(true)}
      >
        {[
          stats.attempts === null ? "No attempts yet" : attemptCount(stats.attempts),
          stats.playedMs > 0 && `${formatPlaytime(stats.playedMs)} played`,
          copies > 0 && (copies === 1 ? "1 copy" : `${copies} copies`),
          maybe > 0 && `${maybe} to check`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </button>
      {open && (
        <StatsDialog
          levelId={levelId}
          stats={stats}
          onClose={() => setOpen(false)}
          onChanged={() => {
            load();
            onLinked();
          }}
        />
      )}
    </>
  );
}

function attemptCount(count: number): string {
  return count === 1 ? "1 attempt" : `${count.toLocaleString()} attempts`;
}

function StatsDialog({
  levelId,
  stats,
  onChanged,
  onClose,
}: {
  levelId: number;
  stats: GdLevelStats;
  onChanged: () => void;
  onClose: () => void;
}) {
  const notify = useNotice();
  const [total, setTotal] = useState(String(stats.attempts ?? ""));
  useDialog(onClose);
  useEffect(() => setTotal(String(stats.attempts ?? "")), [stats.attempts]);

  const run = (change: Promise<void>) => change.then(onChanged).catch((e) => notify(errorMessage(e), "bad"));

  function submit(e: FormEvent) {
    e.preventDefault();
    run(gdSetAttempts(levelId, Number(total)));
  }

  const row = (copy: GdCopy, linked: boolean) => (
    <li key={`${copy.sourceId}-${copy.name}`}>
      <span>
        {copy.name || `Level ${copy.sourceId}`}
        <span className="muted small">
          {[attemptCount(copy.attempts), copy.sourceId > 0 ? `ID ${copy.sourceId}` : "on this PC", copy.byGame && "linked by the game"]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <button type="button" onClick={() => run(gdSetCopy(levelId, copy, !linked))}>
        {linked ? "Unlink" : "Link"}
      </button>
    </li>
  );

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal gd-progress gd-copies" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Attempts and copies</h2>
        <form onSubmit={submit}>
          <label title="Attempts made later still add to your number.">
            Total attempts
            <input type="number" min={0} required value={total} onChange={(e) => setTotal(e.target.value)} />
          </label>
          <button disabled={total === String(stats.attempts ?? "")}>Save</button>
          {stats.corrected && (
            <button type="button" onClick={() => run(gdSetAttempts(levelId, null))}>
              Undo correction
            </button>
          )}
        </form>
        {stats.copies.length > 0 && (
          <>
            <h3>Linked copies ({plural(stats.copies.length, "level")})</h3>
            <ul>{stats.copies.map((c) => row(c, true))}</ul>
          </>
        )}
        {stats.suggestions.length > 0 && (
          <>
            <h3>Are these copies of this level?</h3>
            <ul>{stats.suggestions.map((c) => row(c, false))}</ul>
          </>
        )}
        <div className="modal-actions">
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
