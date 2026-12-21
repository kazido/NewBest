import { useEffect, useState } from "react";
import { getObsSettings, getObsStatus, onObsProblem, onObsStatus, type ObsStatus } from "./api";

/** Only wait on launch. Later disconnects must never interrupt playback. */
export function useObs(onError: (message: string) => void, bypass: boolean) {
  const [status, setStatus] = useState<ObsStatus | null>(null);
  const [starting, setStarting] = useState(true);
  const [managed, setManaged] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (bypass) setStarting(false);
  }, [bypass]);

  useEffect(() => {
    let active = true;
    let received = false;
    const finish = () => { if (active) setStarting(false); };
    const deadline = window.setTimeout(finish, 8000);
    const update = (next: ObsStatus) => {
      if (!active) return;
      received = true;
      setStatus(next);
      setProblem(null);
      if (next.state === "connected" ? next.replayBufferActive : /password/i.test(next.reason)) finish();
    };
    const offStatus = onObsStatus(update);
    const offProblem = onObsProblem((message) => {
      if (!active) return;
      setProblem(message);
      finish();
      onError(message);
    });
    // Subscribe before reading the snapshot. Events win if the snapshot arrives late.
    offStatus.then(() => getObsStatus()).then((next) => {
      if (!received) update(next);
    }).catch(finish);
    getObsSettings().then(({ autostart }) => {
      if (!active) return;
      setManaged(autostart);
      if (!autostart) finish();
    }).catch(finish);
    return () => {
      active = false;
      window.clearTimeout(deadline);
      void offStatus.then((off) => off()).catch(() => {});
      void offProblem.then((off) => off()).catch(() => {});
    };
  }, [onError]);

  return { status, problem, managed, starting, skip: () => setStarting(false) };
}
