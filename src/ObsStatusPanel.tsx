import { useEffect, useState } from "react";
import {
  errorMessage,
  launchObs,
  showObs,
  type ObsStatus,
} from "./api";

/** Top bar widget: is OBS ready to clip, with the one button that fixes it. */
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

  const connected = status.state !== "disconnected";
  const configure = status.state === "disconnected" && /password|OBS is open/i.test(status.reason);
  const ready = status.state !== "disconnected" && status.replayBufferActive;
  const label =
    status.state === "disconnected"
      ? busy ? "Starting OBS…" : /password/i.test(status.reason) ? "Check OBS password" : "OBS not connected"
      : ready ? "Ready to clip" : "Replay buffer off";

  return (
    <div className="obs" data-tour="obs" title={status.state === "disconnected" ? status.reason : undefined}>
      <div className="obs-line">
        <span className={ready ? "dot ready" : connected ? "dot idle" : "dot off"} />
        {label}
      </div>
      {configure ? (
        <button onClick={onSettings}>Recording settings</button>
      ) : connected ? (
        <button
          onClick={() => showObs().catch((e) => onError(errorMessage(e)))}
          title="OBS runs hidden in the background. Open its window to change scenes or settings."
        >
          Open OBS
        </button>
      ) : (
        <button onClick={() => act(launchObs())} disabled={busy}>
          Open OBS
        </button>
      )}
    </div>
  );
}
