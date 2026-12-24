// The calendar card: the days played, the days a level was beaten, and what is
// known of a day that is clicked.

import { GdName } from "./GdName";
import { useEffect, useState } from "react";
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
  // The day last open stays drawn while its box closes.
  const [last, setLast] = useState(rememberedDay);
  const [turned, setTurned] = useState(0);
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
  const tail = (7 - ((lead + length) % 7)) % 7;

  const open = (key: string | null) => {
    setDay((rememberedDay = key));
    if (key) setLast(key);
  };
  const turn = (by: number) => {
    const next = monthKey(new Date(year, number - 1 + by, 1));
    setChosen(next === current ? null : next);
    setTurned(by);
    open(null);
    try {
      if (next === current) localStorage.removeItem(MONTH);
      else localStorage.setItem(MONTH, next);
    } catch {
      // Not saved: this month next time.
    }
  };
  const arrow = (by: number, label: string, path: string, off: boolean) => (
    <button className="gd-card-step" aria-label={label} title={label} disabled={off} onClick={() => turn(by)}>
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={path} />
      </svg>
    </button>
  );

  return {
    id: "activity",
    tools: (
      <>
        {arrow(-1, "Earlier month", "m15 5-7 7 7 7", month <= first)}
        <span className="gd-month muted">{new Date(year, number - 1, 1).toLocaleDateString(undefined, { month: "short", year: "numeric" })}</span>
        {arrow(1, "Later month", "m9 5 7 7-7 7", month >= current)}
      </>
    ),
    body: (
      <>
        <div className="gd-week" aria-hidden="true">
          {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
            <span key={i}>{d}</span>
          ))}
        </div>
        <div key={month} className="gd-days" style={{ "--from": `${turned * 14}px` } as React.CSSProperties}>
          {Array.from({ length: lead }, (_, i) => (
            <i key={`lead${i}`} />
          ))}
          {Array.from({ length }, (_, i) => {
            const key = `${month}-${pad(i + 1)}`;
            const kind = beaten.has(key) ? "beaten" : played.has(key) ? "played" : key > dayKey(now) ? "future" : "";
            const what = kind === "beaten" ? ", beat a level" : kind === "played" ? ", played" : "";
            return (
              <button
                key={key}
                className={kind}
                disabled={!what}
                aria-pressed={day === key}
                aria-label={`${formatDate(new Date(year, number - 1, i + 1).getTime())}${what}`}
                onClick={() => open(day === key ? null : key)}
              >
                {i + 1}
              </button>
            );
          })}
          {Array.from({ length: tail }, (_, i) => (
            <i key={`tail${i}`} />
          ))}
        </div>
        <div className={day ? "gd-day open" : "gd-day"} inert={!day}>
          <div>
            {last && (
              <Day
                day={last}
                sessions={sessions.filter((s) => dayKey(new Date(s.startMs)) === last).reverse()}
                marks={marks.filter((m) => dayKey(new Date(m.atMs)) === last)}
                beaten={beaten.get(last) ?? []}
                ranks={new Map(levels.map((l) => [l.level.levelId, l.level.aredlRank]))}
                onOpen={onOpen}
                onClose={() => open(null)}
              />
            )}
          </div>
        </div>
      </>
    ),
  };
}

/** Only what was recorded: the day's sessions if it has any, else the levels
 *  something says were played. */
function Day({
  day,
  sessions,
  marks,
  beaten,
  ranks,
  onOpen,
  onClose,
}: {
  day: string;
  sessions: GdSession[];
  marks: GdMark[];
  beaten: GdLevelSummary[];
  ranks: Map<number, number | undefined>;
  onOpen: (levelId: number) => void;
  onClose: () => void;
}) {
  const [y, m, d] = day.split("-").map(Number);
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
  const line = (key: string, levelId: number | null, text: string, value: string) => {
    const name = <GdName name={text} rank={levelId === null ? undefined : ranks.get(levelId)} />;
    return (
    <li key={key}>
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
      <div className="gd-day-head">
        <strong>{formatDate(new Date(y, m - 1, d).getTime())}</strong>
        <button className="gd-card-step" aria-label="Close" title="Close" onClick={onClose}>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      {beaten.length > 0 && <ul className="gd-day-beaten">{beaten.map((l) => line(`${l.level.levelId}`, l.level.levelId, l.level.name, "Beaten"))}</ul>}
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
