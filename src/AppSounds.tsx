import { useState } from "react";
import { Select } from "./Select";
import { Line, Toggle, VolumeSlider } from "./SettingsParts";
import { previewUiSound, saveUiSoundChoice, UI_SOUNDS, uiSoundChoice, type UiSound, type UiSoundChoice } from "./uiSounds";

/** Switch, version and volume for each of ClipDeck's own sounds. */
export function AppSounds() {
  return (
    <>
      {(Object.keys(UI_SOUNDS) as UiSound[]).map((sound) => (
        <SoundLine key={sound} sound={sound} />
      ))}
    </>
  );
}

function SoundLine({ sound }: { sound: UiSound }) {
  const [choice, setChoice] = useState(() => uiSoundChoice(sound));
  const { label, hint, versions } = UI_SOUNDS[sound];

  /** Save a change and let it be heard, unless the sound was just switched. */
  function change(patch: Partial<UiSoundChoice>) {
    const next = { ...choice, ...patch };
    setChoice(next);
    saveUiSoundChoice(sound, next);
    if (next.on) previewUiSound(sound, next);
  }

  return (
    <Line label={label} hint={hint}>
      <Select
        value={String(choice.version)}
        options={versions.map((v, i) => ({ value: String(i), label: v.name }))}
        onChange={(v) => change({ version: Number(v) })}
      />
      <button onClick={() => previewUiSound(sound, choice)} aria-label={`Test the ${label} sound`} data-hint="Plays this sound.">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
          <path d="M7 4v16l13-8z" />
        </svg>
      </button>
      <VolumeSlider label={`${label} volume`} value={choice.volume} disabled={!choice.on} onCommit={(volume) => change({ volume })} />
      <Toggle checked={choice.on} onChange={(on) => change({ on })} />
    </Line>
  );
}
