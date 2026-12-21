import { useState } from "react";
import { useMenu } from "./ContextMenu";
import { useCopyClips, useNotice } from "./Notice";
import { useGameIcons } from "./GameIcons";
import { errorMessage, fileUrl, renameClip, revealInFolder, setFavorite, type Clip } from "./api";
import { gameColor, formatDuration, formatDateTime, formatClipTime } from "./format";
import type { Selection } from "./useClipSelection";

export function ClipCard({
  clip,
  onOpen,
  onChange,
  selection,
}: {
  clip: Clip;
  onOpen: (clip: Clip) => void;
  onChange: (clip: Clip) => void;
  selection: Selection;
}) {
  const notify = useNotice();
  const copyClips = useCopyClips();
  const gameIcons = useGameIcons();
  const isSelected = selection.ids.has(clip.id);
  const showMenu = useMenu();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(clip.title);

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
      onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && onOpen(clip)}
      onContextMenu={(e) =>
        showMenu(e, [
          { label: "Open", onClick: () => onOpen(clip) },
          {
            label: "Copy clip",
            onClick: () => copyClips([clip.id]),
          },
          {
            label: clip.favorite ? "Remove favorite" : "Favorite",
            onClick: () => setFavorite(clip.id, !clip.favorite).then(onChange).catch((err) => notify(errorMessage(err), "bad")),
          },
          { label: "Rename", onClick: () => { setName(clip.title); setRenaming(true); } },
          { label: isSelected ? "Deselect" : "Select", onClick: () => selection.toggle(clip) },
          { label: "Move to…", onClick: () => selection.askMove(clip) },
          { label: "Show in folder", onClick: () => revealInFolder(clip.path).catch((err) => notify(errorMessage(err), "bad")) },
          {
            label: isSelected && selection.ids.size > 1 ? `Delete ${selection.ids.size} selected…` : "Delete…",
            onClick: () => selection.askDelete(clip),
            divider: true,
            danger: true,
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
                setName(clip.title);
                setRenaming(true);
              }}
            >
              {clip.title}
            </span>
          )}
          <span className="tile-length">{formatDuration(clip.durationMs)}</span>
        </div>
      </div>
      <div className="card-meta clip-meta">
        {clip.game && (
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
