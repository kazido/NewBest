import { useEffect, useState } from "react";
import { getObsStatus, onObsStatus, type ClipQuery, type ObsStatus, type SortKey } from "./api";
import type { Filters, GroupBy } from "./Library";

const NO_GAME = "\u0000none";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "date", label: "Date" },
  { key: "name", label: "Name" },
  { key: "duration", label: "Duration" },
  { key: "size", label: "File size" },
];

const GROUPS: { key: GroupBy; label: string }[] = [
  { key: "game", label: "Game" },
  { key: "month", label: "Month" },
];

/** A small always-visible light: is OBS ready to save a clip? */
export function StatusChip() {
  const [status, setStatus] = useState<ObsStatus | null>(null);
  useEffect(() => {
    getObsStatus().then(setStatus).catch(() => {});
    const off = onObsStatus(setStatus);
    return () => {
      off.then((f) => f());
    };
  }, []);
  if (!status) return null;
  const [dot, text] =
    status.state === "disconnected"
      ? ["off", "OBS not connected"]
      : status.replayBufferActive
        ? ["ready", "Ready to clip"]
        : ["idle", "Replay buffer off"];
  return (
    <span className="status-chip" title="Whether OBS is ready to save a clip">
      <span className={`dot ${dot}`} />
      {text}
    </span>
  );
}

/** One button that opens a popup with the sort, filter and grouping choices as tick boxes. */
export function FilterMenu({
  filters,
  onFiltersChange,
  games,
  query,
  onQueryChange,
}: {
  filters: Filters;
  onFiltersChange: (filters: Filters) => void;
  games: string[];
  query: ClipQuery;
  onQueryChange: (query: ClipQuery) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  const active = filters.games.length + (filters.favoritesOnly ? 1 : 0) + (filters.groupBy !== "none" ? 1 : 0);
  const toggleGame = (game: string) =>
    onFiltersChange({
      ...filters,
      games: filters.games.includes(game) ? filters.games.filter((g) => g !== game) : [...filters.games, game],
    });

  return (
    <div className="filter-wrap">
      <button onClick={() => setOpen(!open)} aria-expanded={open}>
        Filters
        {active > 0 && <span className="filter-count">{active}</span>}
      </button>
      {open && (
        <>
          <div className="filter-back" onMouseDown={() => setOpen(false)} />
          <div className="filter-pop">
            <h4>Show</h4>
            <label>
              <input
                type="checkbox"
                checked={filters.favoritesOnly}
                onChange={(e) => onFiltersChange({ ...filters, favoritesOnly: e.target.checked })}
              />
              Favorites only
            </label>

            <h4>Games</h4>
            {[...games, NO_GAME].map((game) => (
              <label key={game}>
                <input type="checkbox" checked={filters.games.includes(game)} onChange={() => toggleGame(game)} />
                {game === NO_GAME ? "No game" : game}
              </label>
            ))}

            <h4>Group by</h4>
            {GROUPS.map((g) => (
              <label key={g.key}>
                <input
                  type="checkbox"
                  checked={filters.groupBy === g.key}
                  onChange={(e) => onFiltersChange({ ...filters, groupBy: e.target.checked ? g.key : "none" })}
                />
                {g.label}
              </label>
            ))}

            <h4>Sort by</h4>
            {SORTS.map((s) => (
              <label key={s.key}>
                <input
                  type="checkbox"
                  checked={query.sort === s.key}
                  onChange={() => onQueryChange({ ...query, sort: s.key })}
                />
                {s.label}
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={query.ascending}
                onChange={(e) => onQueryChange({ ...query, ascending: e.target.checked })}
              />
              Reverse order
            </label>

            {active > 0 && (
              <button style={{ marginTop: 8 }} onClick={() => onFiltersChange({ games: [], favoritesOnly: false, groupBy: "none" })}>
                Clear filters
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
