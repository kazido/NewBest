import { useEffect, useState } from "react";

/** Escape closes the dialog wherever focus is, and focus goes back to where it was on closing. */
export function useDialog(onClose: () => void) {
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => opener?.focus(), [opener]);
  useEffect(() => {
    // On the window: focus falls outside a dialog when one of its buttons is disabled.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
}
