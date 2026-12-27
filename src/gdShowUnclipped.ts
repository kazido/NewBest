// Whether level pages show the recorded runs that have no clip. Off unless
// asked for: only the look, every run still counts.

import { useState } from "react";

const KEY = "gdShowUnclipped";

export function useShowUnclipped(): [boolean, (on: boolean) => void] {
  const [show, setShow] = useState(() => {
    try {
      return localStorage.getItem(KEY) === "on";
    } catch {
      return false;
    }
  });
  return [
    show,
    (on) => {
      setShow(on);
      try {
        localStorage.setItem(KEY, on ? "on" : "off");
      } catch {
        // Kept for this visit only.
      }
    },
  ];
}
