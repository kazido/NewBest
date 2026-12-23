import type { Folder } from "./api";
import { useClipActions } from "./useClipActions";
import { useGameIcons } from "./GameIcons";
import { fileUrl, type Clip } from "./api";
import { gameColor, formatDuration, formatDateTime, formatClipTime, formatRun, clipName, plural } from "./format";
import type { Selection } from "./useClipSelection";

export function ClipCard({
  clip,
  onOpen,
  onChange,
  selection,
  hideGame,
}: {
  clip: Clip;
  onOpen: (clip: Clip) => void;
  onChange: (clip: Clip) => void;
  selection: Selection;
  /** The game the surrounding folder or group is already named after: its icon would only repeat. */
  hideGame?: string;
}) {
  const gameIcons = useGameIcons();
  const { isSelected, renaming, startRename, renameInput, toggleFavorite, onContextMenu, onKeyDown } =
    useClipActions(clip, onOpen, onChange, selection);

  return (
    <div
      data-clip-id={clip.id}
      className={isSelected ? "card selected" : selection.ids.size > 0 ? "card selecting" : "card"}
      role="button"
      tabIndex={0}
      onClick={(e) => selection.click(clip, e)}
      onMouseDown={(e) => selection.startDrag(clip, e)}
      onDragStart={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      title={clip.fileName}
    >
      <div className="card-thumb">
        {clip.thumbPath ? (
          <img src={fileUrl(clip.thumbPath)} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="muted">{clip.status === "pending" ? "Processing…" : "No thumbnail"}</span>
        )}
        <button
          className={isSelected ? "select-box on" : "select-box"}
          title={isSelected ? "Deselect" : "Select"}
          aria-label="Select"
          onClick={(e) => {
            e.stopPropagation();
            selection.toggle(clip);
          }}
        >
          {isSelected && (
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12.5l4.5 4.5L19 7" />
            </svg>
          )}
        </button>
        <button
          className={clip.favorite ? "star on" : "star"}
          title={clip.favorite ? "Remove from favorites" : "Add to favorites"}
          aria-label="Favorite"
          onClick={(e) => {
            e.stopPropagation();
            toggleFavorite();
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill={clip.favorite ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
            <path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.2 1.3-6.6L2.5 9.4l6.6-.8z" />
          </svg>
        </button>
        <div className="tile-caption">
          {renaming ? (
            <input {...renameInput} />
          ) : (
            <span
              className="card-title editable"
              title="Click to rename"
              onClick={(e) => {
                e.stopPropagation();
                startRename();
              }}
            >
              {clipName(clip)}
            </span>
          )}
          {clip.titled && clip.run && <span className="tile-run">{formatRun(clip.run)}</span>}
          <span className="tile-length">{formatDuration(clip.durationMs)}</span>
        </div>
      </div>
      <div className="card-meta clip-meta">
        {clip.game && clip.game.toLowerCase() !== hideGame?.toLowerCase() && (
          <span className="title-game" title={clip.game}>
            {gameIcons.icon(clip.game) ? (
              <img src={gameIcons.icon(clip.game)} alt="" />
            ) : (
              <i style={{ background: gameColor(clip.game) }}>{clip.game.slice(0, 1).toUpperCase()}</i>
            )}
          </span>
        )}
        <time title={formatDateTime(clip.createdAtMs)}>{formatClipTime(clip.createdAtMs)}</time>
      </div>
    </div>
  );
}

/** A folder as one tile, drawn as a real folder: its newest clips only peek out
 *  of the top, so it never reads as a clip, at rest or on hover. */
export function FolderCard({ folder, onOpen }: { folder: Folder; onOpen: (path: string) => void }) {
  return (
    <button className="card folder" data-drop-dir={folder.path} onClick={() => onOpen(folder.path)} title={folder.path}>
      <div className="folder-art">
        <div className="folder-back" />
        {folder.thumbs.slice(0, 3).map((thumb) => (
          <img key={thumb} className="folder-peek" src={fileUrl(thumb)} alt="" loading="lazy" decoding="async" />
        ))}
        <div className="folder-front">
          <span className="folder-name">{folder.name}</span>
          <span className="folder-count">{folder.clipCount === 0 ? "Empty" : plural(folder.clipCount, "clip")}</span>
        </div>
      </div>
    </button>
  );
}
