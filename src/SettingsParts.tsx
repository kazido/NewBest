import { useEffect, useId, useState } from "react";
import { Icon, type IconName } from "./Icon";

export function Line({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  // The name also names the controls for screen readers, so they need no label of their own.
  const id = useId();
  return (
    <div className="setting-line">
      <span className="line-label" id={id} data-hint={hint}>
        {label}
      </span>
      <div className="line-control" role="group" aria-labelledby={id}>
        {children}
      </div>
    </div>
  );
}

export function IconButton({ icon, label, hint, ...rest }: { icon: IconName; label: string; hint?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="frame-btn" aria-label={label} data-hint={hint ?? label} {...rest}>
      <Icon name={icon} />
    </button>
  );
}

export function Toggle({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{checked ? "On" : "Off"}</span>
    </label>
  );
}

export function Heading({ hint, children }: { hint?: string; children: React.ReactNode }) {
  return (
    <h2 data-hint={hint}>
      {children}
      {hint && <span className="hint-mark">?</span>}
    </h2>
  );
}

export function VolumeSlider(props: { label: string; value: number; disabled: boolean; onCommit: (value: number) => void }) {
  const [value, setValue] = useState(props.value);
  useEffect(() => setValue(props.value), [props.value]);
  const commit = () => value !== props.value && props.onCommit(value);

  return (
    <>
      <input
        type="range"
        aria-label={props.label}
        min={0}
        max={100}
        value={value}
        disabled={props.disabled}
        onChange={(e) => setValue(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="unit">{value}%</span>
    </>
  );
}
