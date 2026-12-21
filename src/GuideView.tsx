import { Fragment, useCallback, useEffect, useState } from "react";
import {
  applyObsSetup,
  errorMessage,
  getObsSettings,
  getObsStatus,
  showObs,
  onObsStatus,
  readObsSetup,
  setObsSettings,
  type ObsSetup,
  type ObsSetupReport,
  type ObsStatus,
} from "./api";
import { Select } from "./Select";

type Tab = "tour" | "obs";
const TABS: { key: Tab; label: string }[] = [
  { key: "obs", label: "Set up OBS" },
  { key: "tour", label: "Take the tour" },
];

/** The welcome tour and the guided OBS setup. */
export function GuideView({ onStartTour }: { onStartTour: () => void }) {
  const [tab, setTab] = useState<Tab>("tour");
  return (
    <div className="guide">
      <h1>Welcome to ClipDeck</h1>
      <p className="muted">Get set up in a couple of minutes, then forget about it. ClipDeck keeps your clips tidy while OBS does the recording.</p>
      <div className="guide-tabs" role="tablist">
        {TABS.map((t, i) => (
          <Fragment key={t.key}>
            {i > 0 && <span className="guide-tab-line" aria-hidden />}
            <button role="tab" aria-selected={tab === t.key} className={tab === t.key ? "on" : ""} onClick={() => setTab(t.key)}>
              <span className="guide-tab-num">{i + 1}</span>
              {t.label}
            </button>
          </Fragment>
        ))}
      </div>
      {tab === "tour" ? <TourIntro onStart={onStartTour} /> : <ObsGuide onNext={() => setTab("tour")} />}
    </div>
  );
}

function TourIntro({ onStart }: { onStart: () => void }) {
  return (
    <div className="guide-body">
      <section className="tour-hero">
        <div className="tour-hero-text">
          <h2>See how it works</h2>
          <p>A short walk around the app. ClipDeck points at each part and tells you what it does, in about a minute.</p>
          <button className="primary" onClick={onStart}>
            Start the tour
          </button>
        </div>
        <LibrarySketch />
      </section>
    </div>
  );
}

/** A small drawing of the library (clips filed under their games), so the tour card shows what it is about. */
function LibrarySketch() {
  const shelves = [
    { game: "Rocket League", clips: 4 },
    { game: "Minecraft", clips: 3 },
  ];
  return (
    <div className="lib-sketch" aria-hidden>
      <div className="lib-sketch-bar">
        <span className="lib-sketch-search" />
      </div>
      {shelves.map((s) => (
        <div key={s.game} className="lib-sketch-shelf">
          <span className="lib-sketch-title">
            {s.game} <span className="muted">{s.clips} clips</span>
          </span>
          <div className="lib-sketch-row">
            {Array.from({ length: 4 }, (_, i) => (
              <span key={i} className={i < s.clips ? "lib-sketch-clip" : "lib-sketch-clip empty"} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const LENGTHS = [30, 60, 90, 120];

function ObsGuide({ onNext }: { onNext: () => void }) {
  const [status, setStatus] = useState<ObsStatus | null>(null);
  const [password, setPassword] = useState("");
  const [port, setPort] = useState(4455);
  const [seconds, setSeconds] = useState(60);
  const [current, setCurrent] = useState<ObsSetup | null>(null);
  const [report, setReport] = useState<ObsSetupReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const connected = status?.state === "connected";

  useEffect(() => {
    getObsStatus().then(setStatus).catch(() => {});
    getObsSettings()
      .then((s) => {
        setPassword(s.password);
        setPort(s.port);
      })
      .catch(() => {});
    const unlisten = onObsStatus(setStatus);
    return () => void unlisten.then((off) => off());
  }, []);

  const look = useCallback(() => {
    readObsSetup()
      .then((c) => {
        setCurrent(c);
        if (c.replaySeconds > 0) setSeconds((old) => (LENGTHS.includes(c.replaySeconds) ? c.replaySeconds : old));
      })
      .catch(() => setCurrent(null));
  }, []);
  useEffect(() => {
    if (connected) look();
    else setCurrent(null);
  }, [connected, look]);

  async function connect() {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await getObsSettings();
      await setObsSettings({ ...saved, port, password });
    } catch (e) {
      setProblem(errorMessage(e));
    }
    setBusy(false);
  }

  async function apply() {
    setBusy(true);
    setProblem(null);
    setReport(null);
    try {
      setReport(await applyObsSetup(seconds));
      look();
    } catch (e) {
      setProblem(errorMessage(e));
    }
    setBusy(false);
  }

  return (
    <div className="guide-body">
      <ol className="steps">
        <li>
          <h3>Install OBS Studio</h3>
          <p>
            OBS is the free program that does the recording. Download it from <strong>obsproject.com</strong> and install it. You only do this once.
          </p>
        </li>

        <li>
          <h3>Let ClipDeck talk to OBS</h3>
          <p>
            In OBS, open <strong>Tools → WebSocket Server Settings</strong>. Tick <strong>Enable WebSocket server</strong>, press <strong>Show Connect Info</strong>, and copy the
            password. Paste it here.
          </p>
          <div className="guide-row">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="OBS WebSocket password" aria-label="OBS WebSocket password" />
            <input className="narrow" type="number" value={port} onChange={(e) => setPort(Number(e.target.value) || 4455)} aria-label="Port" title="Leave this at 4455 unless you changed it in OBS" />
            <button onClick={connect} disabled={busy}>
              Connect
            </button>
            <button onClick={() => showObs().catch((e) => setProblem(errorMessage(e)))} title="Open OBS (starts it if needed)">
              Open OBS
            </button>
          </div>
          <p className={connected ? "good small" : "muted small"}>
            {status === null ? "Checking…" : status.state === "connected" ? "Connected to OBS." : `Not connected yet: ${status.reason}`}
          </p>
        </li>

        <li className={connected ? "" : "locked"}>
          <h3>Give OBS good settings</h3>
          <p>One click sets OBS up for clipping. It will:</p>
          <ul>
            <li>Turn on the replay buffer, which keeps the last moments of your game ready to save.</li>
            <li>Record at up to 1080p and 60 frames per second, which looks great and keeps clips a sensible size.</li>
            <li>Use high quality in the MKV format, which keeps clips safe even if OBS or your computer crashes.</li>
            <li>Save clips straight into your ClipDeck folder.</li>
          </ul>
          <p className="muted small">Audio tracks and the rest of OBS are left exactly as you have them.</p>
          <div className="guide-row">
            <span>Keep the last</span>
            <Select
              aria-label="Replay length"
              value={String(seconds)}
              options={LENGTHS.map((n) => ({ value: String(n), label: `${n} seconds` }))}
              onChange={(v) => setSeconds(Number(v))}
            />
            <button className="primary" onClick={apply} disabled={busy || !connected}>
              {busy ? "Working…" : "Set up OBS for me"}
            </button>
          </div>
          {current && (
            <p className="muted small">
              Right now OBS is at {current.width}×{current.height}, {current.fps} fps, replay buffer {current.replayBuffer ? `on (${current.replaySeconds} s)` : "off"}.
            </p>
          )}
          {report && (
            <div className="guide-report">
              {report.changes.length === 0 ? <p className="good">OBS already had these settings. Nothing needed changing.</p> : <p className="good">Done. Changed:</p>}
              <ul>
                {report.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              {report.notes.map((n) => (
                <p key={n} className="muted small">
                  {n}
                </p>
              ))}
            </div>
          )}
        </li>

        <li>
          <h3>Pick a save key</h3>
          <p>
            In OBS, open <strong>Settings → Hotkeys</strong>, find <strong>Save Replay</strong>, click its box and press the key you want, for example <kbd>Alt</kbd>+<kbd>S</kbd>. This is the key you press in
            game when something cool happens.
          </p>
        </li>

        <li>
          <h3>Try it</h3>
          <p>
            Start a game, press your save key, and a <strong>Clip saved</strong> popup appears. The clip lands in your library, filed under the game. From now on ClipDeck can start OBS and the replay buffer for you
            whenever it opens.
          </p>
        </li>
      </ol>
      {problem && <p className="bad">{problem}</p>}
      <button className="primary" onClick={onNext}>
        Next: take the tour
      </button>
    </div>
  );
}
