/** Ref for a popup that hangs from a button: moves it left when it would leave the window. */
export function keepInWindow(el: HTMLElement | null) {
  if (!el?.offsetParent) return;
  // From the layout, not the screen box: the opening animation moves that.
  const right = el.offsetParent.getBoundingClientRect().left + el.offsetLeft + el.offsetWidth;
  const over = right - (document.documentElement.clientWidth - 8);
  if (over > 0) el.style.marginLeft = `${-over}px`;
}
