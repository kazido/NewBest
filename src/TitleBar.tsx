import type { ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Logo } from "./Logo";

export function TitleBar({ onClose, children }: {
  onClose?: () => void;
  children?: ReactNode;
}) {
  const win = getCurrentWindow();
  return (
    <div className="titlebar" data-tauri-drag-region onDoubleClick={(e) => {
      if (!(e.target as Element).closest("button")) win.toggleMaximize();
    }}>
      <Logo />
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
