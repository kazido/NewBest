import { useEffect } from "react";
import { onGdAutoclipNote, takeGdAutoclipNote } from "./api";
import { useNotice } from "./Notice";

/** Says what went wrong with an autoclip once the window is being looked at, never over the game. */
export function GdAutoclipNotes() {
  const notify = useNotice();
  useEffect(() => {
    const show = () => {
      if (!document.hasFocus()) return;
      takeGdAutoclipNote()
        .then((text) => text && notify(text, "bad"))
        .catch(() => {});
    };
    const off = onGdAutoclipNote(show);
    window.addEventListener("focus", show);
    show();
    return () => {
      window.removeEventListener("focus", show);
      void off.then((stop) => stop());
    };
  }, [notify]);
  return null;
}
