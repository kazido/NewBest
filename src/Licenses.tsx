import { useEffect, useState } from "react";

export function Licenses() {
  const [text, setText] = useState("Loading…");
  useEffect(() => {
    import("./assets/third-party-notices.txt?raw")
      .then((m) => setText(m.default))
      .catch(() => setText("The license file couldn't be read."));
  }, []);
  return (
    <section>
      <h2>Licenses</h2>
      <pre className="licenses" tabIndex={0}>{text}</pre>
    </section>
  );
}
