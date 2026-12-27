import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

const SHOWN = 3;

/** Whether the card around a list is opened out, and the switch for it
 *  (GdSidePanels). */
export const CardOpen = createContext({ open: false, toggle: () => {} });

/** How many of a scrolling box's children are under its bottom edge; 0 at the end. */
function under(box: HTMLElement): number {
  const edge = box.scrollTop + box.clientHeight;
  if (box.scrollHeight - edge <= 4) return 0;
  return Math.max(1, ([...box.children] as HTMLElement[]).filter((el) => el.offsetTop + el.offsetHeight / 2 > edge).length);
}

/** Watches a scrolling box and tells what is still below, to fade its edge. */
export function useMoreBelow(box: RefObject<HTMLElement | null>, fit?: (box: HTMLElement) => void) {
  const [below, setBelow] = useState(0);
  const look = useCallback(() => {
    const el = box.current;
    // Nothing to measure while its card is switched off.
    if (!el?.offsetHeight) return;
    fit?.(el);
    setBelow(under(el));
  }, [box, fit]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    look();
    const sizes = new ResizeObserver(look);
    const watch = () => [el, ...el.children].forEach((child) => sizes.observe(child));
    watch();
    const rows = new MutationObserver(() => (watch(), look()));
    rows.observe(el, { childList: true });
    el.addEventListener("scroll", look, { passive: true });
    return () => {
      sizes.disconnect();
      rows.disconnect();
      el.removeEventListener("scroll", look);
    };
  }, [box, look]);
  return below;
}

/** Exactly as tall as its first three rows. */
function threeHigh(box: HTMLElement) {
  const rows = box.children;
  const third = rows[SHOWN - 1] as HTMLElement | undefined;
  box.style.maxHeight = rows.length > SHOWN && third ? `${third.offsetTop + third.offsetHeight}px` : "";
}

/** A card's list: three rows at once, the rest by scrolling, or all of them
 *  with the card opened out. */
export function ThreeRows({ boxRef, children }: { boxRef?: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const own = useRef<HTMLDivElement>(null);
  const box = boxRef ?? own;
  const { open, toggle } = useContext(CardOpen);
  const fit = useCallback((el: HTMLElement) => (open ? void (el.style.maxHeight = "") : threeHigh(el)), [open]);
  const below = useMoreBelow(box, fit);
  const [count, setCount] = useState(0);
  useLayoutEffect(() => setCount(box.current?.children.length ?? 0));
  // Closed again, it starts from the top.
  useLayoutEffect(() => {
    if (!open && box.current) box.current.scrollTop = 0;
  }, [box, open]);
  return (
    <>
      <div ref={box} className={below ? "gd-three more" : "gd-three"}>
        {children}
      </div>
      {count > SHOWN && (
        <button className="gd-three-more" aria-expanded={open} onClick={toggle}>
          {open ? "Show less" : `${count - SHOWN} more`}
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={open ? "m6 15 6-6 6 6" : "m6 9 6 6 6-6"} />
          </svg>
        </button>
      )}
    </>
  );
}
