import { useBannerPick } from "./gdBannerPick";
import type { Clip, GdLevelSummary } from "./api";

/** The big picture at the top of the Geometry Dash pages, of one of the levels.
 *  Decoration only. */
export function GdBanner({ page, clips, levels }: {
  page: "levels" | "challenges";
  /** The page's clips, newest first. */
  clips: Clip[];
  levels: GdLevelSummary[];
}) {
  const picture = useBannerPick(clips, levels.map((l) => l.level.levelId), page);
  const name = picture && levels.find((l) => l.level.levelId === picture.level)?.level.name;
  return (
    <div className="gd-hero">
      {picture && <img key={picture.url} className="gd-hero-img" src={picture.url} alt="" draggable={false} />}
      {name && <span key={name} className="gd-hero-name">{name}</span>}
    </div>
  );
}
