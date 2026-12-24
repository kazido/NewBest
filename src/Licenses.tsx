import { useEffect, useState } from "react";

/** Settings > Licenses: what New Best is built with, and on what terms. The text
 *  is large, so it is only loaded when the page is opened. */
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
