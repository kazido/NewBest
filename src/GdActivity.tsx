// The calendar card: a square for each day, brighter the more attempts it had,
// a glow on the days a level was beaten, a small note under the pointed day, and
// the last session on a line below. A day or that line opens a window.

import { GdName } from "./GdName";
import { useLevelPicture } from "./gdLevelPictures";
import { useEffect, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { errorMessage, gdSessions, type GdLevelSummary, type GdMark, type GdRecapRun, type GdSession } from "./api";
import { formatDate, formatPlaytime, plural } from "./format";
import type { SidePanel } from "./GdSidePanels";
import { useNotice } from "./Notice";
import { useDialog } from "./useDialog";

const MONTH = "gdActivityMonth";
const VIEW = "gdActivityView";
/** How many weeks the longer stretch shows at once. */
const WEEKS = 13;

const pad = (n: number) => String(n).padStart(2, "0");
const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
/** The local day, written as a level's beaten date is. */
const dayKey = (d: Date) => `${monthKey(d)}-${pad(d.getDate())}`;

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
const shade = (attempts: number) => (attempts < 100 ? 1 : attempts < 600 ? 2 : attempts < 1400 ? 3 : 4);
const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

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

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function keep(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Not saved: the usual choice next time.
  }
}

/** A day, or the last session. */
type Shown = { day: string } | "last" | null;

export function useActivityCard(
  version: number,
  marks: GdMark[] | undefined,
  levels: GdLevelSummary[],
  onOpen: (levelId: number) => void,
): SidePanel | null {
  const [sessions, setSessions] = useState<GdSession[]>([]);
  const [weeks, setWeeks] = useState(() => stored(VIEW) === "weeks");
  // Null is the current month, whichever that is by now.
  const [chosen, setChosen] = useState(() => stored(MONTH));
  // Stretches of weeks before the current one.
  const [back, setBack] = useState(0);
  const [turned, setTurned] = useState(0);
  // The pointed day, and where its square is across the month.
  const [pointed, setPointed] = useState<{ day: string; x: number; width: number } | null>(null);
  // The note keeps its words while it fades.
  const [noted, setNoted] = useState(pointed);
  const [shown, setShown] = useState<Shown>(null);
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
  const attempts = new Map<string, number>();
  // A mark with no name is playtime alone, which counts only as part of a session.
  for (const m of marks.filter((m) => m.name)) {
    const key = dayKey(new Date(m.atMs));
    attempts.set(key, (attempts.get(key) ?? 0) + m.attempts);
  }
  const beaten = new Map<string, GdLevelSummary[]>();
  for (const l of levels) {
    if (l.beatenDate?.length === 10) beaten.set(l.beatenDate, [...(beaten.get(l.beatenDate) ?? []), l]);
  }
  const days = [...new Set([...attempts.keys(), ...beaten.keys(), ...sessions.map((s) => dayKey(new Date(s.startMs)))])].sort();
  if (days.length === 0) return null;

  const now = new Date();
  const today = dayKey(now);
  const current = monthKey(now);
  const first = days[0].slice(0, 7);
  const month = chosen && chosen >= first && chosen < current ? chosen : current;
  const [year, number] = month.split("-").map(Number);
  const lead = (new Date(year, number - 1, 1).getDay() + 6) % 7;
  const length = new Date(year, number, 0).getDate();
  const monday = now.getDate() - ((now.getDay() + 6) % 7);
  /** The nth day of the weeks shown, counting from their first Monday. */
  const nth = (i: number) => new Date(now.getFullYear(), now.getMonth(), monday - 7 * (WEEKS - 1 + back * WEEKS) + i);

  const ranks = new Map(levels.map((l) => [l.level.levelId, l.level.aredlRank]));
  const of = (key: string) =>
    factsOf(
      sessions.filter((s) => dayKey(new Date(s.startMs)) === key),
      marks.filter((m) => dayKey(new Date(m.atMs)) === key),
      beaten.get(key) ?? [],
      ranks,
    );

  const showMonth = (next: string) => {
    setChosen(next === current ? null : next);
    keep(MONTH, next === current ? null : next);
  };
  const turn = (by: number) => {
    if (weeks) setBack((n) => n - by);
    else showMonth(monthKey(new Date(year, number - 1 + by, 1)));
    setTurned(by);
    setPointed(null);
  };
  const toToday = () => {
    setTurned(1);
    setBack(0);
    showMonth(current);
  };
  const view = (next: boolean) => {
    setWeeks(next);
    keep(VIEW, next ? "weeks" : null);
    setTurned(0);
    setPointed(null);
  };
  const away = weeks ? back > 0 : month !== current;

  const square = (date: Date, place?: CSSProperties) => {
    const key = dayKey(date);
    const future = key > today;
    const active = days.includes(key);
    const classes = [active && `active s${shade(attempts.get(key) ?? 0)}`, beaten.has(key) && "beaten", future && "future", key === today && "today"];
    const what = beaten.has(key) ? ", beat a level" : active ? `, ${plural(attempts.get(key) ?? 0, "attempt")}` : future ? "" : ", no activity";
    const point = (button: HTMLElement) => {
      const frame = button.closest<HTMLElement>(".gd-cal-frame")!;
      // Offsets, which a lifted or tilted card does not scale.
      const next = { day: key, x: button.offsetLeft + button.offsetWidth / 2, width: frame.offsetWidth };
      setPointed(next);
      setNoted(next);
    };
    return (
      <button
        key={key}
        className={classes.filter(Boolean).join(" ")}
        style={place}
        aria-disabled={!active}
        tabIndex={active ? 0 : -1}
        aria-label={`${dayLabel(key)}${what}`}
        onPointerEnter={(e) => (future ? setPointed(null) : point(e.currentTarget))}
        onFocus={(e) => !future && e.currentTarget.matches(":focus-visible") && point(e.currentTarget)}
        onBlur={() => setPointed(null)}
        onClick={active ? () => (setPointed(null), setShown({ day: key })) : undefined}
      />
    );
  };

  const latest = sessions[0];
  const bests = latest?.levels.filter((l) => l.newBestFrom !== null).length ?? 0;
  const arrow = (by: number, label: string, path: string, off: boolean) => (
    <button className="gd-card-step" aria-label={label} title={label} disabled={off} onClick={() => turn(by)}>
      <Line d={path} />
    </button>
  );
  const shortMonth = (d: Date) => d.toLocaleDateString(undefined, { month: "short" });

  const end = back ? nth(WEEKS * 7 - 1) : now;
  const range = `${shortMonth(nth(0))} \u2013 ${shortMonth(end)}${end.getFullYear() === now.getFullYear() ? "" : ` ${end.getFullYear()}`}`;
  const close = () => setShown(null);
  const openLevel = (levelId: number) => {
    close();
    onOpen(levelId);
  };
  let dialog = null;
  if (shown === "last" && latest) {
    const ids = new Set(latest.levels.map((l) => l.levelId));
    // It may have run past midnight.
    const lasted = new Set([latest.startMs, latest.endMs].map((ms) => dayKey(new Date(ms))));
    const won = [...lasted].flatMap((day) => beaten.get(day) ?? []).filter((l) => ids.has(l.level.levelId));
    dialog = (
      <DayWindow
        title="Last session"
        sub={`${dayLabel(dayKey(new Date(latest.startMs)))}, ${time(latest.startMs)} \u2013 ${time(latest.endMs)}`}
        {...factsOf([latest], [], won, ranks)}
        attempts={latest.attempts}
        onOpen={openLevel}
        onClose={close}
      />
    );
  } else if (shown && shown !== "last") {
    const earlier = days.filter((d) => d < shown.day).pop();
    const later = days.find((d) => d > shown.day);
    dialog = (
      <DayWindow
        title={dayLabel(shown.day)}
        {...of(shown.day)}
        steps={{ earlier: earlier ? () => setShown({ day: earlier }) : undefined, later: later ? () => setShown({ day: later }) : undefined }}
        onOpen={openLevel}
        onClose={close}
      />
    );
  }

  const noteOf = noted && of(noted.day);
  const NOTE = 210;

  return {
    id: "activity",
    tools: (
      <>
        {arrow(-1, weeks ? "Earlier weeks" : "Earlier month", "m15 5-7 7 7 7", weeks ? dayKey(nth(0)) <= days[0] : month <= first)}
        <span className="gd-month muted">
          {weeks ? range : new Date(year, number - 1, 1).toLocaleDateString(undefined, { month: "short", year: "numeric" })}
        </span>
        {arrow(1, weeks ? "Later weeks" : "Later month", "m9 5 7 7-7 7", weeks ? back === 0 : month >= current)}
      </>
    ),
    body: (
      <div className="gd-cal">
        <div className="gd-cal-area">
          <div className="gd-cal-frame" onPointerLeave={() => setPointed(null)}>
            {weeks ? (
              <div key={`w${back}`} className="gd-days weeks" style={{ "--from": `${turned * 14}px` } as CSSProperties}>
                {["Mon", "", "Wed", "", "Fri", "", "Sun"].map((d, i) => (
                  <span key={i} className="gd-weekday" style={{ gridColumn: 1, gridRow: i + 2 }} aria-hidden="true">
                    {d}
                  </span>
                ))}
                {Array.from({ length: WEEKS }, (_, w) => {
                  // A month is named over the week that holds most of its first days.
                  const month = shortMonth(nth(w * 7 + 3));
                  return (
                    // The first is left out where the next would be written right beside it.
                    (w === 0 ? month === shortMonth(nth(10)) : month !== shortMonth(nth(w * 7 - 4))) && (
                      <span key={w} className="gd-week-month" style={{ gridColumn: w + 2, gridRow: 1 }} aria-hidden="true">
                        {month}
                      </span>
                    )
                  );
                })}
                {Array.from({ length: WEEKS * 7 }, (_, i) => square(nth(i), { gridColumn: Math.floor(i / 7) + 2, gridRow: (i % 7) + 2 }))}
              </div>
            ) : (
              <div key={month} className="gd-days" style={{ "--from": `${turned * 14}px` } as CSSProperties}>
                {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
                  <span key={i} className="gd-weekday" aria-hidden="true">
                    {d}
                  </span>
                ))}
                {Array.from({ length: lead }, (_, i) => (
                  <i key={`lead${i}`} />
                ))}
                {Array.from({ length }, (_, i) => square(new Date(year, number - 1, i + 1)))}
              </div>
            )}
            {noted && noteOf && (
              <div
                className={pointed ? "gd-day-note on" : "gd-day-note"}
                style={{ width: NOTE, left: Math.max(0, Math.min(noted.width - NOTE, noted.x - NOTE / 2)), "--point": `${noted.x - Math.max(0, Math.min(noted.width - NOTE, noted.x - NOTE / 2))}px` } as CSSProperties}
                aria-hidden="true"
              >
                <Note day={noted.day} {...noteOf} />
              </div>
            )}
          </div>
        </div>
        <div className="gd-cal-tools">
          <div className="gd-cal-view" role="group" aria-label="Calendar layout">
            <button aria-pressed={!weeks} onClick={() => view(false)}>
              Month
            </button>
            <button aria-pressed={weeks} onClick={() => view(true)}>
              Weeks
            </button>
          </div>
          <button className={away ? "gd-today" : "gd-today off"} onClick={toToday} disabled={!away}>
            Today
          </button>
        </div>
        {latest && (
          <button className="gd-last" onClick={() => setShown("last")}>
            <span>
              <b>Last session</b>
              <small>
                {[dayLabel(dayKey(new Date(latest.startMs))), formatPlaytime(latest.playedMs), plural(latest.attempts, "attempt")].join(" \u00b7 ")}
              </small>
            </span>
            {bests > 0 && <em>{plural(bests, "new best")}</em>}
            <Line d="m9 5 7 7-7 7" />
          </button>
        )}
        {/* On the page itself: the card would cut it off. */}
        {dialog && createPortal(dialog, document.body)}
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

function Picture({ levelId }: { levelId: number | null }) {
  const src = useLevelPicture(levelId ?? 0);
  return src ? <img src={src} alt="" draggable={false} /> : null;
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

/** A day in a few words: its totals and two of its levels. */
function Note({ day, list, ms, attempts }: DayFacts & { day: string }) {
  const totals = [attempts > 0 && plural(attempts, "attempt"), ms >= 60_000 && formatPlaytime(ms)].filter(Boolean).join(" \u00b7 ");
  const won = list.filter((l) => l.beaten);
  const named = won.length > 0 ? won : list;
  return (
    <>
      <b>{dayLabel(day)}</b>
      <span>{totals || (list.length > 0 ? "Played" : "Nothing recorded")}</span>
      {named.length > 0 && (
        <span>
          {won.length > 0 && "Beat "}
          {named.slice(0, 2).map((l) => l.name).join(", ")}
          {named.length > 2 && ` +${named.length - 2}`}
        </span>
      )}
    </>
  );
}

/** Only what was recorded of the day or session, a picture for each level. */
function DayWindow({
  title,
  sub,
  list,
  ms,
  attempts,
  steps,
  onOpen,
  onClose,
}: DayFacts & { title: string; sub?: string; steps?: { earlier?: () => void; later?: () => void }; onOpen: (levelId: number) => void; onClose: () => void }) {
  useDialog(onClose);
  const step = (label: string, path: string, go?: () => void) => (
    <button className="gd-card-step" aria-label={label} title={label} disabled={!go} onClick={go}>
      <Line d={path} />
    </button>
  );
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal gd-day-window" role="dialog" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <header>
          <div className="gd-day-steps">
            {steps && step("Earlier day", "m15 5-7 7 7 7", steps.earlier)}
            {steps && step("Later day", "m9 5 7 7-7 7", steps.later)}
          </div>
          <div className="gd-day-title">
            <h2>{title}</h2>
            {sub && <span className="muted small">{sub}</span>}
          </div>
          <div className="gd-day-close">{step("Close", "M6 6l12 12M18 6 6 18", onClose)}</div>
        </header>
        <dl className="gd-day-totals">
          <Total label="Playtime" value={ms >= 60_000 ? formatPlaytime(ms) : "\u2013"} />
          <Total label="Attempts" value={attempts > 0 ? attempts.toLocaleString() : "\u2013"} />
          <Total label={list.length === 1 ? "Level" : "Levels"} value={String(list.length)} />
        </dl>
        <div className="gd-tiles">
          {list.map((l) => {
            const { value, note, gain } = change(l);
            return (
              <button key={`${l.levelId}-${l.name}`} className="gd-tile" disabled={l.levelId === null} onClick={() => l.levelId !== null && onOpen(l.levelId)}>
                <Picture levelId={l.levelId} />
                <span>
                  <span>
                    <b>
                      <GdName name={l.name} rank={l.rank} />
                    </b>
                    <small>{spent(l) || "Played"}</small>
                  </span>
                  <span>
                    <b className={gain ? "gain" : undefined}>{value}</b>
                    <small>{note}</small>
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
