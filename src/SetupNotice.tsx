import { useCallback, useEffect, useState } from "react";
import { errorMessage, installOwnObs, onScanFinished, ownObsDownload, pickFolder, setSourceDir, setupState, type SetupState } from "./api";
import { stepsLeft } from "./SetupView";

/** Ask the app to open setup, from anywhere. `step` starts it there. */
export const openSetup = (step?: string) => window.dispatchEvent(new CustomEvent("open-setup", { detail: step }));

/** On the Tracker: a clips folder that has gone, or setup left unfinished. */
export function SetupNotice() {
  const [state, setState] = useState<SetupState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const look = useCallback(() => void setupState().then(setState).catch(() => {}), []);
  useEffect(() => {
    look();
    const unlisten = onScanFinished(look);
    return () => void unlisten.then((off) => off());
  }, [look]);

  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const ask = () => void ownObsDownload().then((d) => setFailed(d.busy ? null : d.error)).catch(() => {});
    ask();
    const timer = setInterval(ask, 3000);
    return () => clearInterval(timer);
  }, []);

  async function find() {
    const dir = await pickFolder();
    if (dir) await setSourceDir(dir).then(look).catch((e) => setProblem(errorMessage(e)));
  }

  if (!state) return null;
  const left = state.finished ? [] : stepsLeft(state);
  return (
    <>
      {state.missingFolder && (
        <div className="setup-card err">
          <div>
            Clips folder not found
            <small>{state.missingFolder}. Your runs and levels are safe.</small>
            {problem && <small className="bad">{problem}</small>}
          </div>
          <button className="primary" onClick={find}>
            Find it
          </button>
        </div>
      )}
      {failed && (
        <div className="setup-card err">
          <div>
            Recorder download failed
            <small>{failed}</small>
          </div>
          <button
            className="primary"
            onClick={() => {
              setFailed(null);
              void installOwnObs().catch((e) => setFailed(errorMessage(e)));
            }}
          >
            Retry
          </button>
        </div>
      )}
      {left.length > 0 && (
        <div className="setup-card note">
          <div>
            Finish setup · {left.length} left
            <small>{left.map(([, label]) => label).join(", ")}</small>
          </div>
          <button className="primary" onClick={() => openSetup(left[0][0])}>
            Continue
          </button>
        </div>
      )}
    </>
  );
}
