// "Make level video": pick a level's clips, put them in order, and make one video.

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { cancelJoin, errorMessage, fileUrl, joinClips, onJoinProgress, revealInFolder, type Clip, type JoinItem } from "./api";
import { clipNameInLevel, formatDate, formatDuration } from "./format";
import { progressTimeline } from "./gdRunGroups";
import { bestsItems, isCompletion, planBests, type BestPiece } from "./gdBests";
import { Frame, SpliceView, useCurves } from "./SpliceView";
import { useDialog } from "./useDialog";
import "./styles/join.css";

/** The height of a row plus the gap under it, as in join.css. */
const ROW = 52;

type Mode = "bests" | "splice";
const MODES: [Mode, string][] = [
  ["bests", "Progress video"],
  ["splice", "Level in runs"],
];
const ABOUT: Record<Mode, string> = {
  bests: "Your best runs in order, each cut to its death. A run that beat the level plays in full.",
  splice: "The whole level from 0 to 100, stitched together from as few runs as possible.",
};

/** The button on a level page that opens the dialog. */
export function JoinRunsButton({ clips, levelName }: { clips: Clip[]; levelName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="join-open" onClick={() => setOpen(true)} disabled={clips.length === 0} title="Make one video out of this level's runs">
        Make level video…
      </button>
      {open && createPortal(<JoinDialog clips={clips} levelName={levelName} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function JoinDialog({ clips, levelName, onClose }: { clips: Clip[]; levelName: string; onClose: () => void }) {
  // Each new best from 0, lowest first.
  const [picked, setPicked] = useState(() => progressTimeline(clips).flatMap((s) => s.clip?.id ?? []));
  const [mode, setMode] = useState<Mode>("bests");
  // Null until the name is typed over: each mode suggests its own.
  const [typed, setTyped] = useState<string | null>(null);
  const [splice, setSplice] = useState<JoinItem[]>([]);
  // Once opened, the splice view stays, so hand edits survive a look at the other mode.
  const [spliceOpened, setSpliceOpened] = useState(false);
  const [fraction, setFraction] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [done, setDone] = useState<Clip | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = fraction !== null;
  const [lead, setLead] = useState(2);
  const [lastInFull, setLastInFull] = useState(false);
  // Choices and fixes made by hand, by clip.
  const [fulls, setFulls] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [deaths, setDeaths] = useState<ReadonlyMap<number, number>>(new Map());
  const spliced = splice.filter((item) => item.kind === "stretch");
  const name = typed ??
    (mode === "bests" ? `${levelName} progress` : `${levelName} in ${spliced.length} ${spliced.length === 1 ? "run" : "runs"}`);

  const byId = new Map(clips.map((c) => [c.id, c]));
  const chosen = picked.flatMap((id) => byId.get(id) ?? []);
  const others = clips.filter((c) => !picked.includes(c.id));
  const curves = useCurves(chosen);
  const reading = chosen.filter((c) => !curves.has(c.id)).length;
  const beaten = clips.some(isCompletion);
  const pieces = planBests(chosen, curves, { lead, lastInFull: !beaten && lastInFull, fulls, deaths });
  const shorts = pieces.filter((p) => !p.full);
  const totalMs = pieces.reduce((n, p) => n + (p.to - p.from) * 1000, 0);

  // While a video is being made, only Cancel stops it.
  useDialog(() => !busy && onClose());

  useEffect(() => {
    const off = onJoinProgress((f) => setFraction((now) => (now === null ? null : f)));
    return () => void off.then((stop) => stop());
  }, []);

  // Leaving the page (the mouse's back button) takes the dialog, and the job, with it.
  const working = useRef(false);
  useEffect(
    () => () => {
      if (working.current) cancelJoin().catch(() => {});
    },
    [],
  );

  const items: JoinItem[] = mode === "bests" ? bestsItems(pieces) : splice;
  const ready = mode === "bests" ? chosen.length >= 2 && !reading : spliced.length >= 1;
  const spliceMs = splice.reduce((n, item) => n + (item.kind === "stretch" ? (item.to - item.from) * 1000 : 1500), 0);

  async function make() {
    setProblem(null);
    setDone(null);
    setCancelling(false);
    setFraction(0);
    working.current = true;
    try {
      setDone(await joinClips(items, name));
    } catch (e) {
      const message = errorMessage(e);
      if (message !== "cancelled") setProblem(message);
    } finally {
      working.current = false;
      setFraction(null);
    }
  }

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal join" role="dialog" aria-modal="true" aria-label="Make level video">
        <h2>Make level video</h2>
        <p className="muted small">{ABOUT[mode]} It's saved with this level's clips, and your clips stay as they are.</p>

        <fieldset disabled={busy}>
          <div className="join-modes">
            {MODES.map(([id, label]) => (
              <button key={id} className={mode === id ? "chip on" : "chip"} aria-pressed={mode === id} onClick={() => {
                  setMode(id);
                  if (id === "splice") setSpliceOpened(true);
                }}>
                {label}
              </button>
            ))}
          </div>
          {spliceOpened && (
            <div hidden={mode !== "splice"}>
              <SpliceView clips={clips} onItems={setSplice} />
            </div>
          )}
          {mode === "bests" && (
          <>
          <div className="join-options">
            <label title="How much of each short run shows before its death">
              Seconds before death
              <input type="number" min={0.5} max={15} step={0.5} defaultValue={lead} onChange={(e) => Number(e.target.value) >= 0.5 && setLead(Math.min(15, Number(e.target.value)))} />
            </label>
            {!beaten && (
              <label className="join-check">
                <input type="checkbox" checked={lastInFull} onChange={(e) => setLastInFull(e.target.checked)} />
                Play the last run in full
              </label>
            )}
          </div>
          <OrderList pieces={pieces} onOrder={setPicked} onFull={(id, full) => setFulls(new Map(fulls).set(id, full))} locked={busy} />
          {chosen.length === 0 && <p className="muted small">Nothing picked yet. Add clips from below.</p>}
          {reading > 0 ? (
            <p className="muted small" role="status">
              Finding where each run dies: {chosen.length - reading} of {chosen.length}…
            </p>
          ) : (
            shorts.length > 0 && (
              <>
                <h3>Where each run dies</h3>
                <div className="join-deaths">
                  {shorts.map((p) => (
                    <div key={p.clip.id}>
                      <span className="join-label small">{clipNameInLevel(p.clip)}</span>
                      <Frame
                        clip={p.clip}
                        time={p.death}
                        label="Dies"
                        onMove={(by) => setDeaths(new Map(deaths).set(p.clip.id, Math.min(p.clip.durationMs / 1000, Math.max(0.5, p.death + by))))}
                      />
                      {!p.found && !deaths.has(p.clip.id) && <p className="small splice-warn">Couldn't find the death. This is a guess: move it.</p>}
                    </div>
                  ))}
                </div>
              </>
            )
          )}
          {others.length > 0 && (
            <>
              <h3>Other clips of this level</h3>
              <ul className="join-others">
                {others.map((c) => (
                  <li key={c.id} className="join-row">
                    <RowText clip={c} />
                    <button className="text-btn" onClick={() => setPicked((p) => [...p, c.id])}>
                      Add
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          </>
          )}
          <label className="join-name">
            Name
            <input maxLength={100} value={name} onChange={(e) => setTyped(e.target.value)} />
          </label>
        </fieldset>

        {busy && (
          <div className="join-progress" role="progressbar" aria-valuenow={Math.round(fraction * 100)} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ transform: `scaleX(${fraction})` }} />
          </div>
        )}
        {done && (
          <p className="good small">
            Level video made: "{done.title}".{" "}
            <button className="link" onClick={() => revealInFolder(done.path).catch(() => {})}>
              Show file
            </button>
          </p>
        )}
        {problem && <p className="bad small">{problem}</p>}

        <div className="modal-actions">
          <span className="muted small join-total">
            {mode === "splice"
              ? splice.length > 0 && formatDuration(spliceMs)
              : chosen.length === 1
                ? "Pick one more clip"
                : `${chosen.length} clips${reading ? "" : ` · ${formatDuration(totalMs)}`}`}
          </span>
          {busy ? (
            <>
              <span className="muted small">{cancelling ? "Cancelling…" : `Making level video… ${Math.round(fraction * 100)}%`}</span>
              <button
                disabled={cancelling}
                onClick={() => {
                  setCancelling(true);
                  cancelJoin().catch(() => {});
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <>
              <button className="text-btn" onClick={onClose}>
                Close
              </button>
              <button className="primary" onClick={make} disabled={!ready}>
                Make level video
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function RowText({ clip }: { clip: Clip }) {
  return (
    <>
      {clip.thumbPath ? <img src={fileUrl(clip.thumbPath)} alt="" draggable={false} /> : <span />}
      <span className="join-label">{clipNameInLevel(clip)}</span>
      <span className="muted small">
        {formatDate(clip.createdAtMs)} · {formatDuration(clip.durationMs)}
      </span>
    </>
  );
}

/** The picked clips. Drag a row, or hold Alt and press the arrows, to move it. */
function OrderList({ pieces, onOrder, onFull, locked }: {
  pieces: BestPiece[];
  onOrder: (ids: number[]) => void;
  onFull: (id: number, full: boolean) => void;
  locked: boolean;
}) {
  const clips = pieces.map((p) => p.clip);
  const [drag, setDrag] = useState<{ id: number; from: number; startY: number; startScroll: number; dy: number } | null>(null);
  // Moving a row down makes the browser drop its focus; give it back.
  const list = useRef<HTMLOListElement>(null);
  const refocus = useRef<number | null>(null);
  useEffect(() => {
    if (refocus.current === null) return;
    (list.current?.children[refocus.current] as HTMLElement | undefined)?.focus();
    refocus.current = null;
  });
  const ids = clips.map((c) => c.id);
  const to = drag ? Math.max(0, Math.min(ids.length - 1, drag.from + Math.round(drag.dy / ROW))) : 0;

  const move = (from: number, dest: number) => {
    if (dest < 0 || dest >= ids.length || dest === from) return;
    const next = [...ids];
    next.splice(dest, 0, ...next.splice(from, 1));
    onOrder(next);
  };

  /** How far a row is drawn from its place while another is being dragged. */
  const offset = (index: number) => {
    if (!drag) return 0;
    if (index === drag.from) return drag.dy;
    if (index > drag.from && index <= to) return -ROW;
    if (index < drag.from && index >= to) return ROW;
    return 0;
  };

  const onPointerDown = (e: PointerEvent<HTMLLIElement>, id: number, from: number) => {
    if (locked || e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const startScroll = e.currentTarget.closest(".modal")?.scrollTop ?? 0;
    setDrag({ id, from, startY: e.clientY, startScroll, dy: 0 });
  };
  /** A long list scrolls while a row is held near the dialog's top or bottom. */
  const onPointerMove = (e: PointerEvent<HTMLLIElement>) => {
    const box = e.currentTarget.closest(".modal");
    if (!drag || !box) return;
    const { top, bottom } = box.getBoundingClientRect();
    if (e.clientY < top + ROW) box.scrollTop -= 12;
    else if (e.clientY > bottom - ROW) box.scrollTop += 12;
    setDrag({ ...drag, dy: e.clientY - drag.startY + box.scrollTop - drag.startScroll });
  };
  const onKeyDown = (e: KeyboardEvent, index: number) => {
    if (locked || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const dest = index + (e.key === "ArrowUp" ? -1 : 1);
    if (dest >= 0 && dest < ids.length) refocus.current = dest;
    move(index, dest);
  };

  return (
    <ol ref={list} className={drag ? "join-order dragging" : "join-order"}>
      {clips.map((c, i) => (
        <li
          key={c.id}
          className={drag?.id === c.id ? "join-row held" : "join-row"}
          style={{ transform: `translateY(${offset(i)}px)` }}
          tabIndex={0}
          title="Drag to reorder (or Alt + arrow keys)"
          onPointerDown={(e) => onPointerDown(e, c.id, i)}
          onPointerMove={onPointerMove}
          onPointerUp={() => {
            if (drag) move(drag.from, to);
            setDrag(null);
          }}
          onPointerCancel={() => setDrag(null)}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          <RowText clip={c} />
          <button
            className={pieces[i].full ? "chip on" : "chip"}
            aria-pressed={pieces[i].full}
            title="Play this whole run, or only its death"
            onClick={() => onFull(c.id, !pieces[i].full)}
          >
            {pieces[i].full ? "Full" : "Short"}
          </button>
          <button className="icon-only" aria-label={`Remove ${clipNameInLevel(c)}`} title="Remove" onClick={() => onOrder(ids.filter((id) => id !== c.id))}>
            ✕
          </button>
        </li>
      ))}
    </ol>
  );
}
