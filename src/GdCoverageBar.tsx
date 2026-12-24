import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { fileUrl, gdBarArt, type Clip } from "./api";
import { gaps, partName, type Part } from "./gdCoverage";
import { plural } from "./format";

// The game's art for the bar, asked for once.
let art: Promise<string | null> | null = null;

/** Null without the game, which leaves the bar drawn in CSS. */
export function useBarArt(): string | null {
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

/** The bar's frame, with the game's art when there is one. */
function Groove({ children }: { children: ReactNode }) {
  const picture = useBarArt();
  return (
    <div
      className={picture ? "gd-cover-groove art" : "gd-cover-groove"}
      style={picture ? ({ "--groove": `url("${picture}")` } as CSSProperties) : undefined}
    >
      <div className="gd-cover-track">{children}</div>
    </div>
  );
}

/** How far you have got from 0. */
export function GdProgressBar({ percent, labelled }: { percent: number; labelled: boolean }) {
  return (
    <div className="gd-cover" role="img" aria-label={`Best from 0: ${percent}%`}>
      <Groove>
        <span className="gd-cover-fill" style={{ left: 0, width: `${percent}%` }} />
      </Groove>
      {labelled && <span className="gd-cover-percent">{percent}%</span>}
    </div>
  );
}

/** A level page's runs bar, after the game's own: filled where a run has
 *  been through the level, lighter where that run has no clip. A part with a
 *  clip, clicked, plays it; a gap only says what is missing. */
export function GdCoverageBar({ parts, onOpen }: { parts: Part[]; onOpen: (clip: Clip) => void }) {
  const covered = parts.reduce((sum, p) => sum + p.to - p.from, 0);
  // What is under the pointer or focus. It is kept while the note fades out.
  const [tip, setTip] = useState<{ from: number; to: number; text: string; clip?: Clip; shown: boolean } | null>(null);
  const hide = () => setTip((t) => t && { ...t, shown: false });
  const hover = (from: number, to: number, text: string, clip?: Clip) => {
    const show = () => setTip({ from, to, text, clip, shown: true });
    return { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide };
  };
  const place = (from: number, to: number) => ({ left: `${from}%`, width: `${to - from}%` });
  const missing = (g: { from: number; to: number }) => `${partName(g)} not covered yet`;
  // Parts and gaps in level order, so the Tab key walks the level.
  const pieces = [
    ...parts.map((p, i) => {
      if (p.clips.length === 0) {
        const label = `${partName(p)} \u00b7 no clip`;
        return {
          from: p.from,
          node: (
            <span key={p.from} data-unclipped style={place(p.from, p.to)} tabIndex={0} role="img" aria-label={label} {...hover(p.from, p.to, label)} />
          ),
        };
      }
      const label = `${partName(p)} \u00b7 ${plural(p.clips.length, "clip")}`;
      return {
        from: p.from,
        node: (
          <button
            key={p.from}
            data-alt={i % 2 === 1 || undefined}
            style={place(p.from, p.to)}
            onClick={() => onOpen(p.clips[0])}
            aria-label={`Play ${label}`}
            {...hover(p.from, p.to, partName(p), p.clips[0])}
          />
        ),
      };
    }),
    ...gaps(parts).map((g) => ({
      from: g.from,
      node: <span key={g.from} style={place(g.from, g.to)} tabIndex={0} role="img" aria-label={missing(g)} {...hover(g.from, g.to, missing(g))} />,
    })),
  ].sort((a, b) => a.from - b.from);
  return (
    <div className="gd-cover" role="group" aria-label={`Your runs cover ${Math.floor(covered)}% of the level`}>
      <Groove>{pieces.map((p) => p.node)}</Groove>
      <span className="gd-cover-percent" aria-hidden="true">{Math.floor(covered)}%</span>
        {tip && (
          // By the middle of its stretch, held inside the bar at either end.
          <div
            className={tip.shown ? "gd-cover-tip shown" : "gd-cover-tip"}
            style={{ "--at": `${(tip.from + tip.to) / 2}%` } as CSSProperties}
            aria-hidden="true"
          >
            {tip.clip?.thumbPath && <img src={fileUrl(tip.clip.thumbPath)} alt="" />}
            <span>{tip.text}</span>
          </div>
        )}
    </div>
  );
}
