/** Ref for a popup that hangs from a button: moves it sideways when it would leave the window or slide under the side rail. */
export function keepInWindow(el: HTMLElement | null) {
  if (!el?.offsetParent) return;
  // From the layout, not the screen box: the opening animation moves that.
  const left = el.offsetParent.getBoundingClientRect().left + el.offsetLeft;
  const over = left + el.offsetWidth - (document.documentElement.clientWidth - 8);
  // The page clips what hangs past its own left edge.
  const under = (el.closest(".content")?.getBoundingClientRect().left ?? 0) + 8 - left;
  if (over > 0) el.style.marginLeft = `${-over}px`;
  // A popup held by its right edge ignores a left margin, so move that edge.
  else if (under > 0) el.style.right = `${parseFloat(getComputedStyle(el).right) - under}px`;
}
