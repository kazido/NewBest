import { useState, type ReactNode } from "react";
import { fileUrl, type GdLevelSummary } from "./api";
import { useGameIcons } from "./GameIcons";
import { GdCardDialog } from "./GdCardDialog";
import { GdPlayButton } from "./GdPlayButton";
import { Icon } from "./Icon";
import type { Faces } from "./GdDifficulty";
import { hardestBeaten, isBeaten } from "./gdLevelSort";
import { sameName } from "./gdLevelMatch";
import { useGdProfile, useTypedName } from "./gdProfile";

/** The bar over the level list and side panels: the player as the game shows
 *  them. */
export function GdPlayerBar({ levels, others, faces, onOpen, recap }: {
  levels: GdLevelSummary[];
  /** Levels with a page but no progress. */
  others: GdLevelSummary[];
  /** The game's pictures, for the totals. */
  faces: Faces | null;
  onOpen: (levelId: number) => void;
  /** The line about the last session. */
  recap?: ReactNode;
}) {
  const { icon } = useGameIcons();
  const profile = useGdProfile();
  // The cube's picture, as the measure for all of them. They are cut to what is
  // drawn and share one scale, whatever the game's texture quality; --cube (CSS)
  // is how wide the cube is drawn.
  const [cube, setCube] = useState(0);
  const [, setLoaded] = useState(0);
  const [sharing, setSharing] = useState(false);
  // For when the game has not said what the hardest is.
  const own = profile?.hardest ? undefined : hardestBeaten(levels);
  const hardest = profile?.hardest || own?.level.name;
  // The game only says the name, so of several levels with it a beaten one is meant.
  const named = profile?.hardest ? [...levels, ...others].filter((l) => sameName(l.level, profile.hardest!)) : [];
  const linked = own ?? named.find(isBeaten) ?? named[0];
  const gameIcon = icon("Geometry Dash");
  const icons = profile?.iconPaths ?? [];

  return (
    <header className="player-bar">
      <div className="profile">
        <div className="profile-name">
          {profile?.name ? (
            <button className="gd-card-name" title="Player card to share" onClick={() => setSharing(true)}>{profile.name}</button>
          ) : (
            <PlayerName onOpen={() => setSharing(true)} />
          )}
          {hardest && (
            <span className="profile-hardest">
              Hardest:{" "}
              <strong>
                {linked ? (
                  <button className="gd-name-link" onClick={() => onOpen(linked.level.levelId)}>{hardest}</button>
                ) : (
                  hardest
                )}
              </strong>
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
                  if (img && cube && img.naturalWidth) img.style.width = `calc(var(--cube) * ${img.naturalWidth / cube})`;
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
      <div className="player-recap">{recap}</div>
      <div className="player-bar-actions">
        <GdPlayButton />
      </div>
      {sharing && <GdCardDialog faces={faces} onClose={() => setSharing(false)} />}
    </header>
  );
}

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

/** A typed name, for when the game has told none: clicking it opens the player
 *  card, and the pencil beside it changes it. */
function PlayerName({ onOpen }: { onOpen: () => void }) {
  const [name, rename] = useTypedName();
  const [editing, setEditing] = useState(false);
  if (!editing) {
    if (!name) {
      return (
        <button className="gd-card-name" onClick={() => setEditing(true)}>
          Add your name
        </button>
      );
    }
    return (
      <span className="profile-typed">
        <button className="gd-card-name" title="Player card to share" onClick={onOpen}>
          {name}
        </button>
        <button className="profile-rename" title="Change your name" aria-label="Change your name" onClick={() => setEditing(true)}>
          <Icon name="pencil" />
        </button>
      </span>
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
