import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { errorMessage, gdOpenYoutube, gdSetRating, gdSetThoughts, gdSetYoutube, type GdLevelSummary } from "./api";
import { formatRoughDate } from "./format";
import { useNotice } from "./Notice";

/** A level page's sidebar: its buttons, your video, rating, thoughts and the
 *  day you beat it. */
export function GdLevelSide({
  summary,
  known,
  beaten,
  menu,
  onChange,
  onAddVideo,
  onDate,
}: {
  summary: GdLevelSummary;
  /** A level known only by name takes no video, rating or thoughts. */
  known: boolean;
  beaten: boolean;
  menu: ReactNode;
  onChange: () => void;
  onAddVideo: () => void;
  onDate: () => void;
}) {
  return (
    <aside className="gd-aside">
      <div className="gd-aside-tools">
        <button className="gd-tool" onClick={onAddVideo}>Add video</button>
        {menu}
      </div>
      {known && <Youtube summary={summary} onChange={onChange} />}
      {known && (
        <div className="gd-aside-notes">
          {beaten && <Stars summary={summary} onChange={onChange} />}
          <Thoughts summary={summary} onChange={onChange} />
        </div>
      )}
      {beaten && (
        <div className="gd-aside-date">
          <span className="gd-aside-name">Completed</span>
          <button className="gd-beaten" onClick={onDate} title="Change the date">
            {summary.beatenDate ? formatRoughDate(summary.beatenDate) : "Add completion date"}
          </button>
        </div>
      )}
    </aside>
  );
}

// One save at a time, so an older text never lands after a newer one.
let saving: Promise<unknown> = Promise.resolve();

/** Saved on Enter, and on leaving the field or the page. */
function Youtube({ summary, onChange }: { summary: GdLevelSummary; onChange: () => void }) {
  const saved = summary.youtube ?? "";
  const id = summary.level.levelId;
  const notify = useNotice();
  const [text, setText] = useState(saved);
  const typed = useRef(text);
  typed.current = text;
  const sent = useRef(saved);
  // A refused link stays in the field, to be put right.
  const save = () => {
    const link = typed.current.trim();
    if (link === sent.current) return;
    const before = sent.current;
    sent.current = link;
    saving = saving
      .then(() => gdSetYoutube(id, link))
      .then(onChange)
      .catch((e) => {
        sent.current = before;
        notify(errorMessage(e), "bad");
      });
  };
  useEffect(() => save, []);
  return (
    <div className="gd-aside-youtube">
      <label className="gd-aside-name" htmlFor="gd-youtube">YouTube link</label>
      <div className="gd-aside-link">
        <input
          id="gd-youtube"
          value={text}
          maxLength={200}
          placeholder="https://youtu.be/…"
          onChange={(e) => setText(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => e.key === "Enter" && save()}
        />
        {saved && (
          <button title={`Watch on YouTube\n${saved}`} onClick={() => gdOpenYoutube(id).catch((e) => notify(errorMessage(e), "bad"))}>
            Open
          </button>
        )}
      </div>
    </div>
  );
}

/** How much you enjoyed it, 1 to 10. The same star again takes it off. */
function Stars({ summary, onChange }: { summary: GdLevelSummary; onChange: () => void }) {
  const notify = useNotice();
  const [rating, setRating] = useState(summary.rating);
  // Counts the clicks, so each one plays the animation anew.
  const [burst, setBurst] = useState(0);
  useEffect(() => setRating(summary.rating), [summary.rating]);

  function rate(n: number) {
    const next = rating === n ? null : n;
    setRating(next);
    setBurst(burst + 1);
    saving = saving
      .then(() => gdSetRating(summary.level.levelId, next))
      .then(onChange)
      .catch((e) => {
        setRating(summary.rating);
        notify(errorMessage(e), "bad");
      });
  }

  return (
    <div>
      <span className="gd-aside-name">
        Enjoyment
        {rating !== null && <b>{rating}/10</b>}
      </span>
      <div className="gd-stars" role="group" aria-label="Enjoyment">
        {Array.from({ length: 10 }, (_, i) => {
          const on = rating !== null && i < rating;
          const pop = on && burst > 0;
          return (
            <button
              key={`${i}-${pop ? burst : 0}`}
              className={["gd-star", on && "on", pop && "pop", pop && i + 1 === rating && "last"].filter(Boolean).join(" ")}
              style={{ "--i": i } as CSSProperties}
              aria-label={`${i + 1} of 10`}
              aria-pressed={rating === i + 1}
              // A new key makes a new button, so keep the keyboard on it.
              ref={(el) => void (pop && i + 1 === rating && el?.focus({ preventScroll: true }))}
              onClick={() => rate(i + 1)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.2l-6.1 3.4 1.4-6.8L2.2 9.1l6.9-.8z" />
              </svg>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** What you think of a level. Saved as you type. */
function Thoughts({ summary, onChange }: { summary: GdLevelSummary; onChange: () => void }) {
  const notify = useNotice();
  const [text, setText] = useState(summary.thoughts);
  const [typing, setTyping] = useState(false);
  const edited = useRef(false);
  const reload = useRef(onChange);
  reload.current = onChange;

  const refresh = () => {
    if (!edited.current) return;
    edited.current = false;
    void saving.then(() => reload.current());
  };
  // The icon turns into a tick for a moment.
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    void navigator.clipboard
      .writeText(text)
      .then(() => setCopied(true))
      .catch((e) => notify(errorMessage(e), "bad"));

  // Also when the page is left while typing.
  useEffect(() => refresh, []);

  function write(next: string) {
    setText(next);
    edited.current = true;
    saving = saving.then(() => gdSetThoughts(summary.level.levelId, next)).catch((e) => notify(errorMessage(e), "bad"));
  }

  return (
    <div>
      <label className="gd-aside-name" htmlFor="gd-thoughts">Thoughts</label>
      <div className="gd-thoughts-field">
      <textarea
        id="gd-thoughts"
        value={text}
        maxLength={5000}
        placeholder="What did you think of it?"
        data-busy={typing || undefined}
        onFocus={() => setTyping(true)}
        onBlur={() => {
          setTyping(false);
          refresh();
        }}
        onChange={(e) => write(e.target.value)}
      />
        {text && (
          <button className="gd-copy" aria-label={copied ? "Copied" : "Copy"} title={copied ? "Copied" : "Copy"} onClick={copy}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {copied ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M9 9h11v11H9zM5 15H4V4h11v1" />}
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}
