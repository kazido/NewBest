import { useEffect, useRef, useState } from "react";
import { useMenu } from "./ContextMenu";
import { deleteClips, errorMessage, revealInFolder, createTag, setClipNotes, gdSetNoclip, getClip, hasPickedThumbnail, setClipThumbnail, type Clip } from "./api";
import { GdSetLevelDialog } from "./GdSetLevelDialog";
import { GdSetPercentDialog } from "./GdSetPercentDialog";
import { isGdClip } from "./gdLevelMatch";
import { useCopyClips, useNotice } from "./Notice";
import { ConfirmDelete } from "./BulkActions";
import { BigFrame } from "./FramePreview";
import { ClipEditor } from "./ClipEditor";
import { TagManager } from "./TagManager";
import { Visualizer } from "./Visualizer";
import { TrimPanel, effectiveStart } from "./TrimPanel";
import { SharePanel } from "./SharePanel";
import { ClipFacts } from "./Player";
import { Select, type SelectOption } from "./Select";
import * as mpv from "./mpv";
import { MIX, usePlayback } from "./usePlayback";
import { useClipTrim } from "./useClipTrim";
import { useScrubbing } from "./useScrubbing";
import { usePlayerShortcuts } from "./usePlayerShortcuts";
import { useFilmstrip } from "./useFilmstrip";

interface Props {
  clip: Clip;
  /** The clip was renamed or given a different game. */
  onChange: (clip: Clip) => void;
  /** Go to the neighbouring clips in the library; missing at either end. */
  onPrev?: () => void;
  /** A trimmed copy was saved and added to the library. */
  onExported: (clip: Clip) => void;
  onOpenClip: (clip: Clip) => void;
  /** The clip was moved to the Recycle Bin. When missing, the Delete button is hidden. */
  onDeleted?: (clip: Clip) => void;
  onNext?: () => void;
  onClose: () => void;
  /** Called when mpv can't start, so the app can use the basic player instead. */
  onUnavailable: (reason: string) => void;
}
/** The longest a clip's note may be (the backend enforces the same limit). */
const NOTES_MAX = 500;

export function PlayerView({ clip, onChange, onPrev, onNext, onExported, onOpenClip, onDeleted, onClose, onUnavailable }: Props) {
  const { state, audioChoice, chooseAudio, trackNames, videoArea, problem, run } = usePlayback(clip, onUnavailable);
  const { strip, askForStrip } = useFilmstrip(clip);
  const { trim, setTrim, keyframes, keyframeStatus, openTrim } = useClipTrim(clip, state.duration, askForStrip);
  const { scrubTime, dragging, dragTime, scrub, scrubTrim, togglePlay, stepFrame } = useScrubbing(clip, state, run, askForStrip);
  const [showDetails, setShowDetails] = useState(false);
  const [changingLevel, setChangingLevel] = useState(false);
  const [settingPercent, setSettingPercent] = useState(false);
  // Ctrl+arrows work under a dialog; it must not carry over to the next clip.
  useEffect(() => {
    setChangingLevel(false);
    setSettingPercent(false);
  }, [clip.id]);
  const [newTag, setNewTag] = useState("");
  const makeTag = () => {
    const name = newTag.trim();
    if (!name) return;
    createTag(name)
      .then(() => {
        setNewTag("");
        window.dispatchEvent(new Event("tags-changed"));
        notify(`Tag "${name}" created. Add it to a clip with + Tag.`);
      })
      .catch((e) => notify(errorMessage(e), "bad"));
  };
  const [shareOpen, setShareOpen] = useState(false);
  // The clip a delete confirmation is about, fixed when it opens.
  const [confirmDelete, setConfirmDelete] = useState<Clip | null>(null);
  const [managingTags, setManagingTags] = useState(false);
  const notify = useNotice();
  const copyClips = useCopyClips();
  const showMenu = useMenu();
  const [notes, setNotes] = useState(clip.notes);
  useEffect(() => setNotes(clip.notes), [clip.id, clip.notes]);
  const saveNotes = () => {
    if (notes.trim() !== clip.notes) {
      setClipNotes(clip.id, notes).then(onChange).catch((e) => notify(errorMessage(e), "bad"));
    }
  };
  // Closing removes the textarea before it can lose focus, so save here too.
  const closeDetails = () => {
    saveNotes();
    setShowDetails(false);
  };
  // The clip on screen, or null once the player is gone, for work that finishes late.
  const shownClip = useRef<number | null>(clip.id);
  useEffect(() => {
    shownClip.current = clip.id;
    return () => {
      shownClip.current = null;
    };
  }, [clip.id]);
  useEffect(() => {
    setShareOpen(false);
    setConfirmDelete(null);
  }, [clip.id, clip.sizeBytes]);
  usePlayerShortcuts({ clip, state, trim, setTrim, confirmDelete, onPrev, onNext, togglePlay, stepFrame, run });

  const time = scrubTime ?? state.time;
  const trackName = (i: number) => trackNames[i] ?? state.audioTracks[i]?.title ?? `Track ${i + 1}`;
  const changeThumbnail = (atSecs: number | null) =>
    setClipThumbnail(clip.id, atSecs)
      .then((updated) => {
        onChange(updated);
        notify(atSecs === null ? "Thumbnail reset" : "Thumbnail changed");
      })
      .catch((e) => notify(errorMessage(e), "bad"));
  const useFrame = () => changeThumbnail(time);
  const thumbnailItems = [
    { label: "Use this frame as thumbnail", onClick: useFrame },
    ...(hasPickedThumbnail(clip) ? [{ label: "Reset thumbnail", onClick: () => changeThumbnail(null) }] : []),
  ];
  const audioOptions: SelectOption<string>[] = [
    ...state.audioTracks.map((_, i) => ({ value: String(i), label: trackName(i) })),
    { value: MIX, label: "All tracks mixed" },
  ];
  return (
    <div className="player-view">
      <div className="player-main">
        <header className="player-head">
          <button onClick={onClose} title="Back (Esc)">
            ← Back
          </button>
          <ClipEditor clip={clip} onChange={onChange} onManageTags={() => setManagingTags(true)} />
          <div className="head-actions">
          <button className="head-icon" onClick={useFrame} title="Use the frame on screen as the thumbnail" aria-label="Use this frame as thumbnail">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <circle cx="9" cy="10" r="1.5" />
              <path d="M21 16l-5-5-9 9" />
            </svg>
          </button>
          <button
            className="head-icon"
            onClick={() => copyClips([clip.id])}
            title="Copy this clip to the clipboard, ready to paste into Discord or a folder"
            aria-label="Copy clip"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="8" y="8" width="12" height="12" rx="2" />
              <path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2" />
            </svg>
          </button>
          {onDeleted && (
            <button className="head-icon delete-btn" onClick={() => setConfirmDelete(clip)} title="Move this clip to the Recycle Bin" aria-label="Delete clip">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v6M14 10v6" />
              </svg>
            </button>
          )}
          <div className="details-wrap">
            <button
              className={showDetails ? "head-icon on" : "head-icon"}
              onClick={() => (showDetails ? closeDetails() : setShowDetails(true))}
              aria-expanded={showDetails}
              title="Details, notes and tags"
              aria-label="Details"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v6M12 7.5v.01" />
              </svg>
            </button>
            {showDetails && (
              <>
                <div className="filter-back" onMouseDown={closeDetails} />
                <aside className="player-side details-pop">
                  <p className="muted file-name">{clip.fileName}</p>
                  <button className="file-path" title="Show this file in its folder" onClick={() => revealInFolder(clip.path).catch((e) => notify(errorMessage(e), "bad"))}>
                    {clip.path}
                  </button>
                  <ClipFacts clip={clip} />
                  {isGdClip(clip) && (
                    <div className="gd-player-run">
                      <button
                        onClick={() => {
                          closeDetails();
                          setChangingLevel(true);
                        }}
                      >
                        {clip.run ? "Change level…" : "Set level…"}
                      </button>
                      {clip.run && (
                        <button
                          onClick={() => {
                            closeDetails();
                            setSettingPercent(true);
                          }}
                        >
                          Set percent…
                        </button>
                      )}
                      {clip.run && (
                        <label className="gd-challenge">
                          <input
                            type="checkbox"
                            checked={clip.run.noclip}
                            onChange={(e) =>
                              gdSetNoclip([clip.id], e.target.checked)
                                .then(() => getClip(clip.id))
                                .then(onChange)
                                .catch((err) => notify(errorMessage(err), "bad"))
                            }
                          />
                          Noclip
                        </label>
                      )}
                    </div>
                  )}
                  <h3>Notes</h3>
                  <textarea
                    className="notes"
                    maxLength={NOTES_MAX}
                    value={notes}
                    placeholder="Add a note about this clip"
                    onChange={(e) => setNotes(e.target.value)}
                    onBlur={saveNotes}
                    onKeyDown={(e) => e.stopPropagation()}
                  />
                  <div className="notes-count muted small">
                    {notes.length} / {NOTES_MAX}
                  </div>
                  <div className="details-heading">
                    <h3>Tags</h3>
                    <button
                      className="link"
                      title="Edit tags (colors, rename, delete)"
                      onClick={() => {
                        closeDetails();
                        setManagingTags(true);
                      }}
                    >
                      Manage…
                    </button>
                  </div>
                  <div className="tag-create">
                    <input
                      value={newTag}
                      onChange={(e) => setNewTag(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter") makeTag();
                      }}
                      placeholder="New tag name"
                      aria-label="New tag name"
                    />
                    <button disabled={!newTag.trim()} onClick={makeTag}>
                      Create tag
                    </button>
                  </div>
                </aside>
              </>
            )}
          </div>
          <button className="viewer-close" onClick={onClose} title="Back (Esc)" aria-label="Close clip">
            ✕
          </button>
          </div>
        </header>

        {changingLevel && (
          <GdSetLevelDialog
            clips={[clip]}
            onClose={() => setChangingLevel(false)}
            onDone={() => {
              setChangingLevel(false);
              getClip(clip.id).then(onChange).catch((e) => notify(errorMessage(e), "bad"));
            }}
          />
        )}

        {settingPercent && (
          <GdSetPercentDialog
            clip={clip}
            onClose={() => setSettingPercent(false)}
            onDone={() => {
              setSettingPercent(false);
              getClip(clip.id).then(onChange).catch((e) => notify(errorMessage(e), "bad"));
            }}
          />
        )}

        {/* Transparent: mpv's picture shows through here. */}
        <div className="video-wrap">
          <div className="video-area" ref={videoArea} onClick={togglePlay} onContextMenu={(e) => showMenu(e, thumbnailItems)} />
          {dragging && strip && <BigFrame strip={strip} time={dragTime} />}
          {onPrev && (
            <button className="nav-arrow prev" onClick={onPrev} title="Previous clip (Ctrl+Left)" aria-label="Previous clip">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M15 4l-8 8 8 8" />
              </svg>
            </button>
          )}
          {onNext && (
            <button className="nav-arrow next" onClick={onNext} title="Next clip (Ctrl+Right)" aria-label="Next clip">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 4l8 8-8 8" />
              </svg>
            </button>
          )}
        </div>

        <div className="controls">
          {shareOpen && (
            <SharePanel
              clip={clip}
              range={trim ? { start: effectiveStart(trim, keyframes), end: trim.end } : null}
              trackNames={state.audioTracks.map((_, i) => trackName(i))}
              onClose={() => setShareOpen(false)}
            />
          )}
          {trim && (
            <TrimPanel key={clip.id + ":" + clip.sizeBytes}
              clip={clip}
              duration={state.duration || clip.durationMs / 1000}
              time={time}
              keyframes={keyframes}
              keyframeStatus={keyframeStatus}
              strip={strip}
              trim={trim}
              onTrim={setTrim}
              scrubTrim={scrubTrim}
              onClose={() => setTrim(null)}
              onExported={onExported}
              onOpenClip={onOpenClip}
              onBeforeReplace={() => mpv.stop().catch(() => {})}
              onReplaced={(made) => {
                onChange(made);
                if (shownClip.current !== clip.id) return;
                setTrim(null);
                run(mpv.loadFile(made.path));
              }}
              onReplaceFailed={() => {
                if (shownClip.current === clip.id) run(mpv.loadFile(clip.path));
              }}
            />
          )}
          <input
            className="seek"
            type="range"
            min={0}
            max={state.duration || 1}
            step={0.001}
            value={Math.min(time, state.duration || 1)}
            // Not onChange: that also hears the browser's "change" event, which arrives after
            // release and would start a drag that never ends, leaving the video paused.
            onInput={(e) => scrub(Number(e.currentTarget.value), false)}
            onPointerUp={(e) => scrub(Number(e.currentTarget.value), true)}
            onKeyUp={(e) => scrub(Number(e.currentTarget.value), true)}
            aria-label="Seek"
          />

          <div className="control-row">
            <button className="play" onClick={togglePlay} title="Play / pause (Space)" aria-label={state.paused || state.ended ? "Play" : "Pause"}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d={state.paused || state.ended ? "M6 3v18l14-9z" : "M5 4h5v16H5zM14 4h5v16h-5z"} />
              </svg>
            </button>
            <button className="frame-btn" onClick={() => stepFrame(-1)} title="Back one frame (,)" aria-label="Back one frame">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
                <rect x="4" y="5" width="2.5" height="14" rx="0.5" stroke="none" />
                <path d="M19 6v12l-10-6z" />
              </svg>
            </button>
            <button className="frame-btn" onClick={() => stepFrame(1)} title="Forward one frame (.)" aria-label="Forward one frame">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
                <rect x="17.5" y="5" width="2.5" height="14" rx="0.5" stroke="none" />
                <path d="M5 6v12l10-6z" />
              </svg>
            </button>
            <span className="time">
              {formatClock(time)} / {formatClock(state.duration)}
            </span>

            <span className="spacer" />
            <Visualizer key={`${clip.id}-${clip.sizeBytes}`} clipId={clip.id} time={time} paused={state.paused || state.ended} />

            {state.audioTracks.length > 1 && (
              <span className="audio-select">
                Audio
                <Select aria-label="Audio track" value={audioChoice} options={audioOptions} onChange={chooseAudio} />
              </span>
            )}

            <button
              className="frame-btn icon-only"
              onClick={() => run(mpv.setMuted(!state.muted))}
              title={state.muted ? "Unmute (M)" : "Mute (M)"}
              aria-label={state.muted ? "Unmute" : "Mute"}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z" fill="currentColor" />
                {state.muted ? (
                  <path d="M16 9.5l5 5M21 9.5l-5 5" />
                ) : (
                  <>
                    <path d="M15.5 9a4 4 0 010 6" />
                    <path d="M18 6.5a8 8 0 010 11" />
                  </>
                )}
              </svg>
            </button>
            <input
              className="volume"
              type="range"
              min={0}
              max={100}
              value={state.muted ? 0 : state.volume}
              onChange={(e) => run(mpv.setVolume(Number(e.target.value)))}
              aria-label="Volume"
            />
            <div className="clip-actions">
              <button
                className="primary"
                onClick={() => setShareOpen(!shareOpen)}
                aria-pressed={shareOpen}
                title="Make a small copy and copy it to the clipboard, ready to paste into Discord"
              >
                Share
              </button>
              <button className={trim ? "frame-btn on" : "frame-btn"} onClick={openTrim} aria-pressed={!!trim} title="Trim clip">
                Trim
              </button>
            </div>
          </div>
          {problem && <div className="bad small">{problem}</div>}
        </div>
      </div>

      {managingTags && (
        <TagManager
          onClose={() => setManagingTags(false)}
          onRenamed={(from, to) =>
            onChange({ ...clip, tags: [...new Set(clip.tags.map((t) => (t.toLowerCase() === from.toLowerCase() ? to : t)))] })
          }
          onDeleted={(gone) => onChange({ ...clip, tags: clip.tags.filter((t) => t.toLowerCase() !== gone.toLowerCase()) })}
        />
      )}
      {confirmDelete && onDeleted && (
        <ConfirmDelete
          clips={[confirmDelete]}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={async () => {
            // Windows won't move a file that is still open in the player.
            await mpv.stop().catch(() => {});
            try {
              await deleteClips([confirmDelete.id]);
            } catch (e) {
              mpv.loadFile(confirmDelete.path).catch(() => {});
              throw e;
            }
            setConfirmDelete(null);
            onDeleted(confirmDelete);
          }}
          onForce={async () => {
            await mpv.stop().catch(() => {});
            await deleteClips([confirmDelete.id], true);
            setConfirmDelete(null);
            onDeleted(confirmDelete);
          }}
        />
      )}
    </div>
  );
}

/** 1:23.45 */
function formatClock(seconds: number): string {
  const safe = Math.max(seconds, 0);
  const m = Math.floor(safe / 60);
  return `${m}:${(safe - m * 60).toFixed(2).padStart(5, "0")}`;
}
