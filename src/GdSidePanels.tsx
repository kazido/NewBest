import { useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { glide, moveIn, sortDrag } from "./gdCardDrag";
import { useEscapeCloses } from "./useEscapeCloses";
import { CardOpen, useMoreBelow } from "./GdThreeRows";

export const CARD_IDS = ["closest", "completions", "todo", "activity", "bests", "resume", "roulette"] as const;
export type CardId = (typeof CARD_IDS)[number];

export const CARD_TITLES: Record<CardId, string> = {
  closest: "Closest to beating 🏁",
  completions: "Latest completions 💯",
  todo: "Wishlist ✨",
  activity: "Activity 🟩",
  bests: "Recent bests 📈",
  roulette: "Roulette 🎲",
  resume: "Pick back up 💤",
};

export interface SidePanel {
  id: CardId;
  /** Buttons beside the title. */
  tools?: ReactNode;
  body: ReactNode;
}

const ORDER = "gdSideOrder";
const HIDDEN = "gdSideHidden";
/** Between cards, as between the columns. */
const GAP = 14;

/** Each card spans as many one-pixel rows as it is tall, plus the gap. */
const fit = (el: HTMLElement) => (el.style.gridRowEnd = `span ${el.offsetHeight ? el.offsetHeight + GAP : 1}`);

function stored(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function keep(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not saved: the usual choice next time.
  }
}

const known = (list: string) => list.split(",").filter((id): id is CardId => (CARD_IDS as readonly string[]).includes(id));

function storedOrder(): CardId[] {
  // "gdSideFirst" is from when there were only two cards.
  const saved = known(stored(ORDER) || stored("gdSideFirst"));
  const all = [...saved, ...CARD_IDS.filter((id) => !saved.includes(id))];
  // The calendar starts first until it is moved.
  return saved.includes("activity") ? all : ["activity", ...all.filter((id) => id !== "activity")];
}

/** The cards beside the level list. Drag one by its dots (or press the arrow
 *  keys on its handle) to choose their order, and pick which are shown under
 *  "Cards"; both are remembered. A click on a card with more than it shows opens
 *  it out, one card at a time. */
export function GdSidePanels({ panels }: { panels: SidePanel[] }) {
  const [order, setOrder] = useState(storedOrder);
  const [hidden, setHidden] = useState(() => known(stored(HIDDEN)));
  const [menu, setMenu] = useState(false);
  const [opened, setOpened] = useState<CardId | null>(null);
  const stack = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLElement>(null);
  // In a window too short for every card, this column scrolls.
  const below = useMoreBelow(side);
  const ordered = [...panels].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const shown = ordered.filter((p) => !hidden.includes(p.id)).map((p) => p.id);

  const present = panels.map((p) => p.id).join();
  useLayoutEffect(() => {
    const slots = [...(stack.current?.children ?? [])] as HTMLElement[];
    slots.forEach(fit);
    const watch = new ResizeObserver((entries) => entries.forEach((e) => fit(e.target as HTMLElement)));
    slots.forEach((el) => watch.observe(el));
    return () => watch.disconnect();
  }, [present]);

  /** Move a card to a place among those shown; the others keep their places. */
  const move = (id: CardId, to: number) => {
    setOrder((current) => {
      const next = moveIn(current, shown, id, to);
      keep(ORDER, next.join(","));
      return next;
    });
  };

  const toggle = (id: CardId) => {
    const next = hidden.includes(id) ? hidden.filter((other) => other !== id) : [...hidden, id];
    const slot = stack.current?.querySelector<HTMLElement>(`:scope > [data-panel="${id}"]`);
    // A card going away fades where it stood, out of the others' way.
    if (slot && next.includes(id)) Object.assign(slot.style, { left: `${slot.offsetLeft}px`, top: `${slot.offsetTop - GAP}px`, width: `${slot.offsetWidth}px` });
    // The others slide from where they were to where they now belong.
    glide(stack.current, () => {
      flushSync(() => setHidden(next));
      if (slot && !next.includes(id)) Object.assign(slot.style, { left: "", top: "", width: "" });
      [...(stack.current?.children ?? [])].forEach((el) => !el.classList.contains("off") && fit(el as HTMLElement));
    });
    keep(HIDDEN, next.join(","));
  };

  const flip = (id: CardId) => setOpened((now) => (now === id ? null : id));
  /** Its heading or empty space; what is in it still does its own thing. */
  const clicked = (e: ReactMouseEvent<HTMLElement>, id: CardId) => {
    if ((e.target as Element).closest("button, a, input, label, .gd-ticket")) return;
    if (e.currentTarget.querySelector(".gd-three-more")) flip(id);
  };

  const press = (e: ReactPointerEvent<HTMLElement>, id: CardId) => {
    const slot = e.currentTarget.closest<HTMLElement>("[data-panel]");
    if (slot) sortDrag(e, slot, (to) => move(id, to));
  };

  return (
    <aside ref={side} className={below ? "gd-side more" : "gd-side"}>
      <CardsMenu open={menu} setOpen={setMenu} choices={ordered.map((p) => p.id)} hidden={hidden} onToggle={toggle} />
      <div className="gd-stack" ref={stack}>
        {ordered.map((p) => {
          const off = hidden.includes(p.id);
          return (
            <div key={p.id} data-sort data-panel={p.id} className={off ? "gd-slot off" : "gd-slot"} inert={off}>
              <div>
                <section className={`gd-card-box ${p.id}`} data-tilt onClick={(e) => clicked(e, p.id)}>
                  <header>
                    <h2>{CARD_TITLES[p.id]}</h2>
                    {p.tools}
                    <button
                      className="gd-card-grip"
                      title="Drag to reorder"
                      aria-label={`Move ${CARD_TITLES[p.id]}`}
                      onPointerDown={(e) => press(e, p.id)}
                      onKeyDown={(e) => {
                        const step = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : 0;
                        if (!step) return;
                        e.preventDefault();
                        // Moving the card takes focus off its handle, so it is put back.
                        const handle = e.currentTarget;
                        glide(stack.current, () => flushSync(() => move(p.id, shown.indexOf(p.id) + step)));
                        handle.focus();
                      }}
                    >
                      <Grip />
                    </button>
                  </header>
                  <CardOpen.Provider value={{ open: opened === p.id, toggle: () => flip(p.id) }}>{p.body}</CardOpen.Provider>
                </section>
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

export function Grip() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
      <circle cx="9" cy="6" r="1.6" /><circle cx="15" cy="6" r="1.6" /><circle cx="9" cy="12" r="1.6" /><circle cx="15" cy="12" r="1.6" /><circle cx="9" cy="18" r="1.6" /><circle cx="15" cy="18" r="1.6" />
    </svg>
  );
}

/** Which cards are shown, from a button in the side rail. A card with nothing to
 *  show can't be ticked into view. */
function CardsMenu({
  open,
  setOpen,
  choices,
  hidden,
  onToggle,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  choices: readonly CardId[];
  hidden: CardId[];
  onToggle: (id: CardId) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [rail, setRail] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setRail(document.getElementById("rail-slot")), []);
  // Fixed beside the button: the rail would clip it.
  useLayoutEffect(() => {
    if (!open || !box.current || !list.current) return;
    const r = box.current.getBoundingClientRect();
    list.current.style.left = `${r.right + 6}px`;
    list.current.style.top = `${Math.max(6, r.bottom - list.current.offsetHeight)}px`;
  }, [open]);
  useEscapeCloses(open, () => setOpen(false));
  useLayoutEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [open, setOpen]);
  if (!rail) return null;
  return createPortal(
    <div className="gd-cards-tools" ref={box}>
      <button className="rail-item" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="7" height="10" rx="1" /><rect x="14" y="3" width="7" height="6" rx="1" />
          <rect x="14" y="13" width="7" height="8" rx="1" /><rect x="3" y="17" width="7" height="4" rx="1" />
        </svg>
        Cards
      </button>
      <div ref={list} className={open ? "gd-cards-menu open" : "gd-cards-menu"}>
        {choices.map((id) => (
          <label key={id}>
            {CARD_TITLES[id]}
            <input type="checkbox" role="switch" checked={!hidden.includes(id)} onChange={() => onToggle(id)} />
          </label>
        ))}
      </div>
    </div>,
    rail,
  );
}
