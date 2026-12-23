// Which levels a level list shows, and in what order.

import type { GdLevel, GdLevelSummary } from "./api";
import { formatDate, formatRoughDate, roughDateMs } from "./format";

export type LevelTab = "working" | "fun" | "beaten" | "all";

/** What each tab is called, here only: the list, its menu and the Guide use these. */
export const TAB_NAMES: Record<LevelTab, string> = { working: "In progress", fun: "Other", beaten: "Completed", all: "All" };

export interface LevelListView {
  search: string;
  /** Difficulties ticked; none means all. */
  tiers: string[];
  /** Null until chosen: "Working on" when it has any level, else all. */
  tab: LevelTab | null;
  /** Newest first (when beaten, else last played), in place of hardest first. */
  recent: boolean;
  favoritesOnly: boolean;
  /** Favorites above the rest, each part keeping the chosen order. */
  favoritesFirst: boolean;
}

export const DEFAULT_VIEW: LevelListView = { search: "", tiers: [], tab: null, recent: false, favoritesOnly: false, favoritesFirst: false };

const UNRATED = "Unrated";

/** Hardest first. */
const TIERS = ["Extreme Demon", "Insane Demon", "Hard Demon", "Medium Demon", "Easy Demon", "Insane", "Harder", "Hard", "Normal", "Easy", "Auto", UNRATED];

/** A level's difficulty as listed: every unrated or unknown one counts as "Unrated". */
export function tierOf({ difficulty }: GdLevel): string {
  return TIERS.includes(difficulty) ? difficulty : UNRATED;
}

/** The difficulties these levels have, hardest first. */
export function difficultyTiers(levels: { level: GdLevel }[]): string[] {
  const present = new Set(levels.map((l) => tierOf(l.level)));
  return TIERS.filter((t) => present.has(t));
}

/** AREDL ranks first (#1 is the hardest), then the difficulty, then the name. */
function hardestFirst({ level: a }: GdLevelSummary, { level: b }: GdLevelSummary): number {
  const rank = (l: GdLevel) => l.aredlRank ?? Number.MAX_SAFE_INTEGER;
  return rank(a) - rank(b) || TIERS.indexOf(tierOf(a)) - TIERS.indexOf(tierOf(b)) || a.name.localeCompare(b.name);
}

export const isBeaten = ({ completions, bestPercent }: GdLevelSummary) => completions > 0 || bestPercent === 100;

export function hardestBeaten(levels: GdLevelSummary[]): GdLevelSummary | undefined {
  return levels.filter(isBeaten).sort(hardestFirst)[0];
}

/** What "newest first" goes by: the day a level was beaten, or for one still
 *  open, the day it was last played. Null when that isn't known. */
function recentMs(summary: GdLevelSummary): number | null {
  if (!isBeaten(summary)) return summary.playedMs;
  return summary.beatenDate ? roughDateMs(summary.beatenDate) : null;
}

/** The same, as shown on the level's row. */
export function recentLabel(summary: GdLevelSummary): string {
  if (isBeaten(summary)) return summary.beatenDate ? formatRoughDate(summary.beatenDate) : "Unknown date";
  return summary.playedMs ? formatDate(summary.playedMs) : "Unknown date";
}

/** Unknown dates last. */
function newestFirst(a: GdLevelSummary, b: GdLevelSummary): number {
  const at = (s: GdLevelSummary) => recentMs(s) ?? 0;
  return at(b) - at(a) || hardestFirst(a, b);
}

const inTab: Record<LevelTab, (l: GdLevelSummary) => boolean> = {
  working: (l) => !isBeaten(l) && l.working,
  fun: (l) => !isBeaten(l) && !l.working,
  beaten: isBeaten,
  all: () => true,
};

export function shownTab(levels: GdLevelSummary[], view: LevelListView): LevelTab {
  return view.tab ?? (levels.some(inTab.working) ? "working" : "all");
}

/** A search looks through every level, whichever tab is open. */
export function shownLevels(levels: GdLevelSummary[], view: LevelListView): GdLevelSummary[] {
  const search = view.search.trim().toLowerCase();
  const tab = inTab[search === "" ? shownTab(levels, view) : "all"];
  const order = view.recent ? newestFirst : hardestFirst;
  return levels
    .filter((summary) => {
      const { level } = summary;
      return (
        (search === "" || `${level.name} ${level.creator}`.toLowerCase().includes(search)) &&
        (!view.favoritesOnly || summary.favorite) &&
        (view.tiers.length === 0 || view.tiers.includes(tierOf(level))) &&
        tab(summary)
      );
    })
    .sort((a, b) => (view.favoritesFirst ? Number(b.favorite) - Number(a.favorite) : 0) || order(a, b));
}
