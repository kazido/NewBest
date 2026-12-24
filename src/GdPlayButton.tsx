import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage, gdGameState, gdPlay, type GdGameState } from "./api";
import { useNotice } from "./Notice";

const LABELS: Record<GdGameState, string> = { closed: "Play", starting: "Starting…", running: "Go to game" };
const CHECK_MS = 3_000;

/** Starts Geometry Dash through Steam, or goes to it when it is open. */
export function GdPlayButton() {
  const notify = useNotice();
  const [state, setState] = useState<GdGameState>("closed");
  const last = useRef<GdGameState>("closed");

  const show = useCallback(
    (next: GdGameState) => {
      // Only a start that ran out of time goes from starting back to closed.
      if (last.current === "starting" && next === "closed") notify("Geometry Dash didn't open. Check Steam.", "bad");
      last.current = next;
      setState(next);
    },
    [notify],
  );

  useEffect(() => {
    const check = () => void gdGameState().then(show).catch(() => {});
    check();
    // Nothing is asked while they are elsewhere (playing), except to see a
    // start through.
    const timer = setInterval(() => (document.hasFocus() || last.current === "starting") && check(), CHECK_MS);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [show]);

  return (
    <button
      className="primary gd-play"
      disabled={state === "starting"}
      title={state === "running" ? "Geometry Dash is open" : "Start Geometry Dash through Steam"}
      onClick={() => gdPlay().then(show).catch((e) => notify(errorMessage(e), "bad"))}
    >
      {state !== "starting" && (
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5v13l11-6.5z" /></svg>
      )}
      {LABELS[state]}
    </button>
  );
}
