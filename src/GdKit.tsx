import { useEffect, useState } from "react";
import { errorMessage, fileUrl, gdEquipKit, gdKit, gdRemoveKit, gdUseCurrentKit, type GdKit as Kit } from "./api";
import { useMenu } from "./ContextMenu";
import { useNotice } from "./Notice";

/** A level's icons: undefined while unknown, null if none are
 *  saved. `version` asks again after they are changed. */
export function useGdKit(levelId: number | undefined, version: number): Kit | null | undefined {
  const [found, setFound] = useState<{ levelId: number; kit: Kit | null }>();
  useEffect(() => {
    if (levelId === undefined) return;
    let live = true;
    gdKit(levelId)
      .then((kit) => live && setFound({ levelId, kit }))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [levelId, version]);
  return found && found.levelId === levelId ? found.kit : undefined;
}

/** The icons, with the buttons for them while the pointer or keyboard is there. */
export function GdKit({ levelId, kit, version, onChange }: { levelId: number; kit: Kit; version: number; onChange: () => void }) {
  const notify = useNotice();
  const menu = useMenu();
  const change = (done: Promise<void>) => void done.then(onChange).catch((e) => notify(errorMessage(e), "bad"));

  return (
    <div className="gd-kit">
      <div className="gd-kit-icons" role="img" aria-label="Your icons for this level">
        {/* The same look keeps its file names, so a new version is asked for by name. */}
        {kit.iconPaths.map((path) => (
          <span key={path}>
            <img src={`${fileUrl(path)}?v=${version}`} alt="" draggable={false} />
          </span>
        ))}
      </div>
      <div className="gd-kit-buttons">
        <button
          className="gd-tool"
          aria-label="Use this kit"
          title="Use this kit"
          onClick={() =>
            gdEquipKit(levelId)
              .then(() => notify("Sent to Geometry Dash."))
              .catch((e) => notify(errorMessage(e), "bad"))
          }
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 3L3 6l2 5 2-1v11h10V10l2 1 2-5-5-3a4 4 0 0 1-8 0z" />
          </svg>
        </button>
        <button
          className="gd-tool"
          aria-haspopup="menu"
          aria-label="Change these icons"
          title="Change these icons"
          onClick={(e) => {
            // Under the button, also when it was pressed with the keyboard.
            const at = e.currentTarget.getBoundingClientRect();
            menu(
              { preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(), clientX: at.left, clientY: at.bottom + 6 },
              {
                items: [
                  { label: "Use my current icons", icon: "refresh", onClick: () => change(gdUseCurrentKit(levelId)) },
                  { label: "Remove icons", icon: "trash", onClick: () => change(gdRemoveKit(levelId)) },
                ],
              },
            );
          }}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3" />
          </svg>
        </button>
      </div>
    </div>
  );
}
