import { useState } from "react";
import { useEscapeCloses } from "./useEscapeCloses";

/** A level page's settings button, top right. More settings go in its popup. */
export function GdLevelMenu({
  challenge,
  onChallenge,
  onChangeLevel,
  onProgress,
  onTodo,
}: {
  challenge: boolean;
  onChallenge: (on: boolean) => void;
  /** Missing while the level has no clips to move. */
  onChangeLevel?: () => void;
  /** Missing for a level known only by name. */
  onProgress?: () => void;
  /** Missing once beaten. */
  onTodo?: { listed: boolean; set: (on: boolean) => void };
}) {
  const [open, setOpen] = useState(false);
  useEscapeCloses(open, () => setOpen(false));
  return (
    <div className="filter-wrap gd-level-menu">
      <button className="gd-tool" onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Level settings" title="Level settings">
        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" />
        </svg>
      </button>
      {open && (
        <>
          <div className="filter-back" onMouseDown={() => setOpen(false)} />
          <div className="filter-pop">
            <h4>Level settings</h4>
            <label title="Challenges are listed under the Challenges button">
              <input type="checkbox" checked={challenge} onChange={(e) => onChallenge(e.target.checked)} />
              Challenge
            </label>
            {onTodo && (
              <label>
                <input type="checkbox" checked={onTodo.listed} onChange={(e) => onTodo.set(e.target.checked)} />
                To beat
              </label>
            )}
            {onProgress && (
              <button
                onClick={() => {
                  setOpen(false);
                  onProgress();
                }}
                title="Enter your best without a clip"
              >
                Progress…
              </button>
            )}
            {onChangeLevel && (
              <button
                onClick={() => {
                  setOpen(false);
                  onChangeLevel();
                }}
                title="Move every clip here to another level"
              >
                Change level…
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
