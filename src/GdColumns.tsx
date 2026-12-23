import type { ReactNode } from "react";
import { fileUrl, type Clip, type GdLevelSummary } from "./api";
import { formatDate } from "./format";
import { Difficulty, type Faces } from "./GdDifficulty";
import { GdSidePanels, type SidePanel } from "./GdSidePanels";

const SHOWN = 3;

const unbeaten = (l: GdLevelSummary) => l.completions === 0 && l.bestPercent !== null && l.bestPercent < 100;

/** Whether there is anything to put beside the list. */
export const hasSidePanels = (levels: GdLevelSummary[], completions: Clip[]) => completions.length > 0 || levels.some(unbeaten);

interface Props {
  className?: string;
  levels: GdLevelSummary[];
  /** The newest full runs. */
  completions: Clip[];
  faces: Faces | null;
  onOpenLevel: (levelId: number) => void;
  /** Open a clip; `list` is what the player's previous/next walk. */
  onOpenClip: (clip: Clip, list: Clip[]) => void;
  /** The level list. */
  children: ReactNode;
}

/** The front page's two columns: the levels, and beside them what was beaten
 *  last and what is closest. Narrow windows put the second one underneath. */
export function GdColumns({ className, levels, completions, faces, onOpenLevel, onOpenClip, children }: Props) {
  const closest = levels
    .filter(unbeaten)
    .sort((a, b) => (b.bestPercent ?? 0) - (a.bestPercent ?? 0))
    .slice(0, SHOWN);
  const panels: SidePanel[] = [];
  if (closest.length > 0) {
    panels.push({
      id: "closest",
      title: "Closest to beating",
      rows: closest.map(({ level, bestPercent }) => (
        <button key={level.levelId} className="gd-side-row" onClick={() => onOpenLevel(level.levelId)}>
          <Difficulty name={level.difficulty} faces={faces} />
          <span className="gd-side-text">
            <span className="gd-side-name">{level.name}</span>
            <span className="gd-best-track">
              <span className="gd-best-fill" style={{ width: `${bestPercent}%` }} />
            </span>
          </span>
          <span className="gd-best-label">{bestPercent}%</span>
        </button>
      )),
    });
  }
  if (completions.length > 0) {
    panels.push({
      id: "completions",
      title: "Latest completions",
      rows: completions.map((c) => (
        <button key={c.id} className="gd-side-row" onClick={() => onOpenClip(c, completions)}>
          <span className="gd-side-thumb">{c.thumbPath && <img src={fileUrl(c.thumbPath)} alt="" loading="lazy" />}</span>
          <span className="gd-side-text">
            <span className="gd-side-name">{c.run?.level.name}</span>
            <span className="muted small">{formatDate(c.createdAtMs)}</span>
          </span>
        </button>
      )),
    });
  }
  const side = panels.length > 0;

  return (
    <div className={["gd-columns-box", className].filter(Boolean).join(" ")}>
      <div className={side ? "gd-columns with-side" : "gd-columns"}>
        {children}
        {side && <GdSidePanels panels={panels} />}
      </div>
    </div>
  );
}
