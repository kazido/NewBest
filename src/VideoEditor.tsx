// "Make level video": a very simple editor. Pick a template, drag clips to
// reorder, trim their ends, place text, and render one new video.

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cancelJoin, clipPercent, errorMessage, fileUrl, joinClips, onJoinProgress, revealInFolder, type Clip, type PercentCurve } from "./api";
import { useMenu } from "./ContextMenu";
import { formatDuration } from "./format";
import { useDialog } from "./useDialog";
import {
  build, dragged, EDGE, FADE, layout, length, load, locate, MIN_SECONDS, moved, newKey, pieceName, SIZES, startOf,
  storageKey, templateClips, toItems, total, type Box, type Edit, type Piece, type Template,
} from "./videoEdit";
import "./styles/editor.css";

const TEMPLATES: [Template, string, string][] = [
  ["progress", "Progress", "Each new best from just before its death, then the win"],
  ["runs", "Level in runs", "The whole level from 0 to 100 in as few runs as possible"],
];

type Drag =
  | { kind: "scrub" }
  | { kind: "move"; from: number; grab: number; startX: number; pointer: number; boxes: Box[]; shown: Box[] | null; to: number }
  | { kind: "trim"; i: number; side: "from" | "to"; startX: number; was: number; perSecond: number; boxes: Box[]; before: Edit };

export function VideoEditor({ clips, levelId, levelName, onClose }: { clips: Clip[]; levelId: number; levelName: string; onClose: () => void }) {
  const [tpl, setTpl] = useState<Template>("progress");
  const [edits, setEdits] = useState<Partial<Record<Template, Edit>>>(() => ({
    progress: load(storageKey(levelId, "progress"), clips) ?? undefined,
    runs: load(storageKey(levelId, "runs"), clips) ?? undefined,
  }));
  const edit = edits[tpl];
  const needed = edit ? [] : templateClips(tpl, clips);
  const curves = useCurves(needed);
  const reading = needed.filter((c) => !curves.has(c.id)).length;

  const [history, setHistory] = useState<{ tpl: Template; edit: Edit }[]>([]);
  /** The templates changed by hand: only those are saved. */
  const touched = useRef(new Set<Template>());
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selPiece, setSelPiece] = useState<number | null>(null);
  const [selText, setSelText] = useState<number | null>(null);
  const [fit, setFit] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [room, setRoom] = useState(800);
  const [fraction, setFraction] = useState<number | null>(null);
  const [done, setDone] = useState<Clip | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = fraction !== null;
  const showMenu = useMenu();

  const strip = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLDivElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  /** Two players, so the next clip is ready while this one plays. */
  const videos = [useRef<HTMLVideoElement>(null), useRef<HTMLVideoElement>(null)];
  const [, setLoaded] = useState(0);
  const typedInto = useRef<number | null>(null);
  const textDrag = useRef<{ key: number; dx: number; dy: number; before: Edit; moved: boolean } | null>(null);

  const pieces = edit?.pieces ?? [];
  const duration = total(pieces);
  const now = Math.max(0, Math.min(time, duration - 0.001));
  const { i: current, at } = locate(pieces, now);
  const piece = pieces[current] as Piece | undefined;
  const text = piece?.texts.find((t) => t.key === selText);
  const selected = pieces.find((p) => p.key === selPiece);
  const clipOf = (p?: Piece) => clips.find((c) => c.id === p?.id);

  useEffect(() => {
    if (!edit && !reading) setEdits((all) => ({ ...all, [tpl]: build(tpl, clips, curves, levelName) }));
  }, [edit, reading, tpl]);

  useEffect(() => {
    if (edit && !drag && touched.current.has(tpl)) localStorage.setItem(storageKey(levelId, tpl), JSON.stringify(edit));
  }, [edit, drag]);

  const set = (next: Edit) => setEdits((all) => ({ ...all, [tpl]: next }));
  /** One step of undo, taken before a change. */
  const remember = (before: Edit | undefined = edit) => {
    if (!before) return;
    touched.current.add(tpl);
    setHistory((h) => [...h.slice(-99), { tpl, edit: before }]);
  };
  const change = (next: Edit) => {
    remember();
    set(next);
  };
  const undo = () => {
    const step = history[history.length - 1];
    if (!step) return;
    setHistory(history.slice(0, -1));
    setPlaying(false);
    setTpl(step.tpl);
    touched.current.add(step.tpl);
    setEdits((all) => ({ ...all, [step.tpl]: step.edit }));
  };
  const reset = () => {
    remember();
    touched.current.delete(tpl);
    localStorage.removeItem(storageKey(levelId, tpl));
    setPlaying(false);
    setTime(0);
    setEdits((all) => ({ ...all, [tpl]: undefined }));
  };

  const setTexts = (texts: (p: Piece) => Piece["texts"]) => edit && set({ ...edit, pieces: edit.pieces.map((p) => ({ ...p, texts: texts(p) })) });
  const patchText = (key: number, patch: Partial<Piece["texts"][number]>) =>
    setTexts((p) => p.texts.map((t) => (t.key === key ? { ...t, ...patch } : t)));
  const addText = () => {
    if (!edit || !piece) return;
    setPlaying(false);
    const key = newKey();
    change({ ...edit, pieces: edit.pieces.map((p) => (p === piece ? { ...p, texts: [...p.texts, { key, value: "Your text", x: 0.5, y: 0.2, size: SIZES.Medium }] } : p)) });
    setSelText(key);
    setSelPiece(piece.key);
    requestAnimationFrame(() => textInput.current?.select());
  };
  const deleteText = () => {
    if (!text) return;
    remember();
    setTexts((p) => p.texts.filter((t) => t.key !== text.key));
    setSelText(null);
  };

  const remove = (key: number) => {
    const i = pieces.findIndex((p) => p.key === key);
    if (!edit || i < 0) return;
    const left = pieces.filter((p) => p.key !== key);
    change({ ...edit, pieces: left, removed: [...(edit.removed ?? []), { piece: pieces[i], at: i }] });
    setSelPiece(null);
    setSelText(null);
    setTime(startOf(left, Math.min(i, left.length - 1)));
  };
  const putBack = (key: number) => {
    const entry = edit?.removed?.find((r) => r.piece.key === key);
    if (!edit || !entry) return;
    const at = Math.min(entry.at, pieces.length);
    const back = [...pieces.slice(0, at), entry.piece, ...pieces.slice(at)];
    change({ ...edit, pieces: back, removed: edit.removed!.filter((r) => r !== entry) });
    setPlaying(false);
    setSelPiece(key);
    setTime(startOf(back, at));
  };

  const play = (on: boolean) => {
    if (on) {
      if (now > duration - 0.05) setTime(0);
      setSelText(null);
    }
    setPlaying(on && pieces.length > 0);
  };

  // The playing clip leads the clock; a card has no video, so it counts itself.
  const clock = useRef({ time: now, pieces });
  clock.current = { time: now, pieces };
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function step(stamp) {
      const passed = Math.min(0.1, (stamp - last) / 1000);
      last = stamp;
      const { time: t, pieces: list } = clock.current;
      const { i, at: into } = locate(list, t);
      const p = list[i];
      const start = t - into;
      const video = videos[i % 2].current;
      let next = t;
      if (p.id === null) next = t + passed;
      else if (video && video.readyState >= 2 && !video.seeking) {
        next = video.ended || video.currentTime >= p.to - 0.03 ? start + length(p) + 0.001 : start + Math.max(into, video.currentTime - p.from);
      }
      if (next >= total(list)) {
        setTime(total(list) - 0.001);
        setPlaying(false);
        return;
      }
      clock.current.time = next;
      setTime(next);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  // Keep both players where they should be.
  useEffect(() => {
    if (!piece) return;
    const video = videos[current % 2].current;
    const other = videos[1 - (current % 2)].current;
    if (video && piece.id !== null) {
      const want = piece.from + at;
      if (Math.abs(video.currentTime - want) > (playing ? 0.3 : 0.02)) video.currentTime = want;
      if (playing && video.paused) video.play().catch(() => {});
      if (!playing) video.pause();
    } else video?.pause();
    other?.pause();
    const next = pieces[current + 1];
    if (other && next && next.id !== null && Math.abs(other.currentTime - next.from) > 0.02) other.currentTime = next.from;
  });

  // Keep the playhead in sight.
  const boxes = pieces.length ? layout(pieces, room - 2 * EDGE, fit) : [];
  const shown = drag?.kind === "move" && drag.shown ? drag.shown : drag?.kind === "trim" ? trimmed(drag) : boxes;
  const head = shown[current] ? shown[current].x + shown[current].w * (piece ? at / length(piece) : 0) : 0;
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

  /* ---------- the timeline ---------- */
  function trimmed(d: Drag & { kind: "trim" }): Box[] {
    const w = Math.max(10, length(pieces[d.i]) * d.perSecond);
    const grew = w - d.boxes[d.i].w;
    // Only this clip changes size, and the edge held follows the mouse.
    return d.boxes.map((b, j) =>
      j === d.i ? { x: d.side === "from" ? b.x - grew : b.x, w } : j > d.i && d.side === "to" ? { x: b.x + grew, w: b.w } : b,
    );
  }
  const contentX = (clientX: number) => clientX - strip.current!.getBoundingClientRect().left + strip.current!.scrollLeft - 1;
  const timeAt = (x: number) => {
    const i = boxes.findIndex((b) => x < b.x + b.w + 2);
    if (i < 0) return duration;
    return startOf(pieces, i) + Math.max(0, Math.min(1, (x - boxes[i].x) / boxes[i].w)) * length(pieces[i]);
  };

  const onStripDown = (e: PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const el = target.closest<HTMLElement>("[data-piece]");
    if (!edit || e.button !== 0 || busy || (!el && !target.closest(".ve-ruler"))) return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    e.currentTarget.setPointerCapture(e.pointerId);
    setPlaying(false);
    setSelText(null);
    if (!el) {
      setDrag({ kind: "scrub" });
      setTime(timeAt(contentX(e.clientX)));
      return;
    }
    const i = pieces.findIndex((p) => p.key === Number(el.dataset.piece));
    setSelPiece(pieces[i].key);
    const side = target.dataset.side as "from" | "to" | undefined;
    if (side) {
      setDrag({ kind: "trim", i, side, startX: e.clientX, was: pieces[i][side], perSecond: boxes[i].w / length(pieces[i]), boxes, before: edit });
      setTime(startOf(pieces, i) + (side === "from" ? 0 : length(pieces[i]) - 0.001));
    } else {
      const x = contentX(e.clientX);
      setDrag({ kind: "move", from: i, to: i, grab: x - boxes[i].x, startX: x, pointer: e.clientX, boxes, shown: null });
      setTime(timeAt(x));
    }
  };

  const moveTo = (d: Drag & { kind: "move" }, pointer: number) => {
    const x = contentX(pointer);
    if (!d.shown && Math.abs(x - d.startX) < 5) return;
    const next = dragged(d.boxes, d.from, x - d.grab);
    setDrag({ ...d, pointer, shown: next.boxes, to: next.to });
  };

  const onStripMove = (e: PointerEvent) => {
    if (!drag || !edit) return;
    if (drag.kind === "scrub") return setTime(timeAt(contentX(e.clientX)));
    if (drag.kind === "move") return moveTo(drag, e.clientX);
    const p = edit.pieces[drag.i];
    const saved = (clipOf(p)?.durationMs ?? 0) / 1000;
    const want = drag.was + (e.clientX - drag.startX) / drag.perSecond;
    // A card has no saved clip to stop at.
    if (p.id === null) return;
    const value = drag.side === "from" ? Math.max(0, Math.min(p.to - MIN_SECONDS, want)) : Math.min(saved, Math.max(p.from + MIN_SECONDS, want));
    const next = { ...p, [drag.side]: value, untrimmed: false };
    set({ ...edit, pieces: edit.pieces.map((q) => (q === p ? next : q)) });
    setTime(startOf(edit.pieces, drag.i) + (drag.side === "from" ? 0 : length(next) - 0.001));
  };

  const endDrag = (cancel: boolean) => {
    if (!drag || !edit) return;
    setDrag(null);
    if (drag.kind === "move" && drag.shown && !cancel && drag.to !== drag.from) {
      change({ ...edit, pieces: moved(edit.pieces, drag.from, drag.to) });
      setTime(startOf(moved(edit.pieces, drag.from, drag.to), drag.to));
    }
    if (drag.kind === "trim") {
      if (cancel) set(drag.before);
      else if (edit.pieces[drag.i][drag.side] !== drag.was) remember(drag.before);
    }
  };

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

  /* ---------- text on the picture ---------- */
  const onScreenDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-text]");
    const t = piece?.texts.find((t) => t.key === Number(el?.dataset.text));
    if (!el || !t || !edit || busy) return setSelText(null);
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    setPlaying(false);
    setSelText(t.key);
    const r = e.currentTarget.getBoundingClientRect();
    textDrag.current = { key: t.key, dx: e.clientX - r.left - t.x * r.width, dy: e.clientY - r.top - t.y * r.height, before: edit, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onScreenMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = textDrag.current;
    const el = d && e.currentTarget.querySelector<HTMLElement>(`[data-text="${d.key}"]`);
    if (!d || !el) return;
    const r = e.currentTarget.getBoundingClientRect();
    // The whole box stays on the picture.
    const halfW = Math.min(0.5, el.offsetWidth / 2 / r.width);
    const halfH = el.offsetHeight / 2 / r.height;
    d.moved = true;
    patchText(d.key, {
      x: Math.max(halfW, Math.min(1 - halfW, (e.clientX - r.left - d.dx) / r.width)),
      y: Math.max(halfH, Math.min(1 - halfH, (e.clientY - r.top - d.dy) / r.height)),
    });
  };
  const endText = () => {
    if (textDrag.current?.moved) remember(textDrag.current.before);
    textDrag.current = null;
  };

  /* ---------- keys, rendering ---------- */
  useDialog(() => {
    if (busy) return;
    if (drag) endDrag(true);
    else if (selText !== null || selPiece !== null) {
      setSelText(null);
      setSelPiece(null);
    } else onClose();
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (busy || target.tagName === "INPUT" && (target as HTMLInputElement).type !== "checkbox") return;
      const i = pieces.findIndex((p) => p.key === selPiece);
      if (e.ctrlKey && e.key.toLowerCase() === "z") undo();
      else if (e.key === "Delete") {
        if (text) deleteText();
        else if (selPiece !== null) remove(selPiece);
      }
      else if (e.key === " " && !target.closest("button, input")) play(!playing);
      else if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && edit && i >= 0) {
        const to = i + (e.key === "ArrowLeft" ? -1 : 1);
        if (to < 0 || to >= pieces.length) return;
        change({ ...edit, pieces: moved(pieces, i, to) });
        setTime(startOf(moved(pieces, i, to), to));
      } else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    const off = onJoinProgress((f) => setFraction((n) => (n === null ? null : f)));
    return () => void off.then((stop) => stop());
  }, []);
  // Leaving the page (the mouse's back button) takes the editor, and the job, with it.
  const working = useRef(false);
  useEffect(
    () => () => {
      if (working.current) cancelJoin().catch(() => {});
    },
    [],
  );

  async function render() {
    if (!edit) return;
    setPlaying(false);
    setProblem(null);
    setDone(null);
    setFraction(0);
    working.current = true;
    try {
      setDone(await joinClips(toItems(edit), edit.name));
    } catch (e) {
      const message = errorMessage(e);
      if (message !== "cancelled") setProblem(message);
    } finally {
      working.current = false;
      setFraction(null);
    }
  }

  // How dark the fade between two clips is right now; a paused picture is never hidden.
  let veil = 0;
  if (playing && edit?.fades && piece) {
    const fade = Math.min(FADE, length(piece) / 2);
    if (current > 0 && at < fade) veil = 1 - at / fade;
    if (current < pieces.length - 1 && length(piece) - at < fade) veil = 1 - (length(piece) - at) / fade;
  }
  const hasClip = pieces.some((p) => p.id !== null);
  const saved = (clipOf(selected)?.durationMs ?? 0) / 1000;

  return (
    <div className="vedit" role="dialog" aria-modal="true" aria-label="Make level video" data-busy>
      <header>
        <button className="text-btn" onClick={onClose} disabled={busy}>
          Close
        </button>
        {TEMPLATES.map(([id, label, hint]) => (
          <button key={id} className={tpl === id ? "chip on" : "chip"} aria-pressed={tpl === id} title={hint} disabled={busy} onClick={() => {
              setPlaying(false);
              setTime(0);
              setSelPiece(null);
              setSelText(null);
              setTpl(id);
            }}>
            {label}
          </button>
        ))}
        <button onClick={undo} disabled={busy || !history.length} title="Ctrl+Z">
          Undo
        </button>
        <button onClick={reset} disabled={busy || !edit} title="Back to the template. Undo brings your edit back.">
          Reset
        </button>
        <input className="ve-name" aria-label="Name of the video" title="Name of the video" maxLength={100} disabled={busy} value={edit?.name ?? ""}
          onChange={(e) => {
            if (!edit) return;
            touched.current.add(tpl);
            set({ ...edit, name: e.target.value });
          }} />
        <label className="ve-check">
          <input type="checkbox" checked={edit?.fades ?? true} disabled={busy || !edit} onChange={(e) => edit && change({ ...edit, fades: e.target.checked })} />
          Fades
        </label>
        <button onClick={addText} disabled={busy || !pieces.length}>
          Add text
        </button>
        <span className="muted small">{formatDuration(duration * 1000)}</span>
        <button className="primary" onClick={render} disabled={busy || !hasClip}>
          Render
        </button>
      </header>

      <main>
        <div ref={screen} className="ve-screen" onPointerDown={onScreenDown} onPointerMove={onScreenMove} onPointerUp={endText} onPointerCancel={endText}>
          {videos.map((ref, slot) => {
            const p = pieces[current % 2 === slot ? current : current + 1];
            const clip = clipOf(p);
            return (
              <video key={slot} ref={ref} preload="auto" src={clip && fileUrl(clip.path)} muted={slot !== current % 2}
                hidden={slot !== current % 2 || piece?.id === null} onLoadedMetadata={() => setLoaded((n) => n + 1)} />
            );
          })}
          <div className="ve-veil" style={{ opacity: veil }} />
          {piece?.texts.map((t) => (
            <div key={t.key} data-text={t.key} className={selText === t.key ? "ve-text sel" : "ve-text"}
              style={{ left: `${t.x * 100}%`, top: `${t.y * 100}%`, fontSize: `${t.size * 100}cqh`, opacity: 1 - veil }}>
              {t.value || " "}
            </div>
          ))}
          {!edit && <p className="ve-note" role="status">Reading your runs: {needed.length - reading} of {needed.length}…</p>}
          {edit && !pieces.length && (
            <p className="ve-note">{edit.removed?.length ? "Every clip is removed." : "No runs of this level to build this from."}</p>
          )}
        </div>
      </main>

      <div className="ve-bar">
        <button className="ve-play" onClick={() => play(!playing)} disabled={busy || !pieces.length}>
          {playing ? "Pause" : "Play"}
        </button>
        <span className="muted small ve-time">
          {formatDuration(now * 1000)} / {formatDuration(duration * 1000)}
        </span>
        {text ? (
          <>
            <input ref={textInput} aria-label="Text" maxLength={60} value={text.value} disabled={busy}
              onChange={(e) => {
                if (typedInto.current !== text.key) remember();
                typedInto.current = text.key;
                patchText(text.key, { value: e.target.value });
              }}
              onBlur={() => (typedInto.current = null)}
              onKeyDown={(e) => e.key === "Enter" && setSelText(null)} />
            {Object.entries(SIZES).map(([label, size]) => (
              <button key={label} className={text.size === size ? "chip on" : "chip"} disabled={busy} onClick={() => {
                  remember();
                  patchText(text.key, { size });
                }}>
                {label}
              </button>
            ))}
            <button onClick={deleteText} disabled={busy}>Delete text</button>
          </>
        ) : (
          <span className="muted small">
            {!selected
              ? "Drag clips to reorder. Drag their edges to trim. Right-click to remove one."
              : selected.id === null
                ? "Card, 1.5s"
                : `${pieceName(selected, clips)}: ${length(selected).toFixed(1)}s of ${saved.toFixed(1)}s${selected.untrimmed ? ". Not trimmed: its death couldn't be found." : ""}`}
          </span>
        )}
        <span className="ve-grow" />
        {!!edit?.removed?.length && (
          <button className="chip" disabled={busy} onClick={(e) => showMenu(e, edit.removed!.map(({ piece: p }) => ({
              label: `${pieceName(p, clips)} · ${length(p).toFixed(1)}s`,
              onClick: () => putBack(p.key),
            })))}>
            Put back ({edit.removed.length})
          </button>
        )}
        <button className={fit ? "chip on" : "chip"} aria-pressed={fit} onClick={() => setFit(!fit)}>
          Fit all
        </button>
      </div>

      <div ref={strip} className="ve-strip" onPointerDown={onStripDown} onPointerMove={onStripMove} onPointerUp={() => endDrag(false)} onPointerCancel={() => endDrag(true)}>
        <div className={drag?.kind === "move" ? "ve-track moving" : "ve-track"} style={{ width: shown.length ? Math.max(...shown.map((b) => b.x + b.w)) + EDGE : 0 }}>
          <div className="ve-ruler">
            {ticks(pieces, boxes).map((t) => (
              <span key={t.x} style={{ left: t.x }}>{formatDuration(t.time * 1000)}</span>
            ))}
          </div>
          {pieces.map((p, i) => {
            const box = shown[i];
            const clip = clipOf(p);
            const held = drag?.kind === "move" && drag.shown && drag.from === i;
            const trimming = drag?.kind === "trim" && drag.i === i;
            const classes = ["ve-clip", box.w < 56 && "narrow", selPiece === p.key && "sel", held && "held", trimming && "trimming", !clip && "card"];
            return (
              <div key={p.key} data-piece={p.key} className={classes.filter(Boolean).join(" ")} style={{ left: box.x, width: box.w }}
                title={`${pieceName(p, clips)}, ${length(p).toFixed(1)}s`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (busy) return;
                  setPlaying(false);
                  setSelText(null);
                  setSelPiece(p.key);
                  showMenu(e, [{ label: "Remove", onClick: () => remove(p.key) }]);
                }}>
                {clip?.thumbPath && <img src={fileUrl(clip.thumbPath)} alt="" draggable={false} />}
                <b>{box.w < 56 ? (clip ? i + 1 : "–") : pieceName(p, clips)}</b>
                <small>{length(p).toFixed(1)}s</small>
                {clip && (
                  <>
                    <span className={p.from <= 0.001 ? "ve-h l end" : "ve-h l"} data-side="from" />
                    <span className={p.to >= clip.durationMs / 1000 - 0.001 ? "ve-h r end" : "ve-h r"} data-side="to" />
                  </>
                )}
              </div>
            );
          })}
          {!(drag?.kind === "move" && drag.shown) && pieces.length > 0 && <div className="ve-head" style={{ left: head }} />}
        </div>
      </div>

      {(busy || done || problem) && (
        <div className="modal-back">
          <div className="modal">
            <h2>{busy ? "Rendering…" : done ? "Video made" : "It couldn't be made"}</h2>
            {busy && (
              <div className="ve-progress" role="progressbar" aria-valuenow={Math.round(fraction * 100)} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ transform: `scaleX(${fraction})` }} />
              </div>
            )}
            {done && <p className="small">"{done.title}" is with this level's clips. Your clips are unchanged.</p>}
            {problem && <p className="bad small">{problem}</p>}
            <div className="modal-actions">
              {busy && <button onClick={() => cancelJoin().catch(() => {})}>Cancel</button>}
              {done && <button onClick={() => revealInFolder(done.path).catch(() => {})}>Show file</button>}
              {!busy && (
                <button onClick={() => { setDone(null); setProblem(null); }}>OK</button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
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

/** The curves of these clips, read one at a time and kept while the editor is open. */
function useCurves(clips: Clip[]) {
  const [curves, setCurves] = useState<ReadonlyMap<number, PercentCurve>>(new Map());
  const next = clips.find((c) => !curves.has(c.id));
  useEffect(() => {
    if (!next) return;
    let current = true;
    clipPercent(next.id)
      .catch((e): PercentCurve => {
        console.error(errorMessage(e));
        return { source: "none", points: [] };
      })
      .then((curve) => current && setCurves((all) => new Map(all).set(next.id, curve)));
    return () => {
      current = false;
    };
  }, [next?.id]);
  return curves;
}
