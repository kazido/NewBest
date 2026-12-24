import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from "react";
import type { GdLevel } from "./api";
import { Difficulty, type Faces } from "./GdDifficulty";

const MOST_SHOWN = 50;

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "onChange" | "value"> & {
  value: string;
  /** The levels New Best already knows, offered in the list. */
  levels: GdLevel[];
  faces: Faces | null;
  onType: (text: string) => void;
  onPick: (level: GdLevel) => void;
  onSearch: () => void;
};

/** A level name box with a list of known levels, and a way on to the search of all levels. */
export function GdLevelInput({ value, levels, faces, onType, onPick, onSearch, onKeyDown, onBlur, ...rest }: Props) {
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /** Opening shows every level; only what is typed afterwards narrows the list. */
  const [typed, setTyped] = useState(false);
  /** The highlighted row, or -1. The row after the last level is the search. */
  const [active, setActive] = useState(-1);

  const filter = typed ? value.trim().toLowerCase() : "";
  const shown = levels.filter((l) => l.name.toLowerCase().includes(filter)).slice(0, MOST_SHOWN);

  useEffect(() => {
    list.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const show = () => {
    if (open) return;
    setTyped(false);
    setActive(-1);
    setOpen(true);
  };
  const choose = (index: number) => {
    setOpen(false);
    if (index === shown.length) onSearch();
    else onPick(shown[index]);
  };

  function keyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return show();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => Math.min(shown.length, Math.max(0, a + step)));
    } else if (e.key === "Escape" && open) {
      e.preventDefault(); // just the list, not the page
      setOpen(false);
    } else if (e.key === "Enter" && open && active >= 0) {
      e.preventDefault(); // else it also submits the search dialog this may open
      choose(active);
    } else {
      if (e.key === "Enter") setOpen(false);
      onKeyDown?.(e);
    }
  }

  const row = (index: number) => ({
    id: `${listId}-${index}`,
    role: "option",
    "aria-selected": index === active,
    className: index === active ? "gd-option active" : "gd-option",
    onClick: () => choose(index),
  });

  return (
    <span className="gd-level-input">
      <input
        {...rest}
        value={value}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        autoComplete="off"
        onClick={show}
        onChange={(e) => {
          onType(e.target.value);
          setOpen(true);
          setTyped(true);
          setActive(-1);
        }}
        onKeyDown={keyDown}
        onBlur={(e) => {
          setOpen(false);
          onBlur?.(e);
        }}
      />
      {open && (
        // Pressing anywhere in the list keeps focus in the box, so it stays open.
        <div className="gd-options" id={listId} role="listbox" ref={list} onMouseDown={(e) => e.preventDefault()}>
          {shown.map((level, i) => (
            <div key={level.levelId} {...row(i)}>
              <span className="gd-option-face">
                <Difficulty name={level.difficulty} faces={faces} />
              </span>
              <span>
                <strong>{level.name}</strong>
                <span className="muted small">{level.creator && ` by ${level.creator}`}</span>
              </span>
            </div>
          ))}
          <div {...row(shown.length)}>
            <span className="gd-option-face" />
            <span>Search all levels online…</span>
          </div>
        </div>
      )}
    </span>
  );
}
