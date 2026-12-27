export function GdName({ name, rank, className }: { name: string; rank?: number; className?: string }) {
  return (
    <span className={className ? `gd-named ${className}` : "gd-named"}>
      <span>{name}</span>
      {rank != null && <span className="gd-row-rank" title={`AREDL rank ${rank}`}>#{rank}</span>}
    </span>
  );
}
