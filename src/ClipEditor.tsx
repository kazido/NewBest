import { useEffect, useState } from "react";
import { errorMessage, listGames, renameClip, setClipGame, type Clip } from "./api";

/** The clip's name and game in the player's header, with a small editor. */
export function ClipEditor({ clip, onChange }: { clip: Clip; onChange: (clip: Clip) => void }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(clip.title);
  const [game, setGame] = useState(clip.game ?? "");
  const [games, setGames] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setEditing(false);
  }, [clip.id]);

  function start() {
    setTitle(clip.title);
    setGame(clip.game ?? "");
    setProblem(null);
    listGames().then(setGames).catch(() => {});
    setEditing(true);
  }

  async function save() {
    try {
      let next = clip;
      if (title.trim() !== clip.title) next = await renameClip(clip.id, title);
      if (game.trim() !== (clip.game ?? "")) next = await setClipGame(clip.id, game.trim() || null);
      onChange(next);
      setEditing(false);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  }

  if (!editing) {
    return (
      <>
        <h2>{clip.title}</h2>
        {clip.game && <span className="game-tag">{clip.game}</span>}
        <button onClick={start} title="Rename this clip or change its game. The file itself is not changed.">
          Edit
        </button>
      </>
    );
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") save();
  };
  return (
    <div className="clip-editor">
      <input
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Clip name"
        aria-label="Clip name"
        autoFocus
      />
      <input
        value={game}
        onChange={(e) => setGame(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Game (none)"
        aria-label="Game"
        list="known-games"
      />
      <datalist id="known-games">
        {games.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      <button onClick={save} disabled={!title.trim()}>
        Save
      </button>
      <button onClick={() => setEditing(false)}>Cancel</button>
      {problem && <span className="bad small">{problem}</span>}
    </div>
  );
}
