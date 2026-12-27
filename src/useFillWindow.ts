import { useLayoutEffect, useState, type RefObject } from "react";

/** Side by side from this width (the same as gd-columns.css). */
const WIDE = 960;
/** A shorter column than this is no use: the page scrolls as a whole instead. */
const SHORTEST = 420;
const BOTTOM = 12;

/** The height left in the window under everything above `box`, so its columns can
 *  scroll on their own; null when the columns are stacked or there is no room. */
export function useFillWindow(box: RefObject<HTMLElement | null>): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    const page = el?.closest<HTMLElement>(".gd");
    if (!el || !page) return;
    const measure = () => {
      const top = el.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
      const room = Math.floor(page.clientHeight - top - BOTTOM);
      setHeight(el.clientWidth >= WIDE && room >= SHORTEST ? room : null);
    };
    measure();
    // What stands above (banner, player bar, notices) comes, goes and grows.
    const sizes = new ResizeObserver(measure);
    const watch = () => [page, ...page.children].forEach((child) => child !== el && sizes.observe(child));
    watch();
    const parts = new MutationObserver(() => (watch(), measure()));
    parts.observe(page, { childList: true });
    return () => {
      sizes.disconnect();
      parts.disconnect();
    };
  }, [box]);
  return height;
}
