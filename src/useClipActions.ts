import { useState } from "react";
import { useMenu } from "./ContextMenu";
import { useCopyClips, useNotice } from "./Notice";
import { isGdClip } from "./gdLevelMatch";
import { clipName } from "./format";
import { errorMessage, hasPickedThumbnail, renameClip, revealInFolder, setClipThumbnail, setFavorite, type Clip } from "./api";
import type { RunMark, Selection } from "./useClipSelection";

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

  const onContextMenu = (e: React.MouseEvent) => {
    const many = isSelected && selection.ids.size > 1;
    const runSwitch = (label: string, hint: string, mark: RunMark) => ({
      label,
      hint,
      on: selection.marked(clip, mark),
      onChange: (on: boolean) => selection.setMark(clip, mark, on),
    });
    showMenu(e, {
      icons: [
        { label: clip.favorite ? "Remove favorite" : "Favorite", icon: "star", on: clip.favorite, onClick: toggleFavorite },
        { label: "Copy clip", icon: "copy", onClick: () => copyClips([clip.id]) },
        // The frame is picked on the video, so this opens the clip.
        {
          label: "Change thumbnail",
          icon: "image",
          onClick: () => {
            onOpen(clip);
            notify("Pause on the frame you want, then right-click the video.");
          },
        },
        { label: many ? `Delete ${selection.ids.size} selected (Del)` : "Delete (Del)", icon: "trash", danger: true, onClick: () => selection.askDelete(clip) },
      ],
      switches: clip.run
        ? [runSwitch("No clip", "Made with noclip, so it never counts", "noclip"), runSwitch("Practice", "Made in practice mode, so it never counts", "practice")]
        : [],
      items: [
        { label: "Open", onClick: () => onOpen(clip), hint: "Enter" },
        { label: "Rename", onClick: startRename, hint: "F2" },
        { label: isSelected ? "Deselect" : "Select", onClick: () => selection.toggle(clip) },
        ...(isGdClip(clip) ? [{ label: clip.run ? "Change level…" : "Set level…", onClick: () => selection.askLevel(clip), divider: true }] : []),
        // A percentage is of a level, so that comes first.
        ...(clip.run ? [{ label: "Set percent…", onClick: () => selection.askPercent(clip) }] : []),
        { label: "Move to…", onClick: () => selection.askMove(clip), divider: true },
        { label: "Show in folder", onClick: () => revealInFolder(clip.path).catch((err) => notify(errorMessage(err), "bad")) },
        ...(hasPickedThumbnail(clip)
          ? [{ label: "Reset thumbnail", onClick: () => setClipThumbnail(clip.id, null).then(onChange).catch((err) => notify(errorMessage(err), "bad")) }]
          : []),
      ],
    });
  };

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
