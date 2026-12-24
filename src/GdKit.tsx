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

/** One icon, which opens into them all. */
export function GdKit({ levelId, kit, version, onChange }: { levelId: number; kit: Kit; version: number; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const notify = useNotice();
  const menu = useMenu();
  const change = (done: Promise<void>) => void done.then(onChange).catch((e) => notify(errorMessage(e), "bad"));
  // The same look keeps its file names, so a new version is asked for by name.
  const picture = (path: string) => <img key={path} src={`${fileUrl(path)}?v=${version}`} alt="" draggable={false} />;

  return (
    <div className="gd-kit">
      <button
        className="gd-kit-icons"
        aria-expanded={open}
        aria-label={open ? "Hide this level's icons" : "Show this level's icons"}
        title="Your icons for this level"
        onClick={() => setOpen(!open)}
      >
        {open ? kit.iconPaths.map(picture) : picture(kit.iconPaths[kit.main] ?? kit.iconPaths[0])}
      </button>
        <button
          className="gd-tool"
          onClick={() =>
            gdEquipKit(levelId)
              .then(() => notify("Sent to Geometry Dash."))
              .catch((e) => notify(errorMessage(e), "bad"))
          }
        >
          Use this kit
        </button>
        <button
          className="gd-tool"
          aria-haspopup="menu"
          onClick={(e) => {
            // Under the button, also when it was pressed with the keyboard.
            const at = e.currentTarget.getBoundingClientRect();
            menu(
              { preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation(), clientX: at.left, clientY: at.bottom + 6 },
              {
                items: [
                  { label: "Use the icons I'm wearing now", onClick: () => change(gdUseCurrentKit(levelId)) },
                  { label: "Remove these icons", onClick: () => change(gdRemoveKit(levelId)) },
                ],
              },
            );
          }}
        >
          Change
        </button>
    </div>
  );
}
