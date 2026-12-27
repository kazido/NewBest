interface FrameRate {
  fpsNum: number;
  fpsDen: number;
}

export function formatFps({ fpsNum, fpsDen }: FrameRate): string {
  if (fpsDen <= 0 || fpsNum <= 0) return "?";
  const value = fpsNum / fpsDen;
  // MKV reports rates like 59.9401; show those as 59.94, and 60.0002 as 60.
  const rounded = Math.round(value * 100) / 100;
  return Math.abs(rounded - Math.round(rounded)) < 0.011 ? `${Math.round(rounded)}` : rounded.toFixed(2);
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  // Rounding can reach 1024 ("1024 KB"); show that as the next unit instead.
  if (Math.round(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  // One decimal only while it matters: "8.4 MB", "260 MB", "1 GB".
  const shown = unit === 0 || value >= 10 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return `${shown} ${units[unit]}`;
}

/** 0:07, 1:23, 1:02:03 */
export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function formatBitrate(bps: number | null): string {
  if (bps === null) return "unknown";
  return `${(bps / 1_000_000).toFixed(1)} Mbps`;
}

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function channelLabel(channels: number | null): string {
  if (channels === 1) return "mono";
  if (channels === 2) return "stereo";
  return channels ? `${channels} ch` : "";
}

/** A steady color for a game name, so each game is easy to recognise. */
export function gameColor(name: string): string {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 70% 62%)`;
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

const tileDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const tileClock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function formatClipTime(ms: number): string {
  const date = new Date(ms);
  const now = new Date();
  // "Today 3:34 PM", "Dec 15, 4:50 AM", older years with the year.
  if (date.toDateString() === now.toDateString()) return `Today ${tileClock.format(date)}`;
  const day = date.getFullYear() === now.getFullYear() ? tileDate.format(date) : formatDate(ms);
  return `${day}, ${tileClock.format(date)}`;
}

/** "just now", "14 min ago", "3 h ago", "2 days ago", then the date. */
export function timeAgo(ms: number, now = Date.now()): string {
  const minutes = Math.floor((now - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return days === 1 ? "yesterday" : `${days} days ago`;
  return formatDate(ms);
}

/** A run as players say it: "100%", "34-87%" from a start position, "49%". Null if unknown. */
export function formatRun(run: { result: string | null; startPercent: number | null; endPercent: number | null; practice?: boolean }): string | null {
  const end = run.result === "completed" ? 100 : run.endPercent;
  if (end === null) return null;
  // Practice from 0 keeps its range, so it never reads as a best or a win.
  const ranged = run.startPercent || (run.practice && run.startPercent === 0);
  return ranged ? `${run.startPercent}-${end}%` : `${end}%`;
}

/** The whole level beaten: from 0, which practice and start positions never are. */
export function isCompletion(run: { result: string | null; startPercent: number | null; practice: boolean; startPos: boolean; noclip: boolean }) {
  return run.result === "completed" && !run.practice && !run.startPos && !run.startPercent && !run.noclip;
}

/** What to call a clip: the player's own title, else its level and run ("Wave 34-87%"), else the file's name. */
export function clipName(clip: NamedClip): string {
  const run = clip.titled || !clip.run ? null : formatRun(clip.run);
  return run === null ? clip.title : `${clip.run!.level.name} ${run}`;
}

/** The same on the level's own page, where the level's name goes without saying. */
export function clipNameInLevel(clip: NamedClip): string {
  return (clip.titled || !clip.run ? null : formatRun(clip.run)) ?? clip.title;
}

interface NamedClip {
  title: string;
  titled: boolean;
  run: { level: { name: string }; result: string | null; startPercent: number | null; endPercent: number | null } | null;
}

/** Time spent, roughly: "3 h 12 min" or "12 min". */
export function formatPlaytime(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

/** The first day of a "2025", "2025-03" or "2025-03-14" date, at midday local
 *  time: a rough date never counts as more recent than it has to. */
export function roughDateMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 12).getTime();
}

/** The last moment of the year, month or day given. */
export function roughDateEndMs(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const next = d ? new Date(y, m - 1, d + 1) : m ? new Date(y, m, 1) : new Date(y + 1, 0, 1);
  return next.getTime() - 1;
}

/** As exact as it was given: "2025", "March 2025" or a full day. */
export function formatRoughDate(date: string): string {
  const parts = date.split("-").length;
  if (parts === 1) return date;
  if (parts === 3) return formatDate(roughDateMs(date));
  return new Date(roughDateMs(date)).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}
