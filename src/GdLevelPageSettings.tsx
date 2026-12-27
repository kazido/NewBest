import { Heading, Line, Toggle } from "./SettingsParts";
import { useShowUnclipped } from "./gdShowUnclipped";

export function GdLevelPageSettings() {
  const [show, setShow] = useShowUnclipped();
  return (
    <section>
      <Heading>Level pages</Heading>
      <Line label="Show runs without clips" hint="Lists them under your clips. Off or on, every run still counts.">
        <Toggle checked={show} onChange={setShow} />
      </Line>
    </section>
  );
}
