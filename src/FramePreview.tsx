import { fileUrl, type Filmstrip } from "./api";

/** 1:23.45 */
function clock(seconds: number): string {
  const safe = Math.max(seconds, 0);
  const m = Math.floor(safe / 60);
  return `${m}:${(safe - m * 60).toFixed(2).padStart(5, "0")}`;
}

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
  const frame = Math.min(Math.max(Math.round(time / strip.interval), 0), strip.frames - 1);
  const col = frame % strip.columns;
  const row = Math.floor(frame / strip.columns);
  const half = strip.frameWidth / 2;
  const left = Math.min(Math.max(x - half, 0), Math.max(width - strip.frameWidth, 0));
  return (
    <div className="frame-preview" style={{ left, width: strip.frameWidth }}>
      <div
        style={{
          width: strip.frameWidth,
          height: strip.frameHeight,
          backgroundImage: `url("${fileUrl(strip.path)}")`,
          backgroundSize: `${strip.columns * strip.frameWidth}px ${strip.rows * strip.frameHeight}px`,
          backgroundPosition: `-${col * strip.frameWidth}px -${row * strip.frameHeight}px`,
        }}
      />
      <span>{clock(time)}</span>
    </div>
  );
}
