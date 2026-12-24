import type { CSSProperties } from "react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** A choice's own color, as --tint so a theme can adjust it (light.css). */
const tinted = (tint?: string) => (tint ? ({ "--tint": tint, color: "var(--tint-shown, var(--tint))" } as CSSProperties) : undefined);

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  /** Options with the same group are listed under a small heading. */
  group?: string;
  disabled?: boolean;
  /** Color of the label. */
  tint?: string;
}

interface Props<T extends string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  title?: string;
  className?: string;
  /** Shown instead of the chosen label, as a plain button. The list then opens beside it. */
  icon?: ReactNode;
  "aria-label"?: string;
}

/** A dropdown drawn by ClipDeck (themed), instead of the plain Windows list a `<select>` opens. */
export function Select<T extends string>({ value, options, onChange, disabled, title, className, icon, ...rest }: Props<T>) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const pick = (option: SelectOption<T>) => {
    if (option.disabled) return;
    close();
    if (option.value !== value) onChange(option.value);
  };
  const toggle = () => {
    if (open) return close();
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };

  const beside = icon !== undefined;

  // Place the list under the button, or above it when there is no room below.
  useLayoutEffect(() => {
    const list = listRef.current;
    const button = buttonRef.current;
    if (!open || !list || !button) return;
    const r = button.getBoundingClientRect();
    if (beside) {
      list.style.left = `${r.right + 4}px`;
      list.style.top = `${Math.max(6, Math.min(r.top, window.innerHeight - list.offsetHeight - 6))}px`;
      return;
    }
    const below = window.innerHeight - r.bottom - 8;
    const up = list.offsetHeight > below && r.top > below;
    list.style.minWidth = `${r.width}px`;
    list.style.left = `${Math.min(r.left, window.innerWidth - list.offsetWidth - 8)}px`;
    list.style.top = up ? `${Math.max(8, r.top - list.offsetHeight - 4)}px` : `${r.bottom + 4}px`;
    list.style.maxHeight = `${Math.max(below, r.top - 12)}px`;
  }, [open, beside]);

  useLayoutEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [open, active]);

  // While open, the keyboard drives the list; Escape closes only the list.
  useEffect(() => {
    if (!open) return;
    const step = (from: number, by: number) => {
      for (let i = from + by; i >= 0 && i < options.length; i += by) if (!options[i].disabled) return i;
      return from;
    };
    const onKey = (e: KeyboardEvent) => {
      const keys: Record<string, () => void> = {
        Escape: () => close(),
        Tab: () => close(false),
        ArrowDown: () => setActive((a) => step(a, 1)),
        ArrowUp: () => setActive((a) => step(a, -1)),
        Home: () => setActive(step(-1, 1)),
        End: () => setActive(step(options.length, -1)),
        Enter: () => pick(options[active]),
        " ": () => pick(options[active]),
      };
      const run = keys[e.key];
      if (!run) return;
      if (e.key !== "Tab") e.preventDefault();
      e.stopPropagation();
      run();
    };
    const onBlur = () => close(false);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  });

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={[!beside && "select", className].filter(Boolean).join(" ")}
        disabled={disabled}
        title={title}
        aria-label={rest["aria-label"]}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={toggle}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            toggle();
          }
        }}
      >
        {icon ?? (
          <>
            <span className="select-label" style={tinted(current?.tint)}>{current?.label ?? ""}</span>
            <svg className="select-chevron" viewBox="0 0 10 6" aria-hidden="true">
              <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          </>
        )}
      </button>
      {open && (
        <>
          <div className="menu-back" onMouseDown={() => close(false)} />
          <div className="menu select-list" role="listbox" id={listId} ref={listRef}>
            {options.map((option, i) => (
              <div key={option.value} className="menu-item">
                {option.group && option.group !== options[i - 1]?.group && <div className="select-group">{option.group}</div>}
                <button
                  type="button"
                  role="option"
                  data-index={i}
                  aria-selected={option.value === value}
                  disabled={option.disabled}
                  className={i === active ? "active" : undefined}
                  style={tinted(option.tint)}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(option)}
                >
                  {option.label}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
