import { useEffect, useRef, useState, type CSSProperties } from "react";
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

const STAGGER = 40;
const SLIDE = 240;

/** The cube, with the rest behind it until it is clicked. The buttons come once
 *  the last icon is out. */
export function GdKit({ levelId, kit, version, onChange }: { levelId: number; kit: Kit; version: number; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const timer = useRef<number>(undefined);
  const notify = useNotice();
  const menu = useMenu();
  const change = (done: Promise<void>) => void done.then(onChange).catch((e) => notify(errorMessage(e), "bad"));
  useEffect(() => () => clearTimeout(timer.current), []);
  // The pictures come in the game's order, the cube first.
  const [cube, ...others] = kit.iconPaths;
  // The same look keeps its file names, so a new version is asked for by name.
  const picture = (path: string) => <img src={`${fileUrl(path)}?v=${version}`} alt="" draggable={false} />;

  function toggle() {
    clearTimeout(timer.current);
    setReady(false);
    setOpen(!open);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";
    if (!open) timer.current = window.setTimeout(() => setReady(true), still ? 0 : (others.length - 1) * STAGGER + SLIDE);
  }

  return (
    <div className={["gd-kit", open && "open", ready && "ready"].filter(Boolean).join(" ")}>
      <div className="gd-kit-icons">
        <button
          className="gd-kit-cube"
          aria-expanded={open}
          aria-label={open ? "Hide this level's icons" : "Show this level's icons"}
          title="Your icons for this level"
          onClick={toggle}
        >
          {picture(cube)}
        </button>
        {others.map((path, i) => (
          <span key={path} aria-hidden={!open} style={{ "--n": i, "--back": others.length - 1 - i, zIndex: others.length - i } as CSSProperties}>
            {picture(path)}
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
