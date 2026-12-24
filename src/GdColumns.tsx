import type { ReactNode } from "react";
import { fileUrl, type Clip, type GdLevelSummary } from "./api";
import { formatRoughDate } from "./format";
import { Difficulty, type Faces } from "./GdDifficulty";
import { GdSidePanels, type SidePanel } from "./GdSidePanels";

const SHOWN = 3;

const unbeaten = (l: GdLevelSummary) => l.working && l.completions === 0 && l.bestPercent !== null && l.bestPercent < 100;


interface Props {
  className?: string;
  levels: GdLevelSummary[];
  /** The levels beaten last, newest first, each with its completion video if any. */
  completions: { summary: GdLevelSummary; clip?: Clip }[];
  /** The wishlist, on the pages that have one. */
  todo?: ReactNode;
  faces: Faces | null;
  onOpenLevel: (levelId: number) => void;
  /** Open a clip; `list` is what the player's previous/next walk. */
  onOpenClip: (clip: Clip, list: Clip[]) => void;
  /** The level list. */
  children: ReactNode;
}

/** The front page's two columns: the levels, and beside them what was beaten
 *  last and what is closest. Narrow windows put the second one underneath. */
export function GdColumns({ className, levels, completions, todo, faces, onOpenLevel, onOpenClip, children }: Props) {
  const closest = levels
    .filter(unbeaten)
    .sort((a, b) => (b.bestPercent ?? 0) - (a.bestPercent ?? 0))
    .slice(0, SHOWN);
  const panels: SidePanel[] = [];
  if (closest.length > 0) {
    panels.push({
      id: "closest",
      title: "Closest to beating 🏁",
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
      title: "Latest completions 💯",
      rows: completions.map(({ summary: { level, cover, beatenDate }, clip }) => {
        const thumb = clip?.thumbPath ?? cover;
        return (
          <button
            key={level.levelId}
            className="gd-side-row"
            onClick={() => (clip ? onOpenClip(clip, completions.flatMap((c) => c.clip ?? [])) : onOpenLevel(level.levelId))}
          >
            <span className="gd-side-thumb">{thumb && <img src={fileUrl(thumb)} alt="" loading="lazy" />}</span>
            <span className="gd-side-text">
              <span className="gd-side-name">{level.name}</span>
              <span className="muted small">{formatRoughDate(beatenDate!)}</span>
            </span>
          </button>
        );
      }),
    });
  }
  if (todo) panels.push({ id: "todo", title: "Wishlist ✨", rows: todo });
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
