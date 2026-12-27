// The calendar card: the days played, a spark on the days a level was beaten,
// a preview on hover, and a clicked day's view in the calendar's place.

import { GdName } from "./GdName";
import { useEffect, useState, type PointerEvent, type FocusEvent } from "react";
import { errorMessage, gdSessions, type GdLevelSummary, type GdMark, type GdSession } from "./api";
import { formatDate, formatPlaytime, plural } from "./format";
import type { SidePanel } from "./GdSidePanels";
import { useNotice } from "./Notice";

const MONTH = "gdActivityMonth";

const pad = (n: number) => String(n).padStart(2, "0");
const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
/** The local day, written as a level's beaten date is. */
const dayKey = (d: Date) => `${monthKey(d)}-${pad(d.getDate())}`;
const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

const TIP_WIDTH = 190;
interface Tip {
  day: string;
  left: number;
  edge: number;
  below: boolean;
}
interface DayFacts {
  sessions: GdSession[];
  marks: GdMark[];
  beaten: GdLevelSummary[];
}
const dayLabel = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return formatDate(new Date(y, m - 1, d).getTime());
};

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
  const of = (key: string): DayFacts => ({
    sessions: sessions.filter((s) => dayKey(new Date(s.startMs)) === key).reverse(),
    marks: marks.filter((m) => dayKey(new Date(m.atMs)) === key),
    beaten: beaten.get(key) ?? [],
  });
  const point = (key: string) => (e: PointerEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>) => {
    const cell = e.currentTarget;
    const width = cell.parentElement!.clientWidth;
    const left = Math.max(0, Math.min(cell.offsetLeft + cell.offsetWidth / 2 - TIP_WIDTH / 2, width - TIP_WIDTH));
    // Above the day, or below it in the top weeks, so it stays on the card.
    const below = cell.offsetTop < 80;
    setTip({ day: key, left, edge: below ? cell.offsetTop + cell.offsetHeight + 6 : cell.parentElement!.clientHeight - cell.offsetTop + 6, below });
    setTipShown(true);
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
            <div key={month} className="gd-days" style={{ "--from": `${turned * 14}px` } as React.CSSProperties}>
              {Array.from({ length: lead }, (_, i) => (
                <i key={`lead${i}`} />
              ))}
              {Array.from({ length }, (_, i) => {
                const key = `${month}-${pad(i + 1)}`;
                const future = key > dayKey(now);
                const active = played.has(key) || beaten.has(key);
                const kind = beaten.has(key) ? "active beaten" : active ? "active" : future ? "future" : "";
                const what = beaten.has(key) ? ", beat a level, view the day" : active ? ", played, view the day" : future ? "" : ", no activity";
                return (
                  <button
                    key={key}
                    className={kind}
                    aria-disabled={!active}
                    tabIndex={active ? 0 : -1}
                    aria-label={`${formatDate(new Date(year, number - 1, i + 1).getTime())}${what}`}
                    onPointerEnter={future ? () => setTipShown(false) : point(key)}
                    onFocus={future ? undefined : point(key)}
                    onClick={active ? () => open(key) : undefined}
                  >
                    {i + 1}
                    {beaten.has(key) && <Spark />}
                  </button>
                );
              })}
              {Array.from({ length: tail }, (_, i) => (
                <i key={`tail${i}`} />
              ))}
            </div>
            {tip && <Preview {...tip} {...of(tip.day)} shown={tipShown} />}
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
              <div key={last} className="gd-day-scroll">
                <Day {...of(last)} ranks={new Map(levels.map((l) => [l.level.levelId, l.level.aredlRank]))} onOpen={onOpen} />
              </div>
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

/** Marks a day a level was beaten. */
function Spark() {
  return (
    <svg className="gd-spark" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 0c1.3 7.2 4.8 10.7 12 12-7.2 1.3-10.7 4.8-12 12-1.3-7.2-4.8-10.7-12-12C7.2 10.7 10.7 7.2 12 0Z" />
    </svg>
  );
}

/** What a day pointed at holds: what was beaten, else how far the levels got. */
function Preview({ day, left, edge, below, shown, sessions, marks, beaten }: Tip & DayFacts & { shown: boolean }) {
  const active = beaten.length + sessions.length + marks.length > 0;
  // The furthest run of each level that day, furthest first.
  const runs = new Map<string, { name: string; to: number; rose: boolean }>();
  for (const l of sessions.flatMap((s) => s.levels)) {
    const key = l.name.toLowerCase();
    if (l.best && l.best.to > (runs.get(key)?.to ?? -1)) runs.set(key, { name: l.name, to: l.best.to, rose: l.newBestFrom !== null });
  }
  const lines: [string, string][] = beaten.length
    ? beaten.map((l) => [l.level.name, "Beaten"])
    : runs.size
      ? [...runs.values()].sort((a, b) => b.to - a.to).map((r) => [r.name, r.rose ? `New best ${r.to}%` : `Best ${r.to}%`])
      : [...new Set(marks.map((m) => m.name).filter(Boolean))].map((name) => [name, "Played"]);
  return (
    <div className={shown ? "gd-tip shown" : "gd-tip"} style={{ left, width: TIP_WIDTH, [below ? "top" : "bottom"]: edge }} role="tooltip">
      <strong>{dayLabel(day)}</strong>
      {!active && <span className="muted">No activity on this day</span>}
      {lines.slice(0, 3).map(([name, value]) => (
        <span key={name} className="gd-tip-line">
          <span>{name}</span>
          <span className={value === "Beaten" ? "gd-tip-beaten" : "muted"}>{value}</span>
        </span>
      ))}
      {lines.length > 3 && <span className="muted">and {lines.length - 3} more</span>}
      {active && <span className="gd-tip-hint">Click to view</span>}
    </div>
  );
}

/** Only what was recorded: the day's sessions if it has any, else the levels
 *  something says were played. */
function Day({
  sessions,
  marks,
  beaten,
  ranks,
  onOpen,
}: DayFacts & {
  ranks: Map<number, number | undefined>;
  onOpen: (levelId: number) => void;
}) {
  // One line per level.
  const levels = new Map<string, { levelId: number | null; name: string; attempts: number }>();
  // A level none of the day's sessions lists: a short stretch isn't a session.
  const listed = (mark: GdMark) =>
    sessions.some((s) =>
      s.levels.some((l) => (mark.levelId !== null ? l.levelId === mark.levelId : l.name.toLowerCase() === mark.name.toLowerCase())),
    );
  for (const mark of marks.filter((mark) => mark.name && !listed(mark))) {
    const key = `${mark.levelId}-${mark.name.toLowerCase()}`;
    const found = levels.get(key) ?? { levelId: mark.levelId, name: mark.name, attempts: 0 };
    found.attempts += mark.attempts;
    levels.set(key, found);
  }
  const line = (key: string, levelId: number | null, text: string, value: string, spark?: boolean) => {
    const name = <GdName name={text} rank={levelId === null ? undefined : ranks.get(levelId)} />;
    return (
    <li key={key}>
      {spark && <Spark />}
      {levelId !== null ? (
        <button onClick={() => onOpen(levelId)}>{name}</button>
      ) : (
        <span>{name}</span>
      )}
      <span className="muted small">{value}</span>
    </li>
    );
  };
  return (
    <>
      {beaten.length > 0 && <ul className="gd-day-beaten">{beaten.map((l) => line(`${l.level.levelId}`, l.level.levelId, l.level.name, "Beaten", true))}</ul>}
      {sessions.map((s) => (
        <div key={s.startMs} className="gd-day-session">
          <div>
            <strong>{time(s.startMs)}</strong>
            <span className="muted small">
              {formatPlaytime(s.playedMs)} {"\u00b7"} {plural(s.attempts, "attempt")}
            </span>
          </div>
          <ul>
            {s.levels.map((l) =>
              line(
                `${l.levelId}-${l.name}`,
                l.levelId,
                l.name,
                l.newBestFrom !== null && l.best ? `New best ${l.best.to}%` : l.best ? `Best ${l.best.to}%` : plural(l.attempts, "attempt"),
              ),
            )}
          </ul>
        </div>
      ))}
      {sessions.length + beaten.length + levels.size === 0 && <p className="muted small">Played</p>}
      {levels.size > 0 && (
        <ul>{[...levels].map(([key, l]) => line(key, l.levelId, l.name, l.attempts > 0 ? plural(l.attempts, "attempt") : ""))}</ul>
      )}
    </>
  );
}
