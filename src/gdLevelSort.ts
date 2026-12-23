// Which levels a level list shows, and in what order.

import type { GdLevel, GdLevelSummary } from "./api";

export type LevelTab = "working" | "fun" | "beaten" | "all";

export interface LevelListView {
  search: string;
  /** Difficulties ticked; none means all. */
  tiers: string[];
  /** Null until chosen: "Working on" when it has any level, else all. */
  tab: LevelTab | null;
  /** Most recently played first, in place of hardest first. */
  recent: boolean;
}

export const DEFAULT_VIEW: LevelListView = { search: "", tiers: [], tab: null, recent: false };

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
  return levels
    .filter((summary) => {
      const { level } = summary;
      return (
        (search === "" || `${level.name} ${level.creator}`.toLowerCase().includes(search)) &&
        (view.tiers.length === 0 || view.tiers.includes(tierOf(level))) &&
        tab(summary)
      );
    })
    .sort(view.recent ? (a, b) => b.latestMs - a.latestMs : hardestFirst);
}
