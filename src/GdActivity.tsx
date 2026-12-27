// The calendar card: the days played in shades of green by attempts, a glow on
// the days a level was beaten, a preview on hover, and a clicked day's view in
// the calendar's place.

import { GdName } from "./GdName";
import { useLevelPicture } from "./gdLevelPictures";
import { useEffect, useState, type PointerEvent, type FocusEvent } from "react";
import { errorMessage, gdSessions, type GdLevelSummary, type GdMark, type GdRecapRun, type GdSession } from "./api";
import { formatDate, formatPlaytime, plural } from "./format";
import type { SidePanel } from "./GdSidePanels";
import { useNotice } from "./Notice";

const MONTH = "gdActivityMonth";

const pad = (n: number) => String(n).padStart(2, "0");
const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
/** The local day, written as a level's beaten date is. */
const dayKey = (d: Date) => `${monthKey(d)}-${pad(d.getDate())}`;

interface Tip {
  day: string;
  edge: number;
  below: boolean;
}
/** One level on one day, its sessions put together. */
interface DayLevel {
  levelId: number | null;
  name: string;
  rank?: number;
  attempts: number;
  /** 0 where the time was not recorded. */
  ms: number;
  /** The furthest run from 0. */
  best: number | null;
  newBestFrom: number | null;
  startRun: GdRecapRun | null;
  beaten: boolean;
}
interface DayFacts {
  /** Beaten first, then by attempts. */
  list: DayLevel[];
  ms: number;
  attempts: number;
}
const dayLabel = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return formatDate(new Date(y, m - 1, d).getTime());
};
const shade = (attempts: number) => (attempts < 200 ? 1 : attempts < 900 ? 2 : 3);

function factsOf(sessions: GdSession[], marks: GdMark[], beaten: GdLevelSummary[], ranks: Map<number, number | undefined>): DayFacts {
  const found = new Map<string, DayLevel>();
  const at = (levelId: number | null, name: string) => {
    const key = levelId === null ? name.toLowerCase() : `${levelId}`;
    let level = found.get(key);
    if (!level) {
      const rank = levelId === null ? undefined : ranks.get(levelId);
      level = { levelId, name, rank, attempts: 0, ms: 0, best: null, newBestFrom: null, startRun: null, beaten: false };
      found.set(key, level);
    }
    return level;
  };
  // Oldest first, so the first new best says where the day started from.
  for (const l of [...sessions].sort((a, b) => a.startMs - b.startMs).flatMap((s) => s.levels)) {
    const level = at(l.levelId, l.name);
    level.attempts += l.attempts;
    level.ms += l.playedMs;
    if (l.best) level.best = Math.max(level.best ?? 0, l.best.to);
    level.newBestFrom ??= l.newBestFrom;
    if (l.startRun && (!level.startRun || l.startRun.to - l.startRun.from > level.startRun.to - level.startRun.from)) level.startRun = l.startRun;
  }
  // A level no session of the day lists: a short stretch isn't a session.
  const listed = new Set(found.keys());
  for (const mark of marks.filter((m) => m.name)) {
    const level = at(mark.levelId, mark.name);
    if (!listed.has(mark.levelId === null ? mark.name.toLowerCase() : `${mark.levelId}`)) level.attempts += mark.attempts;
  }
  for (const l of beaten) at(l.level.levelId, l.level.name).beaten = true;
  return {
    list: [...found.values()].sort((a, b) => Number(b.beaten) - Number(a.beaten) || b.attempts - a.attempts),
    ms: sessions.reduce((sum, s) => sum + s.playedMs, 0),
    attempts: marks.reduce((sum, m) => sum + m.attempts, 0),
  };
}

// The open day stays open on coming back.
let rememberedDay: string | null = null;

function storedMonth(): string | null {
  try {
    return localStorage.getItem(MONTH);
  } catch {
    return null;
  }
}

export function useActivityCard(
  version: number,
  marks: GdMark[] | undefined,
  levels: GdLevelSummary[],
  onOpen: (levelId: number) => void,
): SidePanel | null {
  const [sessions, setSessions] = useState<GdSession[]>([]);
  // Null is the current month, whichever that is by now.
  const [chosen, setChosen] = useState(storedMonth);
  const [day, setDay] = useState(rememberedDay);
  // The day last open stays drawn while its view fades away.
  const [last, setLast] = useState(rememberedDay);
  const [turned, setTurned] = useState(0);
  // The day pointed at. It stays filled while the preview fades out.
  const [tip, setTip] = useState<Tip | null>(null);
  const [tipShown, setTipShown] = useState(false);
  // Today's square lights up after the Today button.
  const [flash, setFlash] = useState(false);
  const notify = useNotice();
  useEffect(() => {
    let current = true;
    gdSessions()
      .then((found) => current && setSessions(found))
      .catch((e) => notify(errorMessage(e), "bad"));
    return () => {
      current = false;
    };
  }, [version, notify]);

  if (!marks) return null;
  const played = new Set(marks.map((m) => dayKey(new Date(m.atMs))));
  const beaten = new Map<string, GdLevelSummary[]>();
  for (const l of levels) {
    if (l.beatenDate?.length === 10) beaten.set(l.beatenDate, [...(beaten.get(l.beatenDate) ?? []), l]);
  }
  const days = [...played, ...beaten.keys()].sort();
  if (days.length === 0) return null;

  const now = new Date();
  const current = monthKey(now);
  const first = days[0].slice(0, 7);
  const month = chosen && chosen >= first && chosen < current ? chosen : current;
  const [year, number] = month.split("-").map(Number);
  const lead = (new Date(year, number - 1, 1).getDay() + 6) % 7;
  const length = new Date(year, number, 0).getDate();
  // Always six weeks, so the card never changes height between months.
  const tail = 42 - lead - length;

  const show = (next: string) => {
    setChosen(next === current ? null : next);
    try {
      if (next === current) localStorage.removeItem(MONTH);
      else localStorage.setItem(MONTH, next);
    } catch {
      // Not saved: this month next time.
    }
  };
  const open = (key: string | null) => {
    setDay((rememberedDay = key));
    setTipShown(false);
    if (!key) return;
    setLast(key);
    // Going back lands on the month of the day that was being looked at.
    if (key.slice(0, 7) !== month) {
      setTurned(0);
      show(key.slice(0, 7));
    }
  };
  const turn = (by: number) => {
    const next = monthKey(new Date(year, number - 1 + by, 1));
    show(next);
    setTurned(by);
    setTipShown(false);
  };
  const ranks = new Map(levels.map((l) => [l.level.levelId, l.level.aredlRank]));
  const attempts = new Map<string, number>();
  for (const m of marks) {
    const key = dayKey(new Date(m.atMs));
    attempts.set(key, (attempts.get(key) ?? 0) + m.attempts);
  }
  const of = (key: string) =>
    factsOf(
      sessions.filter((s) => dayKey(new Date(s.startMs)) === key),
      marks.filter((m) => dayKey(new Date(m.atMs)) === key),
      beaten.get(key) ?? [],
      ranks,
    );
  const point = (key: string) => (e: PointerEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>) => {
    const cell = e.currentTarget;
    // Below the day in the top weeks and above it in the rest, so it stays on the card.
    const below = cell.offsetTop < 70;
    setTip({ day: key, below, edge: below ? cell.offsetTop + cell.offsetHeight + 6 : cell.parentElement!.clientHeight - cell.offsetTop + 6 });
    setTipShown(true);
  };
  const today = () => {
    setTipShown(false);
    setTurned(month === current ? 0 : 1);
    show(current);
    setFlash(true);
  };
  const step = (label: string, path: string, to: string | undefined) => (
    <button className="gd-card-step" aria-label={label} title={label} disabled={!to} onClick={() => to && open(to)}>
      <Line d={path} />
    </button>
  );
  const arrow = (by: number, label: string, path: string, off: boolean) => (
    <button className="gd-card-step" aria-label={label} title={label} disabled={off} onClick={() => turn(by)}>
      <Line d={path} />
    </button>
  );

  const inMonth = (key: string) => key.startsWith(month);
  const playedDays = new Set([...played, ...beaten.keys()].filter(inMonth)).size;
  const wins = [...beaten.keys()].filter(inMonth).length;
  const rows = (lead + length + tail) / 7;

  return {
    id: "activity",
    tools: day ? null : (
      <>
        {arrow(-1, "Earlier month", "m15 5-7 7 7 7", month <= first)}
        <span className="gd-month muted">{new Date(year, number - 1, 1).toLocaleDateString(undefined, { month: "short", year: "numeric" })}</span>
        {arrow(1, "Later month", "m9 5 7 7-7 7", month >= current)}
      </>
    ),
    body: (
      <div className={day ? "gd-cal open" : "gd-cal"}>
        <div className="gd-cal-month" inert={!!day}>
          <div className="gd-week" aria-hidden="true">
            {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
              <span key={i}>{d}</span>
            ))}
          </div>
          <div className="gd-cal-grid" onPointerLeave={() => setTipShown(false)} onBlur={() => setTipShown(false)}>
            <div key={month} className="gd-days" style={{ "--from": `${turned * 14}px`, "--row": rows > 5 ? "28px" : "32px" } as React.CSSProperties}>
              {Array.from({ length: lead }, (_, i) => (
                <i key={`lead${i}`} />
              ))}
              {Array.from({ length }, (_, i) => {
                const key = `${month}-${pad(i + 1)}`;
                const future = key > dayKey(now);
                const active = played.has(key) || beaten.has(key);
                const isToday = key === dayKey(now);
                const what = beaten.has(key) ? ", beat a level, view the day" : active ? ", played, view the day" : future ? "" : ", no activity";
                const classes = [
                  active && `active s${shade(attempts.get(key) ?? 0)}`,
                  beaten.has(key) && "beaten",
                  future && "future",
                  isToday && "today",
                  isToday && flash && "flash",
                ];
                return (
                  <button
                    key={key}
                    className={classes.filter(Boolean).join(" ")}
                    aria-disabled={!active}
                    tabIndex={active ? 0 : -1}
                    aria-label={`${dayLabel(key)}${what}`}
                    onPointerEnter={future ? () => setTipShown(false) : point(key)}
                    onFocus={future ? undefined : point(key)}
                    onClick={active ? () => open(key) : undefined}
                    onAnimationEnd={isToday ? () => setFlash(false) : undefined}
                  >
                    {i + 1}
                  </button>
                );
              })}
              {Array.from({ length: tail }, (_, i) => (
                <i key={`tail${i}`} />
              ))}
            </div>
            {tip && <Preview {...tip} {...of(tip.day)} shown={tipShown} />}
          </div>
          <div className="gd-month-foot">
            <span>
              {plural(playedDays, "day")} played{wins > 0 && ` \u00b7 ${wins} beaten`}
            </span>
            <button className="gd-today" onClick={today}>
              Today
            </button>
          </div>
        </div>
        <div className="gd-day" inert={!day}>
          {last && (
            <>
              <div className="gd-day-head">
                <button className="gd-card-step" aria-label="Back to the calendar" title="Back to the calendar" onClick={() => open(null)}>
                  <Line d="M19 12H5m6-6-6 6 6 6" />
                </button>
                <strong>{dayLabel(last)}</strong>
                {step("Earlier day", "m15 5-7 7 7 7", days.filter((d) => d < last).pop())}
                {step("Later day", "m9 5 7 7-7 7", days.find((d) => d > last))}
              </div>
              <Day key={last} {...of(last)} onOpen={onOpen} />
            </>
          )}
        </div>
      </div>
    ),
  };
}

function Line({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

function Picture({ levelId, className }: { levelId: number | null; className?: string }) {
  const src = useLevelPicture(levelId ?? 0);
  return src ? <img className={className} src={src} alt="" draggable={false} /> : <i className={className} />;
}

/** How far the day took a level, as a figure and a few words. */
function change(l: DayLevel): { value: string; note: string; gain?: boolean } {
  const rose = l.newBestFrom !== null && l.best !== null;
  if (l.beaten) return { value: "Beaten", note: rose && l.newBestFrom! > 0 ? `from ${l.newBestFrom}% to 100%` : "" };
  if (rose) return { value: `${l.best}%`, note: `up from ${l.newBestFrom}%`, gain: true };
  if (l.best !== null) return { value: `${l.best}%`, note: "" };
  if (l.startRun) return { value: `${l.startRun.from}-${l.startRun.to}%`, note: "start position" };
  return { value: "", note: "" };
}

const spent = (l: DayLevel) => [l.attempts > 0 && plural(l.attempts, "attempt"), l.ms >= 60_000 && formatPlaytime(l.ms)].filter(Boolean).join(" \u00b7 ");

/** What a day pointed at holds. */
function Preview({ day, edge, below, shown, list }: Tip & DayFacts & { shown: boolean }) {
  return (
    <div className={shown ? "gd-tip shown" : "gd-tip"} style={{ [below ? "top" : "bottom"]: edge }} role="tooltip">
      <strong>{dayLabel(day)}</strong>
      {list.length === 0 && <span className="muted">No activity on this day</span>}
      {list.slice(0, 2).map((l) => {
        const { value, note, gain } = change(l);
        return (
          <span key={`${l.levelId}-${l.name}`} className="gd-level">
            <Picture levelId={l.levelId} className="gd-level-picture" />
            <span>
              <b>{l.name}</b>
              <small>{note || spent(l) || "Played"}</small>
            </span>
            <span>
              <b className={gain ? "gain" : undefined}>{value}</b>
            </span>
          </span>
        );
      })}
      {list.length > 2 && <span className="muted">and {plural(list.length - 2, "more level")}</span>}
      {list.length > 0 && <span className="gd-tip-hint">Click to see the day</span>}
    </div>
  );
}

/** Only what was recorded of the day, the rest of the levels behind a row. */
function Day({ list, ms, attempts, onOpen }: DayFacts & { onOpen: (levelId: number) => void }) {
  const [all, setAll] = useState(false);
  const won = list.filter((l) => l.beaten);
  const rest = list.filter((l) => !l.beaten);
  const shown = all ? rest : rest.slice(0, Math.max(0, 3 - won.length));
  const open = (levelId: number | null) => (levelId === null ? undefined : () => onOpen(levelId));
  const totals = [ms >= 60_000 && formatPlaytime(ms), attempts > 0 && plural(attempts, "attempt"), list.length > 0 && plural(list.length, "level")];
  return (
    <>
      <p className="gd-day-totals">{totals.filter(Boolean).join(" \u00b7 ") || "Played"}</p>
      <div className="gd-day-scroll">
        {won.map((l) => (
          <button key={`${l.levelId}-${l.name}`} className="gd-day-win" onClick={open(l.levelId)}>
            <Picture levelId={l.levelId} />
            <span>
              <b>
                <GdName name={l.name} rank={l.rank} />
              </b>
              <small>{["Beaten", spent(l)].filter(Boolean).join(" \u00b7 ")}</small>
            </span>
          </button>
        ))}
        {shown.map((l) => {
          const { value, note, gain } = change(l);
          return (
            <button key={`${l.levelId}-${l.name}`} className="gd-level" disabled={l.levelId === null} onClick={open(l.levelId)}>
              <Picture levelId={l.levelId} className="gd-level-picture" />
              <span>
                <b>{l.name}</b>
                <small>{spent(l) || "Played"}</small>
              </span>
              <span>
                <b className={gain ? "gain" : undefined}>{value}</b>
                <small>{note}</small>
              </span>
            </button>
          );
        })}
        {rest.length > shown.length && (
          <button className="gd-day-more" onClick={() => setAll(true)}>
            {plural(rest.length - shown.length, "more level")}
          </button>
        )}
      </div>
    </>
  );
}
