import { useEffect, useRef, useState } from "react";
import { errorMessage, fileUrl, revealInFolder, type Clip } from "./api";
import { useNotice } from "./Notice";
import { useDialog } from "./useDialog";

/** A quick look at a clip, over the importer, to tell which level it is. */
export function GdClipPreview({ clip, onClose }: { clip: Clip; onClose: () => void }) {
  const notify = useNotice();
  const [failed, setFailed] = useState(false);
  useDialog(onClose);
  // After useDialog, so its focus hand-back (run once extra in dev) doesn't win.
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal gd-preview" onMouseDown={(e) => e.stopPropagation()}>
        <h2 title={clip.fileName}>{clip.title}</h2>
        {failed ? (
          <p className="muted">
            This clip can't be previewed here.{" "}
            <button onClick={() => revealInFolder(clip.path).catch((e) => notify(errorMessage(e), "bad"))}>
              Show in folder
            </button>
          </p>
        ) : (
          <video src={fileUrl(clip.path)} controls autoPlay onError={() => setFailed(true)} />
        )}
        <div className="modal-actions">
          <button ref={close} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
