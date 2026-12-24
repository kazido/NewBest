import { useState } from "react";
import { Select } from "./Select";
import { IconButton, Line, Toggle, VolumeSlider } from "./SettingsParts";
import { hasSound, previewUiSound, saveUiSoundChoice, UI_SOUNDS, uiSoundChoice, type UiSound, type UiSoundChoice } from "./uiSounds";

/** Switch, version and volume for each of New Best's own sounds. */
export function AppSounds() {
  return (
    <>
      {(Object.keys(UI_SOUNDS) as UiSound[]).filter(hasSound).map((sound) => (
        <SoundLine key={sound} sound={sound} />
      ))}
    </>
  );
}

function SoundLine({ sound }: { sound: UiSound }) {
  const [choice, setChoice] = useState(() => uiSoundChoice(sound));
  const { label, hint, versions } = UI_SOUNDS[sound];

  /** Save a change and, if the sound is on, let it be heard. */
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
      <IconButton icon="play" label={`Test the ${label} sound`} hint="Plays this sound." onClick={() => previewUiSound(sound, choice)} />
      <VolumeSlider label={`${label} volume`} value={choice.volume} disabled={!choice.on} onCommit={(volume) => change({ volume })} />
      <Toggle checked={choice.on} onChange={(on) => change({ on })} />
    </Line>
  );
}
