import { useEffect, useState } from "react";
import {
  errorMessage,
  launchObs,
  setReplayBuffer,
  showObs,
  type ObsStatus,
} from "./api";

/** Sidebar widget: is OBS ready to clip, with the one button that fixes it. */
export function ObsStatusPanel({ status, problem, onError, onSettings }: {
  status: ObsStatus | null;
  problem: string | null;
  onError: (message: string) => void;
  onSettings: () => void;
}) {
  const [busy, setBusy] = useState(false);
  useEffect(() => setBusy(false), [status, problem]);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => setBusy(false), 8000);
    return () => window.clearTimeout(timer);
  }, [busy]);

  if (!status) return null;

  // A request to OBS normally answers within a second; never stay "busy" for long.
  function act(action: Promise<void>) {
    setBusy(true);
    action.catch((e) => {
      setBusy(false);
      onError(errorMessage(e));
    });
  }

  if (status.state === "disconnected") {
    const configure = /password|OBS is open/i.test(status.reason);
    return (
      <div className="obs" data-tour="obs" title={status.reason}>
        <div className="obs-line">
          <span className="dot off" />
          {busy ? "Starting OBS…" : /password/i.test(status.reason) ? "Check OBS password" : "OBS not connected"}
        </div>
        {configure ? <button onClick={onSettings}>Recording settings</button> : (
        <button onClick={() => act(launchObs())} disabled={busy}>
          {busy ? "Connecting…" : "Start OBS"}
        </button>)}
      </div>
    );
  }

  const ready = status.replayBufferActive;
  return (
    <div className="obs" data-tour="obs">
      <div className="obs-line">
        <span className={ready ? "dot ready" : "dot idle"} />
        {ready ? "Ready to clip" : "Replay buffer off"}
      </div>
      <div className="obs-buttons">
        <button onClick={() => act(setReplayBuffer(!ready))} disabled={busy}>
          {ready ? "Turn off" : "Turn on"}
        </button>
        <button
          onClick={() => showObs().catch((e) => onError(errorMessage(e)))}
          title="OBS runs hidden in the background. Open its window to change scenes or settings."
        >
          Open OBS
        </button>
      </div>
    </div>
  );
}
