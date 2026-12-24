/** Tags are worked out from each run (`auto_tags.rs`), so their colors are fixed. */
const COLORS: Record<string, string> = {
  Completion: "#7bd88f",
  Fluke: "#ffd166",
  "New best": "#4f8bff",
  "Worst fail": "#ff9f43",
  Choke: "#ff6b6b",
  "Start position": "#9aa0b4",
};

export const tagColor = (name: string): string | undefined => COLORS[name];

/** CSS for a tag label in its color. */
export function tagStyle(name: string): React.CSSProperties | undefined {
  const color = tagColor(name);
  // --tag lets a pale theme deepen the text (light.css).
  return color ? ({ "--tag": color, borderColor: color, background: `${color}26`, color: "var(--tag-shown, var(--tag))" } as React.CSSProperties) : undefined;
}
