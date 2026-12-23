import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { errorMessage, gdSearch, type GdLevel } from "./api";
import { Difficulty, type Faces } from "./GdDifficulty";
import { useDialog } from "./useDialog";

const PAGE = 50;

/** Find any level online by name or ID, and pick one. */
export function GdLevelSearch({
  title = "Find a level",
  children,
  known,
  name,
  faces,
  onPick,
  onClose,
}: {
  title?: string;
  /** Shown in place of results until something is searched. */
  children?: ReactNode;
  /** Levels already known, listed until searched and narrowed by what is typed. */
  known?: GdLevel[];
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
  useDialog(onClose);
  useEffect(() => {
    input.current?.focus();
    search(name);
    // Only on opening; later searches are asked for.
  }, []);

  // A page at a time: there may be thousands.
  const [count, setCount] = useState(PAGE);
  const typed = query.trim().toLowerCase();
  const matching = known?.filter((l) => l.name.toLowerCase().includes(typed) || String(l.levelId) === typed) ?? [];

  /** Typing goes back to the known levels, dropping the search's answer. */
  function type(text: string) {
    setQuery(text);
    setCount(PAGE);
    if (!known) return;
    latest.current++;
    setFound(null);
    setProblem(null);
    setBusy(false);
  }

  const row = (level: GdLevel) => (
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
  );

  function submit(e: FormEvent) {
    e.preventDefault();
    search(query);
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal gd-search" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{title}</h2>
        <form onSubmit={submit}>
          <input
            ref={input}
            value={query}
            onChange={(e) => type(e.target.value)}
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
          {!busy && !problem && !found && children}
          {found?.levels.length === 0 && (
            <p className="muted small">
              No level found. Check the spelling, or try the level's ID.
            </p>
          )}
          {found?.levels.map(row)}
          {!busy && !problem && !found && matching.slice(0, count).map(row)}
          {!busy && !problem && !found && matching.length > count && (
            <button onClick={() => setCount(count + PAGE)}>More</button>
          )}
          {!busy && !problem && !found && known && typed && (
            <p className="muted small">Press Search to look through all levels online.</p>
          )}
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
