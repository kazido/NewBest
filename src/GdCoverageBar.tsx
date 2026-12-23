import type { Clip } from "./api";
import { partName, type Part } from "./gdCoverage";
import { plural } from "./format";

/** Where the bar stays on a level's page: "bottom" or "top". */
const PLACE: "bottom" | "top" = "bottom";

/** A level page's progress bar, after the game's own: filled where the clips
 *  show the level. A part, clicked, plays its longest run. */
export function GdCoverageBar({ parts, onOpen }: { parts: Part[]; onOpen: (clip: Clip) => void }) {
  const covered = parts.reduce((sum, p) => sum + p.to - p.from, 0);
  return (
    <section className={`gd-cover ${PLACE}`} aria-label={`Coverage: your clips show ${covered}% of the level`}>
      <div className="gd-cover-groove">
        <div className="gd-cover-track">
          {parts.map((p) => {
            const label = `${partName(p)} · ${plural(p.clips.length, "clip")}`;
            return (
              <button
                key={p.from}
                style={{ left: `${p.from}%`, width: `${p.to - p.from}%` }}
                onClick={() => onOpen(p.clips[0])}
                aria-label={`Play ${label}`}
                title={label}
              />
            );
          })}
        </div>
      </div>
      <span className="gd-cover-percent" aria-hidden="true">
        {covered}%
      </span>
    </section>
  );
}
