import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, gdLevelStats, gdSetAttempts, gdSetCopy, type GdCopy, type GdLevelStats } from "./api";
import { formatPlaytime, plural } from "./format";
import { useDialog } from "./useDialog";
import { useNotice } from "./Notice";

/** A level's attempts, playtime and copies. Null until read, or if nothing is known of it. */
export function useLevelStats(levelId: number | null, clips: number) {
  const [read, setRead] = useState<{ levelId: number; stats: GdLevelStats } | null>(null);
  const notify = useNotice();
  const load = useCallback(() => {
    if (levelId === null) return;
    gdLevelStats(levelId)
      .then((stats) => setRead({ levelId, stats }))
      .catch((e) => notify(errorMessage(e), "bad"));
  }, [levelId, notify]);
  useEffect(load, [load, clips]);
  // Never the level before's, while this one is being read.
  const stats = read && read.levelId === levelId && read.stats.known ? read.stats : null;
  return { stats, load };
}

/**
 * The attempts on a level page. With a History chart (`open` is not null), a
 * click on them shows or hides it. Copies are linked in the level's settings.
 */
export function GdAttempts({ stats, open, onToggle }: { stats: GdLevelStats | null; open: boolean | null; onToggle: () => void }) {
  const attempts = stats?.attempts ?? null;
  const parts = [
    attempts !== null ? attemptCount(attempts) : open === null ? "No attempts yet" : "History",
    !!stats?.playedMs && `${formatPlaytime(stats.playedMs)} played`,
  ].filter((t): t is string => !!t);
  const text = parts.map((t) => <span key={t}>{t}</span>);
  const help = "Attempts include linked copies. Playtime is counted by the New Best game mod, without pauses.";
  if (open === null) return <span title={help}>{text}</span>;
  return (
    <button type="button" className="gd-stats" aria-expanded={open} title={`${help}\nClick to ${open ? "hide" : "show"} the history.`} onClick={onToggle}>
      {text}
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M9 6l6 6-6 6" />
      </svg>
    </button>
  );
}

function attemptCount(count: number): string {
  return count === 1 ? "1 attempt" : `${count.toLocaleString()} attempts`;
}

export function GdStatsDialog({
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
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const found = wanted
    ? stats.others.filter((c) => c.name.toLowerCase().includes(wanted) || String(c.sourceId) === wanted).slice(0, 20)
    : [];
  useDialog(onClose);
  useEffect(() => setTotal(String(stats.attempts ?? "")), [stats.attempts]);

  const run = (change: Promise<void>) => change.then(onChanged).catch((e) => notify(errorMessage(e), "bad"));

  function submit(e: FormEvent) {
    e.preventDefault();
    run(gdSetAttempts(levelId, Number(total)));
  }

  const button = (label: string, copy: GdCopy, link: boolean) => (
    <button type="button" title={link ? "Its clips move to this level as start position runs." : "Its clips go back, except ones you changed since."} onClick={() => run(gdSetCopy(levelId, copy, link))}>
      {label}
    </button>
  );
  const row = (copy: GdCopy, ...buttons: ReactNode[]) => (
    <li key={`${copy.sourceId}-${copy.name}`}>
      <span className="gd-copy-name">
        {copy.name || `Level ${copy.sourceId}`}
        <span className="muted small">
          {[attemptCount(copy.attempts), copy.sourceId > 0 ? `ID ${copy.sourceId}` : "on this PC", copy.byGame && "linked by the game"]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      <span className="gd-copy-actions">{buttons}</span>
    </li>
  );

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal gd-progress gd-copies" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Attempts and copies</h2>
        <form onSubmit={submit}>
          <label title="Attempts made later still add to your number. Linking or unlinking a copy clears it.">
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
            <ul>{stats.copies.map((c) => row(c, button("Unlink", c, false)))}</ul>
          </>
        )}
        {stats.suggestions.length > 0 && (
          <>
            <h3>Are these copies of this level?</h3>
            <ul>{stats.suggestions.map((c) => row(c, button("Link", c, true), button("No", c, false)))}</ul>
          </>
        )}
        <label title="For a copy you renamed. Levels you made in the game are included.">
          Link another
          <input type="search" placeholder="Name or level ID" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {found.length > 0 && <ul>{found.map((c) => row(c, button("Link", c, true)))}</ul>}
        {wanted && found.length === 0 && <p className="muted small">Nothing with attempts matches.</p>}
        <div className="modal-actions">
          <button type="button" className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
