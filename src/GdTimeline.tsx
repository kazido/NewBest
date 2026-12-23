import type { Clip } from "./api";
import { formatDate } from "./format";

/** A level's new bests in the order they happened; each one opens its clip. */
export function GdTimeline({ steps, onOpen }: { steps: { clip: Clip; percent: number }[]; onOpen: (clip: Clip) => void }) {
  return (
    <section className="gd-timeline" aria-label="Progress timeline">
      <h2>Progress timeline</h2>
      <ol>
        {steps.map(({ clip, percent }) => (
          <li key={clip.id}>
            <button onClick={() => onOpen(clip)} title={`Play the ${percent}% run`}>
              <span className={percent === 100 ? "gd-step-percent done" : "gd-step-percent"}>{percent}%</span>
              <span className="gd-step-dot" />
              <span className="muted small">{formatDate(clip.createdAtMs)}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
