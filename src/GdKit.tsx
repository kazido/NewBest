import { useEffect, useState } from "react";
import { errorMessage, fileUrl, gdEquipKit, gdKit, type GdKit as Kit } from "./api";
import { useNotice } from "./Notice";

/** The icons a level was beaten with: undefined while unknown, null if none are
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
export function GdKit({ levelId, kit, version }: { levelId: number; kit: Kit; version: number }) {
  const [open, setOpen] = useState(false);
  const notify = useNotice();
  // The same look keeps its file names, so a new version is asked for by name.
  const picture = (path: string) => <img key={path} src={`${fileUrl(path)}?v=${version}`} alt="" draggable={false} />;

  return (
    <div className="gd-kit">
      <button
        className="gd-kit-icons"
        aria-expanded={open}
        aria-label={open ? "Hide the icons you beat it with" : "Show the icons you beat it with"}
        title="The icons you beat it with"
        onClick={() => setOpen(!open)}
      >
        {open ? kit.iconPaths.map(picture) : picture(kit.iconPaths[kit.main] ?? kit.iconPaths[0])}
      </button>
      {open && (
        <button
          className="gd-tool"
          onClick={() =>
            gdEquipKit(levelId)
              .then(() => notify("Sent to Geometry Dash."))
              .catch((e) => notify(errorMessage(e), "bad"))
          }
        >
          Use in game
        </button>
      )}
    </div>
  );
}
