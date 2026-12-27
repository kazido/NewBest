import { useBannerPick } from "./gdBannerPick";
import type { Clip, GdLevelSummary } from "./api";

export function GdBanner({ clips, levels, onOpen }: {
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
