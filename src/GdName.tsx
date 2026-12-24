/** A level's name with its demon list rank after it. A long name is shortened,
 *  never the rank. */
export function GdName({ name, rank, className }: { name: string; rank?: number; className?: string }) {
  return (
    <span className={className ? `gd-named ${className}` : "gd-named"}>
      <span>{name}</span>
      {rank != null && <span className="gd-row-rank">#{rank}</span>}
    </span>
  );
}
