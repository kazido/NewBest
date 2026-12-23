import { useEffect, useState, type CSSProperties } from "react";
import { fileUrl, gdBarArt, type Clip } from "./api";
import { gaps, partName, type Part } from "./gdCoverage";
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
 *  show the level. A part, clicked, plays its longest run; a gap only says what is missing. */
export function GdCoverageBar({ parts, onOpen }: { parts: Part[]; onOpen: (clip: Clip) => void }) {
  const picture = useBarArt();
  const covered = parts.reduce((sum, p) => sum + p.to - p.from, 0);
  // What is under the pointer or focus. It is kept while the note fades out.
  const [tip, setTip] = useState<{ from: number; to: number; clip?: Clip; shown: boolean } | null>(null);
  const hide = () => setTip((t) => t && { ...t, shown: false });
  const hover = (from: number, to: number, clip?: Clip) => {
    const show = () => setTip({ from, to, clip, shown: true });
    return { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide };
  };
  const place = (from: number, to: number) => ({ left: `${from}%`, width: `${to - from}%` });
  const missing = (g: { from: number; to: number }) => `${partName(g)} not covered yet`;
  // Parts and gaps in level order, so the Tab key walks the level.
  const pieces = [
    ...parts.map((p) => {
      const label = `${partName(p)} \u00b7 ${plural(p.clips.length, "clip")}`;
      return {
        from: p.from,
        node: (
          <button
            key={p.from}
            data-start={p.from === 0 || undefined}
            style={place(p.from, p.to)}
            onClick={() => onOpen(p.clips[0])}
            aria-label={`Play ${label}`}
            {...hover(p.from, p.to, p.clips[0])}
          />
        ),
      };
    }),
    ...gaps(parts).map((g) => ({
      from: g.from,
      node: <span key={g.from} data-start={g.from === 0 || undefined} style={place(g.from, g.to)} tabIndex={0} role="img" aria-label={missing(g)} {...hover(g.from, g.to)} />,
    })),
  ].sort((a, b) => a.from - b.from);
  return (
    <section className={`gd-cover ${PLACE}`} aria-label={`Progress: your clips show ${covered}% of the level`}>
      <div className="gd-cover-bar">
        <h2>Progress</h2>
        <div
          className={picture ? "gd-cover-groove art" : "gd-cover-groove"}
          style={picture ? ({ "--groove": `url("${picture}")` } as CSSProperties) : undefined}
        >
          <div className="gd-cover-track">{pieces.map((p) => p.node)}</div>
        </div>
        <div className="gd-cover-ends" aria-hidden="true">
          <span>0%</span>
          <span>100%</span>
        </div>
        {tip && (
          // By the middle of its stretch, held inside the bar at either end.
          <div
            className={tip.shown ? "gd-cover-tip shown" : "gd-cover-tip"}
            style={{ "--at": `${(tip.from + tip.to) / 2}%` } as CSSProperties}
            aria-hidden="true"
          >
            {tip.clip?.thumbPath && <img src={fileUrl(tip.clip.thumbPath)} alt="" />}
            <span>{tip.clip ? partName(tip) : missing(tip)}</span>
          </div>
        )}
      </div>
    </section>
  );
}
