import { useEffect, useState, type CSSProperties } from "react";
import { fileUrl, gdBarArt, type Clip } from "./api";
import { partName, type Part } from "./gdCoverage";
import { plural } from "./format";

/** Where the bar stays on a level's page: "bottom" or "top". */
const PLACE: "bottom" | "top" = "top";

// The game's art for the bar, asked for once.
let art: Promise<string | null> | null = null;

/** Null without the game, which leaves the bar drawn in CSS. */
function useBarArt(): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    art ??= gdBarArt()
      .then((path) => (path ? fileUrl(path) : null))
      .catch(() => null)
      .then((found) => {
        if (!found) art = null; // asked again on the next level page
        return found;
      });
    art.then(setUrl);
  }, []);
  return url;
}

/** A level page's progress bar, after the game's own: filled where the clips
 *  show the level. A part, clicked, plays its longest run. */
export function GdCoverageBar({ parts, onOpen }: { parts: Part[]; onOpen: (clip: Clip) => void }) {
  const picture = useBarArt();
  const covered = parts.reduce((sum, p) => sum + p.to - p.from, 0);
  // The part under the pointer or focus. It is kept while the note fades out.
  const [tip, setTip] = useState<{ part: Part; shown: boolean } | null>(null);
  const show = (part: Part) => setTip({ part, shown: true });
  const hide = () => setTip((t) => t && { ...t, shown: false });
  return (
    <section className={`gd-cover ${PLACE}`} aria-label={`Coverage: your clips show ${covered}% of the level`}>
      <div className="gd-cover-bar">
        <div
          className={picture ? "gd-cover-groove art" : "gd-cover-groove"}
          style={picture ? ({ "--groove": `url("${picture}")` } as CSSProperties) : undefined}
        >
          <div className="gd-cover-track">
            {parts.map((p) => {
              const label = `${partName(p)} · ${plural(p.clips.length, "clip")}`;
              return (
                <button
                  key={p.from}
                  style={{ left: `${p.from}%`, width: `${p.to - p.from}%` }}
                  onClick={() => onOpen(p.clips[0])}
                  onMouseEnter={() => show(p)}
                  onMouseLeave={hide}
                  onFocus={() => show(p)}
                  onBlur={hide}
                  aria-label={`Play ${label}`}
                />
              );
            })}
          </div>
        </div>
        {tip && (
          // Above the middle of its part, held inside the bar at either end.
          <div
            className={tip.shown ? "gd-cover-tip shown" : "gd-cover-tip"}
            style={{ "--at": `${(tip.part.from + tip.part.to) / 2}%` } as CSSProperties}
            aria-hidden="true"
          >
            {tip.part.clips[0].thumbPath && <img src={fileUrl(tip.part.clips[0].thumbPath)} alt="" />}
            <span>{partName(tip.part)}</span>
          </div>
        )}
      </div>
    </section>
  );
}
