/* ClipDeck's own little sounds, made here from sine waves and noise, so there is
 * nothing to license. They go through Web Audio, not the popup player, so they
 * never cut off a popup sound. */

export type UiSound = "share" | "favorite" | "hover" | "win";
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
  win: {
    label: "Level beaten",
    hint: "Played with the celebration after you beat a level.",
    loudest: 0.3,
    versions: [
      { name: "Fanfare", notes: [{ length: 0.5, pitch: 523 }, { at: 0.09, length: 0.5, pitch: 659 }, { at: 0.18, length: 0.5, pitch: 784 }, { at: 0.3, length: 1.3, pitch: 1047 }, { at: 0.3, length: 1.1, pitch: 1319, level: 0.5 }, { at: 0.3, length: 0.9, pitch: 1568, level: 0.3 }] },
      { name: "Shine", notes: [{ length: 1.4, pitch: 880 }, { at: 0.06, length: 1.2, pitch: 1109, level: 0.7 }, { at: 0.12, length: 1.1, pitch: 1319, level: 0.6 }, { at: 0.2, length: 0.9, pitch: 1760, level: 0.35 }, { at: 0.3, length: 0.7, pitch: 2637, level: 0.15 }] },
    ],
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
  // Silent unless ClipDeck is in front, so nothing plays over the game.
  if (!document.hasFocus() || volume <= 0) return;
  context ??= new AudioContext();
  void context.resume();
  // Squared, so the slider sounds even from end to end.
  const peak = loudest * (volume / 100) ** 2;
  for (const note of notes) playNote(context, note, peak);
}

/** Play one version at a volume (0-100), whether or not the sound is switched on. */
export function previewUiSound(sound: UiSound, { volume, version }: UiSoundChoice) {
  const { loudest, versions } = UI_SOUNDS[sound];
  play((versions[version] ?? versions[0]).notes, loudest, volume);
}

export function playUiSound(sound: UiSound) {
  const choice = uiSoundChoice(sound);
  if (choice.on) previewUiSound(sound, choice);
}

/** The celebration's smaller sounds, under the same switch and volume. */
const WIN_PARTS = {
  rise: [{ length: 0.5, pitch: 180, to: 720, level: 0.7 }, { length: 0.45, pitch: 1400, noise: true, level: 0.5 }],
  tick: [{ length: 0.05, pitch: 900, level: 0.35 }],
  fly: [{ length: 0.35, pitch: 900, to: 420, level: 0.5 }, { length: 0.3, pitch: 2400, noise: true, level: 0.6 }],
  land: [{ length: 0.22, pitch: 190, to: 90 }, { at: 0.02, length: 0.3, pitch: 1568, level: 0.3 }],
} satisfies Record<string, Note[]>;

/** `rise` (0 to 1) lifts the ticks as the percentage climbs. */
export function playWinPart(part: keyof typeof WIN_PARTS, rise = 0) {
  const { on, volume } = uiSoundChoice("win");
  if (!on) return;
  play(WIN_PARTS[part].map((note: Note) => ({ ...note, pitch: note.pitch * (1 + rise) })), UI_SOUNDS.win.loudest, volume);
}

/** At most one hover sound in this many milliseconds. */
const HOVER_GAP = 140;
let hoveredAt = 0;
let scrolledAt = 0;
window.addEventListener("scroll", () => (scrolledAt = performance.now()), { capture: true, passive: true });

/** The hover sound, kept from turning into noise: not too often, and not when the
 *  list scrolls under a resting pointer. */
export function playHoverSound() {
  const now = performance.now();
  if (now - hoveredAt < HOVER_GAP || now - scrolledAt < 200) return;
  hoveredAt = now;
  playUiSound("hover");
}
