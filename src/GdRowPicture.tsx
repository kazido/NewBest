import { useMemo } from "react";
import { fileUrl, hasPickedThumbnail, type Clip } from "./api";
import { useLevelPicture } from "./gdLevelPictures";
import { bestFirst } from "./gdRunGroups";

/** The faded shot behind a level's row: a thumbnail the player picked, else the
 *  level's picture, else its best clip's. */
export function GdRowPicture({ levelId, clips }: { levelId: number; clips: Clip[] }) {
  const sorted = useMemo(() => bestFirst(clips).filter((c) => c.thumbPath), [clips]);
  const picked = sorted.find(hasPickedThumbnail);
  const level = useLevelPicture(levelId);
  // Nothing while looking, rather than one picture swapped for another.
  const thumb = picked ?? (level === null ? sorted[0] : undefined);
  const src = thumb?.thumbPath ? fileUrl(thumb.thumbPath) : picked ? null : level;
  if (!src) return null;
  return <img className="gd-row-picture" src={src} alt="" loading="lazy" draggable={false} />;
}
