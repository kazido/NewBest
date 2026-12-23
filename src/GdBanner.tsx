import { useBannerPick } from "./gdBannerPick";
import type { Clip, GdLevelSummary } from "./api";

/** The big picture at the top of the Geometry Dash front page, of one of the levels.
 *  Only its level's name can be clicked, to open that level. */
export function GdBanner({ clips, levels, onOpen }: {
  /** The levels' clips, newest first. */
  clips: Clip[];
  levels: GdLevelSummary[];
  onOpen: (levelId: number) => void;
}) {
  const picture = useBannerPick(clips, levels.map((l) => l.level.levelId), "levels");
  const name = picture && levels.find((l) => l.level.levelId === picture.level)?.level.name;
  return (
    <div className="gd-hero">
      {picture && <img key={picture.url} className="gd-hero-img" src={picture.url} alt="" draggable={false} />}
      {name && (
        <button key={name} className="gd-hero-name gd-name-link" onClick={() => onOpen(picture.level)}>
          {name}
        </button>
      )}
    </div>
  );
}
