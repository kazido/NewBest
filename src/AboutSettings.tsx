import { useEffect, useState } from "react";
import { appVersion, errorMessage, openModPage } from "./api";
import { APP_NAME } from "./appName";
import { Heading, IconButton, Line } from "./SettingsParts";

export function AboutSettings() {
  const [version, setVersion] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    appVersion()
      .then(setVersion)
      .catch((e) => setProblem(errorMessage(e)));
  }, []);

  return (
    <section>
      <Heading>About</Heading>
      <Line label={APP_NAME}>
        <span className="muted">{version && `Version ${version}`}</span>
      </Line>
      <Line label="Made by">
        <span>bry400</span>
      </Line>
      <Line label="No Block Glow">
        <span className="muted">Removes object glow when placing objects in the editor.</span>
        <IconButton icon="link" label="Open No Block Glow's page" onClick={() => openModPage().catch((e) => setProblem(errorMessage(e)))} />
      </Line>
      {problem && <p className="bad">{problem}</p>}
    </section>
  );
}
