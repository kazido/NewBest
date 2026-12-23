import { useMemo } from "react";
import type { Clip } from "./api";
import { coveredParts, partName, type Part } from "./gdCoverage";
import { plural } from "./format";

const position = ({ from, to }: Part) => ({ left: `${from}%`, width: `${to - from}%` });

/** The thin strip along a level's row. */
export function GdCoverageStrip({ clips }: { clips: Clip[] }) {
  const parts = useMemo(() => coveredParts(clips), [clips]);
  if (parts.length === 0) return null;
  return (
    <span className="gd-strip" aria-hidden="true">
      {parts.map((p) => (
        <span key={p.from} style={position(p)} />
      ))}
    </span>
  );
}

/** A level page's bar: brighter where more clips pass through. A part, clicked,
 *  shows its clips. */
export function GdCoverage({ parts, picked, onPick }: { parts: Part[]; picked: Part | null; onPick: (part: Part | null) => void }) {
  const most = Math.max(...parts.map((p) => p.clips.length));
  return (
    <section className="gd-coverage" aria-label="Coverage">
      <h2>
        Coverage
        {picked && (
          <button className="gd-coverage-all" onClick={() => onPick(null)}>
            Show all clips
          </button>
        )}
      </h2>
      <div className="gd-coverage-bar">
        {parts.map((p) => {
          const chosen = picked?.from === p.from && picked.to === p.to;
          const label = `${partName(p)} · ${plural(p.clips.length, "clip")}`;
          return (
            <button
              key={p.from}
              className={chosen ? "on" : undefined}
              style={{ ...position(p), ["--strength" as string]: 0.35 + (0.65 * p.clips.length) / most }}
              onClick={() => onPick(chosen ? null : p)}
              aria-pressed={chosen}
              aria-label={label}
              title={label}
            />
          );
        })}
      </div>
      <div className="gd-coverage-ends muted small">
        <span>0%</span>
        <span>100%</span>
      </div>
    </section>
  );
}
