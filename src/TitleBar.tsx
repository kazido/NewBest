import type { ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** ClipDeck's own window bar, replacing the Windows one.
 *  While a clip is open, `onClose` is set: the X closes the clip first, so a miss-click
 *  on the window's X (right above the clip's X) does not hide the whole app. */
export function TitleBar({ onClose, children }: {
  onClose?: () => void;
  /** Shown beside the window buttons. */
  children?: ReactNode;
}) {
  const win = getCurrentWindow();
  return (
    <div className="titlebar" data-tauri-drag-region onDoubleClick={(e) => {
      if (!(e.target as Element).closest("button")) win.toggleMaximize();
    }}>
      <img src="/icon.png" alt="" data-tauri-drag-region />
      <span data-tauri-drag-region>ClipDeck</span>
      <div className="titlebar-status" data-tauri-drag-region>{children}</div>
      <div className="win-buttons">
        <button onClick={() => win.minimize()} aria-label="Minimize">
          <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 5h10" stroke="currentColor" /></svg>
        </button>
        <button onClick={() => win.toggleMaximize()} aria-label="Maximize">
          <svg width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" /></svg>
        </button>
        <button className="win-close" onClick={() => (onClose ? onClose() : win.close())} aria-label={onClose ? "Close clip" : "Close to tray"} title={onClose ? "Close clip" : "Close to tray"}>
          <svg width="10" height="10" viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10" stroke="currentColor" /></svg>
        </button>
      </div>
    </div>
  );
}
