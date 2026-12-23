import { useMemo } from "react";
import type { Clip } from "./api";
import { useLevelArt } from "./gdBannerPick";
import { bestFirst } from "./gdRunGroups";

/** The faded shot behind a level's row, from its best clip that has something to show. */
export function GdRowPicture({ clips }: { clips: Clip[] }) {
  const ranked = useMemo(() => bestFirst(clips), [clips]);
  const url = useLevelArt(ranked);
  if (!url) return null;
  return <img className="gd-row-picture" src={url} alt="" loading="lazy" draggable={false} />;
}
