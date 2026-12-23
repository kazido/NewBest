import { useState, type FormEvent } from "react";
import { errorMessage, gdSetBeatenDate, type GdLevelSummary } from "./api";
import { Segmented } from "./FilterMenu";
import { useNotice } from "./Notice";
import { useDialog } from "./useDialog";

const PRECISIONS = [
  { key: "day", label: "Day" },
  { key: "month", label: "Month" },
  { key: "year", label: "Year" },
];
const LENGTHS: Record<string, number> = { day: 10, month: 7, year: 4 };

/** A date as exact as you remember it. `value` is "2025", "2025-03",
 *  "2025-03-14" or "" for none. */
export function GdDateInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [precision, setPrecision] = useState(value.length === 4 ? "year" : value.length === 7 ? "month" : "day");
  const today = toDateInput(Date.now());
  return (
    <div className="gd-date">
      <Segmented
        label="How exact"
        options={PRECISIONS}
        value={precision}
        onChange={(p) => {
          setPrecision(p);
          // Keep what still fits: a day is also its month and year.
          onChange(value.length >= LENGTHS[p] ? value.slice(0, LENGTHS[p]) : "");
        }}
      />
      <label>
        Date
        {precision === "year" ? (
          <input type="number" min={2013} max={today.slice(0, 4)} placeholder="Year" value={value} onChange={(e) => onChange(e.target.value)} />
        ) : (
          <input
            key={precision}
            type={precision === "month" ? "month" : "date"}
            max={today.slice(0, LENGTHS[precision])}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </label>
    </div>
  );
}

/** Change, add or remove the day a level was beaten. */
export function GdBeatenDate({
  level: { level, beatenDate, beatenByHand, completions, ownBest },
  onDone,
  onClose,
}: {
  level: GdLevelSummary;
  onDone: () => void;
  onClose: () => void;
}) {
  const notify = useNotice();
  const [date, setDate] = useState(beatenDate ?? "");
  useDialog(onClose);

  const save = (value: string | null) =>
    gdSetBeatenDate(level.levelId, value)
      .then(onDone)
      .catch((e) => notify(errorMessage(e), "bad"));

  function submit(e: FormEvent) {
    e.preventDefault();
    // Unchanged, it stays going by the videos.
    if (date === (beatenDate ?? "")) onClose();
    else void save(date);
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <form className="modal gd-progress" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Completed {level.name}</h2>
        <GdDateInput key={beatenDate} value={date} onChange={setDate} />
        <div className="modal-actions">
          {beatenByHand && completions > 0 && ownBest !== 100 && (
            <button type="button" onClick={() => save(null)} title="Go by your first completion video again">
              Use video date
            </button>
          )}
          {beatenDate && (
            <button type="button" onClick={() => save("")}>
              Remove date
            </button>
          )}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary">Save</button>
        </div>
      </form>
    </div>
  );
}

export function toDateInput(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
