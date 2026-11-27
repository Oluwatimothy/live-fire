import type { LogLine } from "../lib/drill";

/** Where each of the five shots lands on the sheet, in viewBox units. */
const SPOTS = [
  [140, 66],
  [100, 100],
  [58, 132],
  [142, 140],
  [62, 70],
] as const;

/**
 * A paper target. Rings, a numbered lane, and the shots of this drill: a hit is a hole
 * with torn edges, a blocked shot a spark that glanced off, a shot in flight a crosshair.
 */
export function Target({ lane, lines, size = 220, idle = false }: { lane: number; lines: LogLine[]; size?: number; idle?: boolean }) {
  const shots = new Map<number, LogLine>();
  for (const l of lines) if (l.shot !== undefined) shots.set(l.shot, l);
  return (
    <svg className={`tgt ${idle ? "tgt--idle" : ""}`} viewBox="0 0 200 200" width={size} height={size} role="img" aria-label={`Target sheet for lane ${lane + 1}`}>
      <defs>
        <radialGradient id={`paper${lane}`} cx="50%" cy="45%" r="60%">
          <stop offset="0" stopColor="#efe9da" />
          <stop offset="1" stopColor="#d9d0bb" />
        </radialGradient>
      </defs>
      <rect x="6" y="6" width="188" height="188" rx="6" fill={`url(#paper${lane})`} />
      {[86, 70, 54, 38, 22].map((r, i) => (
        <circle key={r} cx="100" cy="100" r={r} className={i >= 3 ? "tgt__ring tgt__ring--in" : "tgt__ring"} />
      ))}
      <circle cx="100" cy="100" r="7" className="tgt__bull" />
      <line x1="100" y1="10" x2="100" y2="190" className="tgt__cross" />
      <line x1="10" y1="100" x2="190" y2="100" className="tgt__cross" />
      <text x="16" y="28" className="tgt__lane">{String(lane + 1).padStart(2, "0")}</text>
      {[...shots.entries()].map(([i, l]) => {
        const [x, y] = SPOTS[i];
        if (l.status === "run") {
          return (
            <g key={i} className="tgt__aim" transform={`translate(${x} ${y})`}>
              <circle r="9" />
              <line x1="-14" y1="0" x2="-5" y2="0" />
              <line x1="5" y1="0" x2="14" y2="0" />
              <line x1="0" y1="-14" x2="0" y2="-5" />
              <line x1="0" y1="5" x2="0" y2="14" />
            </g>
          );
        }
        if (l.status === "hit") {
          return (
            <g key={i} className="tgt__hole" transform={`translate(${x} ${y})`}>
              <path d="M-9 -2 L-3 -3 L-6 -9 L0 -4 L4 -10 L4 -3 L10 -5 L5 1 L11 5 L3 4 L4 11 L-1 5 L-6 10 L-4 3 L-11 3 Z" className="tgt__tear" />
              <circle r="4.2" className="tgt__core" />
              <text x="9" y="-8" className="tgt__n">{i + 1}</text>
            </g>
          );
        }
        return (
          <g key={i} className="tgt__spark" transform={`translate(${x} ${y})`}>
            <path d="M0 -8 L1.6 -1.6 L8 0 L1.6 1.6 L0 8 L-1.6 1.6 L-8 0 L-1.6 -1.6 Z" />
            <text x="8" y="-6" className="tgt__n">{i + 1}</text>
          </g>
        );
      })}
    </svg>
  );
}
