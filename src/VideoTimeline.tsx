// The video editor's two tracks: clips on top, text under them. Dragging a clip
// sideways opens or closes black before it, and past a neighbour swaps them.

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { fileUrl, type Clip } from "./api";
import { useMenu } from "./ContextMenu";
import { formatDuration } from "./format";
import {
  clipsEnd, durationOf, EDGE, endFadeOf, fadeOf, layout, length, MAX_END_FADE, MAX_FADE, MAX_OUTRO, MIN_SECONDS, pieceName,
  reorder, scaleFor, segments, shownAt, startOf, type Edit, type Piece, type Scale, type Txt,
} from "./videoEdit";

type FadeSide = "fadeIn" | "fadeOut";
/** A black gap shorter than this on screen snaps shut. */
const SNAP = 10;

/** The scale is held still while dragging, so nothing shifts under the mouse. */
type Drag = { before: Edit; scale: Scale } & (
  | { kind: "scrub" }
  | { kind: "move"; key: number; grab: number; startX: number; pointer: number; left: number | null }
  | { kind: "trim"; i: number; side: "from" | "to"; startX: number; was: number }
  | { kind: "fade"; i: number; side: FadeSide; startX: number; was: number }
  | { kind: "end"; startX: number; was: number }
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
  const duration = edit ? durationOf(edit) : 0;
  const scale = drag?.scale ?? (edit ? scaleFor(edit, room - 2 * EDGE, fit) : { perSecond: 14, base: 0, least: 44 });
  const view = layout(edit ?? { name: "", pieces: [], texts: [], endFade: 0 }, scale);
  const head = view.xAt(time);
  // A clip trimmed at its start keeps the edge held under the mouse.
  let shift = 0;
  if (drag?.kind === "trim" && drag.side === "from") {
    shift = layout(drag.before, scale).boxes[drag.i].w - view.boxes[drag.i].w;
  }
  const boxes = view.boxes.map((b, i) => (drag?.kind === "trim" && i >= drag.i ? { ...b, x: b.x + shift } : b));
  const contentX = (clientX: number) => clientX - strip.current!.getBoundingClientRect().left + strip.current!.scrollLeft - 1;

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

  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const clipEl = target.closest<HTMLElement>("[data-piece]");
    const textEl = target.closest<HTMLElement>("[data-block]");
    if (!edit || e.button !== 0 || locked || (!clipEl && !textEl && !target.closest(".ve-ruler, .ve-end"))) return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    e.currentTarget.setPointerCapture(e.pointerId);
    const x = contentX(e.clientX);
    const held = { before: edit, scale };
    if (target.closest(".ve-end")) {
      onPick(null, null);
      onSeek(duration - 0.001);
      setDrag({ ...held, kind: "end", startX: e.clientX, was: endFadeOf(edit) });
      return;
    }
    if (textEl) {
      const t = edit.texts.find((t) => t.key === Number(textEl.dataset.block))!;
      const was = shownAt(t);
      onPick(null, t.key);
      // So the text picked is on the picture.
      if (time < was.start || time >= was.end) onSeek(was.start);
      const part = (target.dataset.part ?? "move") as "move" | "start" | "end";
      setDrag({ ...held, kind: "text", key: t.key, part, grabbed: view.timeAt(x), was, moved: false });
      return;
    }
    if (!clipEl) {
      onPick(selPiece, null);
      setDrag({ ...held, kind: "scrub" });
      onSeek(view.timeAt(x));
      return;
    }
    const i = pieces.findIndex((p) => p.key === Number(clipEl.dataset.piece));
    const p = pieces[i];
    onPick(p.key, null);
    const fade = target.dataset.fade as FadeSide | undefined;
    const side = target.dataset.side as "from" | "to" | undefined;
    if (fade) {
      setDrag({ ...held, kind: "fade", i, side: fade, startX: e.clientX, was: fadeOf(p, fade) });
    } else if (side) {
      setDrag({ ...held, kind: "trim", i, side, startX: e.clientX, was: p[side] });
      onSeek(startOf(pieces, i) + (side === "from" ? 0 : length(p) - 0.001));
    } else {
      setDrag({ ...held, kind: "move", key: p.key, grab: x - boxes[i].x, startX: x, pointer: e.clientX, left: null });
      onSeek(view.timeAt(x));
    }
  };

  /** Worked out from where the drag began each time: past a neighbour's middle
   *  the clips swap, short of it the black before this one grows or shrinks. */
  const moveTo = (d: Drag & { kind: "move" }, pointer: number) => {
    const x = contentX(pointer);
    if (d.left === null && Math.abs(x - d.startX) < 5) return;
    const list = d.before.pieces;
    const was = layout(d.before, d.scale).boxes;
    const from = list.findIndex((p) => p.key === d.key);
    const middle = x - d.grab + was[from].w / 2;
    const to = was.filter((b, j) => j !== from && b.x + b.w / 2 < middle).length;
    let next = reorder(list, from, to);
    if (to === from) {
      const gap = list[from].gap + (x - d.startX) / d.scale.perSecond;
      next = list.map((p, j) => (j === from ? { ...p, gap: gap * d.scale.perSecond < SNAP ? 0 : Math.round(gap * 10) / 10 } : p));
    }
    onChange({ ...d.before, pieces: next });
    onSeek(startOf(next, to));
    setDrag({ ...d, pointer, left: Math.max(EDGE, x - d.grab) });
  };

  const setPiece = (i: number, patch: Partial<Piece>) =>
    edit && onChange({ ...edit, pieces: edit.pieces.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  const onMove = (e: PointerEvent) => {
    if (!drag || !edit) return;
    if (drag.kind === "scrub") return onSeek(view.timeAt(contentX(e.clientX)));
    if (drag.kind === "move") return moveTo(drag, e.clientX);
    if (drag.kind === "text") {
      const by = view.timeAt(contentX(e.clientX)) - drag.grabbed;
      const most = clipsEnd(pieces) + MAX_OUTRO;
      if (!drag.moved && Math.abs(by) < 0.05) return;
      let { start, end } = drag.was;
      if (drag.part === "start") start = Math.max(0, Math.min(end - MIN_SECONDS, start + by));
      else if (drag.part === "end") end = Math.min(most, Math.max(start + MIN_SECONDS, end + by));
      else {
        const shift = Math.max(-start, Math.min(most - end, by));
        start += shift;
        end += shift;
      }
      if (!drag.moved) setDrag({ ...drag, moved: true });
      onSeek(drag.part === "end" ? end - 0.001 : start);
      return onChange({ ...edit, texts: edit.texts.map((t) => (t.key === drag.key ? { ...t, start, end } : t)) });
    }
    if (drag.kind === "end") {
      const last = segments(edit).pop()!;
      const value = drag.was - (e.clientX - drag.startX) / (drag.scale.perSecond || 1);
      return onChange({ ...edit, endFade: Math.round(Math.max(0, Math.min(MAX_END_FADE, last.length, value)) * 10) / 10 });
    }
    const p = edit.pieces[drag.i];
    const by = (e.clientX - drag.startX) / (drag.scale.perSecond || 1);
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
    if (JSON.stringify(edit) !== JSON.stringify(drag.before)) onRemember(drag.before);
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
    if (drag?.kind !== "move" || drag.left === null) return;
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

  const texts = lanes(edit?.texts ?? []);
  const moving = drag?.kind === "move" && drag.left !== null;
  const ending = edit ? endFadeOf(edit) : 0;
  const last = edit ? segments(edit).pop() : undefined;
  const endX = view.xAt(duration);
  const endWide = endX - view.xAt(duration - ending);
  const width = Math.max(view.end, ...texts.blocks.map((b) => view.xAt(b.end))) + (drag?.kind === "text" ? 200 : 16);

  return (
    <div ref={strip} className="ve-strip" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => end(false)} onPointerCancel={() => end(true)}>
      <div className={moving ? "ve-track moving" : "ve-track"} style={{ width: pieces.length ? width : 0 }}>
        <div className="ve-ruler">
          {ticks(pieces, view.boxes).map((t) => (
            <span key={t.x} style={{ left: t.x }}>{formatDuration(t.time * 1000)}</span>
          ))}
        </div>
        <div className="ve-clips">
          {pieces.map((p, i) => p.gap > 0.001 && (
            <span key={`gap-${p.key}`} className="ve-black" style={{ left: view.xAt(startOf(pieces, i) - p.gap), width: Math.max(8, p.gap * scale.perSecond) }}
              title={`${p.gap.toFixed(1)}s of black`}>
              {p.gap.toFixed(1)}s
            </span>
          ))}
          {pieces.map((p, i) => {
            const held = drag?.kind === "move" && drag.key === p.key && drag.left !== null;
            const box = held ? { ...boxes[i], x: drag.left! } : boxes[i];
            const clip = clips.find((c) => c.id === p.id);
            const trimming = drag?.kind === "trim" && drag.i === i;
            const classes = ["ve-clip", box.w < 56 && "narrow", selPiece === p.key && "sel", held && "held", trimming && "trimming"];
            const perSecond = box.w / length(p);
            return (
              <div key={p.key} data-piece={p.key} className={classes.filter(Boolean).join(" ")} style={{ left: box.x, width: box.w }}
                title={`${pieceName(p, clips)}, ${length(p).toFixed(1)}s`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (locked) return;
                  onPick(p.key, null);
                  showMenu(e, [{ label: "Remove", icon: "trash", onClick: () => onRemove(p.key) }]);
                }}>
                {clip?.thumbPath && <img src={fileUrl(clip.thumbPath)} alt="" draggable={false} />}
                <b>{box.w < 56 ? i + 1 : pieceName(p, clips)}</b>
                <small>{length(p).toFixed(1)}s</small>
                {clip && (
                  <>
                    <span className={p.from <= 0.001 ? "ve-h l end" : "ve-h l"} data-side="from" />
                    <span className={p.to >= clip.durationMs / 1000 - 0.001 ? "ve-h r end" : "ve-h r"} data-side="to" />
                    {(["fadeIn", "fadeOut"] as const).map((side) => {
                      // Where the video ends with this clip, the end fade takes its place.
                      if (side === "fadeOut" && i === pieces.length - 1 && last?.piece) return null;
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
            const left = view.xAt(start);
            return (
              <div key={text.key} data-block={text.key} className={selText === text.key ? "ve-block sel" : "ve-block"} title={`${text.value}, ${(end - start).toFixed(1)}s`}
                style={{ left, top: row * 24 + 3, width: Math.max(16, view.xAt(end) - left) }}>
                <span className="ve-grip l" data-part="start" />
                {text.value}
                <span className="ve-grip r" data-part="end" />
              </div>
            );
          })}
        </div>
        {pieces.length > 0 && (
          <>
            <span className="ve-ramp right ve-end-ramp" style={{ left: endX + shift - endWide, width: endWide }} />
            <span className="ve-knob ve-end" style={{ left: endX + shift - Math.max(6, endWide) - 5 }}
              title={`Fade out at the end of the video: ${ending.toFixed(1)}s. Drag to change.`} />
          </>
        )}
        {!moving && pieces.length > 0 && <div className="ve-head" style={{ left: head }} />}
      </div>
    </div>
  );
}

/** Texts that are on screen together each get their own row of the track. */
function lanes(texts: Txt[]) {
  const ends: number[] = [];
  const blocks = texts
    .map((text) => ({ text, ...shownAt(text) }))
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
function ticks(pieces: Piece[], boxes: { x: number }[]) {
  let last = -99;
  return boxes.flatMap((b, i) => {
    if (b.x - last < 48) return [];
    last = b.x;
    return [{ x: b.x, time: startOf(pieces, i) }];
  });
}
