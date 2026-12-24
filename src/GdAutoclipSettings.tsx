import { useEffect, useState } from "react";
import { errorMessage, getGdAutoclip, setGdAutoclip, type GdAutoclip } from "./api";
import { Heading, Line, Toggle } from "./SettingsParts";

/** Saved when you leave the box or press Enter, so half-typed numbers don't count. */
function Percent({ label, value, min, onCommit }: { label: string; value: number; min: number; onCommit: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const typed = Math.round(Number(text));
    if (!text.trim() || !Number.isFinite(typed)) return setText(String(value));
    const next = Math.min(100, Math.max(min, typed));
    setText(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <>
      <input
        className="tiny"
        type="number"
        aria-label={label}
        min={min}
        max={100}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
      />
      <span className="muted">%</span>
    </>
  );
}

/** Clipping Geometry Dash runs without pressing anything. Shows nothing without the mod. */
export function GdAutoclipSettings() {
  const [choices, setChoices] = useState<GdAutoclip | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    getGdAutoclip()
      .then(setChoices)
      .catch((e) => setProblem(errorMessage(e)));
  }, []);

  if (!choices) return problem ? <p className="bad">{problem}</p> : null;

  function save(change: Partial<GdAutoclip>) {
    setProblem(null);
    setGdAutoclip({ ...choices!, ...change })
      .then(setChoices)
      .catch((e) => setProblem(errorMessage(e)));
  }

  return (
    <section>
      <Heading hint="Geometry Dash clips saved by themselves. Beating a level is always clipped; practice and noclip runs never are.">Autoclip</Heading>
      <Line label="Long runs" hint="A run that covers at least this much of the level, from the start or a start position.">
        <Percent label="Long runs, percent" value={choices.longPercent} min={1} onCommit={(longPercent) => save({ longPercent })} />
        <Toggle checked={choices.longOn} onChange={(longOn) => save({ longOn })} />
      </Line>
      <Line label="New bests" hint="A new best that gets at least this far.">
        <Percent label="New bests, percent" value={choices.bestPercent} min={0} onCommit={(bestPercent) => save({ bestPercent })} />
        <Toggle checked={choices.bestOn} onChange={(bestOn) => save({ bestOn })} />
      </Line>
      {problem && <p className="bad">{problem}</p>}
    </section>
  );
}
