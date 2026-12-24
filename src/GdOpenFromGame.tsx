import { useEffect } from "react";
import { onGdOpenLevel, type GdLevel } from "./api";
import { BUSY } from "./GdCelebration";
import { useNotice } from "./Notice";

/** Goes to the level the game asked to have shown, unless that would lose a trim
 *  or a form. */
export function GdOpenFromGame({ onOpen }: { onOpen: (level: GdLevel) => void }) {
  const notify = useNotice();
  useEffect(() => {
    const off = onGdOpenLevel((level) => {
      if (document.querySelector(BUSY)) notify(`Finish this first, then open ${level.name} again.`);
      else onOpen(level);
    });
    return () => void off.then((stop) => stop());
  }, [onOpen, notify]);
  return null;
}
