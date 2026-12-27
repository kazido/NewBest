// The cards beside the level list that only show what the levels already say.

import { GdName } from "./GdName";
import { useState, type CSSProperties } from "react";
import { fileUrl, type Clip, type GdLevelSummary, type GdMark, type GdRise } from "./api";
import { formatRoughDate, plural, roughDateMs } from "./format";
import { Difficulty, type Faces } from "./GdDifficulty";
import { useLevelPicture } from "./gdLevelPictures";
import { isBeaten } from "./gdLevelSort";
import { knownLevelColor } from "./gdBannerPick";
import { GdSpike, upToSpike } from "./GdSpike";
import type { SidePanel } from "./GdSidePanels";
import { ThreeRows } from "./GdThreeRows";

/** Left alone this long, a level is one to pick back up. */
const IDLE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface Completion {
  summary: GdLevelSummary;
  clip?: Clip;
}

/** The level's own colour, as on its page; green if it has none. */
function laneColor(levelId: number) {
  const color = knownLevelColor(levelId);
  return color ? `rgb(${color.join(" ")})` : "var(--good)";
}

export function closestCard(levels: GdLevelSummary[], faces: Faces | null, onOpen: (levelId: number) => void): SidePanel | null {
  const closest = levels
    .filter((l) => l.working && !isBeaten(l) && l.bestPercent !== null)
    .sort((a, b) => b.bestPercent! - a.bestPercent!);
  if (closest.length === 0) return null;
  return {
    id: "closest",
    body: <ThreeRows>{closest.map(({ level, bestPercent }) => (
      <button key={level.levelId} className="gd-lane" onClick={() => onOpen(level.levelId)}>
        <span className="gd-lane-top">
          <span className="gd-lane-name">
            <Difficulty name={level.difficulty} faces={faces} />
            <GdName className="gd-side-name" name={level.name} rank={level.aredlRank} />
          </span>
          <span className="gd-best-label">{bestPercent}%</span>
        </span>
        <span className="gd-lane-bar" style={{ "--level": laneColor(level.levelId) } as CSSProperties}>
          <span className="gd-lane-track">
            <i className={bestPercent! > 0 ? "to-spike" : undefined} style={{ width: upToSpike(bestPercent!), backgroundColor: laneColor(level.levelId) }} />
          </span>
          {bestPercent! > 0 && <GdSpike percent={bestPercent!} />}
        </span>
      </button>
    ))}</ThreeRows>,
  };
}

/** A date as a ledger's margin: the day over its month, or as much as is known. */
function DateBlock({ date }: { date: string }) {
  const [year, month, day] = date.split("-");
  const when = new Date(roughDateMs(date));
  const name = when.toLocaleDateString(undefined, { month: "short" });
  const past = Number(year) !== new Date().getFullYear();
  return (
    <span className="gd-date-block" title={formatRoughDate(date)}>
      <b>{day ? Number(day) : month ? name : year}</b>
      {month && <small>{day ? (past ? `${name} ${year}` : name) : year}</small>}
    </span>
  );
}

export function completionsCard(
  completions: Completion[],
  attempts: Record<number, number>,
  onOpen: (levelId: number) => void,
  onOpenClip: (clip: Clip, list: Clip[]) => void,
): SidePanel | null {
  if (completions.length === 0) return null;
  const videos = completions.flatMap((c) => c.clip ?? []);
  return {
    id: "completions",
    body: <ThreeRows>{completions.map(({ summary: { level, beatenDate }, clip }) => (
      <button key={level.levelId} className="gd-entry" onClick={() => (clip ? onOpenClip(clip, videos) : onOpen(level.levelId))}>
        <DateBlock date={beatenDate!} />
        <span className="gd-side-text">
          <GdName className="gd-side-name" name={level.name} rank={level.aredlRank} />
          {attempts[level.levelId] > 0 && (
            <span className="muted small">
              {attempts[level.levelId].toLocaleString()} {attempts[level.levelId] === 1 ? "attempt" : "attempts"}
            </span>
          )}
        </span>
      </button>
    ))}</ThreeRows>,
  };
}

/** A climb as steps, one for each new best. */
function Steps({ values, width, height, area }: { values: number[]; width: number; height: number; area?: boolean }) {
  const low = Math.max(0, Math.min(...values) - 6);
  const high = Math.max(...values) + 3;
  const x = (i: number) => 3 + (i * (width - 10)) / values.length;
  const y = (n: number) => height - 3 - ((n - low) / (high - low)) * (height - 8);
  const line = values.reduce((path, n, i) => `${path}V${y(n)}H${x(i + 1)}`, `M${x(0)} ${y(values[0])}`);
  return (
    <svg className="gd-steps" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden="true">
      {area && <path d={`${line}V${height}H${x(0)}Z`} className="area" />}
      <path d={line} className="line" />
      <circle cx={x(values.length)} cy={y(values[values.length - 1])} r="3" />
    </svg>
  );
}

const shortDate = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString()
    ? "Today"
    : new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });

export function bestsCard(levels: GdLevelSummary[], rises: GdRise[], onOpen: (levelId: number) => void): SidePanel | null {
  const climbs = levels
    .map(({ level }) => ({ level, rises: rises.filter((r) => r.levelId === level.levelId) }))
    // One best alone is no climb.
    .filter((c) => c.rises.length > 1)
    .sort((a, b) => b.rises[b.rises.length - 1].atMs - a.rises[a.rises.length - 1].atMs);
  if (climbs.length === 0) return null;
  const jump = ({ rises }: (typeof climbs)[number]) => (
    <span className="gd-jump">
      {rises[rises.length - 2].percent}% {"\u2192"} <b>{rises[rises.length - 1].percent}%</b>
    </span>
  );
  const [first, ...rest] = climbs;
  return {
    id: "bests",
    body: (
      <ThreeRows>
        <button className="gd-climb" onClick={() => onOpen(first.level.levelId)}>
          <span className="gd-climb-top">
            <GdName className="gd-side-name" name={first.level.name} rank={first.level.aredlRank} />
            {jump(first)}
          </span>
          <Steps values={first.rises.map((r) => r.percent)} width={310} height={84} area />
          <span className="gd-climb-dates muted small">
            {/* The game's own earlier best has no date. */}
            {/* One date when the climb was all on one day. */}
            <span>
              {shortDate(first.rises.find((r) => r.dated)!.atMs) !== shortDate(first.rises[first.rises.length - 1].atMs) &&
                shortDate(first.rises.find((r) => r.dated)!.atMs)}
            </span>
            <span>{shortDate(first.rises[first.rises.length - 1].atMs)}</span>
          </span>
        </button>
        {rest.map((c) => (
          <button key={c.level.levelId} className="gd-climb mini" onClick={() => onOpen(c.level.levelId)}>
            <GdName className="gd-side-name" name={c.level.name} rank={c.level.aredlRank} />
            <Steps values={c.rises.map((r) => r.percent)} width={64} height={28} />
            {jump(c)}
          </button>
        ))}
      </ThreeRows>
    ),
  };
}

function idleFor(days: number): string {
  if (days < 60) return `${plural(days, "day")} ago`;
  if (days < 730) return `${plural(Math.floor(days / 30.4), "month")} ago`;
  return `${plural(Math.floor(days / 365), "year")} ago`;
}

export function useResumeCard(levels: GdLevelSummary[], marks: GdMark[] | undefined, onOpen: (levelId: number) => void): SidePanel | null {
  const [at, setAt] = useState({ index: 0, step: 0 });
  const now = Date.now();
  // The level's own date knows clips only, and most runs have none. Without the
  // records yet, no level can be called left alone.
  const last = new Map<number, number>();
  for (const m of marks ?? []) if (m.levelId !== null) last.set(m.levelId, Math.max(m.atMs, last.get(m.levelId) ?? 0));
  const idle = (marks ? levels : [])
    .map((l) => ({ ...l, playedMs: Math.max(l.playedMs ?? 0, last.get(l.level.levelId) ?? 0) }))
    .filter((l) => !isBeaten(l) && (l.bestPercent ?? 0) > 0 && l.playedMs > 0 && now - l.playedMs >= IDLE_DAYS * DAY_MS)
    // The one put down last is the easiest to pick up.
    .sort((a, b) => b.playedMs - a.playedMs);
  if (idle.length === 0) return null;
  const index = at.index % idle.length;
  const summary = idle[index];
  const turn = (step: number) => setAt({ index: (index + step + idle.length) % idle.length, step });
  const arrow = (step: number, label: string, path: string) => (
    <button className="gd-card-step" aria-label={label} title={label} disabled={idle.length < 2} onClick={() => turn(step)}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={path} />
      </svg>
    </button>
  );
  return {
    id: "resume",
    tools: (
      <>
        {arrow(-1, "Previous level", "m15 5-7 7 7 7")}
        {arrow(1, "Next level", "m9 5 7 7-7 7")}
      </>
    ),
    body: (
      <Resume
        key={summary.level.levelId}
        summary={summary}
        ago={idleFor(Math.floor((now - summary.playedMs) / DAY_MS))}
        step={at.step}
        onOpen={onOpen}
      />
    ),
  };
}

function Resume({ summary: { level, cover, bestPercent }, ago, step, onOpen }: { summary: GdLevelSummary; ago: string; step: number; onOpen: (levelId: number) => void }) {
  const picture = useLevelPicture(level.levelId);
  const src = picture ?? (picture === null && cover ? fileUrl(cover) : null);
  return (
    <button className="gd-resume" style={{ "--from": `${step * 14}px` } as React.CSSProperties} onClick={() => onOpen(level.levelId)}>
      {src && <img src={src} alt="" draggable={false} />}
      <span className="gd-resume-text">
        <span className="gd-side-text">
          <GdName className="gd-side-name" name={level.name} rank={level.aredlRank} />
          <span>{ago}</span>
        </span>
        <span className="gd-resume-percent">{bestPercent}%</span>
      </span>
    </button>
  );
}
