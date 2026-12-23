import type { ReactNode } from "react";
import { fileUrl } from "./api";
import { useGdProfile, useTypedName } from "./gdProfile";

/** The bar across the top: the progress pages, then whatever is going on (`children`) and the player. */
export function TopBar({ progress, onProgress, onChallenges, children }: {
  /** Which progress page is on screen, if either. */
  progress: "levels" | "challenges" | null;
  onProgress: () => void;
  onChallenges: () => void;
  children: ReactNode;
}) {
  const profile = useGdProfile();
  const [typed] = useTypedName();
  const name = profile?.name || typed;
  const icons = profile?.iconPaths ?? [];

  return (
    <header className="topbar">
      <button className={progress === "levels" ? "tab active" : "tab"} onClick={onProgress}>Progress</button>
      <button className={progress === "challenges" ? "tab active" : "tab"} onClick={onChallenges}>Challenges</button>
      <span className="spacer" />
      {children}
      {(name || icons.length > 0) && (
        <button className="player-chip" onClick={onProgress} title="Your progress">
          {name && <strong>{name}</strong>}
          <span>
            {icons.map((path) => (
              // The game reuses the file names, so its write time is part of the address.
              <img key={path} src={`${fileUrl(path)}?v=${profile?.updatedMs}`} alt="" draggable={false} />
            ))}
          </span>
        </button>
      )}
    </header>
  );
}
