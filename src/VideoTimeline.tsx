// The video editor's two tracks: clips on top, text under them.

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { fileUrl, type Clip } from "./api";
import { useMenu } from "./ContextMenu";
import { formatDuration } from "./format";
import {
  dragged, EDGE, fadeOf, layout, length, locate, MAX_FADE, MIN_SECONDS, moved, pieceName, shownAt, startOf, total,
  type Box, type Edit, type Piece, type Txt,
} from "./videoEdit";

type FadeSide = "fadeIn" | "fadeOut";
type Drag = { before: Edit } & (
  | { kind: "scrub" }
  | { kind: "move"; from: number; grab: number; startX: number; pointer: number; boxes: Box[]; shown: Box[] | null; to: number }
  | { kind: "trim"; i: number; side: "from" | "to"; startX: number; was: number; perSecond: number; boxes: Box[] }
  | { kind: "fade"; i: number; side: FadeSide; startX: number; was: number; perSecond: number }
  | { kind: "text"; key: number; part: "move" | "start" | "end"; grabbed: number; was: { start: number; end: number }; moved: boolean }
);

interface Props {
  edit: Edit | undefined;
  clips: Clip[];
  /** Where the playhead is, in seconds. */
  time: number;
  playing: boolean;
  locked: boolean;
  fit: boolean;
  selPiece: number | null;
  selText: number | null;
  onSeek: (time: number) => void;
  /** Something was pressed: stop playing and select it. */
  onPick: (piece: number | null, text: number | null) => void;
  /** Change the edit without an undo step, while something is being dragged. */
  onChange: (edit: Edit) => void;
  /** One undo step back to `before`. */
  onRemember: (before: Edit) => void;
  onRemove: (piece: number) => void;
}

export function VideoTimeline({ edit, clips, time, playing, locked, fit, selPiece, selText, onSeek, onPick, onChange, onRemember, onRemove }: Props) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const [room, setRoom] = useState(800);
  const strip = useRef<HTMLDivElement>(null);
  const showMenu = useMenu();

  const pieces = edit?.pieces ?? [];
  const duration = total(pieces);
  const boxes = pieces.length ? layout(pieces, room - 2 * EDGE, fit) : [];
  const shown = drag?.kind === "move" && drag.shown ? drag.shown : drag?.kind === "trim" ? trimmed(drag) : boxes;
  const { i: current, at } = locate(pieces, time);
  const head = shown[current] ? shown[current].x + shown[current].w * (at / length(pieces[current])) : 0;

  /** Where a moment is drawn: clips have a least width, so it isn't one scale throughout. */
  const xAt = (t: number, on: Box[]) => {
    const { i, at } = locate(pieces, t);
    return on[i] ? on[i].x + on[i].w * Math.max(0, Math.min(1, at / length(pieces[i]))) : 0;
  };
  const contentX = (clientX: number) => clientX - strip.current!.getBoundingClientRect().left + strip.current!.scrollLeft - 1;
  const timeAt = (x: number) => {
    const i = boxes.findIndex((b) => x < b.x + b.w + 2);
    if (i < 0) return duration;
    return startOf(pieces, i) + Math.max(0, Math.min(1, (x - boxes[i].x) / boxes[i].w)) * length(pieces[i]);
  };

  // Keep the playhead in sight.
  useEffect(() => {
    const el = strip.current;
    if (el && playing && (head < el.scrollLeft + 20 || head > el.scrollLeft + el.clientWidth - 20)) el.scrollLeft = head - 40;
  }, [head, playing]);

  useEffect(() => {
    const el = strip.current!;
    const size = new ResizeObserver(() => setRoom(el.clientWidth));
    size.observe(el);
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      size.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  function trimmed(d: Drag & { kind: "trim" }): Box[] {
    const w = Math.max(10, length(pieces[d.i]) * d.perSecond);
    const grew = w - d.boxes[d.i].w;
    // Only this clip changes size, and the edge held follows the mouse.
    return d.boxes.map((b, j) =>
      j === d.i ? { x: d.side === "from" ? b.x - grew : b.x, w } : j > d.i && d.side === "to" ? { x: b.x + grew, w: b.w } : b,
    );
  }

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const clipEl = target.closest<HTMLElement>("[data-piece]");
    const textEl = target.closest<HTMLElement>("[data-block]");
    if (!edit || e.button !== 0 || locked || (!clipEl && !textEl && !target.closest(".ve-ruler"))) return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    e.currentTarget.setPointerCapture(e.pointerId);
    const x = contentX(e.clientX);
    const before = edit;
    if (textEl) {
      const t = edit.texts.find((t) => t.key === Number(textEl.dataset.block))!;
      const was = shownAt(t, duration);
      onPick(null, t.key);
      // So the text picked is on the picture.
      if (time < was.start || time >= was.end) onSeek(was.start);
      const part = (target.dataset.part ?? "move") as "move" | "start" | "end";
      setDrag({ before, kind: "text", key: t.key, part, grabbed: timeAt(x), was, moved: false });
      return;
    }
    if (!clipEl) {
      onPick(selPiece, null);
      setDrag({ before, kind: "scrub" });
      onSeek(timeAt(x));
      return;
    }
    const i = pieces.findIndex((p) => p.key === Number(clipEl.dataset.piece));
    const p = pieces[i];
    const perSecond = boxes[i].w / length(p);
    onPick(p.key, null);
    const fade = target.dataset.fade as FadeSide | undefined;
    const side = target.dataset.side as "from" | "to" | undefined;
    if (fade) {
      setDrag({ before, kind: "fade", i, side: fade, startX: e.clientX, was: fadeOf(p, fade), perSecond });
    } else if (side) {
      setDrag({ before, kind: "trim", i, side, startX: e.clientX, was: p[side], perSecond, boxes });
      onSeek(startOf(pieces, i) + (side === "from" ? 0 : length(p) - 0.001));
    } else {
      setDrag({ before, kind: "move", from: i, to: i, grab: x - boxes[i].x, startX: x, pointer: e.clientX, boxes, shown: null });
      onSeek(timeAt(x));
    }
  };

  const moveTo = (d: Drag & { kind: "move" }, pointer: number) => {
    const x = contentX(pointer);
    if (!d.shown && Math.abs(x - d.startX) < 5) return;
    const next = dragged(d.boxes, d.from, x - d.grab);
    setDrag({ ...d, pointer, shown: next.boxes, to: next.to });
  };

  const setPiece = (i: number, patch: Partial<Piece>) =>
    edit && onChange({ ...edit, pieces: edit.pieces.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  const onMove = (e: PointerEvent) => {
    if (!drag || !edit) return;
    if (drag.kind === "scrub") return onSeek(timeAt(contentX(e.clientX)));
    if (drag.kind === "move") return moveTo(drag, e.clientX);
    if (drag.kind === "text") {
      const by = timeAt(contentX(e.clientX)) - drag.grabbed;
      if (!drag.moved && Math.abs(by) < 0.05) return;
      let { start, end } = drag.was;
      if (drag.part === "start") start = Math.max(0, Math.min(end - MIN_SECONDS, start + by));
      else if (drag.part === "end") end = Math.min(duration, Math.max(start + MIN_SECONDS, end + by));
      else {
        const shift = Math.max(-start, Math.min(duration - end, by));
        start += shift;
        end += shift;
      }
      if (!drag.moved) setDrag({ ...drag, moved: true });
      onSeek(drag.part === "end" ? end - 0.001 : start);
      return onChange({ ...edit, texts: edit.texts.map((t) => (t.key === drag.key ? { ...t, start, end } : t)) });
    }
    const p = edit.pieces[drag.i];
    const by = (e.clientX - drag.startX) / drag.perSecond;
    if (drag.kind === "fade") {
      const value = drag.was + (drag.side === "fadeIn" ? by : -by);
      return setPiece(drag.i, { [drag.side]: Math.round(Math.max(0, Math.min(MAX_FADE, length(p) / 2, value)) * 10) / 10 });
    }
    // A card has no saved clip to stop at, and no handles.
    const saved = (clips.find((c) => c.id === p.id)?.durationMs ?? 0) / 1000;
    const want = drag.was + by;
    const value = drag.side === "from" ? Math.max(0, Math.min(p.to - MIN_SECONDS, want)) : Math.min(saved, Math.max(p.from + MIN_SECONDS, want));
    setPiece(drag.i, { [drag.side]: value, untrimmed: false });
    onSeek(startOf(edit.pieces, drag.i) + (drag.side === "from" ? 0 : length({ ...p, [drag.side]: value }) - 0.001));
  };

  const end = (cancel: boolean) => {
    if (!drag || !edit) return;
    setDrag(null);
    if (drag.kind === "scrub") return;
    if (cancel) return onChange(drag.before);
    if (drag.kind === "move") {
      if (!drag.shown || drag.to === drag.from) return;
      const next = moved(edit.pieces, drag.from, drag.to);
      onRemember(drag.before);
      onChange({ ...edit, pieces: next });
      onSeek(startOf(next, drag.to));
    } else if (JSON.stringify(edit) !== JSON.stringify(drag.before)) onRemember(drag.before);
  };

  // Escape puts back what is being dragged, and goes no further.
  useEffect(() => {
    if (!drag) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end(true);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // A long timeline scrolls while a clip is held near either end.
  useEffect(() => {
    if (drag?.kind !== "move" || !drag.shown) return;
    const timer = setInterval(() => {
      const el = strip.current!;
      const { left, right } = el.getBoundingClientRect();
      const by = drag.pointer < left + 50 ? -14 : drag.pointer > right - 50 ? 14 : 0;
      if (!by) return;
      el.scrollLeft += by;
      moveTo(drag, drag.pointer);
    }, 30);
    return () => clearInterval(timer);
  }, [drag]);

  // While clips are being moved, texts stay where they are.
  const still = drag?.kind === "move" ? boxes : shown;
  const texts = lanes(edit?.texts ?? [], duration);

  return (
    <div ref={strip} className="ve-strip" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => end(false)} onPointerCancel={() => end(true)}>
      <div className={drag?.kind === "move" ? "ve-track moving" : "ve-track"} style={{ width: shown.length ? Math.max(...shown.map((b) => b.x + b.w)) + EDGE : 0 }}>
        <div className="ve-ruler">
          {ticks(pieces, boxes).map((t) => (
            <span key={t.x} style={{ left: t.x }}>{formatDuration(t.time * 1000)}</span>
          ))}
        </div>
        <div className="ve-clips">
          {pieces.map((p, i) => {
            const box = shown[i];
            const clip = clips.find((c) => c.id === p.id);
            const held = drag?.kind === "move" && drag.shown && drag.from === i;
            const trimming = drag?.kind === "trim" && drag.i === i;
            const classes = ["ve-clip", box.w < 56 && "narrow", selPiece === p.key && "sel", held && "held", trimming && "trimming", !clip && "card"];
            const perSecond = box.w / length(p);
            return (
              <div key={p.key} data-piece={p.key} className={classes.filter(Boolean).join(" ")} style={{ left: box.x, width: box.w }}
                title={`${pieceName(p, clips)}, ${length(p).toFixed(1)}s`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (locked) return;
                  onPick(p.key, null);
                  showMenu(e, [{ label: "Remove", onClick: () => onRemove(p.key) }]);
                }}>
                {clip?.thumbPath && <img src={fileUrl(clip.thumbPath)} alt="" draggable={false} />}
                <b>{box.w < 56 ? (clip ? i + 1 : "–") : pieceName(p, clips)}</b>
                <small>{length(p).toFixed(1)}s</small>
                {clip && (
                  <>
                    <span className={p.from <= 0.001 ? "ve-h l end" : "ve-h l"} data-side="from" />
                    <span className={p.to >= clip.durationMs / 1000 - 0.001 ? "ve-h r end" : "ve-h r"} data-side="to" />
                    {(["fadeIn", "fadeOut"] as const).map((side) => {
                      const wide = fadeOf(p, side) * perSecond;
                      const edge = side === "fadeIn" ? "left" : "right";
                      return (
                        <span key={side}>
                          <span className={`ve-ramp ${edge}`} style={{ width: wide }} />
                          <span className="ve-knob" data-fade={side} style={{ [edge]: Math.max(0, wide - 6) }}
                            title={`Fade ${side === "fadeIn" ? "in" : "out"}: ${fadeOf(p, side).toFixed(1)}s. Drag to change.`} />
                        </span>
                      );
                    })}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div className="ve-texts" style={{ height: texts.rows * 24 + 6 }}>
          {!texts.blocks.length && <span className="ve-empty">Text track</span>}
          {texts.blocks.map(({ text, start, end, row }) => {
            const left = xAt(start, still);
            return (
              <div key={text.key} data-block={text.key} className={selText === text.key ? "ve-block sel" : "ve-block"} title={`${text.value}, ${(end - start).toFixed(1)}s`}
                style={{ left, top: row * 24 + 3, width: Math.max(16, xAt(end - 0.001, still) - left) }}>
                <span className="ve-grip l" data-part="start" />
                {text.value}
                <span className="ve-grip r" data-part="end" />
              </div>
            );
          })}
        </div>
        {!(drag?.kind === "move" && drag.shown) && pieces.length > 0 && <div className="ve-head" style={{ left: head }} />}
      </div>
    </div>
  );
}

/** Texts that are on screen together each get their own row of the track. */
function lanes(texts: Txt[], duration: number) {
  const ends: number[] = [];
  const blocks = texts
    .map((text) => ({ text, ...shownAt(text, duration) }))
    .sort((a, b) => a.start - b.start)
    .map((block) => {
      let row = ends.findIndex((end) => end <= block.start + 0.001);
      if (row < 0) row = ends.length;
      ends[row] = block.end;
      return { ...block, row };
    });
  return { blocks, rows: Math.max(1, ends.length) };
}

/** A time above each clip, skipping those that would overlap. */
function ticks(pieces: Piece[], boxes: Box[]) {
  let last = -99;
  return boxes.flatMap((b, i) => {
    if (b.x - last < 48) return [];
    last = b.x;
    return [{ x: b.x, time: startOf(pieces, i) }];
  });
}
