import { useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { GdDeaths } from "./api";
import { useBarArt } from "./GdCoverageBar";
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

/** A level page's deaths from 0, under its progress bar and on the same 0 to
 *  100, so a spike sits below that part of the level. Nothing without deaths. */
export function GdDeathMap({ deaths, underBar }: { deaths: GdDeaths; underBar: boolean }) {
  const picture = useBarArt();
  const [recent, setRecent] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const total = (counts: number[]) => counts.reduce((sum, n) => sum + n, 0);
  if (total(deaths.all) === 0) return null;
  // A week that says nothing, or nothing else, is no choice.
  const inWeek = total(deaths.week);
  const choice = inWeek > 0 && inWeek < total(deaths.all);
  const week = recent && choice;
  const counts = week ? deaths.week : deaths.all;
  const top = Math.max(FULL, ...counts);
  const spots = worstSpots(counts);
  const died = counts.flatMap((n, at) => (n > 0 ? [at] : []));
  const shown = hover !== null && counts[hover] > 0 ? hover : null;

  // The bars are narrow: a pointer just beside one still finds it.
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const at = Math.min(99, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * 100)));
    setHover([at, at - 1, at + 1].find((p) => counts[p] > 0) ?? null);
  };
  const step = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = e.key === "ArrowRight" ? died.find((p) => p > (shown ?? -1)) : [...died].reverse().find((p) => p < (shown ?? 100));
    if (next !== undefined) setHover(next);
  };
  const say = (at: number) => `${at}% \u00b7 ${plural(counts[at], "death")}`;
  const worst = counts.indexOf(Math.max(...counts));

  return (
    <section className={underBar ? "gd-deaths under" : "gd-deaths"} aria-label="Deaths">
      <div className="gd-cover-bar">
        <div className="gd-deaths-head">
          <h2>Deaths</h2>
          {choice && (
            <div role="group" aria-label="Time">
              <button aria-pressed={!week} onClick={() => setRecent(false)}>All</button>
              <button aria-pressed={week} onClick={() => setRecent(true)}>Week</button>
            </div>
          )}
        </div>
        <div className="gd-cover-line">
          {/* The bar's own parts, unseen, so both start and end at the same points. */}
          <span aria-hidden="true">0%</span>
          <div className={picture ? "gd-cover-groove art" : "gd-cover-groove"}>
            <div
              className="gd-cover-track"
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
          </div>
          <span aria-hidden="true">100%</span>
        </div>
      </div>
    </section>
  );
}
