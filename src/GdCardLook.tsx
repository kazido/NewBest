import { useState } from "react";
import "./styles/gd-card-look.css";

// Temporary: three card designs to try side by side. Once one is picked, move
// its rules into gd.css and delete this file, its stylesheet and the switch.
const KEY = "gdCardLook";
const NAMES = ["Longer, darker shade", "Picture in the middle", "Whole picture, soft"];

const saved = () => Number(localStorage.getItem(KEY)) || 1;
// On the page itself, so the celebration's copy of a card looks the same.
const apply = (look: number) => (document.documentElement.dataset.cardLook = String(look));
apply(saved());

export function GdCardLookSwitch() {
  const [look, setLook] = useState(saved);
  const pick = (next: number) => {
    localStorage.setItem(KEY, String(next));
    apply(next);
    setLook(next);
  };
  return (
    <div className="gd-look" role="group" aria-label="Card design">
      {NAMES.map((name, i) => (
        <button key={name} className={look === i + 1 ? "gd-tool on" : "gd-tool"} aria-pressed={look === i + 1} title={name} onClick={() => pick(i + 1)}>
          {i + 1}
        </button>
      ))}
    </div>
  );
}
