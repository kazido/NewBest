import { useEffect, useState } from "react";
import type { GdLevelSummary } from "./api";
import { Segmented } from "./FilterMenu";
import { plural } from "./format";
import { Difficulty, type Faces } from "./GdDifficulty";
import { DEFAULT_VIEW, difficultyTiers, shownLevels, type LevelListView } from "./gdLevelSort";

// Kept while the app runs, so opening a level or a clip does not reset the list.
let remembered = DEFAULT_VIEW;

const COMPLETION = [
  { key: "all", label: "All" },
  { key: "completed", label: "Completed" },
  { key: "open", label: "Not completed" },
] as const;

const CHALLENGE = [
  { key: "all", label: "All" },
  { key: "only", label: "Challenges" },
  { key: "none", label: "No challenges" },
] as const;

/** The front page's levels, one per row, with search, filters and a choice of order. */
export function GdLevelList({
  levels,
  unlinked,
  faces,
  onOpenLevel,
}: {
  levels: GdLevelSummary[];
  /** GD clips not linked to a level, listed last. */
  unlinked: number;
  faces: Faces | null;
  onOpenLevel: (page: number | "none") => void;
}) {
  const [view, setView] = useState(remembered);
  const change = (next: Partial<LevelListView>) => setView((v) => (remembered = { ...v, ...next }));
  const shown = shownLevels(levels, view);
  const active = view.tiers.length + (view.completion !== "all" ? 1 : 0) + (view.challenge !== "all" ? 1 : 0);
  const narrowed = active > 0 || view.search.trim() !== "";

  return (
    <section className="gd-list" aria-label="Levels">
      <div className="gd-list-tools">
        <input type="search" placeholder="Search levels or creators" value={view.search} onChange={(e) => change({ search: e.target.value })} />
        <FilterButton view={view} change={change} active={active} tiers={difficultyTiers(levels)} />
        <button
          className={view.recent ? "gd-tool on" : "gd-tool"}
          onClick={() => change({ recent: !view.recent })}
          aria-pressed={view.recent}
          aria-label="Most recently played first"
          title={view.recent ? "Most recently played first. Click for hardest first." : "Hardest first. Click for most recently played."}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" />
          </svg>
        </button>
      </div>

      {shown.map(({ level, clips, completions, bestPercent }) => (
        <button key={level.levelId} className="gd-row" onClick={() => onOpenLevel(level.levelId)}>
          <span className="gd-row-rank">{level.aredlRank != null && `#${level.aredlRank}`}</span>
          <span className="gd-row-face">
            <Difficulty name={level.difficulty} faces={faces} />
          </span>
          <span className="gd-row-text">
            <span className="gd-row-name">{level.name}</span>
            <span className="gd-row-sub">{level.levelId < 0 ? "Not confirmed" : level.creator && `by ${level.creator}`}</span>
          </span>
          <span className="gd-row-end">
            <span className={completions > 0 || bestPercent === 100 ? "gd-row-best done" : "gd-row-best"}>
              {completions > 0 || bestPercent === 100 ? "\u2713 100%" : bestPercent !== null && `${bestPercent}%`}
            </span>
            <span className="gd-row-sub">{plural(clips, "clip")}</span>
          </span>
        </button>
      ))}

      {shown.length === 0 && narrowed && <p className="gd-list-none muted">No levels match.</p>}

      {unlinked > 0 && !narrowed && (
        <button className="gd-row unlinked" onClick={() => onOpenLevel("none")}>
          <span className="gd-row-rank" />
          <span className="gd-row-face" />
          <span className="gd-row-text">
            <span className="gd-row-name">No level</span>
            <span className="gd-row-sub">GD clips not linked to a level</span>
          </span>
          <span className="gd-row-end">
            <span className="gd-row-sub">{plural(unlinked, "clip")}</span>
          </span>
        </button>
      )}
    </section>
  );
}

function FilterButton({
  view,
  change,
  active,
  tiers,
}: {
  view: LevelListView;
  change: (next: Partial<LevelListView>) => void;
  active: number;
  tiers: string[];
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  // A chosen difficulty whose last level is gone stays listed, so it can be unticked.
  const options = [...tiers, ...view.tiers.filter((t) => !tiers.includes(t))];
  const toggle = (tier: string) =>
    change({ tiers: view.tiers.includes(tier) ? view.tiers.filter((t) => t !== tier) : [...view.tiers, tier] });

  return (
    <div className="filter-wrap">
      <button className={active > 0 ? "gd-tool on" : "gd-tool"} onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Filters" title="Filters">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 5h18l-7 8v6l-4-2v-4z" />
        </svg>
        {active > 0 && <span className="filter-count">{active}</span>}
      </button>
      {open && (
        <>
          <div className="filter-back" onMouseDown={() => setOpen(false)} />
          <div className="filter-pop">
            <h4>Difficulty</h4>
            {options.map((tier) => (
              <label key={tier}>
                <input type="checkbox" checked={view.tiers.includes(tier)} onChange={() => toggle(tier)} />
                {tier}
              </label>
            ))}
            <h4>Completion</h4>
            <Segmented label="Completion" options={[...COMPLETION]} value={view.completion} onChange={(completion) => change({ completion })} />
            <h4>Challenges</h4>
            <Segmented label="Challenges" options={[...CHALLENGE]} value={view.challenge} onChange={(challenge) => change({ challenge })} />
            {active > 0 && (
              <button style={{ marginTop: 8 }} onClick={() => change({ tiers: [], completion: "all", challenge: "all" })}>
                Clear filters
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
