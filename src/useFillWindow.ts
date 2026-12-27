import { useLayoutEffect, useState, type RefObject } from "react";

const WIDE = 960;
const SHORTEST = 420;
const BOTTOM = 12;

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
