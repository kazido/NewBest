import { useBannerPick } from "./gdBannerPick";
import type { Clip } from "./api";

/** The big picture at the top of the Geometry Dash pages, a frame from one of
 *  the clips. Decoration only. */
export function GdBanner({ page, clips }: {
  page: "levels" | "challenges";
  /** The page's clips, newest first. */
  clips: Clip[];
}) {
  const picture = useBannerPick(clips, page);
  return (
    <div className="gd-hero" aria-hidden="true">
      {picture && <img key={picture.url} className="gd-hero-img" src={picture.url} alt="" draggable={false} />}
    </div>
  );
}
