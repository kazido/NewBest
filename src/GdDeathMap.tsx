import { useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { GdDeaths } from "./api";
import { plural } from "./format";

/** With fewer deaths than this at the worst percent, bars stay short of full
 *  height, so a single death doesn't look like a wall. */
const FULL = 10;
/** A spot stands out when this many die there, and this many times more than
 *  around it. */
const SPOT = { deaths: 5, over: 2, reach: 6, most: 3 };

/** The percents where far more die than around them. */
function worstSpots(counts: number[]): Set<number> {
  const scored = counts.flatMap((count, at) => {
    if (count < SPOT.deaths) return [];
    const near = counts.slice(Math.max(0, at - SPOT.reach), at + SPOT.reach + 1);
    const around = (near.reduce((sum, n) => sum + n, 0) - count) / (near.length - 1);
    const over = count / (around + 1);
    return over < SPOT.over ? [] : [{ at, score: over * Math.sqrt(count) }];
  });
  return new Set(scored.sort((a, b) => b.score - a.score).slice(0, SPOT.most).map((s) => s.at));
}

const EVERY_KEY = "gd-deaths-every";

/** Whether there is anything to draw. */
export function hasDeaths(deaths: GdDeaths): boolean {
  return [...deaths.all, ...deaths.other].some((n) => n > 0);
}

/** A level's deaths along its 0 to 100, beside the History chart. Runs from 0,
 *  or with start positions and copies added in. */
export function GdDeathMap({ deaths }: { deaths: GdDeaths }) {
  const [recent, setRecent] = useState(false);
  const [every, setEvery] = useState(() => localStorage.getItem(EVERY_KEY) === "1");
  const [hover, setHover] = useState<number | null>(null);
  const total = (counts: number[]) => counts.reduce((sum, n) => sum + n, 0);
  if (!hasDeaths(deaths)) return null;
  const added = (a: number[], b: number[]) => a.map((n, at) => n + b[at]);
  // With nothing from 0, the rest is all there is to show.
  const fromZero = total(deaths.all) > 0;
  const extra = total(deaths.other) > 0;
  const mixed = extra && (every || !fromZero);
  const all = mixed ? added(deaths.all, deaths.other) : deaths.all;
  const lately = mixed ? added(deaths.week, deaths.otherWeek) : deaths.week;
  // A week that says nothing, or nothing else, is no choice.
  const inWeek = total(lately);
  const choice = inWeek > 0 && inWeek < total(all);
  const week = recent && choice;
  const counts = week ? lately : all;
  const top = Math.max(FULL, ...counts);
  const spots = worstSpots(counts);
  const cleared = week ? deaths.clearedWeek : deaths.cleared;
  const runs = total(counts) + cleared;
  const died = counts.flatMap((n, at) => (n > 0 ? [at] : []));
  const shown = hover;
  const include = () => {
    localStorage.setItem(EVERY_KEY, every ? "0" : "1");
    setEvery(!every);
  };
  // The bars are narrow: a pointer just beside one still finds it. Anywhere
  // else still says how often that part is passed.
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = Math.min(99, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * 100)));
    setHover([at, at - 1, at + 1].find((p) => counts[p] > 0) ?? at);
  };
  const step = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = e.key === "ArrowRight" ? died.find((p) => p > (shown ?? -1)) : [...died].reverse().find((p) => p < (shown ?? 100));
    if (next !== undefined) setHover(next);
  };
  // How many of the runs from 0 got further than this. Runs that started
  // further in would make that untrue, so it isn't told with them.
  const passed = (at: number) => {
    if (mixed) return null;
    const past = total(counts.slice(at + 1)) + cleared;
    if (past === 0) return "none passed";
    return runs >= past * 2 ? `1 in ${Math.round(runs / past)} pass` : `${Math.floor((past / runs) * 100)}% pass`;
  };
  const say = (at: number) =>
    [`${at}%`, counts[at] > 0 && plural(counts[at], "death"), passed(at)].filter(Boolean).join(" \u00b7 ");
  const worst = counts.indexOf(Math.max(...counts));

  return (
    <section className="gd-deaths" aria-label="Deaths">
      <div className="gd-deaths-head">
        <h2>Deaths</h2>
        <div role="group" aria-label="Runs and time">
          {fromZero && extra && (
            <button aria-pressed={every} onClick={include} title="Add deaths from start positions and linked copies">
              Start positions
            </button>
          )}
          {choice && (
            <>
              <button aria-pressed={!week} onClick={() => setRecent(false)}>All</button>
              <button aria-pressed={week} onClick={() => setRecent(true)}>Week</button>
            </>
          )}
        </div>
      </div>
      <div
        className="gd-deaths-plot"
        tabIndex={0}
        role="img"
        aria-label={shown === null ? `Most deaths at ${say(worst)}` : say(shown)}
        onPointerMove={point}
        onPointerLeave={() => setHover(null)}
        onKeyDown={step}
        onBlur={() => setHover(null)}
      >
        {died.map((at) => (
          <i
            key={at}
            data-spot={spots.has(at) || undefined}
            data-on={shown === at || undefined}
            // By the root, so a few early percents don't flatten the rest.
            style={{ left: `${at}%`, height: `${Math.sqrt(counts[at] / top) * 100}%` }}
          />
        ))}
        {shown !== null && (
          <span style={{ "--at": `${shown + 0.5}%` } as CSSProperties} aria-hidden="true">
            {say(shown)}
          </span>
        )}
      </div>
      <div className="gd-deaths-axis" aria-hidden="true">
        {[0, 25, 50, 75, 100].map((p) => (
          <span key={p} style={{ left: `${p}%` }}>{p}%</span>
        ))}
      </div>
    </section>
  );
}
