import { useEffect, useState } from "react";
import { errorMessage, listGames, renameClip, setClipGame, type Clip } from "./api";

/** Name and game fields for one clip. Every game already used is offered as a button. */
export function ClipForm({
  clip,
  onSaved,
  onCancel,
}: {
  clip: Clip;
  onSaved: (clip: Clip) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(clip.title);
  const [game, setGame] = useState(clip.game ?? "");
  const [games, setGames] = useState<string[]>(clip.game ? [clip.game] : []);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    listGames().then(setGames).catch(() => {});
  }, []);

  async function save() {
    try {
      let next = clip;
      if (title.trim() !== clip.title) next = await renameClip(clip.id, title);
      if (game.trim() !== (clip.game ?? "")) next = await setClipGame(clip.id, game.trim() || null);
      onSaved(next);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") save();
    if (e.key === "Escape") {
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <div className="clip-form">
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
        />
        <button className="primary" onClick={save} disabled={!title.trim()}>
          Save
        </button>
        <button onClick={onCancel}>Cancel</button>
      </div>
      {games.length > 0 && (
        <div className="game-chips">
          {games.map((g) => (
            <button key={g} className={g === game ? "chip on" : "chip"} onClick={() => setGame(g === game ? "" : g)}>
              {g}
            </button>
          ))}
        </div>
      )}
      {problem && <span className="bad small">{problem}</span>}
    </div>
  );
}

/** A small window over the library for editing one clip. */
export function ClipDialog({
  clip,
  onSaved,
  onClose,
}: {
  clip: Clip;
  onSaved: (clip: Clip) => void;
  onClose: () => void;
}) {
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Edit clip</h2>
        <ClipForm
          clip={clip}
          onSaved={(c) => {
            onSaved(c);
            onClose();
          }}
          onCancel={onClose}
        />
      </div>
    </div>
  );
}

/** The clip's name and game in the player's header, with a small editor. */
export function ClipEditor({ clip, onChange }: { clip: Clip; onChange: (clip: Clip) => void }) {
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [clip.id]);

  if (editing) {
    return (
      <ClipForm
        clip={clip}
        onSaved={(c) => {
          onChange(c);
          setEditing(false);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  }
  return (
    <>
      <h2>{clip.title}</h2>
      {clip.game && <span className="game-tag">{clip.game}</span>}
      <button onClick={() => setEditing(true)} title="Rename this clip or change its game. The file itself is not changed.">
        Edit
      </button>
    </>
  );
}
