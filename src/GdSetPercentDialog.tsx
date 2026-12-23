import { useState } from "react";
import { errorMessage, gdSetPercent, type Clip } from "./api";
import { useDialog } from "./useDialog";

/** Say by hand which part of its level a clip shows. */
export function GdSetPercentDialog({ clip, onClose, onDone }: { clip: Clip; onClose: () => void; onDone: () => void }) {
  useDialog(onClose);
  const run = clip.run;
  const end = run?.result === "completed" ? 100 : run?.endPercent;
  const [from, setFrom] = useState(run?.startPercent != null ? String(run.startPercent) : run?.startPos ? "" : "0");
  const [to, setTo] = useState(end == null ? "" : String(end));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const whole = (text: string) => (/^\d{1,3}$/.test(text.trim()) && Number(text) <= 100 ? Number(text) : null);
  const [a, b] = [whole(from), whole(to)];
  const valid = a !== null && b !== null && a < b;

  async function save(percent: [number, number] | null) {
    setBusy(true);
    try {
      await gdSetPercent(clip.id, percent);
      onDone();
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <form
        className="modal gd-set-percent"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !busy) save([a, b]);
        }}
      >
        <h2>Set percent</h2>
        <div className="gd-percent-row">
          <label>
            From
            <input value={from} inputMode="numeric" maxLength={3} onChange={(e) => setFrom(e.target.value)} onFocus={(e) => e.target.select()} />
          </label>
          <label>
            To
            <input value={to} inputMode="numeric" maxLength={3} onChange={(e) => setTo(e.target.value)} onFocus={(e) => e.target.select()} autoFocus />
          </label>
        </div>
        <p className="muted small">
          {!valid ? "0 to 100, with To after From." : b === 100 && a === 0 ? (run?.practice || run?.noclip ? "Practice and noclip runs never count." : "Counts as a completion.") : a > 0 ? "A run from a start position." : "A run from 0."}
        </p>
        {problem && <p className="bad">{problem}</p>}
        <div className="modal-actions">
          <button className="primary" disabled={busy || !valid}>
            Save
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          {run?.byHand && (
            <button type="button" className="gd-percent-auto" onClick={() => save(null)} disabled={busy} title="Go back to what New Best read itself">
              Use automatic
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
