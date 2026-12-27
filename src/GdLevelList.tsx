import { keepInWindow } from "./keepInWindow";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Clip, GdLevelSummary } from "./api";
import { Icon } from "./Icon";
import { GdRowPicture } from "./GdRowPicture";
import { GdTabs } from "./GdTabs";
import { useEscapeCloses } from "./useEscapeCloses";
import { useMenu, type MenuSpec } from "./ContextMenu";
import { useNotice } from "./Notice";
import { Difficulty, type Faces } from "./GdDifficulty";
import { percentColor } from "./percentColor";
import { DEFAULT_VIEW, difficultyTiers, isBeaten, recentLabel, shownLevels, shownTab, TAB_NAMES, type LevelListView, type LevelTab } from "./gdLevelSort";
import { playUiSound } from "./uiSounds";
import { dropFreshWins, freshWins, replayWin, useWinStage } from "./gdWins";

// Kept while the app runs, so opening a level or a clip does not reset the list.
const remembered = { levels: DEFAULT_VIEW, challenges: DEFAULT_VIEW };

/** Set once the player has gone to link clips; until then the row stands out. */
const LINK_SEEN = "gdLinkSeen";
const linkSeen = () => {
  try {
    return localStorage.getItem(LINK_SEEN) !== null;
  } catch {
    return true;
  }
};

const NO_CLIPS: Clip[] = [];

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";

const TABS = (["working", "fun", "beaten", "all"] satisfies LevelTab[]).map((key) => ({ key, label: TAB_NAMES[key] }));

// Rows are added this many at a time as you scroll, so thousands stay quick.
const STEP = 100;
/** How long a newly completed level glows (the animation in win.css). */
const GLOW_MS = 4200;
const rememberedRows = { levels: STEP, challenges: STEP };

/** Levels one per row, with search, filters and a choice of order: the front
 *  page's list, and the same for challenges. */
export function GdLevelList({
  challenges,
  onSwitch,
  levels,
  clips,
  unlinked,
  unmarked,
  faces,
  onOpenPage,
  onAdd,
  onWorking,
  onFavorite,
  onRemoved,
  wished,
  onWish,
  attempts,
}: {
  /** The challenges list, rather than the levels one. */
  challenges: boolean;
  /** Change between the two lists. */
  onSwitch: () => void;
  levels: GdLevelSummary[];
  /** Every GD clip, for the pictures behind the rows. */
  clips: Clip[];
  /** GD clips not linked to a level, listed last. */
  unlinked: number;
  /** Those of them with no game yet; only the importer lists these. */
  unmarked: number;
  faces: Faces | null;
  onOpenPage: (page: number | "none" | "import") => void;
  /** Add a level without a clip. */
  onAdd?: () => void;
  /** Resolves to whether it was saved; null goes by the runs again. */
  onWorking: (levelId: number, on: boolean | null) => Promise<boolean>;
  onFavorite: (levelId: number, on: boolean) => void;
  /** Take off the list, or put back. Resolves to whether it was saved. */
  onRemoved: (levelId: number, removed: boolean) => Promise<boolean>;
  /** The levels on the wishlist. */
  wished: Set<number>;
  onWish: (summary: GdLevelSummary, on: boolean) => void;
  /** Total attempts by level ID. */
  attempts: Record<number, number>;
}) {
  const kept = challenges ? "challenges" : "levels";
  const [chosen, setView] = useState(remembered[kept]);
  const [rows, setRows] = useState(rememberedRows[kept]);
  // While a win is celebrated, the list shows the tab its level is in, with nothing hiding it.
  const stage = useWinStage();
  const staged = stage && levels.find((l) => l.level.levelId === stage.levelId);
  // Unless told, the tab it was in while unbeaten; the same after it has left.
  const stageTab: LevelTab | null = !staged ? null : (stage.tab ?? (staged.workingChosen === false ? "fun" : "working"));
  const view = useMemo(
    () => (stageTab ? { ...chosen, search: "", tiers: [], favoritesOnly: false, tab: stageTab } : chosen),
    [chosen, stageTab],
  );
  // Stays there afterwards, so the list doesn't jump.
  useEffect(() => {
    if (stageTab) setView((v) => (remembered[kept] = { ...v, tab: stageTab }));
  }, [stageTab]);
  const change = (next: Partial<LevelListView>) => {
    setRows((rememberedRows[kept] = STEP));
    // Another tab or search starts at its top.
    document.querySelector(".gd-rows")?.scrollTo(0, 0);
    setView((v) => (remembered[kept] = { ...v, ...next }));
  };
  const shown = useMemo(() => shownLevels(levels, view), [levels, view]);
  // Far enough down that the celebrated row exists.
  const stageAt = staged ? shown.indexOf(staged) : -1;
  useEffect(() => {
    if (stageAt >= rows) setRows((rememberedRows[kept] = stageAt + STEP));
  }, [stageAt, rows]);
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
  // Opening Completed after a win: scroll to the newest and make the new ones glow.
  const [glow, setGlow] = useState<number[]>([]);
  const onCompleted = !stage && !view.search.trim() && shownTab(levels, view) === "beaten";
  useEffect(() => {
    if (!onCompleted) return setGlow([]);
    const new_ = freshWins().filter((id) => shown.some((s) => s.level.levelId === id));
    if (new_.length === 0) return;
    dropFreshWins(new_);
    setGlow(new_);
  }, [onCompleted, shown]);
  const newest = glow[glow.length - 1];
  const newestAt = shown.findIndex((s) => s.level.levelId === newest);
  useEffect(() => {
    if (newestAt >= rows) setRows((rememberedRows[kept] = newestAt + STEP));
  }, [newestAt, rows]);
  useEffect(() => {
    if (glow.length === 0) return;
    // After the row has been laid out, and rows added if it was far down.
    const scroll = window.setTimeout(() => document.querySelector(`[data-level="${newest}"]`)?.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" }), 120);
    const done = window.setTimeout(() => setGlow([]), GLOW_MS);
    return () => {
      clearTimeout(scroll);
      clearTimeout(done);
    };
  }, [glow]);
  const more = useRef<HTMLButtonElement>(null);
  const addRows = () => setRows((n) => (rememberedRows[kept] = n + STEP));
  useEffect(() => {
    if (!more.current) return;
    const watch = new IntersectionObserver(([entry]) => entry.isIntersecting && addRows(), { root: scrollerOf(more.current), rootMargin: "600px" });
    watch.observe(more.current);
    return () => watch.disconnect();
  }, [rows, shown.length]);
  const active = view.tiers.length + Number(view.favoritesOnly);
  const narrowed = active > 0 || view.search.trim() !== "";

  const showMenu = useMenu();
  const notify = useNotice();
  /** The row sliding out on its way to the other tab. */
  const [leaving, setLeaving] = useState<number | null>(null);
  const move = ({ level, working, workingChosen }: GdLevelSummary) => {
    const tab = view.search.trim() ? "all" : shownTab(levels, view);
    const done = () => {
      setLeaving(null);
      void onWorking(level.levelId, !working).then((saved) => {
        if (saved) notify(`Moved ${level.name} to ${TAB_NAMES[working ? "fun" : "working"]}`, "good", { label: "Undo", run: () => void onWorking(level.levelId, workingChosen) });
      });
    };
    // Stay on this tab, even once its last level has left.
    setView((v) => (remembered[kept] = { ...v, tab: shownTab(levels, v) }));
    if (tab !== "working" && tab !== "fun") return done();
    setLeaving(level.levelId);
    window.setTimeout(done, 200);
  };
  const remove = ({ level }: GdLevelSummary) => {
    // Stay on this tab, even once its last level has left.
    setView((v) => (remembered[kept] = { ...v, tab: shownTab(levels, v) }));
    setLeaving(level.levelId);
    window.setTimeout(() => {
      void onRemoved(level.levelId, true).then((saved) => {
        setLeaving(null);
        if (saved) notify(`Removed ${level.name} from the list`, "good", { label: "Undo", run: () => void onRemoved(level.levelId, false) });
      });
    }, 200);
  };
  const menuFor = (summary: GdLevelSummary): MenuSpec => {
    const { level, working, favorite } = summary;
    const items: MenuSpec["items"] = [];
    if (!isBeaten(summary)) {
      items.push({ label: `Move to ${TAB_NAMES[working ? "fun" : "working"]}`, icon: "move", onClick: () => move(summary) });
      // A level known only by name can't be wished for.
      if (level.levelId > 0) {
        const on = wished.has(level.levelId);
        items.push({ label: on ? "Remove from Wishlist" : "Add to Wishlist", icon: "sparkle", onClick: () => onWish(summary, !on) });
      }
    }
    if (isBeaten(summary)) {
      items.push({ label: "Replay celebration", icon: "play", onClick: () => replayWin(level.levelId) });
      items.push({ label: "Replay rebeat", icon: "repeat", onClick: () => replayWin(level.levelId, true) });
    }
    items.push({ label: "Remove from list", icon: "remove", onClick: () => remove(summary) });
    return {
      icons: [{ label: favorite ? "Remove from favorites" : "Favorite", icon: "star", on: favorite, onClick: () => onFavorite(level.levelId, !favorite) }],
      items,
    };
  };

  // Clips waiting for a level: at the top until the player has been there once,
  // then under the levels.
  const fresh = !linkSeen();
  const linkRow = unlinked > 0 && !narrowed && (
    <button
      className={fresh ? "gd-row unlinked found" : "gd-row unlinked"}
      onClick={() => {
        try {
          localStorage.setItem(LINK_SEEN, "1");
        } catch {
          /* stands out again next time */
        }
        onOpenPage(fresh || unmarked > 0 ? "import" : "none");
      }}
    >
      <span className="gd-row-face">
        <Icon name="link" />
      </span>
      <span className="gd-row-text">
        <span className="gd-row-name">{fresh ? `${unlinked.toLocaleString()} ${unlinked === 1 ? "clip" : "clips"} found` : "No level"}</span>
        <span className="gd-row-sub">{fresh ? "Click to link them to their levels" : "GD clips not linked to a level"}</span>
      </span>
      <span className="gd-row-end">{fresh && <span className="gd-row-link">Link</span>}</span>
    </button>
  );

  return (
    <section className="gd-list" aria-label={challenges ? "Challenges" : "Levels"}>
      <div className="gd-list-tools">
        <GdTabs tabs={TABS} value={view.search.trim() ? "all" : shownTab(levels, view)} onChange={(tab) => change({ tab, search: "" })} />
        <input type="search" placeholder="Name or creator" value={view.search} onChange={(e) => change({ search: e.target.value })} />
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
        <button className={challenges ? "gd-tool gd-switch on" : "gd-tool"} onClick={onSwitch} aria-pressed={challenges}>
          Challenges
        </button>
      </div>

      {/* Scrolls on its own beside the cards (gd-columns.css). */}
      <div className="gd-rows">
      {fresh && linkRow}

      {shown.slice(0, rows).map((summary) => {
        const { level, completions, bestPercent, favorite } = summary;
        const tried = attempts[level.levelId];
        return (
        <div key={level.levelId} data-level={level.levelId} className={["gd-row-box", leaving === level.levelId && "leaving", glow.includes(level.levelId) && "fresh"].filter(Boolean).join(" ")} onContextMenu={(e) => showMenu(e, menuFor(summary))} onPointerEnter={() => playUiSound("hover")}>
        <button className="gd-row" onClick={() => onOpenPage(level.levelId)}>
          <GdRowPicture levelId={level.levelId} clips={byLevel.get(level.levelId) ?? NO_CLIPS} />
          <span className="gd-row-face">
            <Difficulty name={level.difficulty} faces={faces} />
          </span>
          <span className="gd-row-text">
            <span className="gd-row-name">
              <span>{level.name}</span>
              {level.aredlRank != null && <span className="gd-row-rank">#{level.aredlRank}</span>}
              {favorite && <span className="gd-row-star" role="img" aria-label="Favorite">{"\u2605"}</span>}
            </span>
            <span className="gd-row-sub">
              {[level.levelId < 0 ? "Not confirmed" : level.creator && `by ${level.creator}`, view.recent && recentLabel(summary)]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          <span className="gd-row-end">
            <span className={completions > 0 || bestPercent === 100 ? "gd-row-best done" : bestPercent === null ? "gd-row-best none" : "gd-row-best"}
              style={completions > 0 || bestPercent === null || bestPercent === 100 ? undefined : { color: percentColor(bestPercent) }}
            >
              {completions > 0 || bestPercent === 100 ? "\u2713 100%" : bestPercent !== null ? `${bestPercent}%` : "\u2013"}
            </span>
            {tried != null && <span className="gd-row-tries">{tried.toLocaleString()} {tried === 1 ? "attempt" : "attempts"}</span>}
          </span>
        </button>
        <button
          className="gd-row-more"
          aria-label={`Options for ${level.name}`}
          title="Options"
          onClick={(e) => {
            // Under the button, also when pressed by keyboard.
            const box = e.currentTarget.getBoundingClientRect();
            showMenu({ preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(), clientX: box.right, clientY: box.bottom }, menuFor(summary));
          }}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true">
            <circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" />
          </svg>
        </button>
        </div>
        );
      })}
      {shown.length > rows && (
        <button ref={more} className="gd-tool gd-more" onClick={addRows}>
          More
        </button>
      )}

      {shown.length === 0 && levels.length > 0 && <p className="gd-list-none muted">{challenges ? "No challenges match." : "No levels match."}</p>}
      {challenges && levels.length === 0 && (
        <p className="gd-list-none muted">No challenges yet. Open a level and tick <strong>Challenge</strong> to list it here.</p>
      )}

      {!fresh && linkRow}

      {shown.some((s) => s.level.levelId > 0) && <p className="gd-list-none muted">Level pictures from Level Thumbnails</p>}
      </div>
    </section>
  );
}

/** The box the rows scroll in, or the window when the page scrolls as a whole. */
function scrollerOf(el: Element) {
  const rows = el.closest(".gd-rows");
  return rows && getComputedStyle(rows).overflowY === "auto" ? rows : null;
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
          <div className="filter-pop" ref={keepInWindow}>
            <h4>Favorites</h4>
            <label>
              <input type="checkbox" checked={view.favoritesOnly} onChange={() => change({ favoritesOnly: !view.favoritesOnly })} />
              Only favorites
            </label>
            <label>
              <input type="checkbox" checked={view.favoritesFirst} onChange={() => change({ favoritesFirst: !view.favoritesFirst })} />
              Favorites first
            </label>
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
            {active > 0 && (
              <button style={{ marginTop: 8 }} onClick={() => change({ tiers: [], favoritesOnly: false })}>
                Clear filters
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
