import { useEffect, useRef, useState, type CSSProperties } from "react";
import { errorMessage, gdOpenYoutube, fileUrl, gdSetRating, gdSetThoughts, gdSetYoutube, type GdLevelSummary } from "./api";
import type { Faces } from "./GdDifficulty";
import { formatRoughDate } from "./format";
import { useNotice } from "./Notice";
import { playRatingSound } from "./uiSounds";

/** Under a level page's header: favorite, your video, the day you beat it,
 *  then your rating. The link and thoughts drop down from the three lines. */
export function GdLevelDetails({
  summary,
  faces,
  known,
  beaten,
  onChange,
  onDate,
  onFavorite,
}: {
  summary: GdLevelSummary;
  faces: Faces | null;
  /** A level known only by name takes no video, rating or thoughts. */
  known: boolean;
  beaten: boolean;
  onChange: () => void;
  onDate: () => void;
  /** Missing while there is nothing to mark it by. */
  onFavorite?: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="gd-details">
      <div className="gd-details-row">
        {onFavorite && (
          <button
            className={summary.favorite ? "gd-fav on" : "gd-fav"}
            aria-pressed={summary.favorite}
            aria-label="Favorite"
            title={summary.favorite ? "Remove from favorites" : "Favorite"}
            onClick={() => onFavorite(!summary.favorite)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={STAR} />
            </svg>
          </button>
        )}
        {known && (
          <button
            className={summary.youtube || summary.thoughts ? "gd-more filled" : "gd-more"}
            aria-expanded={open}
            aria-label="YouTube link and thoughts"
            title="YouTube link and thoughts"
            onClick={() => setOpen(!open)}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M5 7h14M5 12h14M5 17h14" />
            </svg>
          </button>
        )}
      </div>
      {known && (
        <div className={open ? "gd-drop open" : "gd-drop"} inert={!open}>
          <div>
            <div className="gd-notes">
              <Youtube summary={summary} onChange={onChange} />
              <Thoughts summary={summary} onChange={onChange} />
            </div>
          </div>
        </div>
      )}
      {known && beaten && (
        <div className="gd-notes">
          <Stars summary={summary} faces={faces} onChange={onChange} />
        </div>
      )}
      {beaten && (
        <div className="gd-date-corner">
          <span className="gd-detail-name">Completed</span>
          <button className="gd-beaten" onClick={onDate} title="Change the date">
            {summary.beatenDate ? formatRoughDate(summary.beatenDate) : "Add completion date"}
          </button>
        </div>
      )}
    </div>
  );
}

const STAR = "M12 2l2.9 6.3 6.9.8-5.1 4.7 1.4 6.8L12 17.2l-6.1 3.4 1.4-6.8L2.2 9.1l6.9-.8z";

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
    <div className="gd-youtube-field">
      <label className="gd-hidden" htmlFor="gd-youtube">YouTube link</label>
      <div className="gd-youtube-line">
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
/** A bevelled star for a computer without the game's pictures. */
function ShadedStar() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={STAR} fill="#ff9f00" stroke="#000" strokeWidth="2" strokeLinejoin="round" paintOrder="stroke" />
      <path d="M12 2l2.9 6.3 6.9.7H2.200l6.9-.7z" fill="#fff34a" />
      <path d="M12 5.2l1.9 4.6 4.8.4-3.6 3.2 1.1 4.8-4.2-2.5-4.2 2.5 1.1-4.8-3.6-3.2 4.8-.4z" fill="#ffd21f" />
    </svg>
  );
}

function Stars({ summary, faces, onChange }: { summary: GdLevelSummary; faces: Faces | null; onChange: () => void }) {
  // The game's own embossed star, from the installed copy; ours without it.
  const art = faces?.["Big Star"];
  const notify = useNotice();
  const [rating, setRating] = useState(summary.rating);
  // Counts the clicks, so each one plays the animation anew.
  const [burst, setBurst] = useState(0);
  useEffect(() => setRating(summary.rating), [summary.rating]);

  function rate(n: number) {
    const next = rating === n ? null : n;
    setRating(next);
    setBurst(burst + 1);
    if (next !== null) playRatingSound(next);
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
      <span className="gd-detail-name">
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
              {art ? <img src={fileUrl(art)} alt="" draggable={false} /> : <ShadedStar />}
              {pop && i + 1 === rating && (
                <span className="gd-burst" aria-hidden="true">
                  {Array.from({ length: 8 }, (_, k) => (
                    <i key={k} style={{ "--a": `${k * 45 + 22}deg` } as CSSProperties} />
                  ))}
                </span>
              )}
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
  // Remembered for each level.
  const foldKey = `gd-thoughts-folded:${summary.level.levelId}`;
  const [folded, setFolded] = useState(() => localStorage.getItem(foldKey) === "on");
  function fold() {
    if (folded) localStorage.removeItem(foldKey);
    else localStorage.setItem(foldKey, "on");
    setFolded(!folded);
  }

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
      <span className="gd-detail-name">
        <label htmlFor="gd-thoughts">Thoughts</label>
        <button className="gd-fold" aria-expanded={!folded} aria-label={folded ? "Show all of it" : "Fold"} title={folded ? "Show all of it" : "Fold"} onClick={fold}>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </span>
      <div className={folded ? "gd-thoughts-field folded" : "gd-thoughts-field"}>
      <textarea
        id="gd-thoughts"
        value={text}
        maxLength={5000}
        placeholder="What did you think of it?"
        data-busy={typing || undefined}
        onFocus={() => {
          setTyping(true);
          if (folded) fold();
        }}
        onBlur={(e) => {
          e.target.scrollTop = 0;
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
