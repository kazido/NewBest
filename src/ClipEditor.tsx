import { useEffect, useState } from "react";
import { useGameIcons } from "./GameIcons";
import { tagStyle } from "./tags";
import { errorMessage, listGames, renameClip, setClipGame, type Clip } from "./api";
import { clipName } from "./format";
import { keepInWindow } from "./keepInWindow";

/** The clip's name and game in the player's header, with a small editor. */
export function ClipEditor({ clip, onChange }: { clip: Clip; onChange: (clip: Clip) => void }) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  useEffect(() => {
    setRenaming(false);
  }, [clip.id]);

  async function saveName() {
    setRenaming(false);
    // Emptying a name the player typed puts the run back; otherwise empty means no change.
    if ((!name.trim() && !(clip.titled && clip.run)) || name.trim() === clip.title) return;
    try {
      onChange(await renameClip(clip.id, name));
    } catch (e) {
      alert(errorMessage(e));
    }
  }

  return (
    <>
      {renaming ? (
        <input
          className="title-input"
          value={name}
          placeholder={clipName(clip)}
          autoFocus
          onFocus={(e) => e.target.select()}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          onKeyDown={(e) => {
            if (e.key === "Enter") saveName();
            if (e.key === "Escape") {
              e.preventDefault();
              setRenaming(false);
            }
          }}
        />
      ) : (
        <h2
          className="editable-title"
          title="Click to rename"
          onClick={() => {
            setName(clip.titled || !clip.run ? clip.title : "");
            setRenaming(true);
          }}
        >
          {clipName(clip)}
        </h2>
      )}
      <div className="head-chips">
        <GamePicker clip={clip} onChange={onChange} />
        {clip.tags.map((t) => (
          <span key={t} className="tag-chip" style={tagStyle(t)}>
            {t}
          </span>
        ))}
      </div>
    </>
  );
}

/** The clip's game as a small button; click it to pick another. Choosing saves straight away. */
function GamePicker({ clip, onChange }: { clip: Clip; onChange: (clip: Clip) => void }) {
  const [open, setOpen] = useState(false);
  const [games, setGames] = useState<string[]>([]);
  const [text, setText] = useState("");
  const icons = useGameIcons();

  function show() {
    setText("");
    listGames().then(setGames).catch(() => {});
    setOpen(true);
  }
  async function choose(game: string | null) {
    setOpen(false);
    if ((game ?? "") === (clip.game ?? "")) return;
    try {
      onChange(await setClipGame(clip.id, game));
    } catch (e) {
      alert(errorMessage(e));
    }
  }

  return (
    <div className="game-picker">
      <button
        className={clip.game ? "game-tag" : "game-tag empty"}
        onClick={() => (open ? setOpen(false) : show())}
        title="Change the game"
      >
        {clip.game && icons.icon(clip.game) && <img className="tag-game-icon" src={icons.icon(clip.game)} alt="" />}
        {clip.game ?? "+ Game"}
      </button>
      {open && (
        <>
          <div className="filter-back" onMouseDown={() => setOpen(false)} />
          <div className="game-pop" ref={keepInWindow} onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), setOpen(false))}>
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && text.trim() && choose(text.trim())}
              placeholder="Type a new game and press Enter"
              autoFocus
            />
            <div className="game-chips">
              {games.map((g) => (
                <button key={g} className={g === clip.game ? "chip on" : "chip"} onClick={() => choose(g)}>
                  {g}
                </button>
              ))}
            </div>
            {clip.game && (
              <button className="chip" onClick={() => choose(null)}>
                Remove game
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
