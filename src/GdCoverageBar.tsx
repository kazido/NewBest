import { useState, type CSSProperties, type ReactNode } from "react";
import { fileUrl, type Clip } from "./api";
import { gaps, partName, type Part } from "./gdCoverage";
import { GdSpike, upToSpike } from "./GdSpike";
import { plural } from "./format";

/** The track, with a spike where one is asked for. */
function Groove({ spikeAt = null, children }: { spikeAt?: number | null; children: ReactNode }) {
  return (
    <div className="gd-cover-groove">
      <div className="gd-cover-track">{children}</div>
      {spikeAt !== null && <GdSpike percent={spikeAt} />}
    </div>
  );
}

/** How far you have got from 0. */
export function GdProgressBar({ percent, labelled }: { percent: number; labelled: boolean }) {
  const spiked = !labelled && percent > 0 && percent < 100;
  return (
    <div className="gd-cover" role="img" aria-label={`Best from 0: ${percent}%`}>
      {/* The spike marks your best until the level is beaten. */}
      <Groove spikeAt={spiked ? percent : null}>
        <span className={spiked ? "gd-cover-fill to-spike" : "gd-cover-fill"} style={{ left: 0, width: spiked ? upToSpike(percent) : `${percent}%` }} />
      </Groove>
      {labelled && <span className="gd-cover-percent">{percent}%</span>}
    </div>
  );
}

/** The stretches only runs without a clip reach, neighbours joined so each gets
 *  one outline. */
function hollows(parts: Part[]) {
  const out: { from: number; to: number }[] = [];
  for (const { from, to, clips } of parts) {
    if (clips.length > 0) continue;
    const last = out[out.length - 1];
    if (last?.to === from) last.to = to;
    else out.push({ from, to });
  }
  return out;
}

/** A level page's runs bar, after the game's own: solid where a clip shows the
 *  level, a small gap between runs, dashed and hollow where only a run without
 *  one has been (`unclipped`). A part with a clip, clicked, plays it; the rest
 *  only says what is missing. The number counts every run in `runs`, drawn or
 *  not. */
export function GdCoverageBar({ parts, runs, unclipped, onOpen }: { parts: Part[]; runs: Part[]; unclipped: boolean; onOpen: (clip: Clip) => void }) {
  const covered = runs.reduce((sum, p) => sum + p.to - p.from, 0);
  // What is under the pointer or focus. It is kept while the note fades out.
  const [tip, setTip] = useState<{ from: number; to: number; text: string; clip?: Clip; shown: boolean } | null>(null);
  const hide = () => setTip((t) => t && { ...t, shown: false });
  const hover = (from: number, to: number, text: string, clip?: Clip) => {
    const show = () => setTip({ from, to, text, clip, shown: true });
    return { onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide };
  };
  const place = (from: number, to: number) => ({ left: `${from}%`, width: `${to - from}%` });
  const missing = (g: { from: number; to: number }) => `${partName(g)} ${unclipped ? "not covered yet" : "\u00b7 no clip"}`;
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
            // A gap before the next run that has a clip.
            data-gap={(parts[i + 1]?.from === p.to && parts[i + 1].clips.length > 0) || undefined}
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
      <Groove>
        {pieces.map((p) => p.node)}
        {hollows(parts).map((h) => (
          <i key={`hollow-${h.from}`} className="gd-cover-hollow" style={place(h.from, h.to)} />
        ))}
      </Groove>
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
