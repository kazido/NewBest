import { useState } from "react";
import { useMenu } from "./ContextMenu";
import { useCopyClips, useNotice } from "./Notice";
import { isGdClip } from "./gdLevelMatch";
import { clipName } from "./format";
import { errorMessage, hasPickedThumbnail, renameClip, revealInFolder, setClipThumbnail, setFavorite, type Clip } from "./api";
import type { Selection } from "./useClipSelection";

/** What every clip tile can do: the right-click menu, F2 / Delete, favorite and rename in place. */
export function useClipActions(
  clip: Clip,
  onOpen: (clip: Clip) => void,
  onChange: (clip: Clip) => void,
  selection: Selection,
) {
  const notify = useNotice();
  const copyClips = useCopyClips();
  const showMenu = useMenu();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const isSelected = selection.ids.has(clip.id);

  const startRename = () => {
    // A run that was never named starts empty, so leaving it keeps following the run.
    setName(clip.titled || !clip.run ? clip.title : "");
    setRenaming(true);
  };

  async function saveName() {
    setRenaming(false);
    // Emptying a name the player typed puts the run back; otherwise empty means no change.
    if ((!name.trim() && !(clip.titled && clip.run)) || name.trim() === clip.title) return;
    try {
      onChange(await renameClip(clip.id, name));
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  const toggleFavorite = () =>
    setFavorite(clip.id, !clip.favorite).then(onChange).catch((e) => notify(errorMessage(e), "bad"));

  const onContextMenu = (e: React.MouseEvent) =>
    showMenu(e, [
      { label: "Open", onClick: () => onOpen(clip), hint: "Enter" },
      { label: "Copy clip", onClick: () => copyClips([clip.id]) },
      { label: clip.favorite ? "Remove favorite" : "Favorite", onClick: toggleFavorite, divider: true },
      { label: "Rename", onClick: startRename, hint: "F2" },
      { label: isSelected ? "Deselect" : "Select", onClick: () => selection.toggle(clip) },
      // The frame is picked on the video, so this opens the clip.
      {
        label: "Change thumbnail…",
        onClick: () => {
          onOpen(clip);
          notify("Pause on the frame you want, then right-click the video.");
        },
      },
      ...(hasPickedThumbnail(clip)
        ? [{ label: "Reset thumbnail", onClick: () => setClipThumbnail(clip.id, null).then(onChange).catch((err) => notify(errorMessage(err), "bad")) }]
        : []),
      { label: "Move to…", onClick: () => selection.askMove(clip) },
      ...(isGdClip(clip) ? [{ label: clip.run ? "Change level…" : "Set level…", onClick: () => selection.askLevel(clip) }] : []),
      // A percentage is of a level, so that comes first.
      ...(clip.run ? [{ label: "Set percent…", onClick: () => selection.askPercent(clip) }] : []),
      ...(clip.run ? [{ label: selection.marked(clip) ? "Remove noclip mark" : "Mark as noclip", onClick: () => selection.toggleNoclip(clip) }] : []),
      { label: "Show in folder", onClick: () => revealInFolder(clip.path).catch((err) => notify(errorMessage(err), "bad")) },
      {
        label: isSelected && selection.ids.size > 1 ? `Delete ${selection.ids.size} selected…` : "Delete…",
        onClick: () => selection.askDelete(clip),
        divider: true,
        danger: true,
        hint: "Del",
      },
    ]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(clip); }
    else if (e.key === "F2") { e.preventDefault(); startRename(); }
    // With a selection, the selection's own Delete key handler covers it.
    else if (e.key === "Delete" && selection.ids.size === 0) { e.preventDefault(); selection.askDelete(clip); }
  };

  /** Spread onto the text box shown while `renaming`. */
  const renameInput = {
    className: "card-title-input",
    value: name,
    placeholder: clipName(clip),
    autoFocus: true,
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => e.target.select(),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setName(e.target.value),
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Enter") saveName();
      if (e.key === "Escape") setRenaming(false);
    },
    onBlur: saveName,
  };

  return { isSelected, renaming, startRename, renameInput, toggleFavorite, onContextMenu, onKeyDown };
}
