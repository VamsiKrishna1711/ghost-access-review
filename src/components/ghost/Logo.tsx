/** Pixel ghost mark. Uses currentColor so it inverts with its surroundings. */
export function GhostMark({
  className,
  eyes = "var(--color-background)",
}: {
  className?: string;
  eyes?: string;
}) {
  return (
    <svg viewBox="0 0 10 10" shapeRendering="crispEdges" className={className} aria-hidden="true">
      <path fill="currentColor" d="M2 0h6v1h1v1h1v8H8V9H6v1H4V9H2v1H0V2h1V1h1z" />
      <path fill={eyes} d="M2 3h2v2H2zM6 3h2v2H6z" />
    </svg>
  );
}
