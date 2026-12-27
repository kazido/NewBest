// Dragging things into order: the held one lifts and follows the pointer, the
// others slide aside, and it settles where it is dropped.

import type { PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";

/** Pointer travel before a press becomes a drag. */
const SLOP = 5;
/** How near a list's edge a held row scrolls it, and by how much. */
const EDGE = 24;
const STEP = 8;

const moving = () =>
  document.documentElement.dataset.motion !== "off" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** `order` with `id` put at place `to` among the ones in `shown`; the rest stay put. */
export function moveIn<T>(order: T[], shown: T[], id: T, to: number): T[] {
  const next = shown.filter((other) => other !== id);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
  let i = 0;
  return order.map((other) => (next.includes(other) ? next[i++] : other));
}

const sortables = (box: Element | null) => [...(box?.querySelectorAll<HTMLElement>(":scope > [data-sort]:not(.off)") ?? [])];

/** Make a change to the order and slide everything in `box` from where it was. */
export function glide(box: Element | null, change: () => void, except?: Element) {
  const items = sortables(box).filter((el) => el !== except);
  const before = items.map((el) => el.getBoundingClientRect());
  change();
  if (!moving()) return;
  items.forEach((el, i) => {
    const now = el.getBoundingClientRect();
    const x = before[i].left - now.left;
    const y = before[i].top - now.top;
    if (x || y) el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
  });
}

/** Call on pointer down. `move(to)` must reorder so `item` is at place `to`;
 *  `lifted` is told once the press turns into a drag, `dropped` when it ends. */
export function sortDrag(e: ReactPointerEvent, item: HTMLElement, move: (to: number) => void, lifted?: () => void, dropped?: () => void) {
  if (e.button !== 0) return;
  const pointer = e.pointerId;
  const tilted = item.querySelector<HTMLElement>(":scope [data-tilt]") ?? item;
  let startX = e.clientX;
  let startY = e.clientY;
  let lastX = e.clientX;
  let tilt = 0;
  let dragging = false;
  // A short list, or a column too short for its cards, scrolls with the held one.
  const list = [".gd-three", ".gd-side"].map((s) => item.closest<HTMLElement>(s)).find((el) => el && el.scrollHeight > el.clientHeight);
  // As far as it goes before the held one is moved, which would stretch it.
  let furthest = 0;
  // The one the pointer was last over: a place is taken once on reaching it, so
  // cards reflowing under a still pointer don't swap back and forth.
  let over: Element | undefined;

  const follow = (ev: PointerEvent) => (item.style.translate = `${ev.clientX - startX}px ${ev.clientY - startY}px`);

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== pointer) return;
    if (!dragging) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) <= SLOP) return;
      dragging = true;
      item.getAnimations().forEach((a) => a.cancel());
      furthest = list ? list.scrollHeight - list.clientHeight : 0;
      item.classList.add("lifted");
      lifted?.();
    }
    if (list && furthest > 0) {
      const r = list.getBoundingClientRect();
      const by = ev.clientY < r.top + EDGE ? -STEP : ev.clientY > r.bottom - EDGE ? STEP : 0;
      const from = list.scrollTop;
      list.scrollTop = Math.min(furthest, from + by);
      startY -= list.scrollTop - from;
    }
    follow(ev);
    tilt = Math.max(-2, Math.min(2, tilt * 0.7 + (ev.clientX - lastX) * 0.2));
    lastX = ev.clientX;
    if (moving()) tilted.style.rotate = `${0.8 + tilt}deg`;

    const box = item.parentElement;
    const all = sortables(box);
    const under = all.find((el) => {
      if (el === item) return false;
      const r = el.getBoundingClientRect();
      return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
    });
    if (under && under !== over) {
      const left = item.offsetLeft;
      const top = item.offsetTop;
      glide(box, () => flushSync(() => move(all.indexOf(under))), item);
      // Its place changed under the pointer; it stays where the pointer is.
      startX += item.offsetLeft - left;
      startY += item.offsetTop - top;
      follow(ev);
    }
    over = under;
  };

  const onEnd = (ev: PointerEvent) => {
    if (ev.pointerId !== pointer) return;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onEnd);
    window.removeEventListener("pointercancel", onEnd);
    if (!dragging) return;
    dropped?.();
    const from = item.style.translate;
    item.style.translate = "";
    tilted.style.rotate = "";
    const done = () => item.classList.remove("lifted");
    if (!moving() || !from) return done();
    item.animate([{ translate: from }, { translate: "0 0" }], { duration: 260, easing: "cubic-bezier(.3,1.4,.5,1)" }).finished.then(done, done);
  };

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onEnd);
  window.addEventListener("pointercancel", onEnd);
}
