/* New Best's own little sounds, made here from sine waves and noise, so there is
 * nothing to license (the celebration's are recordings). They go through Web Audio, not the popup player, so they
 * never cut off a popup sound. */

export type UiSound = "share" | "favorite" | "rating" | "hover" | "win";
export type UiSoundChoice = { on: boolean; volume: number; version: number };

type Note = {
  /** Start and length in seconds. */
  at?: number;
  length: number;
  /** Pitch in Hz, gliding to `to` if given. */
  pitch: number;
  to?: number;
  level?: number;
  noise?: boolean;
};

export const UI_SOUNDS: Record<UiSound, { label: string; hint: string; loudest: number; versions: { name: string; notes: Note[] }[] }> = {
  share: {
    label: "Card shared",
    hint: "Played when a player card is copied.",
    loudest: 0.3,
    versions: [
      { name: "Lift", notes: [{ length: 0.22, pitch: 523 }, { at: 0.08, length: 0.35, pitch: 784 }] },
      { name: "Bubble", notes: [{ length: 0.18, pitch: 340, to: 720 }, { at: 0.11, length: 0.2, pitch: 560, to: 1040, level: 0.6 }] },
      { name: "Bell", notes: [{ length: 0.6, pitch: 880 }, { length: 0.45, pitch: 1320, level: 0.35 }, { length: 0.3, pitch: 2217, level: 0.12 }] },
    ],
  },
  favorite: {
    label: "Level favorited",
    hint: "Played when you star a level.",
    loudest: 0.25,
    versions: [
      { name: "Sparkle", notes: [{ length: 0.12, pitch: 1568 }, { at: 0.05, length: 0.12, pitch: 2093, level: 0.8 }, { at: 0.1, length: 0.25, pitch: 2637, level: 0.6 }] },
      { name: "Twinkle", notes: [{ length: 0.14, pitch: 1976 }, { at: 0.09, length: 0.4, pitch: 2960, level: 0.6 }, { at: 0.09, length: 0.4, pitch: 2975, level: 0.4 }] },
      { name: "Pop", notes: [{ length: 0.09, pitch: 520, to: 1400 }, { at: 0.07, length: 0.16, pitch: 2349, level: 0.5 }, { at: 0.12, length: 0.2, pitch: 3136, level: 0.35 }] },
    ],
  },
  rating: {
    label: "Level rated",
    hint: "Played when you give a level enjoyment stars.",
    loudest: 0.3,
    // A recording too: see WIN_FILES.
    versions: [{ name: "Recorded", notes: [] }],
  },
  win: {
    label: "Level beaten",
    hint: "Played with the celebration after you beat a level.",
    loudest: 0.3,
    // Recordings, not notes: see WIN_FILES.
    versions: [{ name: "Recorded", notes: [] }],
  },
  hover: {
    label: "Moving over levels",
    hint: "A very quiet touch as the pointer moves down the level list.",
    loudest: 0.07,
    versions: [
      { name: "Tick", notes: [{ length: 0.035, pitch: 1150 }] },
      { name: "Drop", notes: [{ length: 0.07, pitch: 620, to: 430 }] },
      { name: "Brush", notes: [{ length: 0.05, pitch: 2600, noise: true, level: 1.6 }] },
    ],
  },
};

const DEFAULTS: Record<UiSound, UiSoundChoice> = {
  share: { on: true, volume: 60, version: 0 },
  favorite: { on: true, volume: 60, version: 0 },
  rating: { on: true, volume: 60, version: 0 },
  hover: { on: false, volume: 50, version: 0 },
  win: { on: true, volume: 60, version: 0 },
};

export function uiSoundChoice(sound: UiSound): UiSoundChoice {
  try {
    const saved = JSON.parse(localStorage.getItem(`sound:${sound}`) ?? "{}");
    return { ...DEFAULTS[sound], ...saved };
  } catch {
    return DEFAULTS[sound];
  }
}

export function saveUiSoundChoice(sound: UiSound, choice: UiSoundChoice) {
  try {
    localStorage.setItem(`sound:${sound}`, JSON.stringify(choice));
  } catch {
    // Kept until the page is left, at least.
  }
}

let context: AudioContext | null = null;
let noise: AudioBuffer | null = null;

function whiteNoise(audio: AudioContext) {
  if (!noise) {
    noise = audio.createBuffer(1, audio.sampleRate / 4, audio.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  return noise;
}

function playNote(audio: AudioContext, note: Note, peak: number) {
  const start = audio.currentTime + (note.at ?? 0);
  const stop = start + note.length;
  const gain = audio.createGain();
  // Swell in and fade out: starting or stopping a wave abruptly is heard as a click.
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(peak * (note.level ?? 1), start + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, stop);
  gain.connect(audio.destination);
  if (note.noise) {
    const source = audio.createBufferSource();
    source.buffer = whiteNoise(audio);
    const filter = audio.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = note.pitch;
    source.connect(filter).connect(gain);
    source.start(start);
    source.stop(stop);
  } else {
    const wave = audio.createOscillator();
    wave.frequency.setValueAtTime(note.pitch, start);
    if (note.to) wave.frequency.exponentialRampToValueAtTime(note.to, stop);
    wave.connect(gain);
    wave.start(start);
    wave.stop(stop);
  }
}

function play(notes: Note[], loudest: number, volume: number) {
  // Silent unless New Best is in front, so nothing plays over the game.
  if (!document.hasFocus() || volume <= 0) return;
  const audio = (context ??= new AudioContext());
  // Squared, so the slider sounds even from end to end.
  const peak = loudest * (volume / 100) ** 2;
  const sound = () => notes.forEach((note) => playNote(audio, note, peak));
  if (audio.state === "running") return sound();
  // Notes queued on a stopped clock would all go off together once it starts,
  // so one that can't start promptly is dropped.
  const asked = performance.now();
  void audio.resume().then(() => performance.now() - asked < 200 && sound());
}

/** Play one version at a volume (0-100), whether or not the sound is switched on. */
export function previewUiSound(sound: UiSound, { volume, version }: UiSoundChoice) {
  if (sound === "win" || sound === "rating") return playFile(sound === "win" ? "win" : "rate", volume);
  const { loudest, versions } = UI_SOUNDS[sound];
  play((versions[version] ?? versions[0]).notes, loudest, volume);
}

export function playUiSound(sound: UiSound) {
  const choice = uiSoundChoice(sound);
  if (choice.on) previewUiSound(sound, choice);
}

/* The celebration's sounds are recordings: one file each in assets/sounds/win,
 * swapped by replacing the file. A build without them is silent. */
const WIN_FILES = import.meta.glob<string>("./assets/sounds/win/*.wav", { eager: true, query: "?url", import: "default" });

export type WinPart = "rise" | "tick" | "win" | "fall" | "sparkle" | "confused";

/** The sounds a build without the recordings has nothing to play for. */
export const hasSound = (sound: UiSound) => (sound === "win" || sound === "rating" ? Object.keys(WIN_FILES).length > 0 : true);

/** A pop as a level is rated, a little higher the more stars it gets. */
export function playRatingSound(stars: number) {
  const { on, volume } = uiSoundChoice("rating");
  if (on) playFile("rate", volume, 0.85 + stars * 0.04);
}

function playFile(part: WinPart | "rate", volume: number, rate = 1) {
  const url = WIN_FILES[`./assets/sounds/win/${part}.wav`];
  if (!url || !document.hasFocus() || volume <= 0) return;
  const audio = new Audio(url);
  audio.volume = (volume / 100) ** 2;
  audio.preservesPitch = false;
  audio.playbackRate = rate;
  void audio.play().catch(() => {});
}

/** `rise` (0 to 1) lifts the ticks as the percentage climbs. */
export function playWinPart(part: WinPart, rise = 0) {
  const { on, volume } = uiSoundChoice("win");
  if (on) playFile(part, volume, 1 + rise * 0.5);
}
