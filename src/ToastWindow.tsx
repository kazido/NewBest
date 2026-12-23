import { useEffect, useRef, useState } from "react";
import { onToast, type Toast } from "./api";
import { premium } from "./premiumThemes";
import { applyFont, applyMotion, applyTheme, storedFont, storedMotion, storedTheme } from "./useTheme";

/** The whole content of the popup window: one card that slides in and fades out. */
export function ToastWindow() {
  const [toast, setToast] = useState<(Toast & { id: number }) | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  // Premium themes add a burst of their own particles when a popup appears.
  useEffect(() => {
    const el = canvas.current;
    const theme = document.documentElement.dataset.theme ?? "";
    if (!toast || !el || !storedMotion() || toast.event !== "saved") return;
    return premium?.popupBurst(el, theme, toast.durationMs);
  }, [toast]);

  useEffect(() => {
    let id = 0;
    const unlisten = onToast((next) => {
      // This window is made once at startup, so pick up any theme change made since.
      applyTheme(storedTheme());
      applyMotion(storedMotion());
      applyFont(storedFont());
      setToast({ ...next, id: ++id });
    });
    return () => void unlisten.then((off) => off());
  }, []);

  if (!toast) return null;
  return (
    // A new key restarts the animation when a popup replaces another.
    <div
      key={toast.id}
      className={`toast ${toast.kind} ${toast.size} event-${toast.event}`}
      // The fade-out starts just before the window is hidden.
      style={{ "--toast-life": `${toast.durationMs - 350}ms` } as React.CSSProperties}
    >
      {toast.event === "saved" ? (
        <svg className="toast-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 12l5 5L20 6" />
        </svg>
      ) : <span className="toast-mark" />}
      <div className="toast-text">
        <div className="toast-title">{toast.title}</div>
        <div className="toast-body">{toast.body}</div>
      </div>
      {premium && <canvas ref={canvas} className="toast-fx" aria-hidden />}
    </div>
  );
}
