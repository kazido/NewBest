import { useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage, gdSearch, type GdLevel } from "./api";
import { Difficulty, type Faces } from "./GdDifficulty";

/** Find any level online by name or ID, and pick one. */
export function GdLevelSearch({
  name,
  faces,
  onPick,
  onClose,
}: {
  /** What was already typed: searched for straight away. */
  name: string;
  faces: Faces | null;
  onPick: (level: GdLevel) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState(name);
  const [found, setFound] = useState<{ levels: GdLevel[]; archive: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Only the newest search's answer is shown. */
  const latest = useRef(0);

  async function search(text: string) {
    if (!text.trim()) return;
    const id = ++latest.current;
    setBusy(true);
    setProblem(null);
    setFound(null);
    try {
      const answer = await gdSearch(text);
      if (id === latest.current) setFound(answer);
    } catch (e) {
      if (id === latest.current) setProblem(errorMessage(e));
    } finally {
      if (id === latest.current) setBusy(false);
    }
  }

  const input = useRef<HTMLInputElement>(null);
  /** Where focus was, to hand it back on closing. */
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    input.current?.focus();
    search(name);
    // Only on opening; later searches are asked for.
    return () => opener?.focus();
  }, []);

  // On the window: focus falls outside the dialog when a button is disabled.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function submit(e: FormEvent) {
    e.preventDefault();
    search(query);
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal gd-search" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Find a level</h2>
        <form onSubmit={submit}>
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Level name or ID"
            aria-label="Level name or ID"
            maxLength={64}
          />
          <button className="primary" disabled={busy || !query.trim()}>
            Search
          </button>
        </form>
        <div className="gd-search-results" aria-live="polite">
          {busy && <p className="muted small">Searching…</p>}
          {problem && <p className="bad">{problem}</p>}
          {found?.levels.length === 0 && (
            <p className="muted small">
              No level found. The game's built-in levels aren't listed: type their name by hand instead.
            </p>
          )}
          {found?.levels.map((level) => (
            <button key={level.levelId} className="gd-search-result" onClick={() => onPick(level)}>
              <span>
                <Difficulty name={level.difficulty} faces={faces} />
              </span>
              <span>
                <strong>{level.name}</strong>
                <span className="muted small">{level.creator && ` by ${level.creator}`}</span>
                <br />
                <span className="muted small">{level.difficulty || "No difficulty"}</span>
              </span>
              <span className="muted small">ID {level.levelId}</span>
            </button>
          ))}
          {found?.archive && found.levels.length > 0 && (
            <p className="muted small">From the GDHistory archive: the game's server didn't answer with a match.</p>
          )}
        </div>
        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
