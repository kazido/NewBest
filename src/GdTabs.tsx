import { useLayoutEffect, useRef, useState } from "react";

/** Small text tabs with counts. Nothing changes size when one is chosen: a line
 *  slides under it. */
export function GdTabs<T extends string>({ tabs, value, onChange }: {
  tabs: { key: T; label: string; count: number }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [line, setLine] = useState<{ left: number; width: number } | null>(null);
  // Measured again when a count or the font changes the tabs' widths.
  useLayoutEffect(() => {
    const row = box.current!;
    const measure = () => {
      const on = row.querySelector<HTMLElement>(".on");
      if (on) setLine({ left: on.offsetLeft, width: on.offsetWidth });
    };
    measure();
    const watch = new ResizeObserver(measure);
    row.querySelectorAll("button").forEach((b) => watch.observe(b));
    return () => watch.disconnect();
  }, [value]);

  return (
    <div ref={box} className="gd-tabs" role="group" aria-label="Show">
      {tabs.map((t) => (
        <button key={t.key} type="button" aria-pressed={value === t.key} className={value === t.key ? "on" : ""} onClick={() => onChange(t.key)}>
          {t.label}
          <small>{t.count}</small>
        </button>
      ))}
      {/* Placed once measured, so it does not slide in on arriving. */}
      {line && <span className="gd-tabs-line" style={{ translate: `${line.left}px 0`, width: line.width }} />}
    </div>
  );
}
