import { useEffect, useState } from "react";
import { onToast, type Toast } from "./api";
import { applyFont, applyMotion, applyTheme, storedFont, storedMotion, storedTheme } from "./useTheme";

/** The whole content of the popup window: one card that slides in and fades out. */
export function ToastWindow() {
  const [toast, setToast] = useState<(Toast & { id: number }) | null>(null);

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
      className={`toast ${toast.kind} ${toast.size}`}
      // The fade-out starts just before the window is hidden.
      style={{ "--toast-life": `${toast.durationMs - 350}ms` } as React.CSSProperties}
    >
      <span className="toast-mark" />
      <div className="toast-text">
        <div className="toast-title">{toast.title}</div>
        <div className="toast-body">{toast.body}</div>
      </div>
    </div>
  );
}
