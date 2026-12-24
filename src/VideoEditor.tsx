// "Make level video": a very simple editor. Pick a template, drag clips to
// reorder, trim their ends, set fades and volume, place and time text, and render
// one new video.

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cancelJoin, clipPercent, errorMessage, fileUrl, joinClips, onJoinProgress, revealInFolder, type Clip, type PercentCurve } from "./api";
import { useMenu } from "./ContextMenu";
import { VideoTimeline } from "./VideoTimeline";
import { formatDuration } from "./format";
import { useDialog } from "./useDialog";
import {
  build, fadeOf, length, load, locate, moved, newKey, pieceName, shownAt, SIZES, startOf, storageKey, templateClips,
  TEXT_SECONDS, toItems, total, withFades, type Edit, type Piece, type Template, type Txt,
} from "./videoEdit";
import "./styles/editor.css";

const TEMPLATES: [Template, string, string][] = [
  ["progress", "Progress", "Each new best from just before its death, then the win"],
  ["runs", "Level in runs", "The whole level from 0 to 100 in as few runs as possible"],
];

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
  const [fraction, setFraction] = useState<number | null>(null);
  const [done, setDone] = useState<Clip | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = fraction !== null;
  const showMenu = useMenu();

  const textInput = useRef<HTMLInputElement>(null);
  /** Two players, so the next clip is ready while this one plays. */
  const videos = [useRef<HTMLVideoElement>(null), useRef<HTMLVideoElement>(null)];
  const [, setLoaded] = useState(0);
  /** What is being typed or slid, so a whole go at it is one undo step. */
  const adjusting = useRef<string | null>(null);
  const textDrag = useRef<{ key: number; dx: number; dy: number; before: Edit; moved: boolean } | null>(null);

  const pieces = edit?.pieces ?? [];
  const duration = total(pieces);
  const now = Math.max(0, Math.min(time, duration - 0.001));
  const { i: current, at } = locate(pieces, now);
  const piece = pieces[current] as Piece | undefined;
  const texts = edit?.texts ?? [];
  const text = texts.find((t) => t.key === selText);
  const onScreen = texts.filter((t) => {
    const { start, end } = shownAt(t, duration);
    return now >= start && now < end;
  });
  const selected = pieces.find((p) => p.key === selPiece);
  const clipOf = (p?: Piece) => clips.find((c) => c.id === p?.id);

  useEffect(() => {
    if (!edit && !reading) setEdits((all) => ({ ...all, [tpl]: build(tpl, clips, curves, levelName) }));
  }, [edit, reading, tpl]);

  useEffect(() => {
    if (edit && touched.current.has(tpl)) localStorage.setItem(storageKey(levelId, tpl), JSON.stringify(edit));
  }, [edit]);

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

  const once = (what: string) => {
    if (adjusting.current !== what) remember();
    adjusting.current = what;
  };
  const patchText = (key: number, patch: Partial<Txt>) => edit && set({ ...edit, texts: edit.texts.map((t) => (t.key === key ? { ...t, ...patch } : t)) });
  const patchPiece = (key: number, patch: Partial<Piece>) => edit && set({ ...edit, pieces: edit.pieces.map((p) => (p.key === key ? { ...p, ...patch } : p)) });
  const addText = () => {
    if (!edit || !pieces.length) return;
    setPlaying(false);
    const key = newKey();
    const start = Math.max(0, Math.min(now, duration - 1));
    const added = { key, value: "Your text", x: 0.5, y: 0.2, size: SIZES.Medium, start, end: Math.min(duration, start + TEXT_SECONDS) };
    change({ ...edit, texts: [...edit.texts, added] });
    setTime(Math.max(now, start));
    setSelText(key);
    setSelPiece(null);
    requestAnimationFrame(() => textInput.current?.select());
  };
  const deleteText = () => {
    if (!edit || !text) return;
    change({ ...edit, texts: edit.texts.filter((t) => t !== text) });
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
    const { texts: own = [], ...restored } = entry.piece;
    const start = startOf(back, at);
    change({
      ...edit, pieces: back.map((p) => (p === entry.piece ? restored : p)), removed: edit.removed!.filter((r) => r !== entry),
      texts: [...edit.texts, ...own.map((t) => ({ ...t, start, end: start + length(restored) }))],
    });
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

  // The sound follows the clip's volume, and fades with the picture.
  let veil = 0;
  if (playing && piece) {
    const into = fadeOf(piece, "fadeIn");
    const out = fadeOf(piece, "fadeOut");
    if (at < into) veil = 1 - at / into;
    if (length(piece) - at < out) veil = 1 - (length(piece) - at) / out;
  }
  const level = Math.max(0, Math.min(1, (piece?.volume ?? 1) * (1 - veil)));
  useEffect(() => {
    const video = videos[current % 2].current;
    if (video) video.volume = level;
  });

  /* ---------- text on the picture ---------- */
  const onScreenDown = (e: PointerEvent<HTMLDivElement>) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-text]");
    const t = texts.find((t) => t.key === Number(el?.dataset.text));
    if (!el || !t || !edit || busy) return setSelText(null);
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
    setPlaying(false);
    setSelText(t.key);
    setSelPiece(null);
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
    if (selText !== null || selPiece !== null) {
      setSelText(null);
      setSelPiece(null);
    } else onClose();
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (busy || target.tagName === "INPUT" && (target as HTMLInputElement).type !== "checkbox") return;
      const i = pieces.findIndex((p) => p.key === selPiece);
      // A slider keeps its own arrow keys.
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
        <label className="ve-check" title="A short fade at every cut, or none. Drag the dots on a clip to set its own.">
          <input type="checkbox" checked={pieces.some((p) => p.fadeIn > 0 || p.fadeOut > 0)} disabled={busy || !edit}
            onChange={(e) => edit && change({ ...edit, pieces: withFades(edit.pieces, e.target.checked) })} />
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
        <div className="ve-screen" onPointerDown={onScreenDown} onPointerMove={onScreenMove} onPointerUp={endText} onPointerCancel={endText}>
          {videos.map((ref, slot) => {
            const p = pieces[current % 2 === slot ? current : current + 1];
            const clip = clipOf(p);
            return (
              <video key={slot} ref={ref} preload="auto" src={clip && fileUrl(clip.path)} muted={slot !== current % 2}
                hidden={slot !== current % 2 || piece?.id === null} onLoadedMetadata={() => setLoaded((n) => n + 1)} />
            );
          })}
          <div className="ve-veil" style={{ opacity: veil }} />
          {onScreen.map((t) => (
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
                once(`text ${text.key}`);
                patchText(text.key, { value: e.target.value });
              }}
              onBlur={() => (adjusting.current = null)}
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
          <>
          {selected && selected.id !== null && (
            <label className="ve-check" title="How loud this clip is">
              <button className={selected.volume === 0 ? "chip on" : "chip"} aria-pressed={selected.volume === 0} disabled={busy} onClick={() => {
                  remember();
                  patchPiece(selected.key, { volume: selected.volume === 0 ? 1 : 0 });
                }}>
                Mute
              </button>
              <input type="range" aria-label="Volume" min={0} max={100} step={5} disabled={busy} value={Math.round(selected.volume * 100)}
                onChange={(e) => {
                  once(`volume ${selected.key}`);
                  patchPiece(selected.key, { volume: Number(e.target.value) / 100 });
                }}
                onPointerUp={() => (adjusting.current = null)}
                onBlur={() => (adjusting.current = null)} />
              <span className="muted small ve-percent">{Math.round(selected.volume * 100)}%</span>
            </label>
          )}
          <span className="muted small">
            {!selected
              ? "Drag clips to reorder. Drag their edges to trim. Right-click to remove one."
              : selected.id === null
                ? "Card, 1.5s"
                : `${pieceName(selected, clips)}: ${length(selected).toFixed(1)}s of ${saved.toFixed(1)}s${selected.untrimmed ? ". Not trimmed: its death couldn't be found." : ""}`}
          </span>
          </>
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

      <VideoTimeline edit={edit} clips={clips} time={now} playing={playing} locked={busy} fit={fit} selPiece={selPiece} selText={selText}
        onSeek={setTime} onChange={set} onRemember={remember} onRemove={remove}
        onPick={(p, t) => {
          setPlaying(false);
          setSelPiece(p);
          setSelText(t);
        }} />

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
