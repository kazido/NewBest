import { createContext, useCallback, useContext, useRef, useState } from "react";
import { copyClipFiles, errorMessage } from "./api";

type Kind = "good" | "bad";
/** A button on the message, such as Undo. */
type Action = { label: string; run: () => void };
type Notify = (text: string, kind?: Kind, action?: Action) => void;
const NoticeContext = createContext<Notify>(() => {});
export const useNotice = () => useContext(NoticeContext);

/** Copy clips' files to the clipboard and say how it went. */
export function useCopyClips() {
  const notify = useNotice();
  return useCallback(
    (ids: number[]) =>
      copyClipFiles(ids)
        .then(() =>
          notify(ids.length === 1 ? "Copied. Paste it into Discord or a folder with Ctrl+V." : `Copied ${ids.length} clips. Paste them into a folder with Ctrl+V.`),
        )
        .catch((err) => notify(errorMessage(err), "bad")),
    [notify],
  );
}

/** A small message that appears at the bottom of the window for a few seconds. */
export function NoticeProvider({ children }: { children: React.ReactNode }) {
  const [notice, setNotice] = useState<{ text: string; kind: Kind; action?: Action; id: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const notify = useCallback<Notify>((text, kind = "good", action) => {
    window.clearTimeout(timer.current);
    setNotice({ text, kind, action, id: Date.now() });
    timer.current = window.setTimeout(() => setNotice(null), kind === "bad" || action ? 6000 : 2800);
  }, []);
  return (
    <NoticeContext.Provider value={notify}>
      {children}
      {notice && (
        <div key={notice.id} className={notice.kind === "bad" ? "notice bad" : "notice"} role="status">
          {notice.text}
          {notice.action && (
            <button
              onClick={() => {
                setNotice(null);
                notice.action!.run();
              }}
            >
              {notice.action.label}
            </button>
          )}
        </div>
      )}
    </NoticeContext.Provider>
  );
}
