import { useEffect, useRef, useState } from "react";
import { clipKeyframes, type Clip } from "./api";
import { type KeyframeStatus, type TrimState } from "./TrimPanel";

export function useClipTrim(clip: Clip, duration: number, askForStrip: () => void) {
  const [trim, setTrim] = useState<TrimState | null>(null);
  const [keyframes, setKeyframes] = useState<number[]>([]);
  const [keyframeStatus, setKeyframeStatus] = useState<KeyframeStatus>("loading");
  const keyframesFor = useRef<string | null>(null);
  useEffect(() => {
    setTrim(null);
    setKeyframes([]);
    setKeyframeStatus("loading");
    return () => { keyframesFor.current = null; };
  }, [clip.id, clip.sizeBytes]);

  function openTrim() {
    if (trim) return setTrim(null);
    setTrim({ start: 0, end: duration || clip.durationMs / 1000, precise: false });
    // Only use the answer if it is still about this clip (and this version of it).
    const key = `${clip.id}-${clip.sizeBytes}`;
    keyframesFor.current = key;
    setKeyframes([]);
    setKeyframeStatus("loading");
    clipKeyframes(clip.id)
      .then((found) => {
        if (keyframesFor.current !== key) return;
        setKeyframes(found);
        setKeyframeStatus(found.length > 0 ? "ready" : "failed");
      })
      .catch(() => keyframesFor.current === key && setKeyframeStatus("failed"));
    askForStrip();
  }

  return { trim, setTrim, keyframes, keyframeStatus, openTrim };
}
