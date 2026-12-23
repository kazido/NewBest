import { useMemo } from "react";
import { fileUrl, type Clip } from "./api";
import { bestFirst } from "./gdRunGroups";

/** The faded shot behind a level's row, from its best clip that has one. */
export function GdRowPicture({ clips }: { clips: Clip[] }) {
  const clip = useMemo(() => bestFirst(clips).find((c) => c.thumbPath), [clips]);
  if (!clip?.thumbPath) return null;
  return <img className="gd-row-picture" src={fileUrl(clip.thumbPath)} alt="" loading="lazy" draggable={false} />;
}
