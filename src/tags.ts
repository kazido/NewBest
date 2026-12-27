const COLORS: Record<string, string> = {
  Completion: "#7bd88f",
  Fluke: "#ffd166",
  "New best": "#4f8bff",
  "Worst fail": "#ff9f43",
  Choke: "#ff6b6b",
  "Start position": "#00e5ff",
};

export const tagColor = (name: string): string | undefined => COLORS[name];

export function tagStyle(name: string): React.CSSProperties | undefined {
  const color = tagColor(name);
  // --tag lets a pale theme deepen the text (light.css).
  return color ? ({ "--tag": color, borderColor: color, background: `${color}26`, color: "var(--tag-shown, var(--tag))" } as React.CSSProperties) : undefined;
}
