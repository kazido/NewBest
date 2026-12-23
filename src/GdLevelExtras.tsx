import { useState, type FormEvent } from "react";
import { errorMessage, gdOpenYoutube, gdSetRating, gdSetYoutube, type GdLevelSummary } from "./api";
import { useNotice } from "./Notice";
import { Select } from "./Select";
import { useDialog } from "./useDialog";

const RATINGS = [{ value: "", label: "–" }, ...Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: `${i + 1}/10` }))];

/** A level page's own facts about it: how much you enjoyed it, and your video. */
export function GdLevelExtras({ summary, onChange }: { summary: GdLevelSummary; onChange: () => void }) {
  const { level, rating, youtube } = summary;
  const notify = useNotice();
  const [editing, setEditing] = useState(false);
  const run = (change: Promise<void>) => change.then(onChange).catch((e) => notify(errorMessage(e), "bad"));

  return (
    <div className="gd-level-extras">
      <span className="muted small">Enjoyment</span>
      <Select
        aria-label="Enjoyment"
        value={rating === null ? "" : String(rating)}
        options={RATINGS}
        onChange={(v) => void run(gdSetRating(level.levelId, v ? Number(v) : null))}
      />
      {youtube ? (
        <>
          <button title={youtube} onClick={() => gdOpenYoutube(level.levelId).catch((e) => notify(errorMessage(e), "bad"))}>
            YouTube ↗
          </button>
          <button className="gd-tool" title="Edit link" aria-label="Edit YouTube link" onClick={() => setEditing(true)}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 20l4-1L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4z" />
            </svg>
          </button>
        </>
      ) : (
        <button onClick={() => setEditing(true)}>Add YouTube link</button>
      )}
      {editing && (
        <YoutubeDialog
          url={youtube}
          onClose={() => setEditing(false)}
          onSave={(url) =>
            gdSetYoutube(level.levelId, url)
              .then(() => {
                setEditing(false);
                onChange();
              })
              // The dialog stays open, with what was typed.
              .catch((e) => notify(errorMessage(e), "bad"))
          }
        />
      )}
    </div>
  );
}

function YoutubeDialog({ url, onSave, onClose }: { url: string; onSave: (url: string) => void; onClose: () => void }) {
  const [text, setText] = useState(url);
  useDialog(onClose);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave(text);
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <form className="modal gd-progress" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>YouTube link</h2>
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="https://youtu.be/…" aria-label="YouTube link" maxLength={200} />
        <div className="modal-actions">
          {url && (
            <button type="button" onClick={() => onSave("")}>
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
