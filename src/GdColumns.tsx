import type { ReactNode } from "react";
import { fileUrl, type Clip, type GdLevelSummary } from "./api";
import { formatDate } from "./format";
import { Difficulty, type Faces } from "./GdDifficulty";

const SHOWN = 3;

interface Props {
  className?: string;
  levels: GdLevelSummary[];
  /** The newest full runs. */
  completions: Clip[];
  faces: Faces | null;
  onOpenLevel: (levelId: number) => void;
  /** Open a clip; `list` is what the player's previous/next walk. */
  onOpenClip: (clip: Clip, list: Clip[]) => void;
  /** The level cards. */
  children: ReactNode;
}

/** The front page's two columns: the levels, and beside them what was beaten
 *  last and what is closest. Narrow windows put the second one underneath. */
export function GdColumns({ className, levels, completions, faces, onOpenLevel, onOpenClip, children }: Props) {
  const closest = levels
    .filter((l) => l.completions === 0 && l.bestPercent !== null && l.bestPercent < 100)
    .sort((a, b) => (b.bestPercent ?? 0) - (a.bestPercent ?? 0))
    .slice(0, SHOWN);
  const side = completions.length > 0 || closest.length > 0;

  return (
    <div className={["gd-columns-box", className].filter(Boolean).join(" ")}>
      <div className={side ? "gd-columns with-side" : "gd-columns"}>
        {children}
        {side && (
          <aside className="gd-side">
            {completions.length > 0 && (
              <section>
                <h2>Latest completions</h2>
                {completions.map((c) => (
                  <button key={c.id} className="gd-side-row" onClick={() => onOpenClip(c, completions)}>
                    <span className="gd-side-thumb">
                      {c.thumbPath && <img src={fileUrl(c.thumbPath)} alt="" loading="lazy" />}
                    </span>
                    <span className="gd-side-text">
                      <span className="gd-side-name">{c.run?.level.name}</span>
                      <span className="muted small">{formatDate(c.createdAtMs)}</span>
                    </span>
                  </button>
                ))}
              </section>
            )}
            {closest.length > 0 && (
              <section>
                <h2>Closest to beating</h2>
                {closest.map(({ level, bestPercent }) => (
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
                ))}
              </section>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
