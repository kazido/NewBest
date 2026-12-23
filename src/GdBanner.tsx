import { useBannerPick } from "./gdBannerPick";
import type { Clip } from "./api";

/** The big picture at the top of the Geometry Dash pages, of one of the levels.
 *  Decoration only. */
export function GdBanner({ page, clips, levelIds }: {
  page: "levels" | "challenges";
  /** The page's clips, newest first. */
  clips: Clip[];
  levelIds: number[];
}) {
  const picture = useBannerPick(clips, levelIds, page);
  return (
    <div className="gd-hero" aria-hidden="true">
      {picture && <img key={picture.url} className="gd-hero-img" src={picture.url} alt="" draggable={false} />}
    </div>
  );
}
