import { useState, type ReactNode } from "react";
import { fileUrl, type GdLevelSummary } from "./api";
import { useGameIcons } from "./GameIcons";
import type { Faces } from "./GdDifficulty";
import { hardestBeaten } from "./gdLevelSort";
import { useGdProfile, useTypedName } from "./gdProfile";

/** The bar over the level list and side panels: the player as the game shows
 *  them, with `children` (OBS) at its right end. */
export function GdPlayerBar({ levels, faces, children }: {
  levels: GdLevelSummary[];
  /** The game's pictures, for the totals. */
  faces: Faces | null;
  children: ReactNode;
}) {
  const { icon } = useGameIcons();
  const profile = useGdProfile();
  // The cube's picture, as the measure for all of them.
  const [cube, setCube] = useState(0);
  const [, setLoaded] = useState(0);
  // For when the game has not said what the hardest is.
  const hardest = profile?.hardest || hardestBeaten(levels)?.level.name;
  const gameIcon = icon("Geometry Dash");
  const icons = profile?.iconPaths ?? [];

  return (
    <header className="player-bar">
      <span />
      <div className="profile">
        <div className="profile-name">
          {profile?.name ? <span className="gd-card-name">{profile.name}</span> : <PlayerName />}
          {hardest && (
            <span className="profile-hardest">
              Hardest: <strong>{hardest}</strong>
            </span>
          )}
        </div>
        {icons.length > 0 ? (
          <span className="profile-icons">
            {icons.map((path, i) => (
              // The game reuses the file names, so its write time is part of the address.
              <img
                key={path}
                src={`${fileUrl(path)}?v=${profile?.updatedMs}`}
                alt=""
                draggable={false}
                onLoad={(e) => (i === 0 ? setCube(e.currentTarget.naturalWidth) : setLoaded((n) => n + 1))}
                ref={(img) => {
                  if (img && cube && img.naturalWidth) img.style.width = `${(img.naturalWidth * CUBE_WIDTH) / cube}px`;
                }}
              />
            ))}
          </span>
        ) : (
          gameIcon && <img className="profile-game" src={gameIcon} alt="" />
        )}
        {profile && (profile.stars !== null || profile.moons !== null) && (
          <span className="profile-stats">
            <Total name="Stars" count={profile.stars} picture={faces?.Stars} />
            <Total name="Moons" count={profile.moons} picture={faces?.Moons} />
          </span>
        )}
      </div>
      <div className="player-bar-side">{children}</div>
    </header>
  );
}

/** The cube's width in the bar. The pictures are cut to what is drawn and share
 *  one scale, whatever the game's texture quality, so the rest follow from it. */
const CUBE_WIDTH = 44;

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
