import { useState } from "react";
import { useBannerPick } from "./gdBannerPick";
import type { Clip, GdLevelSummary } from "./api";
import { useGameIcons } from "./GameIcons";
import { plural } from "./format";
import { hardestBeaten } from "./gdLevelSort";
import { usePlayerName } from "./gdPlayer";

/** The big picture at the top of the Geometry Dash pages: the player's card over
 *  a frame from one of the clips. Clicking the picture plays that clip. */
export function GdBanner({
  page,
  clips,
  levels,
  total,
  onWatch,
}: {
  page: "levels" | "challenges";
  /** The page's clips, newest first. */
  clips: Clip[];
  levels: GdLevelSummary[];
  total: number;
  onWatch: (clip: Clip) => void;
}) {
  const { icon } = useGameIcons();
  const picture = useBannerPick(clips, page);
  const gameIcon = icon(clips[0]?.game ?? null);
  const hardest = hardestBeaten(levels);
  const counted = plural(levels.length, page === "challenges" ? "challenge" : "level");

  return (
    <section className="gd-hero" aria-label="Your Geometry Dash">
      {picture && (
        <button
          className="gd-hero-play"
          onClick={() => onWatch(picture.clip)}
          title={`Play “${picture.clip.title}”`}
          aria-label={`Play the clip in the picture: ${picture.clip.title}`}
        >
          <img key={picture.url} className="gd-hero-img" src={picture.url} alt="" draggable={false} />
        </button>
      )}
      <div className="gd-card">
        {gameIcon && <img className="gd-card-icon" src={gameIcon} alt="" />}
        <div className="gd-card-text">
          <PlayerName />
          {hardest && (
            <span>
              Hardest beaten: <strong>{hardest.level.name}</strong>
            </span>
          )}
          <span className="gd-card-counts">
            {levels.length > 0 && `${counted} · `}
            {plural(total, "clip")}
          </span>
        </div>
      </div>
    </section>
  );
}

/** Click to type or change it. */
function PlayerName() {
  const [name, rename] = usePlayerName();
  const [editing, setEditing] = useState(false);
  if (!editing) {
    return (
      <button className="gd-card-name" onClick={() => setEditing(true)} title="Change your name">
        {name || "Add your name"}
      </button>
    );
  }
  return (
    <input
      className="gd-card-input"
      autoFocus
      defaultValue={name}
      maxLength={24}
      aria-label="Your player name"
      onFocus={(e) => e.target.select()}
      onBlur={(e) => {
        rename(e.target.value);
        setEditing(false);
      }}
      onKeyDown={(e) => {
        // Escape puts the old name back; neither key goes on to the page.
        if (e.key === "Escape") e.currentTarget.value = name;
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.blur();
        }
      }}
    />
  );
}
