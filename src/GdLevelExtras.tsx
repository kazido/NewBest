import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, gdOpenYoutube, gdSetRating, gdSetThoughts, gdSetYoutube, type GdLevelSummary } from "./api";
import { useNotice } from "./Notice";
import { Select } from "./Select";
import { useDialog } from "./useDialog";

const RATINGS = [{ value: "", label: "–" }, ...Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `${i + 1}/10` }))];

/** How much you enjoyed a level you beat. */
export function GdEnjoyment({ summary, onChange }: { summary: GdLevelSummary; onChange: () => void }) {
  const notify = useNotice();
  return (
    <span className="gd-enjoyment">
      <span className="muted small">Enjoyment</span>
      <Select
        aria-label="Enjoyment"
        value={summary.rating === null ? "" : String(summary.rating)}
        options={RATINGS}
        onChange={(v) =>
          void gdSetRating(summary.level.levelId, v ? Number(v) : null)
            .then(onChange)
            .catch((e) => notify(errorMessage(e), "bad"))
        }
      />
    </span>
  );
}

// One save at a time, so an older text never lands after a newer one.
let saving: Promise<unknown> = Promise.resolve();

/** What you thought of a level you beat. Saved as you type. */
export function GdThoughts({ summary, onChange }: { summary: GdLevelSummary; onChange: () => void }) {
  const notify = useNotice();
  const [text, setText] = useState(summary.thoughts);
  const [open, setOpen] = useState(false);
  const edited = useRef(false);
  const reload = useRef(onChange);
  reload.current = onChange;

  const refresh = () => {
    if (!edited.current) return;
    edited.current = false;
    void saving.then(() => reload.current());
  };
  // Also when the page is left with the box still open.
  useEffect(() => refresh, []);

  function write(next: string) {
    setText(next);
    edited.current = true;
    saving = saving.then(() => gdSetThoughts(summary.level.levelId, next)).catch((e) => notify(errorMessage(e), "bad"));
  }

  return (
    <>
      <button className="gd-thoughts" onClick={() => setOpen(true)}>
        <span className="muted">Thoughts</span>
        {text && <span className="gd-thoughts-preview">{text}</span>}
      </button>
      {open && (
        <ThoughtsDialog
          text={text}
          onWrite={write}
          onClose={() => {
            setOpen(false);
            refresh();
          }}
        />
      )}
    </>
  );
}

function ThoughtsDialog({ text, onWrite, onClose }: { text: string; onWrite: (text: string) => void; onClose: () => void }) {
  const notify = useNotice();
  useDialog(onClose);
  return (
    <div className="modal-back" data-busy onMouseDown={onClose}>
      <div className="modal gd-thoughts-box" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Thoughts</h2>
        <textarea
          autoFocus
          aria-label="Thoughts"
          value={text}
          maxLength={5000}
          onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
          onChange={(e) => onWrite(e.target.value)}
        />
        <div className="modal-actions">
          <button
            disabled={!text}
            onClick={() =>
              void navigator.clipboard
                .writeText(text)
                .then(() => notify("Copied"))
                .catch((e) => notify(errorMessage(e), "bad"))
            }
          >
            Copy
          </button>
          <button className="primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

/** Opens your video of a level. Only there once a link is set. */
export function GdYoutubeButton({ summary }: { summary: GdLevelSummary }) {
  const notify = useNotice();
  return (
    <button
      className="gd-youtube"
      title={`Watch on YouTube\n${summary.youtube}`}
      aria-label="Watch on YouTube"
      onClick={() => gdOpenYoutube(summary.level.levelId).catch((e) => notify(errorMessage(e), "bad"))}
    >
      <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
        <path fillRule="evenodd" d="M5 5h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zm5 3.8v6.4l5.5-3.2z" />
      </svg>
    </button>
  );
}

/** Add, change or remove a level's YouTube link. */
export function GdYoutubeDialog({ summary, onClose, onDone }: { summary: GdLevelSummary; onClose: () => void; onDone: () => void }) {
  const url = summary.youtube ?? "";
  const notify = useNotice();
  const [text, setText] = useState(url);
  useDialog(onClose);

  // A refused link keeps the dialog open, with what was typed.
  const save = (link: string) =>
    gdSetYoutube(summary.level.levelId, link)
      .then(onDone)
      .catch((e) => notify(errorMessage(e), "bad"));

  function submit(e: FormEvent) {
    e.preventDefault();
    void save(text);
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <form className="modal gd-progress" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>YouTube link</h2>
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="https://youtu.be/…" aria-label="YouTube link" maxLength={200} />
        <div className="modal-actions">
          {url && (
            <button type="button" onClick={() => void save("")}>
              Remove
            </button>
          )}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={!text.trim()}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
