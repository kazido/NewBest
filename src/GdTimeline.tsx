import { useLayoutEffect, useRef, useState } from "react";
import type { Clip } from "./api";
import type { ProgressStep } from "./gdRunGroups";
import { spreadOut } from "./gdGraph";

const HEIGHT = 200;
const PAD = { left: 40, right: 24, top: 24, bottom: 26 };
/** Closest two dots sit, so bests minutes apart stay separate. */
const DOT_GAP = 32;
/** Room a date under the axis needs, alone and with its time. */
const DAY_GAP = 96;
const TIME_GAP = 150;

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const dayAndTime = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** A level's new bests as a graph: date across, percent up. A dot plays its clip. */
export function GdTimeline({ steps, onOpen }: { steps: ProgressStep[]; onOpen: (clip: Clip) => void }) {
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = plot.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const first = steps[0].clip.createdAtMs;
  const last = steps[steps.length - 1].clip.createdAtMs;
  const right = width - PAD.right;
  const xs = spreadOut(
    steps.map((s) => PAD.left + ((s.clip.createdAtMs - first) / Math.max(1, last - first)) * (right - PAD.left)),
    DOT_GAP,
    PAD.left,
    right,
  );
  const y = (percent: number) => PAD.top + (1 - percent / 100) * (HEIGHT - PAD.top - PAD.bottom);

  // The first and last dates always; others on a new day where there is room.
  const oneDay = day(first) === day(last);
  const format = oneDay ? dayAndTime : day;
  const gap = oneDay ? TIME_GAP : DAY_GAP;
  const end = xs[xs.length - 1];
  const labels = [{ x: xs[0], text: format(first) }];
  steps.forEach(({ clip }, i) => {
    const text = format(clip.createdAtMs);
    const before = labels[labels.length - 1];
    if (i < steps.length - 1 && text !== before.text && xs[i] - before.x >= gap && end - xs[i] >= gap) labels.push({ x: xs[i], text });
  });
  if (end - xs[0] >= gap) labels.push({ x: end, text: format(last) });

  return (
    <section className="gd-graph" aria-label="Progress">
      <h2>Progress</h2>
      <div ref={plot} className="gd-graph-plot" style={{ height: HEIGHT }}>
        {width > 0 && (
          <>
            <svg width={width} height={HEIGHT} aria-hidden="true">
              {[0, 25, 50, 75, 100].map((p) => (
                <g key={p}>
                  <line className="gd-graph-grid" x1={PAD.left} x2={right} y1={y(p)} y2={y(p)} />
                  <text x={PAD.left - 10} y={y(p) + 4} textAnchor="end">{p}%</text>
                </g>
              ))}
              <polyline className="gd-graph-line" points={steps.map((s, i) => `${xs[i]},${y(s.percent)}`).join(" ")} />
              {labels.map((l, i) => (
                <text key={l.x} x={l.x} y={HEIGHT - 6} textAnchor={i === 0 ? "start" : l.x === end ? "end" : "middle"}>{l.text}</text>
              ))}
            </svg>
            {steps.map(({ clip, percent }, i) => (
              <button
                key={clip.id}
                className={percent === 100 ? "gd-dot done" : "gd-dot"}
                style={{ left: xs[i], top: y(percent) }}
                onClick={() => onOpen(clip)}
                title={`${percent}% · ${dayAndTime(clip.createdAtMs)}`}
                aria-label={`Play the ${percent}% run from ${dayAndTime(clip.createdAtMs)}`}
              >
                <span>{percent}%</span>
              </button>
            ))}
          </>
        )}
      </div>
    </section>
  );
}
