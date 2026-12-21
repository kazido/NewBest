import { useEffect, useRef, useState } from "react";
import { clipFilmstrip, type Clip, type Filmstrip } from "./api";

export function useFilmstrip(clip: Clip) {
  // Tiny frames along the clip, made the first time they're wanted.
  const [strip, setStrip] = useState<Filmstrip | null>(null);
  const stripAsked = useRef<string | null>(null);
  function askForStrip() {
    const key = `${clip.id}-${clip.sizeBytes}`;
    if (stripAsked.current === key) return;
    stripAsked.current = key;
    clipFilmstrip(clip.id)
      .then((s) => stripAsked.current === key && setStrip(s))
      .catch(() => {
        if (stripAsked.current === key) stripAsked.current = null;
      });
  }
  useEffect(() => {
    setStrip(null);
    return () => { stripAsked.current = null; };
  }, [clip.id, clip.sizeBytes]);
  return { strip, askForStrip };
}
