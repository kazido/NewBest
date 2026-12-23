import { useMemo, useState } from "react";
import type { Clip, GdLevelSummary } from "./api";
import { GdRowPicture } from "./GdRowPicture";
import { Segmented } from "./FilterMenu";
import { useEscapeCloses } from "./useEscapeCloses";
import { Difficulty, type Faces } from "./GdDifficulty";
import { DEFAULT_VIEW, difficultyTiers, recentLabel, shownLevels, type LevelListView } from "./gdLevelSort";

// Kept while the app runs, so opening a level or a clip does not reset the list.
const remembered = { levels: DEFAULT_VIEW, challenges: DEFAULT_VIEW };

const NO_CLIPS: Clip[] = [];

const COMPLETION = [
  { key: "all", label: "All" },
  { key: "open", label: "In progress" },
  { key: "completed", label: "Completed" },
] as const;

/** Levels one per row, with search, filters and a choice of order: the front
 *  page's list, and the same for challenges. */
export function GdLevelList({
  challenges,
  levels,
  clips,
  unlinked,
  faces,
  onOpenPage,
  onAdd,
}: {
  /** The challenges list, rather than the levels one. */
  challenges: boolean;
  levels: GdLevelSummary[];
  /** Every GD clip, for the pictures behind the rows. */
  clips: Clip[];
  /** GD clips not linked to a level, listed last. */
  unlinked: number;
  faces: Faces | null;
  onOpenPage: (page: number | "none" | "challenges" | null) => void;
  /** Add a level without a clip. */
  onAdd?: () => void;
}) {
  const kept = challenges ? "challenges" : "levels";
  const [view, setView] = useState(remembered[kept]);
  const change = (next: Partial<LevelListView>) => setView((v) => (remembered[kept] = { ...v, ...next }));
  const shown = shownLevels(levels, view);
  const byLevel = useMemo(() => {
    const map = new Map<number, Clip[]>();
    for (const clip of clips) {
      if (!clip.run) continue;
      const id = clip.run.level.levelId;
      const list = map.get(id);
      if (list) list.push(clip);
      else map.set(id, [clip]);
    }
    return map;
  }, [clips]);
  const active = view.tiers.length + (view.completion !== "all" ? 1 : 0);
  const narrowed = active > 0 || view.search.trim() !== "";

  return (
    <section className="gd-list" aria-label={challenges ? "Challenges" : "Levels"}>
      <div className="gd-list-tools">
        <input type="search" placeholder={challenges ? "Search challenges or creators" : "Search levels or creators"} value={view.search} onChange={(e) => change({ search: e.target.value })} />
        <FilterButton view={view} change={change} active={active} tiers={difficultyTiers(levels)} faces={faces} />
        <button
          className={view.recent ? "gd-tool on" : "gd-tool"}
          onClick={() => change({ recent: !view.recent })}
          aria-pressed={view.recent}
          aria-label="Newest first"
          title={view.recent ? "Newest first. Click for hardest first." : "Hardest first. Click for newest."}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" />
          </svg>
        </button>
        {onAdd && (
          <button className="gd-tool" onClick={onAdd}>
            Add level
          </button>
        )}
        <button className="gd-tool" onClick={() => onOpenPage(challenges ? null : "challenges")}>
          {challenges ? "All levels" : "Challenges"}
        </button>
      </div>

      {shown.map((summary) => {
        const { level, completions, bestPercent } = summary;
        return (
          <button key={level.levelId} className="gd-row" onClick={() => onOpenPage(level.levelId)}>
            <GdRowPicture levelId={level.levelId} clips={byLevel.get(level.levelId) ?? NO_CLIPS} />
            <span className="gd-row-rank">{level.aredlRank != null && `#${level.aredlRank}`}</span>
            <span className="gd-row-face">
              <Difficulty name={level.difficulty} faces={faces} />
            </span>
            <span className="gd-row-text">
              <span className="gd-row-name">{level.name}</span>
              <span className="gd-row-sub">
                {[level.levelId < 0 ? "Not confirmed" : level.creator && `by ${level.creator}`, view.recent && recentLabel(summary)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="gd-row-end">
              <span className={completions > 0 || bestPercent === 100 ? "gd-row-best done" : bestPercent === null ? "gd-row-best none" : "gd-row-best"}>
                {completions > 0 || bestPercent === 100 ? "\u2713 100%" : bestPercent !== null ? `${bestPercent}%` : "\u2013"}
              </span>
            </span>
          </button>
        );
      })}

      {shown.length === 0 && narrowed && <p className="gd-list-none muted">{challenges ? "No challenges match." : "No levels match."}</p>}

      {unlinked > 0 && !narrowed && (
        <button className="gd-row unlinked" onClick={() => onOpenPage("none")}>
          <span className="gd-row-rank" />
          <span className="gd-row-face" />
          <span className="gd-row-text">
            <span className="gd-row-name">No level</span>
            <span className="gd-row-sub">GD clips not linked to a level</span>
          </span>
          <span className="gd-row-end">
            <span className="gd-row-best none">{"\u2013"}</span>
          </span>
        </button>
      )}

      {shown.some((s) => s.level.levelId > 0) && <p className="gd-list-none muted">Level pictures from Level Thumbnails</p>}
    </section>
  );
}

function FilterButton({
  view,
  change,
  active,
  tiers,
  faces,
}: {
  view: LevelListView;
  change: (next: Partial<LevelListView>) => void;
  active: number;
  tiers: string[];
  faces: Faces | null;
}) {
  const [open, setOpen] = useState(false);
  useEscapeCloses(open, () => setOpen(false));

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
                <span className="gd-filter-face" aria-hidden="true">
                  <Difficulty name={tier} faces={faces} />
                </span>
                {tier}
              </label>
            ))}
            <h4>Completion</h4>
            <Segmented label="Completion" options={[...COMPLETION]} value={view.completion} onChange={(completion) => change({ completion })} />
            {active > 0 && (
              <button style={{ marginTop: 8 }} onClick={() => change({ tiers: [], completion: "all" })}>
                Clear filters
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
