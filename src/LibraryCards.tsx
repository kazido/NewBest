import { useState } from "react";
import type { Folder } from "./api";
import { useMenu } from "./ContextMenu";
import { useCopyClips, useNotice } from "./Notice";
import { useGameIcons } from "./GameIcons";
import { errorMessage, fileUrl, renameClip, revealInFolder, setFavorite, type Clip } from "./api";
import { gameColor, formatDuration, formatDateTime, formatClipTime, plural } from "./format";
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
  const notify = useNotice();
  const copyClips = useCopyClips();
  const gameIcons = useGameIcons();
  const isSelected = selection.ids.has(clip.id);
  const showMenu = useMenu();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(clip.title);

  function startRename() {
    setName(clip.title);
    setRenaming(true);
  }

  async function saveName() {
    setRenaming(false);
    if (!name.trim() || name.trim() === clip.title) return;
    try {
      onChange(await renameClip(clip.id, name));
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  return (
    <div
      data-clip-id={clip.id}
      className={isSelected ? "card selected" : selection.ids.size > 0 ? "card selecting" : "card"}
      role="button"
      tabIndex={0}
      onClick={(e) => selection.click(clip, e)}
      onMouseDown={(e) => selection.startDrag(clip, e)}
      onDragStart={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") onOpen(clip);
        else if (e.key === "F2") { e.preventDefault(); startRename(); }
        // With a selection, the library's own Delete key handler covers it.
        else if (e.key === "Delete" && selection.ids.size === 0) { e.preventDefault(); selection.askDelete(clip); }
      }}
      onContextMenu={(e) =>
        showMenu(e, [
          { label: "Open", onClick: () => onOpen(clip), hint: "Enter" },
          { label: "Copy clip", onClick: () => copyClips([clip.id]) },
          {
            label: clip.favorite ? "Remove favorite" : "Favorite",
            onClick: () => setFavorite(clip.id, !clip.favorite).then(onChange).catch((err) => notify(errorMessage(err), "bad")),
            divider: true,
          },
          { label: "Rename", onClick: startRename, hint: "F2" },
          { label: isSelected ? "Deselect" : "Select", onClick: () => selection.toggle(clip) },
          { label: "Move to…", onClick: () => selection.askMove(clip) },
          { label: "Show in folder", onClick: () => revealInFolder(clip.path).catch((err) => notify(errorMessage(err), "bad")) },
          {
            label: isSelected && selection.ids.size > 1 ? `Delete ${selection.ids.size} selected…` : "Delete…",
            onClick: () => selection.askDelete(clip),
            divider: true,
            danger: true,
            hint: "Del",
          },
        ])
      }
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
            setFavorite(clip.id, !clip.favorite).then(onChange).catch((err) => notify(errorMessage(err), "bad"));
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill={clip.favorite ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
            <path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.2 1.3-6.6L2.5 9.4l6.6-.8z" />
          </svg>
        </button>
        <div className="tile-caption">
          {renaming ? (
            <input
              className="card-title-input"
              value={name}
              autoFocus
              onFocus={(e) => e.target.select()}
              onChange={(e) => setName(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") saveName();
                if (e.key === "Escape") setRenaming(false);
              }}
              onBlur={saveName}
            />
          ) : (
            <span
              className="card-title editable"
              title="Click to rename"
              onClick={(e) => {
                e.stopPropagation();
                startRename();
              }}
            >
              {clip.title}
            </span>
          )}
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

/** A folder as one tile: its newest clips stacked like a carousel. The one under the mouse
 *  (left to right across the tile) slides to the front and the others fan out behind it. */
export function FolderCard({ folder, onOpen }: { folder: Folder; onOpen: (path: string) => void }) {
  const [active, setActive] = useState(0);
  const n = folder.thumbs.length;
  const pick = (e: React.MouseEvent<HTMLElement>) => {
    if (n < 2) return;
    const r = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n))));
  };
  return (
    <button
      className="card folder"
      data-drop-dir={folder.path}
      onClick={() => onOpen(folder.path)}
      onMouseMove={pick}
      onMouseLeave={() => setActive(0)}
      title={folder.path}
    >
      <div className="folder-art">
        {folder.thumbs.map((thumb, i) => {
          const away = Math.abs(i - active);
          return (
            <img
              key={thumb}
              className="folder-clip"
              style={{
                zIndex: 10 - away,
                transform: `translateX(${(i - active) * 24}%) scale(${1 - away * 0.1})`,
                filter: `brightness(${1 - away * 0.28})`,
              }}
              src={fileUrl(thumb)}
              alt=""
              loading="lazy"
              decoding="async"
            />
          );
        })}
        {n === 0 && (
          <svg className="folder-empty" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
            <path d="M3 6a1 1 0 011-1h5l2 2h9a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1z" />
          </svg>
        )}
      </div>
      <div className="card-meta folder-meta">
        <span className="folder-name">{folder.name}</span>
        <span>{folder.clipCount === 0 ? "Empty" : plural(folder.clipCount, "clip")}</span>
      </div>
    </button>
  );
}
