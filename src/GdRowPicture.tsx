import { useMemo } from "react";
import { fileUrl, type Clip } from "./api";
import { useFirstWorthShowing } from "./gdBannerPick";
import { bestFirst } from "./gdRunGroups";

/** The faded shot behind a level's row, from its best clip that has something to show. */
export function GdRowPicture({ clips }: { clips: Clip[] }) {
  const ranked = useMemo(() => bestFirst(clips), [clips]);
  const clip = useFirstWorthShowing(ranked);
  if (!clip?.thumbPath) return null;
  return <img className="gd-row-picture" src={fileUrl(clip.thumbPath)} alt="" loading="lazy" draggable={false} />;
}
