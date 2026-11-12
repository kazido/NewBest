import { useLayoutEffect, useRef, useState } from "react";
import { fileUrl, type Filmstrip } from "./api";

/** 1:23.45 */
function clock(seconds: number): string {
  const safe = Math.max(seconds, 0);
  const m = Math.floor(safe / 60);
  return `${m}:${(safe - m * 60).toFixed(2).padStart(5, "0")}`;
}

/** CSS that shows the strip's frame nearest `time`, scaled to fill its box. */
function frameStyle(strip: Filmstrip, time: number): React.CSSProperties {
  const frame = Math.min(Math.max(Math.round(time / strip.interval), 0), strip.frames - 1);
  const col = frame % strip.columns;
  const row = Math.floor(frame / strip.columns);
  return {
    backgroundImage: `url("${fileUrl(strip.path)}")`,
    backgroundRepeat: "no-repeat",
    backgroundSize: `${strip.columns * 100}% ${strip.rows * 100}%`,
    backgroundPosition: `${strip.columns > 1 ? (col / (strip.columns - 1)) * 100 : 0}% ${strip.rows > 1 ? (row / (strip.rows - 1)) * 100 : 0}%`,
  };
}

const PREVIEW_WIDTH = 192;

/**
 * A small picture of the clip at `time`, floating above `x` (pixels from the
 * left edge of the surrounding box, which should be position: relative).
 */
export function FramePreview({
  strip,
  time,
  x,
  width,
}: {
  strip: Filmstrip;
  time: number;
  x: number;
  /** Width of the surrounding box, to keep the picture inside it. */
  width: number;
}) {
  const left = Math.min(Math.max(x - PREVIEW_WIDTH / 2, 0), Math.max(width - PREVIEW_WIDTH, 0));
  return (
    <div className="frame-preview" style={{ left, width: PREVIEW_WIDTH }}>
      <div style={{ width: PREVIEW_WIDTH, height: (PREVIEW_WIDTH * strip.frameHeight) / strip.frameWidth, ...frameStyle(strip, time) }} />
      <span>{clock(time)}</span>
    </div>
  );
}

/** The same frame, large, standing in for the video while the playhead is being dragged. */
export function BigFrame({ strip, time }: { strip: Filmstrip; time: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      const ratio = strip.frameWidth / strip.frameHeight;
      const w = Math.min(el.clientWidth, el.clientHeight * ratio);
      setSize({ w, h: w / ratio });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [strip]);
  return (
    <div className="big-frame" ref={box}>
      <div style={{ width: size.w, height: size.h, ...frameStyle(strip, time) }} />
    </div>
  );
}
