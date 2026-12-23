import { useState } from "react";
import { useBannerPick } from "./gdBannerPick";
import { fileUrl, type Clip, type GdLevelSummary } from "./api";
import { useGameIcons } from "./GameIcons";
import type { Faces } from "./GdDifficulty";
import { plural } from "./format";
import { hardestBeaten } from "./gdLevelSort";
import { useGdProfile, useTypedName } from "./gdProfile";

/** The big picture at the top of the Geometry Dash pages: the player's card over
 *  a frame from one of the clips. The picture is decoration only. */
export function GdBanner({
  page,
  clips,
  levels,
  total,
  faces,
  side,
}: {
  page: "levels" | "challenges";
  /** The page's clips, newest first. */
  clips: Clip[];
  levels: GdLevelSummary[];
  total: number;
  /** The game's pictures, for the totals. */
  faces: Faces | null;
  /** Whether the list below has the side panels beside it. */
  side: boolean;
}) {
  const { icon } = useGameIcons();
  const picture = useBannerPick(clips, levels.map((l) => l.level.levelId), page);
  const gameIcon = icon(clips[0]?.game ?? null);
  const profile = useGdProfile();
  // The cube's picture, as the measure for all of them.
  const [cube, setCube] = useState(0);
  const [, setLoaded] = useState(0);
  // The game's hardest is over every level, so it is only for the main page.
  const hardest = (page === "levels" && profile?.hardest) || hardestBeaten(levels)?.level.name;
  const counted = plural(levels.length, page === "challenges" ? "challenge" : "level");

  return (
    <section className="gd-hero" aria-label="Your Geometry Dash">
      {picture && <img key={picture.url} className="gd-hero-img" src={picture.url} alt="" draggable={false} />}
      <div className="gd-columns-box gd-hero-columns">
        <div className={side ? "gd-columns with-side" : "gd-columns"}>
          <div className="gd-card">
            {profile?.name ? <span className="gd-card-name">{profile.name}</span> : <PlayerName />}
            {profile && (profile.stars !== null || profile.moons !== null) && (
              <span className="gd-card-stats">
                <Total name="Stars" count={profile.stars} picture={faces?.Stars} />
                <Total name="Moons" count={profile.moons} picture={faces?.Moons} />
              </span>
            )}
            {profile && profile.iconPaths.length > 0 ? (
              <span className="gd-card-icons">
                {profile.iconPaths.map((path, i) => (
                  // The game reuses the file names, so its write time is part of the address.
                  <img
                    key={path}
                    src={`${fileUrl(path)}?v=${profile.updatedMs}`}
                    alt=""
                    onLoad={(e) => (i === 0 ? setCube(e.currentTarget.naturalWidth) : setLoaded((n) => n + 1))}
                    ref={(img) => {
                      if (img && cube && img.naturalWidth) img.style.width = `${(img.naturalWidth * CUBE_WIDTH) / cube}px`;
                    }}
                  />
                ))}
              </span>
            ) : (
              gameIcon && <img className="gd-card-icon" src={gameIcon} alt="" />
            )}
            {hardest && (
              <span>
                Hardest beaten: <strong>{hardest}</strong>
              </span>
            )}
            <span className="gd-card-counts">
              {levels.length > 0 && `${counted} · `}
              {plural(total, "clip")}
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

/** The cube's width on the card. The pictures are cut to what is drawn and share
 *  one scale, whatever the game's texture quality, so the rest follow from it. */
const CUBE_WIDTH = 50;

/** A count with the game's picture for it, or its name without the game. */
function Total({ name, count, picture }: { name: string; count: number | null; picture?: string }) {
  if (count == null) return null; // also an app not yet restarted
  return (
    <span title={name}>
      {count.toLocaleString()}
      {picture ? <img src={fileUrl(picture)} alt={name} /> : ` ${name.toLowerCase()}`}
    </span>
  );
}

/** Click to type or change it. */
function PlayerName() {
  const [name, rename] = useTypedName();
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
