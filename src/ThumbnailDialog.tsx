// "Make thumbnail": a frame from one of the level's clips with its name on it,
// saved as a picture for YouTube.

import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { save } from "@tauri-apps/plugin-dialog";
import { clipPercent, errorMessage, fileUrl, gdThumbSave, type Clip } from "./api";
import { formatDuration } from "./format";
import { useNotice } from "./Notice";
import { Select } from "./Select";
import {
  drawThumbnail, FONTS, frameScore, HEIGHT, loadThumbFonts, PLACES, readFrame, COLORS, thumbnailJpeg, thumbnailPng, WIDTH,
  type Frame, type Look,
} from "./thumbDraw";
import { png } from "./gdCardPng";
import { playUiSound } from "./uiSounds";
import { useDialog } from "./useDialog";
import "./styles/thumbnail.css";

const STEP = 0.1;
/** Moments tried when picking a frame. */
const TRIES = 9;
const CHOICE = "thumbnail-look";

/** The last font, color and place used. */
function storedLook(): Pick<Look, "font" | "color" | "place"> {
  let stored: Partial<Look> = {};
  try {
    stored = JSON.parse(localStorage.getItem(CHOICE) ?? "{}");
  } catch {
    // Start over.
  }
  return {
    font: FONTS.find((f) => f.id === stored.font)?.id ?? "birthstone",
    color: COLORS.find((c) => c.id === stored.color)?.id ?? "level",
    place: PLACES.find((p) => p.id === stored.place)?.id ?? "middle",
  };
}

const fromStart = (c: Clip) => !!c.run && !c.run.practice && !c.run.noclip && !c.run.startPos && !c.run.startPercent;

/** The winning run if there is one, else the run that got furthest. */
function bestClip(clips: Clip[]) {
  const rank = (c: Clip) => (fromStart(c) ? (c.run!.result === "completed" ? 1000 : (c.run!.endPercent ?? 0)) : -1);
  return clips.reduce((best, c) => (rank(c) > rank(best) ? c : best));
}

const clipLabel = (c: Clip) => {
  if (c.run?.result === "completed" && fromStart(c)) return `${c.title} (the win)`;
  return c.run?.endPercent != null ? `${c.title} (${c.run.startPercent ?? 0}–${c.run.endPercent}%)` : c.title;
};

/** The stretch of a clip that shows the level being played, away from its start and end. */
async function playedPart(clip: Clip, duration: number): Promise<[number, number]> {
  const curve = await clipPercent(clip.id).catch(() => null);
  const inside = curve?.points.filter(([, percent]) => percent >= 8 && percent <= 92) ?? [];
  if (inside.length > 1) {
    const from = inside[0][0];
    const to = inside[inside.length - 1][0];
    if (to - from > 2) return [from, to];
  }
  return [duration * 0.15, duration * 0.8];
}

interface Props {
  clips: Clip[];
  levelName: string;
  /** A moment picked in the player, shown instead of looking for one. */
  startAt?: number;
  onClose: () => void;
}

export function ThumbnailDialog({ clips, levelName, startAt, onClose }: Props) {
  useDialog(onClose);
  const notify = useNotice();
  const [clip, setClip] = useState(() => bestClip(clips));
  const [look, setLook] = useState<Look>(() => ({ ...storedLook(), name: levelName, size: 1 }));
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(clip.durationMs / 1000);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [fonts, setFonts] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [looking, setLooking] = useState(true);
  /** Good moments of this clip, best first. */
  const picks = useRef<number[]>([]);
  const pick = useRef(0);
  const video = useRef<HTMLVideoElement>(null);
  /** One seek at a time; the latest wish wins. */
  const seeking = useRef<{ done: () => void } | null>(null);

  const change = (patch: Partial<Look>) => setLook((l) => ({ ...l, ...patch }));

  useEffect(() => {
    const { font, color, place } = look;
    localStorage.setItem(CHOICE, JSON.stringify({ font, color, place }));
  }, [look.font, look.color, look.place]);

  useEffect(() => {
    loadThumbFonts()
      .catch((e) => setProblem(errorMessage(e)))
      .finally(() => setFonts(true));
  }, []);

  const seek = useCallback(
    (to: number) =>
      new Promise<void>((done) => {
        const v = video.current;
        if (!v) return done();
        seeking.current?.done();
        seeking.current = { done };
        v.currentTime = Math.max(0, Math.min(to, v.duration - 0.05));
      }),
    [],
  );

  const show = async (to: number) => {
    setTime(to);
    await seek(to);
    const v = video.current;
    if (v?.videoWidth) setFrame(readFrame(v, v.videoWidth, v.videoHeight));
  };

  // Closing stops the search.
  useEffect(() => () => void loaded.current++, []);
  /** Try moments across the played part and show the best. */
  const loaded = useRef(0);
  const held = useRef(startAt);
  async function choose() {
    const v = video.current!;
    const mine = ++loaded.current;
    setDuration(v.duration);
    if (held.current != null) {
      await show(held.current);
      setLooking(false);
      return;
    }
    const [from, to] = await playedPart(clip, v.duration);
    const scored: [number, number][] = [];
    // Seeking is slow in some clips, so show the best so far as they are tried.
    for (let i = 0; i < TRIES; i++) {
      const at = from + ((to - from) * (i + 0.5)) / TRIES;
      await seek(at);
      // Another clip was opened, or the player started scrubbing.
      if (mine !== loaded.current) return;
      const score = frameScore(v);
      const best = scored.every(([, other]) => score > other);
      scored.push([at, score]);
      picks.current = [...scored].sort((a, b) => b[1] - a[1]).map(([t]) => t);
      pick.current = 0;
      if (best) {
        setTime(at);
        setFrame(readFrame(v, v.videoWidth, v.videoHeight));
        setLooking(false);
      }
    }
    await show(picks.current[0]);
  }

  /** The player is choosing now: stop looking. */
  const scrub = (to: number) => {
    loaded.current++;
    void show(to);
  };

  const another = () => {
    held.current = undefined;
    if (!picks.current.length) {
      setLooking(true);
      void choose();
      return;
    }
    pick.current = (pick.current + 1) % picks.current.length;
    scrub(picks.current[pick.current]);
  };

  const openClip = (id: string) => {
    const next = clips.find((c) => String(c.id) === id)!;
    if (next === clip) return;
    loaded.current++;
    held.current = undefined;
    picks.current = [];
    setProblem(null);
    setLooking(true);
    setClip(next);
  };

  // The small previews follow a moment later, so scrubbing and typing stay quick.
  const smallFrame = useDeferredValue(fonts ? frame : null);
  const smallLook = useDeferredValue(look);

  async function copy() {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png(thumbnailPng(frame!, look)) })]);
      playUiSound("share");
      notify("Thumbnail copied.");
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  async function saveFile() {
    try {
      const blob = await thumbnailJpeg(frame!, look);
      const safe = look.name.replace(/[<>:"/\\|?*]/g, "").trim() || "Level";
      const path = await save({ defaultPath: `${safe} thumbnail.jpg`, filters: [{ name: "Picture", extensions: ["jpg"] }] });
      if (!path) return;
      await gdThumbSave(path, new Uint8Array(await blob.arrayBuffer()));
      notify("Thumbnail saved.");
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  const ready = !!frame && fonts && !looking;

  return createPortal(
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal thumb" role="dialog" aria-label="Thumbnail" data-busy onMouseDown={(e) => e.stopPropagation()}>
        <div className="thumb-main">
          <div className="thumb-view">
            {frame && fonts ? <Picture frame={frame} look={look} width={WIDTH} /> : <span className="muted">{problem ?? "Reading the clip…"}</span>}
          </div>
          <video
            key={clip.id}
            ref={video}
            className="thumb-video"
            src={fileUrl(clip.path)}
            crossOrigin="anonymous"
            muted
            preload="auto"
            onLoadedData={() => void choose()}
            onSeeked={() => {
              seeking.current?.done();
              seeking.current = null;
            }}
            onError={() => setProblem("This clip can't be read here. Pick another one.")}
          />
          <div className="thumb-frame">
            <button className="icon-only" title="Back a little" aria-label="Back a little" disabled={!ready} onClick={() => scrub(Math.max(0, time - STEP))}>
              ‹
            </button>
            <input
              type="range"
              aria-label="Frame"
              min={0}
              max={duration}
              step={0.05}
              value={time}
              disabled={!ready}
              onChange={(e) => scrub(Number(e.target.value))}
            />
            <button className="icon-only" title="On a little" aria-label="On a little" disabled={!ready} onClick={() => scrub(Math.min(duration, time + STEP))}>
              ›
            </button>
            <span className="muted thumb-time">{formatDuration(time * 1000)}</span>
            <button disabled={!ready} onClick={another}>
              Another frame
            </button>
          </div>
          {clips.length > 1 && (
            <Select
              aria-label="Clip"
              value={String(clip.id)}
              options={clips.map((c) => ({ value: String(c.id), label: clipLabel(c) }))}
              onChange={openClip}
            />
          )}
        </div>
        <div className="thumb-side">
          <input type="text" aria-label="Name" value={look.name} maxLength={60} onChange={(e) => change({ name: e.target.value })} />
          <div className="thumb-choices fonts">
            {FONTS.map((f) => (
              <Choice key={f.id} name={f.name} on={look.font === f.id} frame={smallFrame} look={{ ...smallLook, font: f.id }} onPick={() => change({ font: f.id })} />
            ))}
          </div>
          <div className="thumb-choices colors">
            {COLORS.map((c) => (
              <Choice key={c.id} name={c.name} on={look.color === c.id} frame={smallFrame} look={{ ...smallLook, color: c.id }} onPick={() => change({ color: c.id })} />
            ))}
          </div>
          <div className="thumb-row">
            {PLACES.map((p) => (
              <button key={p.id} className={look.place === p.id ? "chip on" : "chip"} aria-pressed={look.place === p.id} onClick={() => change({ place: p.id })}>
                {p.name}
              </button>
            ))}
            <input type="range" aria-label="Text size" title="Text size" min={0.6} max={1.1} step={0.01} value={look.size} onChange={(e) => change({ size: Number(e.target.value) })} />
          </div>
          <div className="modal-actions">
            <button onClick={onClose}>Close</button>
            <button disabled={!ready} onClick={() => void copy()}>
              Copy
            </button>
            <button className="primary" disabled={!ready} onClick={() => void saveFile()}>
              Save
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Picture({ frame, look, width }: { frame: Frame; look: Look; width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    drawThumbnail(canvas.current!, frame, look);
  }, [frame, look.name, look.font, look.color, look.place, look.size]);
  return <canvas ref={canvas} width={width} height={(width * HEIGHT) / WIDTH} />;
}

/** A font or color, shown on the real thumbnail. */
function Choice({ name, on, frame, look, onPick }: { name: string; on: boolean; frame: Frame | null; look: Look; onPick: () => void }) {
  return (
    <button className={on ? "thumb-choice on" : "thumb-choice"} aria-pressed={on} onClick={onPick}>
      {frame ? <Picture frame={frame} look={look} width={240} /> : <span className="thumb-blank" />}
      <span>{name}</span>
    </button>
  );
}
