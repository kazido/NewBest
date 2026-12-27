import { getVersion } from "@tauri-apps/api/app";
// The only file that talks to the Rust backend. Types mirror the Rust structs.

import { convertFileSrc, invoke as rawInvoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

/**
 * Call a backend command. If the page loads a moment before the backend has
 * finished starting, the call is retried for a few seconds instead of failing.
 */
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
  /** Whether the title is the player's own, not one made from the file name or a run. */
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
  /** Worked out from the run. */
  tags: string[];
  reviewed: boolean;
  notes: string;
  /** The Geometry Dash run this clip shows, if it is linked to a level. */
  run: GdRun | null;
}

/** A Geometry Dash level, known by its ID (names are not unique). */
export interface GdLevel {
  levelId: number;
  name: string;
  creator: string;
  stars: number;
  /** As the game shows it: "Insane", "Extreme Demon", "Unrated Hard". Empty if unknown. */
  difficulty: string;
  /** GD's length class; passed back when linking a level found online. */
  length?: number;
  /** Place on the All Rated Extreme Demons List, 1 the hardest; missing if unranked or unknown. */
  aredlRank?: number;
  /** Marked by the player, e.g. an unrated wave challenge. */
  challenge?: boolean;
}

/** An unlinked GD clip with the importer's guess (level ID 0 = a name only). */
export interface ImportRow {
  clip: Clip;
  level: GdLevel | null;
  startPercent: number | null;
  endPercent: number | null;
  /** Clips with the same number were recorded in one sitting. */
  session: number;
  /** The level comes from the session, not the clip's own title: left unticked. */
  fromSession: boolean;
  /** The level or percentage is only a guess. */
  unsure: boolean;
}

/** A clip to link, from the importer. Level ID 0 links by name. */
export interface GdLink {
  clipId: number;
  level: GdLevel;
  startPercent: number | null;
  endPercent: number | null;
  noclip?: boolean;
}

/** A level and what the library holds of it. */
export interface GdLevelSummary {
  level: GdLevel & { length: number };
  /** Progress entered by hand (100 is beaten), and its day if given. */
  ownBest: number | null;
  ownMs: number | null;
  /** "2025", "2025-03" or "2025-03-14"; null if not beaten or unknown. */
  beatenDate: string | null;
  beatenByHand: boolean;
  /** Last played, by dates that can be trusted; null if there is none. */
  playedMs: number | null;
  clips: number;
  /** Best % among normal-mode runs (100 when completed). Null if no run says. */
  bestPercent: number | null;
  completions: number;
  /** Being worked on, rather than played for fun. */
  working: boolean;
  /** The same as chosen by hand; null while it goes by the runs. */
  workingChosen: boolean | null;
  latestMs: number;
  cover: string | null;
  /** Your enjoyment rating, 1 to 10. */
  rating: number | null;
  /** Your video of it; empty if none. */
  youtube: string;
  /** What you wrote about it; empty if nothing. */
  thoughts: string;
  favorite: boolean;
}

/** The Geometry Dash section's front page. */
export interface GdOverview {
  levels: GdLevelSummary[];
  /** Levels to beat next, in your order; beaten ones are left out. */
  todo: GdLevelSummary[];
  /** Levels with a page but no progress: only listed to beat, rated or given a video. */
  others: GdLevelSummary[];
  /** GD clips not linked to a level. */
  unlinked: number;
  unlinkedCover: string | null;
}

/** A clip saved with Alt+S while in a level only knows the level. */
export interface GdRun {
  level: GdLevel;
  attempt: number | null;
  startPercent: number | null;
  endPercent: number | null;
  practice: boolean;
  startPos: boolean;
  /** "died", "completed", "in_progress", ... null when only the level is known. */
  result: string | null;
  newBest: boolean;
  /** Marked by the player: made with noclip, so never a best or a completion. */
  noclip: boolean;
  /** The percentages were set by the player. */
  byHand: boolean;
}

export type SortKey = "date" | "name" | "duration" | "size";

export interface ClipQuery {
  sort: SortKey;
  ascending: boolean;
  search: string;
}

/** A subfolder of the clips folder that has clips in it. */
export interface Folder {
  path: string;
  name: string;
  clipCount: number;
  /** Up to four newest clip thumbnails, newest first. */
  thumbs: string[];
}

export interface AudioInfo {
  title: string | null;
  codec: string;
  channels: number | null;
  sampleRate: number | null;
}

/** Freshly probed details for one clip. */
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

/** Tell the backend the main window has drawn, so it can be shown. */
export const mainWindowReady = () => invoke<void>("main_window_ready");
/** Tell it the page is on screen, so the window can be see-through for the player. */
export const mainWindowPainted = () => invoke<void>("main_window_painted");
export const checkTools = () => invoke<ToolStatus>("check_tools");
/** The font file kept on this PC only; empty when there is none. */
export const localFont = () => invoke<ArrayBuffer>("local_font");
export const gdOverview = () => invoke<GdOverview>("gd_overview");
/** GD's difficulty faces: picture paths by difficulty name. Empty if the game isn't found. */
export const gdFaces = () => invoke<Record<string, string>>("gd_faces");
/** Outlines of `count` different GD cubes and ships: picture paths. Empty if the game isn't found. */
export const gdOutlines = (count: number) => invoke<string[]>("gd_outlines", { count });
/** The player as the game's mod last saw them. */
export interface GdProfile {
  name: string;
  /** Pictures of the equipped icons, made by the game on this PC, in its order. */
  iconPaths: string[];
  /** The hardest level beaten, by name. */
  hardest: string | null;
  /** The in-game totals, where the mod sends them. */
  stars: number | null;
  moons: number | null;
  /** Changes when the pictures are rewritten. */
  updatedMs: number;
}
export const gdProfile = () => invoke<GdProfile | null>("gd_profile");
/** A level as the profile cards show it. */
export interface CardLevel {
  levelId: number;
  name: string;
  creator: string;
  rank: number | null;
  /** A clip's thumbnail, for a level without a picture of its own. */
  cover: string | null;
}
/** The profile cards' numbers; null is a stat nothing is known of. Challenges never count. */
export interface GdCard {
  hardest: CardLevel | null;
  /** Attempts on the hardest. */
  attempts: number | null;
  /** Beaten demons, easiest tier first. */
  tiers: { name: string; count: number }[];
  /** The one level the player picked. */
  favorite: CardLevel | null;
}
export const gdCard = () => invoke<GdCard>("gd_card");
export const gdCardFavorite = (level: GdLevel) => invoke<void>("gd_card_favorite", { level });
/** Whether the time the mod has logged covers this many attempts. */
export const gdTimeIsWhole = (levelId: number, attempts: number) => invoke<boolean>("gd_time_is_whole", { levelId, attempts });
export const gdCardSave = (path: string, png: Uint8Array) => invoke<void>("gd_card_save", { path, png: Array.from(png) });
export const gdThumbSave = (path: string, jpg: Uint8Array) => invoke<void>("gd_thumb_save", { path, jpg: Array.from(jpg) });
/** The game's progress bar picture, if the game is installed. */
export const gdSpike = () => invoke<string | null>("gd_spike");
/** The clips of a level, or with null the GD clips not linked to one. */
export const gdLevelClips = (levelId: number | null) => invoke<Clip[]>("gd_level_clips", { levelId });
/** The videos made for a level. Not runs, so not among its clips. */
export const gdLevelVideos = (levelId: number) => invoke<Clip[]>("gd_level_videos", { levelId });
/** Clips with no game that look like Geometry Dash's. */
export const gdUnmarked = () => invoke<number>("gd_unmarked");
export const gdImport = () => invoke<{ rows: ImportRow[]; levels: GdLevel[] }>("gd_import");
/** Levels found online by name or ID. `archive` means they came from GDHistory. */
export const gdSearch = (query: string) => invoke<{ levels: GdLevel[]; archive: boolean }>("gd_search", { query });
/** Changing a run can change the tags of other clips of its level, so the lists reload. */
const retagging = <T>(change: Promise<T>) =>
  change.then((result) => {
    window.dispatchEvent(new Event("tags-changed"));
    return result;
  });
/** Replace a level known by name only (negative ID) with a real one. */
export const gdConfirmLevel = (nameOnlyId: number, level: GdLevel) => retagging(invoke<void>("gd_confirm_level", { nameOnlyId, level }));
/** Put clips under another level. `remember` when theirs is a copy of it, so it keeps going there. */
export const gdSetLevel = (clipIds: number[], level: GdLevel, remember: boolean) =>
  retagging(invoke<number>("gd_set_level", { clipIds, level, remember }));
/** Off the list only: everything kept about the level stays. */
export const gdSetRemoved = (levelId: number, removed: boolean) => invoke<void>("gd_set_removed", { levelId, removed });
/** Null goes back to going by the level's runs. */
export const gdSetWorking = (levelId: number, on: boolean | null) => invoke<void>("gd_set_working", { levelId, on });
export const gdSetChallenge = (levelId: number, on: boolean) => invoke<void>("gd_set_challenge", { levelId, on });
/** `percent` is [from, to]; null goes back to the automatic one. */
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
  /** The game adds the copies' start positions to the level. */
  mergeStarts: boolean;
  copies: GdCopy[];
  suggestions: GdCopy[];
  others: GdCopy[];
}
export const gdLevelStats = (levelId: number) => invoke<GdLevelStats>("gd_level_stats", { levelId });

/** A run the mod recorded that no clip shows. */
export interface GdPlay {
  from: number;
  to: number;
  /** Not a run from 0: a start position, or a copy of the level. */
  startPos: boolean;
  atMs: number;
}

/** What a level's recorded runs add to its clips. */
export interface GdPlays {
  /** The furthest run from each start. */
  best: GdPlay[];
  /** New bests from 0, oldest first. */
  newBests: GdPlay[];
}

/** Deaths at each percent, 0 to 99: `all` and `week` are runs from 0. */
export interface GdDeaths {
  /** Runs from 0 that completed the level, ever and in the last week. */
  cleared: number;
  clearedWeek: number;
  /** Deaths from start positions and copies, at the percent they happened. */
  other: number[];
  otherWeek: number[];
  all: number[];
  /** Only the last week's. */
  week: number[];
}

export const gdLevelDeaths = (levelId: number) => invoke<GdDeaths>("gd_level_deaths", { levelId });
export const gdLevelPlays = (levelId: number) => invoke<GdPlays>("gd_level_plays", { levelId });

export interface GdRecapRun {
  from: number;
  to: number;
  /** The clip showing all of it, if there is one. */
  clipId: number | null;
}

export interface GdRecapLevel {
  /** The listed level it counts for, if it is listed. */
  levelId: number | null;
  name: string;
  attempts: number;
  /** The time its runs took. */
  playedMs: number;
  /** The furthest run from 0. */
  best: GdRecapRun | null;
  /** The longest run from further in, a start position or a copy. */
  startRun: GdRecapRun | null;
  /** Set when `best` is a new best: what had been reached before. */
  newBestFrom: number | null;
}

/** One stretch of play. */
export interface GdSession {
  startMs: number;
  endMs: number;
  playedMs: number;
  attempts: number;
  levels: GdRecapLevel[];
  /** Where most deaths from 0 were; `level` is an index into `levels`. */
  worst: { level: number; percent: number; count: number } | null;
}

export const gdSessions = () => invoke<GdSession[]>("gd_sessions");

/** A level played within one hour; `attempts` is 0 where only a clip or an imported record says so. */
export interface GdMark {
  atMs: number;
  levelId: number | null;
  /** Empty when only the playtime is known. */
  name: string;
  attempts: number;
}
/** A best from 0 that beat the one before it. */
export interface GdRise {
  levelId: number;
  atMs: number;
  percent: number;
  /** False for the game's own best from before the runs were recorded. */
  dated: boolean;
}
export const gdHistory = () => invoke<{ marks: GdMark[]; rises: GdRise[] }>("gd_history");

/** Death Tracker history: how much is on this PC and how much was imported. */
export interface GdTrackerCount {
  levels: number;
  /** Deaths on runs from 0. */
  fromZero: number;
  /** Deaths on runs that began further in. */
  other: number;
}
export interface GdTracker {
  /** Null when Death Tracker has never saved anything here. */
  found: (GdTrackerCount & { unreadable: number; oldFormat: number }) | null;
  imported: GdTrackerCount;
}
export interface GdAutoclip {
  longOn: boolean;
  longPercent: number;
  bestOn: boolean;
  bestPercent: number;
}
/** Null without the mod. */
export const getGdAutoclip = () => invoke<GdAutoclip | null>("gd_autoclip");
export const setGdAutoclip = (choices: GdAutoclip) => invoke<GdAutoclip>("set_gd_autoclip", { choices });
export const takeGdAutoclipNote = () => invoke<string | null>("gd_autoclip_note");
export const onGdAutoclipNote = (handler: () => void): Promise<UnlistenFn> => listen("gd-autoclip-note", handler);
export const gdTrackerStatus = () => invoke<GdTracker>("gd_tracker_status");
export const gdImportTracker = () => invoke<void>("gd_import_tracker");
export const gdRemoveTracker = () => invoke<void>("gd_remove_tracker");

/** A level played enough to ask about adding it to the list. */
export interface GdOffer {
  level: GdLevel;
  /** The furthest run from 0, if any. */
  best: number | null;
  attempts: number | null;
}

export const gdOffers = () => invoke<GdOffer[]>("gd_offers");
export const gdAnswerOffer = (level: GdLevel, add: boolean) => invoke<void>("gd_answer_offer", { level, add });
export const gdSetMergeStarts = (levelId: number, on: boolean) => invoke<void>("gd_set_merge_starts", { levelId, on });
export const gdSetCopy = (levelId: number, copy: GdCopy, linked: boolean) => retagging(invoke<void>("gd_set_copy", { levelId, copy, linked }));
export const gdSetFavorite = (levelId: number, on: boolean) => invoke<void>("gd_set_favorite", { levelId, on });
/** Each level's total attempts by level ID; levels with none known are left out. */
export const gdAttempts = () => invoke<Record<number, number>>("gd_attempts");
export const gdSetAttempts = (levelId: number, total: number | null) => invoke<void>("gd_set_attempts", { levelId, total });
export const gdSetPractice = (clipIds: number[], on: boolean) => retagging(invoke<void>("gd_set_practice", { clipIds, on }));
export const gdSetNoclip = (clipIds: number[], on: boolean) => retagging(invoke<void>("gd_set_noclip", { clipIds, on }));
export const gdLinkClips = (links: GdLink[]) => retagging(invoke<number>("gd_link_clips", { links }));
export const getSettings = () => invoke<Settings>("get_settings");
export const setSourceDir = (path: string) => invoke<void>("set_source_dir", { path });
export const setSortByGame = (enabled: boolean) => invoke<void>("set_sort_by_game", { enabled });
export const startScan = () => invoke<void>("start_scan");
/** Clips directly inside `folder`, or everything beneath it when `recursive`.
 *  `outsideLevels` leaves out clips linked to a Geometry Dash level. */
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
  /** `bands` values from 0 to 255 for each row, row after row. */
  data: number[];
}
export const clipAudioLevels = (id: number) => invoke<AudioLevels>("clip_audio_levels", { id });
export const deleteClips = (ids: number[], permanent = false) =>
  invoke<number[]>("delete_clips", { ids, permanent });
/** A level's cleanup: to the Recycle Bin only, with the runs kept in its history. */
export const cleanUpClips = (ids: number[]) => invoke<{ removed: number; failed: string[] }>("clean_up_clips", { ids });
export interface Filmstrip {
  /** One picture per page, each holding `framesPerPage` tiny frames. */
  pagePaths: string[];
  columns: number;
  /** Rows in each page. */
  rows: number;
  frameWidth: number;
  frameHeight: number;
  /** Seconds between frames. */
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
/** `audio` is "mix", "none", or the number of one track as text. */
export const shareClip = (id: number, start: number, end: number, limitMb: number, audio: string) =>
  invoke<Shared>("share_clip", { id, start, end, limitMb, audio });
/** Which percent of its level a clip shows at each moment. */
export interface PercentCurve {
  /** "mod": recorded by the game mod. "screen": read off the video. "none": unknown. */
  source: "mod" | "screen" | "none";
  /** [seconds into the clip, percent], both rising. */
  points: [number, number][];
  /** The video shows the level being completed; null when not looked for. */
  completed?: boolean | null;
}
export const clipPercent = (id: number) => invoke<PercentCurve>("clip_percent", { id });
/** One stretch of a new video. */
/** Text on the picture: where its middle goes and how tall it is, as fractions of the picture. */
export interface JoinText {
  value: string;
  x: number;
  y: number;
  size: number;
  /** When it shows, in seconds from the start of its stretch; all of it if left out. */
  from?: number;
  to?: number;
}
export type JoinItem =
  | { kind: "whole"; id: number }
  | { kind: "stretch"; id: number; from: number; to: number; texts?: JoinText[]; fadeIn?: number; fadeOut?: number; volume?: number }
  | { kind: "gap"; texts: JoinText[]; seconds?: number; fadeOut?: number };
/** Make one new video out of these, in order. */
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
  /** "folder" or "name". */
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
/** Path of a sharp copy of the clip's thumbnail, for a large card (made on first use). */
export const clipPoster = (id: number) => invoke<string>("clip_poster", { id });
/** Path of the large banner frame for a clip (made on first use). */
export const clipBanner = (id: number) => invoke<string>("clip_banner", { id });
/** Takes the thumbnail from `atSecs`, or with null goes back to the automatic one. */
export const setClipThumbnail = (id: number, atSecs: number | null) => invoke<Clip>("set_clip_thumbnail", { id, atSecs });
/** Whether the player picked this clip's thumbnail. */
export const hasPickedThumbnail = (clip: Clip) => /-at\d+\.jpg$/.test(clip.thumbPath ?? "");
/** Path of a level's Level Thumbnails picture, or null. Only the level ID is sent. */
export const gdLevelPicture = (levelId: number) => invoke<string | null>("gd_level_picture", { levelId });
/** A picture of the clip's busiest moment, and how busy that is. */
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
  /** File names in the sounds folder, or "" for silent. */
  sound: string;
  soundReady: string;
  soundStopped: string;
  /** 0 to 100. */
  volume: number;
}

export interface AppPrefs {
  hotkey: string;
  /** Another program has the hotkey, so pressing it does nothing here. */
  hotkeyTaken: boolean;
  popups: boolean;
  popupOptions: PopupOptions;
  /** File names of the sounds that can be chosen. */
  sounds: string[];
  /** The sounds used until a person picks others. */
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
/** Convert an audio file (MP3 and others) into a sound New Best can use. Resolves to its name. */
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
  /** What happened. Only a saved clip gets the lively animation. */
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
  /** Use New Best's own OBS; port and password then come from it. */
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
/** Streaming beside New Best (see the Guide's Streaming page). */
export interface StreamingInfo {
  /** New Best clips with its own OBS, not the person's installed one. */
  ownObs: boolean;
  /** A streaming OBS gets the Game Capture while it is open. */
  share: boolean;
  otherObsOpen: boolean;
  /** New Best's OBS is recording the screen only right now. */
  gameHidden: boolean;
}
export const streamingInfo = () => invoke<StreamingInfo>("streaming_info");
export const setStreamShare = (on: boolean) => invoke<void>("set_stream_share", { on });
export const ownObsStatus = () => invoke<OwnObsStatus>("own_obs_status");

export type Quality = "standard" | "high" | "max";
export type Priority = "balanced" | "smooth" | "sharp";
/** Recording settings of New Best's OBS, in plain terms. */
export interface Recording {
  /** Height of the recorded picture; the width follows the screen's shape. */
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
/** Roughly how many MB a minute takes at each quality. */
export const recordingSizes = (screen: Hardware, height: number, fps: number) =>
  invoke<[Quality, number][]>("recording_sizes", { screenWidth: screen.width, screenHeight: screen.height, height, fps });
/** Closes New Best's OBS, saves the settings and starts it again. */
export const setRecording = (recording: Recording) => invoke<void>("set_recording", { recording });
/** Downloads and sets up New Best's own OBS, switches to it and starts it. */
export const installOwnObs = (monitor?: string) => invoke<void>("install_own_obs", { monitor: monitor ?? null });
export const onOwnObsProgress = (handler: (bytes: number) => void): Promise<UnlistenFn> =>
  listen<number>("own-obs-progress", (e) => handler(e.payload));

export const onObsStatus = (handler: (s: ObsStatus) => void): Promise<UnlistenFn> =>
  listen<ObsStatus>("obs-status", (e) => handler(e.payload));
export const onObsProblem = (handler: (message: string) => void): Promise<UnlistenFn> =>
  listen<string>("obs-problem", (e) => handler(e.payload));

/** A clip detected live by the folder watcher, or a file it gave up on. */
export type LiveEvent =
  | { kind: "added"; id: number; path: string; game: string | null }
  | { kind: "moved"; id: number; path: string }
  | { kind: "failed"; path: string; reason: string };

export const onLiveEvent = (handler: (e: LiveEvent) => void): Promise<UnlistenFn> =>
  listen<LiveEvent>("live-event", (e) => handler(e.payload));

/** The window was closed to the system tray. */
export const onWindowHidden = (handler: () => void): Promise<UnlistenFn> =>
  listen("window-hidden", handler);

/** Show the system folder picker. Resolves to null if the user cancels. */
export async function pickFolder(startIn?: string): Promise<string | null> {
  const picked = await open({ directory: true, multiple: false, defaultPath: startIn });
  return typeof picked === "string" ? picked : null;
}

/** Turn a local file path into a URL the webview is allowed to load. */
export function fileUrl(path: string): string {
  return convertFileSrc(path);
}

/** Tauri rejects with a plain string; normalise anything to a message. */
export function errorMessage(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}

/** Make a folder inside `parent`; resolves to its path. */
export const createFolder = (parent: string, name: string) => invoke<string>("create_folder", { parent, name });
/** Move clips into a folder, on the drive as well. Resolves to the ids that moved. */
export const moveClips = (ids: number[], dest: string) => invoke<number[]>("move_clips", { ids, dest });

/** One clip as it is now (for example after it was moved). */
export const getClip = (id: number) => invoke<Clip>("get_clip", { id });

/** What OBS is set to right now. */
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
/** Give OBS good settings for clipping. */
export const applyObsSetup = (replaySeconds: number, keepSettings = false) => invoke<ObsSetupReport>("apply_obs_setup", { replaySeconds, keepSettings });

/** The icons a level was beaten with. */
export interface GdKit {
  /** Pictures of them, made by the game, in its order. */
  iconPaths: string[];
  /** Which of them is the profile icon. */
  main: number;
}
export const gdKit = (levelId: number) => invoke<GdKit | null>("gd_kit", { levelId });
export const gdUseCurrentKit = (levelId: number) => invoke<void>("gd_use_current_kit", { levelId });
export const gdRemoveKit = (levelId: number) => invoke<void>("gd_remove_kit", { levelId });
export const gdEquipKit = (levelId: number) => invoke<void>("gd_equip_kit", { levelId });

export type GdGameState = "closed" | "starting" | "running";
export const gdGameState = () => invoke<GdGameState>("gd_game_state");
/** Starts the game through Steam, or brings it to the front if it is open. */
export const gdPlay = () => invoke<GdGameState>("gd_play");

/** Whether New Best's mod is in the game. */
export type GdModState = "notBundled" | "noGame" | "noGeode" | "missing" | "different" | "installed";
export const gdModState = () => invoke<GdModState>("gd_mod_state");
export const gdInstallMod = () => invoke<GdModState>("gd_install_mod");

/** A card asked for from inside the game. */
export interface CardRequest {
  card: "hardest" | "demons" | "beaten";
  /** Put it on the clipboard too, not just draw it. */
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
/** A level beaten in the game and not yet celebrated; `again` if it had been before. */
export type GdWin = { levelId: number; fromPercent: number; atMs: number; again: boolean };
export const gdWins = () => invoke<GdWin[]>("gd_wins");
export const gdWinSeen = (levelId: number) => invoke<void>("gd_win_seen", { levelId });

/** Kits or lists were changed from inside the game. */
/** The mod's button on a level's page was pressed. */
export const onGdOpenLevel = (handler: (level: GdLevel) => void): Promise<UnlistenFn> =>
  listen<GdLevel>("gd-open-level", (e) => handler(e.payload));
export const onGdChanged = (handler: () => void): Promise<UnlistenFn> => listen("gd-changed", () => handler());


/** The version this copy of the app was built with. */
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
  /** The clips folder that was chosen but isn't there now. */
  missingFolder: string | null;
  /** A recorder has been picked. */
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
