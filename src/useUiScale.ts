import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

export const UI_SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
export const DEFAULT_UI_SCALE = 1.1;

function stored(): number {
  try {
    const v = Number(localStorage.getItem("uiScale"));
    return UI_SCALES.includes(v) ? v : DEFAULT_UI_SCALE;
  } catch {
    return DEFAULT_UI_SCALE;
  }
}

// The interface is laid out for a maximized 1080p window. Bigger windows show
// that same layout scaled up (webview zoom, so text and video stay sharp).
const DESIGN_WIDTH = 1920;
const DESIGN_HEIGHT = 1040; // 1080 less the taskbar

/** How much to enlarge the interface for the window's size; never below 1.
 *  Worked out from the window itself, which zooming doesn't change. Null while
 *  minimized. */
async function windowFit(): Promise<number | null> {
  const appWindow = getCurrentWindow();
  const [size, dpi] = await Promise.all([appWindow.innerSize(), appWindow.scaleFactor()]);
  if (size.width === 0 || size.height === 0) return null;
  return Math.max(1, Math.min(size.width / dpi / DESIGN_WIDTH, size.height / dpi / DESIGN_HEIGHT));
}

/** Interface size, on top of the fit to the window. Ctrl + and Ctrl - (or Ctrl and the mouse wheel) change it; Ctrl 0 resets. */
export function useUiScale(): [number, (scale: number) => void] {
  const [scale, setState] = useState(stored);
  const current = useRef(scale);
  const fit = useRef(1);

  const zoom = useCallback(() => {
    getCurrentWebview().setZoom(current.current * fit.current).catch(() => {});
  }, []);

  const set = useCallback((next: number) => {
    current.current = next;
    setState(next);
    try {
      localStorage.setItem("uiScale", String(next));
    } catch {
      /* not saved */
    }
    zoom();
  }, [zoom]);

  // Follow the window: resizing, maximizing, and moving to another monitor.
  useEffect(() => {
    let active = true;
    let latest = 0;
    const refit = async () => {
      const ask = ++latest;
      const next = await windowFit().catch(() => null);
      if (!active || ask !== latest || next === null) return;
      fit.current = next;
      zoom();
    };
    const appWindow = getCurrentWindow();
    const off = [appWindow.onResized(refit), appWindow.onScaleChanged(refit)];
    refit();
    return () => {
      active = false;
      off.forEach((listening) => void listening.then((stop) => stop()));
    };
  }, [zoom]);

  useEffect(() => {
    const step = (dir: number) => {
      const at = UI_SCALES.indexOf(current.current);
      set(UI_SCALES[Math.min(UI_SCALES.length - 1, Math.max(0, at + dir))]);
    };
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      if (e.key === "=" || e.key === "+") step(1);
      else if (e.key === "-") step(-1);
      else if (e.key === "0") set(DEFAULT_UI_SCALE);
      else return;
      e.preventDefault();
    };
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      step(e.deltaY < 0 ? 1 : -1);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onWheel);
    };
  }, [set]);

  return [scale, set];
}
