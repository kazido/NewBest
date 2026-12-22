import { useState } from "react";
import { errorMessage, gdConfirmLevel, type GdLevel } from "./api";
import { GdLevelSearch } from "./GdLevelSearch";
import type { Faces } from "./GdDifficulty";
import { useNotice } from "./Notice";

/** On the page of a level known only by name: pick which real level it is. */
export function GdConfirmLevel({ level, faces, onDone }: { level: GdLevel; faces: Faces | null; onDone: (levelId: number) => void }) {
  const notify = useNotice();
  const [open, setOpen] = useState(false);

  async function confirm(real: GdLevel) {
    setOpen(false);
    try {
      await gdConfirmLevel(level.levelId, real);
      onDone(real.levelId);
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  return (
    <>
      <span className="gd-match warn">Not confirmed</span>
      <button onClick={() => setOpen(true)}>Find the real level</button>
      {open && <GdLevelSearch name={level.name} faces={faces} onPick={confirm} onClose={() => setOpen(false)} />}
    </>
  );
}
