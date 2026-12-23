import { useEffect, useReducer, useRef, useState } from "react";
import { clipDetails, errorMessage, type Clip } from "./api";
import * as mpv from "./mpv";

export const MIX = "mix";

export function usePlayback(clip: Clip, onUnavailable: (reason: string) => void) {
  const [state, patch] = useReducer(
    (s: mpv.PlayerState, p: Partial<mpv.PlayerState>) => ({ ...s, ...p }),
    mpv.INITIAL_STATE,
  );
  // Which entry of the Audio menu is active: a position in the track list, or MIX.
  // Starts on the first track, which is what mpv plays by default.
  const [audioChoice, setAudioChoice] = useState("0");
  const defaultAudioApplied = useRef(false);
  // The previous file's tracks, which the default track must not be applied to.
  const staleTracks = useRef<mpv.AudioTrack[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Track names as written by the recorder (e.g. OBS). mpv doesn't read the
  // place MP4 files keep them, so they come from our own probe of the file.
  const [trackNames, setTrackNames] = useState<(string | null)[]>([]);

  useEffect(() => {
    let active = true;
    setTrackNames([]);
    clipDetails(clip.id)
      .then((details) => active && setTrackNames(details.audio.map((a) => a.title)))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [clip.id]);
  const videoArea = useRef<HTMLDivElement>(null);
  const clipPath = useRef(clip.path);
  clipPath.current = clip.path;

  const run = (action: Promise<unknown>) => action.catch((e) => setProblem(errorMessage(e)));

  // Start mpv, load the clip, and follow its state.
  useEffect(() => {
    let active = true;
    let unwatch = () => {};
    setAudioChoice("0");
    defaultAudioApplied.current = false;
    staleTracks.current = state.audioTracks;
    patch({ audioTracks: [] });
    mpv
      .startMpv()
      .then(() => mpv.watchPlayer((p) => active && patch(p)))
      .then((off) => {
        unwatch = off;
        if (!active) return off();
        return mpv.loadFile(clip.path).catch((e) => setProblem(errorMessage(e)));
      })
      .catch((e) => active && onUnavailable(errorMessage(e)));
    return () => {
      active = false;
      unwatch();
      mpv.stop().catch(() => {});
    };
  }, [clip.path, onUnavailable]);

  // The window's close button destroys mpv (and only hides the window). When
  // the window is back, start mpv again and reopen the clip if it was lost.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "hidden") return;
      mpv
        .startMpv()
        .then(async () => {
          if (await mpv.isIdle()) {
            await mpv.loadFile(clipPath.current);
            const el = videoArea.current;
            if (el) await mpv.setVideoArea(el.getBoundingClientRect());
          }
        })
        .catch(() => {});
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  // Keep mpv's picture lined up with the transparent area of the page.
  useEffect(() => {
    const el = videoArea.current;
    if (!el) return;
    const sync = () => mpv.setVideoArea(el.getBoundingClientRect()).catch(() => {});
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    window.addEventListener("resize", sync);
    // mpv ignores this until it has started, so send it again once it has.
    mpv.startMpv().then(sync, () => {});
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, []);

  // Use the audio track picked in Settings as soon as a clip's tracks are known.
  useEffect(() => {
    if (defaultAudioApplied.current || state.audioTracks === staleTracks.current || state.audioTracks.length < 2) return;
    defaultAudioApplied.current = true;
    let pref = "first";
    try {
      pref = localStorage.getItem("defaultAudio") ?? "first";
    } catch {
      /* use the first track */
    }
    if (pref === "mix") chooseAudio(MIX);
    else if (pref.startsWith("track")) {
      const i = Number(pref.slice(5)) - 1;
      if (i > 0 && i < state.audioTracks.length) chooseAudio(String(i));
    }
  });

  function chooseAudio(choice: string) {
    const previous = audioChoice;
    setProblem(null);
    setAudioChoice(choice); // show it straight away; undone below if mpv refuses
    const change =
      choice === MIX
        ? mpv.mixAllAudioTracks(state.audioTracks)
        : mpv.selectAudioTrack(state.audioTracks[Number(choice)].id);
    change.catch((e) => {
      setAudioChoice(previous);
      setProblem(errorMessage(e));
    });
  }

  return { state, audioChoice, chooseAudio, trackNames, videoArea, problem, run };
}
