import { useEffect, useState } from "react";
import { errorMessage, fileUrl, gdEquipKit, gdKit, type GdKit as Kit } from "./api";
import { useNotice } from "./Notice";

/** The icons a level was beaten with: one, which opens into them all. Nothing
 *  until they are known. `version` asks again after they are changed. */
export function GdKit({ levelId, version }: { levelId: number; version: number }) {
  const [kit, setKit] = useState<Kit | null>(null);
  const [open, setOpen] = useState(false);
  const notify = useNotice();

  useEffect(() => {
    let live = true;
    gdKit(levelId)
      .then((found) => live && setKit(found))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [levelId, version]);

  if (!kit) return null;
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
