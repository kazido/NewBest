import { getVersion } from "@tauri-apps/api/app";
// The only file that talks to the Rust backend. Types mirror the Rust structs.

import { convertFileSrc, invoke as rawInvoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await rawInvoke<T>(command, args);
    } catch (e) {
      const starting = typeof e === "string" && e.includes("state not managed");
      if (!starting || attempt >= 50) throw e;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

export interface ToolStatus {
  ffmpegPath: string;
  ffprobePath: string;
  version: string;
}

export interface Settings {
  sourceDir: string | null;
  scanning: boolean;
  sortByGame: boolean;
}

export type ClipStatus = "pending" | "ready" | "missing";

export interface Clip {
  id: number;
  path: string;
  fileName: string;
  title: string;
  titled: boolean;
  sizeBytes: number;
  createdAtMs: number;
  durationMs: number;
  width: number;
  height: number;
  fpsNum: number;
  fpsDen: number;
  videoCodec: string;
  container: string;
  bitRate: number | null;
  audioTracks: number;
  thumbPath: string | null;
  status: ClipStatus;
  game: string | null;
  favorite: boolean;
  tags: string[];
  reviewed: boolean;
  notes: string;
  run: GdRun | null;
}

export interface GdLevel {
  levelId: number;
  name: string;
  creator: string;
  stars: number;
  difficulty: string;
  length?: number;
  aredlRank?: number;
  challenge?: boolean;
}

export interface ImportRow {
  clip: Clip;
  level: GdLevel | null;
  startPercent: number | null;
  endPercent: number | null;
  session: number;
  fromSession: boolean;
  unsure: boolean;
}

export interface GdLink {
  clipId: number;
  level: GdLevel;
  startPercent: number | null;
  endPercent: number | null;
  noclip?: boolean;
}

export interface GdLevelSummary {
  level: GdLevel & { length: number };
  ownBest: number | null;
  ownMs: number | null;
  beatenDate: string | null;
  beatenByHand: boolean;
  playedMs: number | null;
  clips: number;
  bestPercent: number | null;
  completions: number;
  working: boolean;
  workingChosen: boolean | null;
  latestMs: number;
  cover: string | null;
  rating: number | null;
  youtube: string;
  thoughts: string;
  favorite: boolean;
}

export interface GdOverview {
  levels: GdLevelSummary[];
  todo: GdLevelSummary[];
  others: GdLevelSummary[];
  unlinked: number;
  unlinkedCover: string | null;
}

export interface GdRun {
  level: GdLevel;
  attempt: number | null;
  startPercent: number | null;
  endPercent: number | null;
  practice: boolean;
  startPos: boolean;
  result: string | null;
  newBest: boolean;
  noclip: boolean;
  byHand: boolean;
}

export type SortKey = "date" | "name" | "duration" | "size";

export interface ClipQuery {
  sort: SortKey;
  ascending: boolean;
  search: string;
}

export interface Folder {
  path: string;
  name: string;
  clipCount: number;
  thumbs: string[];
}

export interface AudioInfo {
  title: string | null;
  codec: string;
  channels: number | null;
  sampleRate: number | null;
}

export interface ClipInfo {
  path: string;
  container: string;
  video: { codec: string; profile: string | null; pixFmt: string | null };
  audio: AudioInfo[];
}

export interface ScanProgress {
  done: number;
  total: number;
}

export interface ScanSummary {
  found: number;
  indexed: number;
  missing: number;
  failed: { path: string; reason: string }[];
}

export interface ScanFinished {
  summary: ScanSummary | null;
  error: string | null;
}

export const mainWindowReady = () => invoke<void>("main_window_ready");
export const mainWindowPainted = () => invoke<void>("main_window_painted");
export const checkTools = () => invoke<ToolStatus>("check_tools");
export const localFont = () => invoke<ArrayBuffer>("local_font");
export const gdOverview = () => invoke<GdOverview>("gd_overview");
export const gdFaces = () => invoke<Record<string, string>>("gd_faces");
export const gdOutlines = (count: number) => invoke<string[]>("gd_outlines", { count });
export interface GdProfile {
  name: string;
  iconPaths: string[];
  hardest: string | null;
  stars: number | null;
  moons: number | null;
  updatedMs: number;
}
export const gdProfile = () => invoke<GdProfile | null>("gd_profile");
export interface CardLevel {
  levelId: number;
  name: string;
  creator: string;
  rank: number | null;
  cover: string | null;
}
export interface GdCard {
  hardest: CardLevel | null;
  attempts: number | null;
  tiers: { name: string; count: number }[];
  favorite: CardLevel | null;
}
export const gdCard = () => invoke<GdCard>("gd_card");
export const gdCardFavorite = (level: GdLevel) => invoke<void>("gd_card_favorite", { level });
export const gdTimeIsWhole = (levelId: number, attempts: number) => invoke<boolean>("gd_time_is_whole", { levelId, attempts });
export const gdCardSave = (path: string, png: Uint8Array) => invoke<void>("gd_card_save", { path, png: Array.from(png) });
export const gdThumbSave = (path: string, jpg: Uint8Array) => invoke<void>("gd_thumb_save", { path, jpg: Array.from(jpg) });
export const gdSpike = () => invoke<string | null>("gd_spike");
export const gdLevelClips = (levelId: number | null) => invoke<Clip[]>("gd_level_clips", { levelId });
export const gdLevelVideos = (levelId: number) => invoke<Clip[]>("gd_level_videos", { levelId });
export const gdUnmarked = () => invoke<number>("gd_unmarked");
export const gdImport = () => invoke<{ rows: ImportRow[]; levels: GdLevel[] }>("gd_import");
export const gdSearch = (query: string) => invoke<{ levels: GdLevel[]; archive: boolean }>("gd_search", { query });
const retagging = <T>(change: Promise<T>) =>
  change.then((result) => {
    window.dispatchEvent(new Event("tags-changed"));
    return result;
  });
export const gdConfirmLevel = (nameOnlyId: number, level: GdLevel) => retagging(invoke<void>("gd_confirm_level", { nameOnlyId, level }));
export const gdSetLevel = (clipIds: number[], level: GdLevel, remember: boolean) =>
  retagging(invoke<number>("gd_set_level", { clipIds, level, remember }));
export const gdSetRemoved = (levelId: number, removed: boolean) => invoke<void>("gd_set_removed", { levelId, removed });
export const gdSetWorking = (levelId: number, on: boolean | null) => invoke<void>("gd_set_working", { levelId, on });
export const gdSetChallenge = (levelId: number, on: boolean) => invoke<void>("gd_set_challenge", { levelId, on });
export const gdSetPercent = (clipId: number, percent: [number, number] | null) =>
  retagging(invoke<void>("gd_set_percent", { clipId, percent }));
export const gdSetProgress = (level: GdLevel, best: number, dateMs: number | null) =>
  retagging(invoke<void>("gd_set_progress", { level, best, dateMs }));
export const gdTodoChoices = (challenges: boolean) => invoke<GdLevel[]>("gd_todo_choices", { challenges });
export const gdMarkWorking = (level: GdLevel, on: boolean) => invoke<void>("gd_mark_working", { level, on });
export const gdTodoAdd = (level: GdLevel) => invoke<void>("gd_todo_add", { level });
export const gdTodoRemove = (levelId: number) => invoke<void>("gd_todo_remove", { levelId });
export const gdTodoOrder = (levelIds: number[]) => invoke<void>("gd_todo_order", { levelIds });
export const gdSetRating = (levelId: number, rating: number | null) => invoke<void>("gd_set_rating", { levelId, rating });
export const gdSetThoughts = (levelId: number, text: string) => invoke<void>("gd_set_thoughts", { levelId, text });
export const gdSetYoutube = (levelId: number, url: string) => invoke<void>("gd_set_youtube", { levelId, url });
export const gdOpenYoutube = (levelId: number) => invoke<void>("gd_open_youtube", { levelId });
export const gdClearProgress = (levelId: number) => retagging(invoke<void>("gd_clear_progress", { levelId }));
export const gdSetBeatenDate = (levelId: number, date: string | null) =>
  retagging(invoke<void>("gd_set_beaten_date", { levelId, date }));
export const gdAddVideo = (link: GdLink, file: string | null) => retagging(invoke<void>("gd_add_video", { link, file }));
export async function pickVideoFile(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    filters: [{ name: "Videos", extensions: ["mp4", "mkv", "mov", "webm", "flv", "ts", "m4v", "avi"] }],
  });
  return typeof picked === "string" ? picked : null;
}
export const gdBeatenInGame = () => invoke<GdLevel[]>("gd_beaten_in_game");
export const gdLookup = (ids: number[]) => invoke<GdLevel[]>("gd_lookup", { ids });
export interface GdCopy {
  sourceId: number;
  name: string;
  creator: string;
  attempts: number;
  playedMs: number;
  byGame: boolean;
}
export interface GdLevelStats {
  attempts: number | null;
  known: boolean;
  corrected: boolean;
  playedMs: number;
  mergeStarts: boolean;
  copies: GdCopy[];
  suggestions: GdCopy[];
  others: GdCopy[];
}
export const gdLevelStats = (levelId: number) => invoke<GdLevelStats>("gd_level_stats", { levelId });

export interface GdPlay {
  from: number;
  to: number;
  startPos: boolean;
  atMs: number;
  attempt: number | null;
  progress: boolean;
}

export interface GdPlays {
  best: GdPlay[];
  newBests: GdPlay[];
}

export interface GdDeaths {
  cleared: number;
  clearedWeek: number;
  other: number[];
  otherWeek: number[];
  all: number[];
  week: number[];
}

export const gdLevelDeaths = (levelId: number) => invoke<GdDeaths>("gd_level_deaths", { levelId });
export const gdLevelPlays = (levelId: number) => invoke<GdPlays>("gd_level_plays", { levelId });

export interface GdRecapRun {
  from: number;
  to: number;
}

export interface GdRecapLevel {
  levelId: number | null;
  name: string;
  attempts: number;
  playedMs: number;
  best: GdRecapRun | null;
  startRun: GdRecapRun | null;
  newBestFrom: number | null;
}

export interface GdSession {
  startMs: number;
  endMs: number;
  playedMs: number;
  attempts: number;
  levels: GdRecapLevel[];
}

export const gdSessions = () => invoke<GdSession[]>("gd_sessions");

export interface GdMark {
  atMs: number;
  levelId: number | null;
  name: string;
  attempts: number;
}
export interface GdRise {
  levelId: number;
  atMs: number;
  percent: number;
  dated: boolean;
}
export const gdHistory = () => invoke<{ marks: GdMark[]; rises: GdRise[] }>("gd_history");

export interface GdTrackerCount {
  levels: number;
  fromZero: number;
  other: number;
}
export interface GdTracker {
  found: (GdTrackerCount & { unreadable: number; oldFormat: number }) | null;
  imported: GdTrackerCount;
}
export interface GdAutoclip {
  longOn: boolean;
  longPercent: number;
  bestOn: boolean;
  bestPercent: number;
}
export const getGdAutoclip = () => invoke<GdAutoclip | null>("gd_autoclip");
export const setGdAutoclip = (choices: GdAutoclip) => invoke<GdAutoclip>("set_gd_autoclip", { choices });
export const takeGdAutoclipNote = () => invoke<string | null>("gd_autoclip_note");
export const onGdAutoclipNote = (handler: () => void): Promise<UnlistenFn> => listen("gd-autoclip-note", handler);
export const gdTrackerStatus = () => invoke<GdTracker>("gd_tracker_status");
export const gdImportTracker = () => invoke<void>("gd_import_tracker");
export const gdRemoveTracker = () => invoke<void>("gd_remove_tracker");

export interface GdOffer {
  level: GdLevel;
  best: number | null;
  attempts: number | null;
}

export const gdOffers = () => invoke<GdOffer[]>("gd_offers");
export const gdAnswerOffer = (level: GdLevel, add: boolean) => invoke<void>("gd_answer_offer", { level, add });
export const gdSetMergeStarts = (levelId: number, on: boolean) => invoke<void>("gd_set_merge_starts", { levelId, on });
export const gdSetCopy = (levelId: number, copy: GdCopy, linked: boolean) => retagging(invoke<void>("gd_set_copy", { levelId, copy, linked }));
export const gdSetFavorite = (levelId: number, on: boolean) => invoke<void>("gd_set_favorite", { levelId, on });
export const gdAttempts = () => invoke<Record<number, number>>("gd_attempts");
export const gdSetAttempts = (levelId: number, total: number | null) => invoke<void>("gd_set_attempts", { levelId, total });
export const gdSetNoclip = (clipIds: number[], on: boolean) => retagging(invoke<void>("gd_set_noclip", { clipIds, on }));
export const gdLinkClips = (links: GdLink[]) => retagging(invoke<number>("gd_link_clips", { links }));
export const getSettings = () => invoke<Settings>("get_settings");
export const setSourceDir = (path: string) => invoke<void>("set_source_dir", { path });
export const setSortByGame = (enabled: boolean) => invoke<void>("set_sort_by_game", { enabled });
export const startScan = () => invoke<void>("start_scan");
export const listClips = (query: ClipQuery, folder: string | null, recursive: boolean, outsideLevels = false) =>
  invoke<Clip[]>("list_clips", { query: { ...query, folder, recursive, outsideLevels } });
export const listFolders = (parent: string, outsideLevels: boolean) => invoke<Folder[]>("list_folders", { parent, outsideLevels });
export const renameClip = (id: number, title: string) => invoke<Clip>("rename_clip", { id, title });
export const setClipGame = (id: number, game: string | null) => invoke<Clip>("set_clip_game", { id, game });
export const revealInFolder = (path: string) => invoke<void>("reveal_in_folder", { path });
export const setFavorite = (id: number, favorite: boolean) => invoke<Clip>("set_favorite", { id, favorite });
export interface AudioLevels {
  fps: number;
  bands: number;
  data: number[];
}
export const clipAudioLevels = (id: number) => invoke<AudioLevels>("clip_audio_levels", { id });
export const deleteClips = (ids: number[], permanent = false) =>
  invoke<number[]>("delete_clips", { ids, permanent });
export const cleanUpClips = (ids: number[]) => invoke<{ removed: number; failed: string[] }>("clean_up_clips", { ids });
export interface Filmstrip {
  pagePaths: string[];
  columns: number;
  rows: number;
  frameWidth: number;
  frameHeight: number;
  interval: number;
  frames: number;
  framesPerPage: number;
  pages: number;
}
export const clipFilmstrip = (id: number) => invoke<Filmstrip>("clip_filmstrip", { id });
export interface Shared {
  path: string;
  sizeBytes: number;
}
export const shareClip = (id: number, start: number, end: number, limitMb: number, audio: string) =>
  invoke<Shared>("share_clip", { id, start, end, limitMb, audio });
export interface PercentCurve {
  source: "mod" | "screen" | "none";
  points: [number, number][];
  completed?: boolean | null;
}
export const clipPercent = (id: number) => invoke<PercentCurve>("clip_percent", { id });
export interface JoinText {
  value: string;
  x: number;
  y: number;
  size: number;
  from?: number;
  to?: number;
}
export type JoinItem =
  | { kind: "whole"; id: number }
  | { kind: "stretch"; id: number; from: number; to: number; texts?: JoinText[]; fadeIn?: number; fadeOut?: number; volume?: number }
  | { kind: "gap"; texts: JoinText[]; seconds?: number; fadeOut?: number };
export const joinClips = (items: JoinItem[], name: string, levelId: number) => invoke<Clip>("join_clips", { items, name, levelId });
export const cancelJoin = () => invoke<void>("cancel_join");
export const onJoinProgress = (handler: (fraction: number) => void): Promise<UnlistenFn> =>
  listen<number>("join-progress", (e) => handler(e.payload));
export const markPendingDelete = (id: number, pending: boolean) =>
  invoke<void>("mark_pending_delete", { id, pending });
export const finishPendingDeletes = () =>
  invoke<{ count: number; bytes: number; failed: string[] }>("finish_pending_deletes");
export const discardPendingDeletes = () => invoke<number>("discard_pending_deletes");
export const setClipNotes = (id: number, notes: string) => invoke<Clip>("set_clip_notes", { id, notes });
export const copyClipFiles = (ids: number[]) => invoke<void>("copy_clip_files", { ids });

export interface Usage {
  name: string | null;
  clips: number;
  bytes: number;
}
export interface Storage {
  totalClips: number;
  totalBytes: number;
  byGame: Usage[];
  byMonth: Usage[];
  largest: Clip[];
  aged: { days: number; clips: number; bytes: number }[];
}
export const storageOverview = () => invoke<Storage>("storage_overview");

export interface GameSuggestion {
  game: string;
  reason: string;
  clipIds: number[];
}
export const suggestGames = () => invoke<GameSuggestion[]>("suggest_games");
export const assignGames = (ids: number[], game: string) => invoke<number>("assign_games", { ids, game });
export const cleanupInfo = (olderThanDays: number | null = null) =>
  invoke<{ remaining: number; bytes: number }>("cleanup_info", { olderThanDays });
export const cleanupBatch = (count: number, olderThanDays: number | null = null) =>
  invoke<Clip[]>("cleanup_batch", { count, olderThanDays });
export const setReviewed = (id: number, reviewed: boolean) => invoke<Clip>("set_reviewed", { id, reviewed });
export const resetReviewed = () => invoke<void>("reset_reviewed");
export const clipKeyframes = (id: number) => invoke<number[]>("clip_keyframes", { id });
export const clipPoster = (id: number) => invoke<string>("clip_poster", { id });
export const clipBanner = (id: number) => invoke<string>("clip_banner", { id });
export const setClipThumbnail = (id: number, atSecs: number | null) => invoke<Clip>("set_clip_thumbnail", { id, atSecs });
export const hasPickedThumbnail = (clip: Clip) => /-at\d+\.jpg$/.test(clip.thumbPath ?? "");
export const gdLevelPicture = (levelId: number) => invoke<string | null>("gd_level_picture", { levelId });
export const clipColor = (id: number) => invoke<[number, number, number] | null>("clip_colour", { id });
export const exportTrim = (id: number, start: number, end: number, precise: boolean, keepOriginal: boolean) =>
  invoke<Clip>("export_trim", { id, start, end, precise, keepOriginal });
export interface GameProgram {
  game: string;
  exe: string;
  iconPath: string | null;
}
export const listGamePrograms = () => invoke<GameProgram[]>("list_game_programs");
export const linkGameProgram = (game: string, path: string) => invoke<GameProgram[]>("link_game_program", { game, path });
export async function pickProgramFile(): Promise<string | null> {
  const picked = await open({ multiple: false, filters: [{ name: "Programs", extensions: ["exe"] }] });
  return typeof picked === "string" ? picked : null;
}
export const listGames = () => invoke<string[]>("list_games");
export const renameGame = (oldName: string, newName: string) =>
  invoke<number>("rename_game", { old: oldName, new: newName });
export const clipDetails = (id: number) => invoke<ClipInfo>("clip_details", { id });

export const onScanProgress = (handler: (p: ScanProgress) => void): Promise<UnlistenFn> =>
  listen<ScanProgress>("scan-progress", (e) => handler(e.payload));

export const onScanFinished = (handler: (f: ScanFinished) => void): Promise<UnlistenFn> =>
  listen<ScanFinished>("scan-finished", (e) => handler(e.payload));

// --- App preferences and popups ------------------------------------------------

export type PopupSize = "small" | "medium" | "large" | "xlarge";

export interface PopupOptions {
  durationMs: number;
  size: PopupSize;
  sound: string;
  soundReady: string;
  soundStopped: string;
  volume: number;
}

export interface AppPrefs {
  hotkey: string;
  hotkeyTaken: boolean;
  popups: boolean;
  popupOptions: PopupOptions;
  sounds: string[];
  defaultSounds: PopupOptions;
  startWithWindows: boolean;
  startupSound: boolean;
}

export const getAppPrefs = () => invoke<AppPrefs>("get_app_prefs");
export const setHotkey = (hotkey: string) => invoke<void>("set_hotkey", { hotkey });
export const pauseHotkey = (paused: boolean) => invoke<void>("pause_hotkey", { paused });
export const setPopups = (enabled: boolean) => invoke<void>("set_popups", { enabled });
export const setPopupOptions = (options: PopupOptions) =>
  invoke<PopupOptions>("set_popup_options", { options });
export const openSoundsFolder = () => invoke<void>("open_sounds_folder");
export type SoundEvent = "saved" | "ready" | "stopped";
export const testPopup = (event: SoundEvent = "saved") => invoke<void>("test_popup", { event });
export const importSound = (path: string) => invoke<string>("import_sound", { path });
export async function pickAudioFile(): Promise<string | null> {
  const picked = await open({
    multiple: false,
    filters: [{ name: "Audio", extensions: ["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"] }],
  });
  return typeof picked === "string" ? picked : null;
}
export const setStartupSound = (enabled: boolean) => invoke<void>("set_startup_sound", { enabled });
export const setStartWithWindows = (enabled: boolean) =>
  invoke<void>("set_start_with_windows", { enabled });

export interface Toast {
  kind: "good" | "warning";
  event: "saved" | "ready" | "stopped";
  title: string;
  body: string;
  size: PopupSize;
  durationMs: number;
}

export const onToast = (handler: (toast: Toast) => void): Promise<UnlistenFn> =>
  listen<Toast>("toast", (e) => handler(e.payload));

// --- OBS ---------------------------------------------------------------------

export type ObsStatus =
  | { state: "disconnected"; reason: string }
  | { state: "connected"; replayBufferActive: boolean };

export interface ObsSettings {
  port: number;
  password: string;
  autostart: boolean;
  own: boolean;
}

export interface OwnObsStatus {
  installed: boolean;
  version: string;
  downloadBytes: number;
}

export const getObsStatus = () => invoke<ObsStatus>("get_obs_status");
export const setReplayBuffer = (on: boolean) => invoke<void>("set_replay_buffer", { on });
export const getObsSettings = () => invoke<ObsSettings>("get_obs_settings");
export const setObsSettings = (settings: ObsSettings) =>
  invoke<void>("set_obs_settings", { settings });
export const launchObs = () => invoke<void>("launch_obs");
export const showObs = () => invoke<void>("show_obs");
export interface StreamingInfo {
  ownObs: boolean;
  share: boolean;
  otherObsOpen: boolean;
  gameHidden: boolean;
}
export const streamingInfo = () => invoke<StreamingInfo>("streaming_info");
export const setStreamShare = (on: boolean) => invoke<void>("set_stream_share", { on });
export const ownObsStatus = () => invoke<OwnObsStatus>("own_obs_status");

export type Quality = "standard" | "high" | "max";
export type Priority = "balanced" | "smooth" | "sharp";
export interface Recording {
  height: number;
  fps: number;
  quality: Quality;
  replaySeconds: number;
}
export interface Hardware {
  gpu: string;
  tier: "high" | "mid" | "low";
  width: number;
  height: number;
  refresh: number;
}
export interface RecordingInfo {
  current: Recording | null;
  hardware: Hardware;
  balanced: Recording;
  smooth: Recording;
  sharp: Recording;
}
export const recordingInfo = () => invoke<RecordingInfo>("recording_info");
export const recordingSizes = (screen: Hardware, height: number, fps: number) =>
  invoke<[Quality, number][]>("recording_sizes", { screenWidth: screen.width, screenHeight: screen.height, height, fps });
export const setRecording = (recording: Recording) => invoke<void>("set_recording", { recording });
export const installOwnObs = (monitor?: string) => invoke<void>("install_own_obs", { monitor: monitor ?? null });
export const onOwnObsProgress = (handler: (bytes: number) => void): Promise<UnlistenFn> =>
  listen<number>("own-obs-progress", (e) => handler(e.payload));

export const onObsStatus = (handler: (s: ObsStatus) => void): Promise<UnlistenFn> =>
  listen<ObsStatus>("obs-status", (e) => handler(e.payload));
export const onObsProblem = (handler: (message: string) => void): Promise<UnlistenFn> =>
  listen<string>("obs-problem", (e) => handler(e.payload));

export type LiveEvent =
  | { kind: "added"; id: number; path: string; game: string | null }
  | { kind: "moved"; id: number; path: string }
  | { kind: "failed"; path: string; reason: string };

export const onLiveEvent = (handler: (e: LiveEvent) => void): Promise<UnlistenFn> =>
  listen<LiveEvent>("live-event", (e) => handler(e.payload));

export const onWindowHidden = (handler: () => void): Promise<UnlistenFn> =>
  listen("window-hidden", handler);

export async function pickFolder(startIn?: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, defaultPath: startIn });
  return typeof picked === "string" ? picked : null;
}

export function fileUrl(path: string): string {
  return convertFileSrc(path);
}

export function errorMessage(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}

export const createFolder = (parent: string, name: string) => invoke<string>("create_folder", { parent, name });
export const moveClips = (ids: number[], dest: string) => invoke<number[]>("move_clips", { ids, dest });

export const getClip = (id: number) => invoke<Clip>("get_clip", { id });

export interface ObsSetup {
  mode: string;
  width: number;
  height: number;
  fps: number;
  replayBuffer: boolean;
  replaySeconds: number;
  format: string;
  folder: string;
}
export interface ObsSetupReport {
  changes: string[];
  notes: string[];
}
export const readObsSetup = () => invoke<ObsSetup>("read_obs_setup");
export const applyObsSetup = (replaySeconds: number, keepSettings = false) => invoke<ObsSetupReport>("apply_obs_setup", { replaySeconds, keepSettings });

export interface GdKit {
  iconPaths: string[];
  main: number;
}
export const gdKit = (levelId: number) => invoke<GdKit | null>("gd_kit", { levelId });
export const gdUseCurrentKit = (levelId: number) => invoke<void>("gd_use_current_kit", { levelId });
export const gdRemoveKit = (levelId: number) => invoke<void>("gd_remove_kit", { levelId });
export const gdEquipKit = (levelId: number) => invoke<void>("gd_equip_kit", { levelId });

export type GdGameState = "closed" | "starting" | "running";
export const gdGameState = () => invoke<GdGameState>("gd_game_state");
export const gdPlay = () => invoke<GdGameState>("gd_play");

export type GdModState = "notBundled" | "noGame" | "noGeode" | "missing" | "different" | "installed";
export const gdModState = () => invoke<GdModState>("gd_mod_state");
export const gdInstallMod = () => invoke<GdModState>("gd_install_mod");

export interface CardRequest {
  card: "hardest" | "demons" | "beaten";
  copy: boolean;
  levelId: number;
  levelName: string;
  creator: string;
  difficulty: string;
  attempts: number;
  playedMs: number;
}
export const gdCardReady = (name: string, copy: boolean, png: Uint8Array) => invoke<void>("gd_card_ready", { name, copy, png: Array.from(png) });
export const gdCardFailed = () => invoke<void>("gd_card_failed");
export const onGdCardRequest = (handler: (request: CardRequest) => void): Promise<UnlistenFn> =>
  listen<CardRequest>("gd-card-request", (e) => handler(e.payload));
export type GdWin = { levelId: number; fromPercent: number; atMs: number; again: boolean };
export const gdWins = () => invoke<GdWin[]>("gd_wins");
export const gdWinSeen = (levelId: number) => invoke<void>("gd_win_seen", { levelId });

export const onGdOpenLevel = (handler: (level: GdLevel) => void): Promise<UnlistenFn> =>
  listen<GdLevel>("gd-open-level", (e) => handler(e.payload));
export const onGdChanged = (handler: () => void): Promise<UnlistenFn> => listen("gd-changed", () => handler());


export const appVersion = () => getVersion();
export const openModPage = () => invoke<void>("open_mod_page");

// ----- First-time setup -----
export interface SetupState {
  fresh: boolean;
  finished: boolean;
  skipped: boolean;
  step: string;
  done: string[];
  trackOnly: boolean;
  missingFolder: string | null;
  obsChosen: boolean;
}
export interface Include {
  path: string;
  looseOnly: boolean;
}
export interface FolderFound extends Include {
  name: string;
  videos: number;
  geometryDash: boolean;
}
export interface ClipsStep {
  folder: string;
  freeBytes: number | null;
  oneDrive: boolean;
  localFolder: string | null;
  found: FolderFound[];
  included: Include[];
}
export interface SavedProgress {
  level: GdLevel;
  best: number;
}
export interface Monitor {
  id: string;
  width: number;
  height: number;
  primary: boolean;
}
export const setupState = () => invoke<SetupState>("setup_state");
export const saveSetup = (setup: SetupState) => invoke<void>("save_setup", { setup });
export const setupFolders = (folder: string | null) => invoke<ClipsStep>("setup_folders", { folder });
export const setupUseFolder = (folder: string, include: Include[]) => invoke<void>("setup_use_folder", { folder, include });
export const setupLevels = () => invoke<SavedProgress[]>("setup_levels");
export const setupImportLevels = (levels: SavedProgress[]) => retagging(invoke<void>("setup_import_levels", { levels }));
export const setupRecording = () => invoke<{ monitors: Monitor[]; softwareEncoder: boolean }>("setup_recording");
export const setupGame = () => invoke<{ path: string | null; mod: GdModState; error: string | null }>("setup_game");
export const setupChooseGame = (exe: string) => invoke<void>("setup_choose_game", { exe });
export const setupInstallWhenClosed = () => invoke<void>("setup_install_when_closed");
export const setupSignals = () => invoke<{ heardMs: number | null; geodeMs: number | null; running: boolean }>("setup_signals");
export const setupGetGeode = () => invoke<void>("setup_get_geode");
export const setupOpenGame = () => invoke<GdGameState>("setup_open_game");
export const setupLatestRun = (sinceMs: number) => invoke<{ name: string; percent: number } | null>("setup_latest_run", { sinceMs });
export const setupTestClip = () => invoke<{ path: string; black: boolean } | null>("setup_test_clip");
export const setupStartRecorder = () => invoke<void>("setup_start_recorder");
export const setupFixBlack = () => invoke<void>("setup_fix_black");
export const ownObsDownload = () => invoke<{ busy: boolean; bytes: number; error: string | null }>("own_obs_download");
export const pickGameExe = async (): Promise<string | null> => {
  const picked = await open({ multiple: false, filters: [{ name: "GeometryDash.exe", extensions: ["exe"] }] });
  return typeof picked === "string" ? picked : null;
};
