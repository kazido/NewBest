import { useState } from "react";
import { useNotice } from "./Notice";
import * as mpv from "./mpv";
import { ConfirmDelete, GameDialog, SelectionBar, TagDialog } from "./BulkActions";
import { deleteClips, errorMessage, getClip, setClipGame, setClipTags, type Clip } from "./api";
import { GdSetLevelDialog } from "./GdSetLevelDialog";
import { GdSetPercentDialog } from "./GdSetPercentDialog";
import { isGdClip } from "./gdLevelMatch";
import type { useClipSelection } from "./useClipSelection";

/** What appears around a page of clips while selecting: the bar, its dialogs, the
 *  delete confirmation and the drag label. */
export function SelectionTools({
  tools,
  onClipChange,
  onRefresh,
  onLevelSet,
}: {
  tools: ReturnType<typeof useClipSelection>;
  onClipChange: (clip: Clip) => void;
  /** Reload the lists after clips were removed. */
  onRefresh: () => void;
  /** Clips were moved to a level. */
  onLevelSet?: (clips: Clip[], levelId: number) => void;
}) {
  const { selected, setSelected, chosen, drag, chooseAndMove, toDelete, setToDelete, toLevel, setToLevel, toPercent, setToPercent, favoriteSelected, markNoclip } = tools;
  const [pickingGame, setPickingGame] = useState(false);
  const [pickingTags, setPickingTags] = useState(false);
  const notify = useNotice();

  async function remove(clips: Clip[], force?: boolean) {
    // The player may still have the file open, which would block the delete.
    await mpv.stop().catch(() => {});
    try {
      await deleteClips(clips.map((c) => c.id), force);
    } catch (e) {
      // Some may be gone already: keep the dialog to the ones that are left.
      const left = await Promise.all(clips.map((c) => getClip(c.id).then((now) => (now.path === c.path ? now : null), () => null)));
      setToDelete(left.filter((c) => c !== null));
      onRefresh();
      throw e;
    }
    setToDelete(null);
    setSelected(new Set());
    onRefresh();
  }

  return (
    <>
      {selected.size > 0 && (
        <SelectionBar
          count={selected.size}
          allFavorite={chosen.every((c) => c.favorite)}
          onFavorite={() => favoriteSelected().catch((e) => notify(errorMessage(e), "bad"))}
          onGame={() => setPickingGame(true)}
          onLevel={chosen.every(isGdClip) ? () => setToLevel(chosen) : undefined}
          onNoclip={chosen.some((c) => c.run) ? () => markNoclip(chosen) : undefined}
          noclip={chosen.every((c) => !c.run || c.run.noclip)}
          onMove={() => chooseAndMove(chosen)}
          onTags={() => setPickingTags(true)}
          onDelete={() => setToDelete(chosen)}
          onClear={() => setSelected(new Set())}
        />
      )}
      {toLevel && (
        <GdSetLevelDialog
          clips={toLevel}
          onClose={() => setToLevel(null)}
          onDone={(levelId) => {
            setToLevel(null);
            setSelected(new Set());
            onRefresh();
            onLevelSet?.(toLevel, levelId);
          }}
        />
      )}
      {toPercent && (
        <GdSetPercentDialog
          clip={toPercent}
          onClose={() => setToPercent(null)}
          onDone={() => {
            setToPercent(null);
            getClip(toPercent.id).then(onClipChange).catch((e) => notify(errorMessage(e), "bad"));
            // Bests and completions change with it.
            onRefresh();
          }}
        />
      )}
      {toDelete && (
        <ConfirmDelete
          clips={toDelete}
          onCancel={() => setToDelete(null)}
          onConfirm={() => remove(toDelete)}
          onForce={() => remove(toDelete, true)}
        />
      )}
      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 14, top: drag.y + 14 }}>
          {drag.count === 1 ? "Move 1 clip" : `Move ${drag.count} clips`}
        </div>
      )}
      {pickingTags && (
        <TagDialog
          count={chosen.length}
          onCancel={() => setPickingTags(false)}
          onSave={async (added) => {
            for (const clip of chosen) {
              const merged = [...clip.tags];
              for (const t of added) if (!merged.some((x) => x.toLowerCase() === t.toLowerCase())) merged.push(t);
              if (merged.length !== clip.tags.length) onClipChange(await setClipTags(clip.id, merged));
            }
            setPickingTags(false);
          }}
        />
      )}
      {pickingGame && (
        <GameDialog
          count={chosen.length}
          onCancel={() => setPickingGame(false)}
          onSave={async (game) => {
            for (const clip of chosen) onClipChange(await setClipGame(clip.id, game));
            setPickingGame(false);
          }}
        />
      )}
    </>
  );
}
