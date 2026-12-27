import { fileUrl } from "./api";

export type Faces = Record<string, string>;

export function Difficulty({ name, faces }: { name: string; faces: Faces | null }) {
  if (!name || !faces) return null; // faces: still loading
  // "Unrated Hard" has the same face as "Hard".
  const face = faces[name.replace("Unrated ", "")];
  if (!face) return <span className="muted small">{name}</span>;
  return <img className="gd-face" src={fileUrl(face)} alt={name} title={name} draggable={false} />;
}
