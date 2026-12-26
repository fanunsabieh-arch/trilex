import { computePitchPattern, formatPitchBadge, parsePitchKernel, splitJapaneseMorae } from '../../utils/langUtils';

interface PitchAccentChartProps {
  reading: string;
  pitchAccent?: string;
  compact?: boolean;
}

/**
 * Renders a Tokyo-standard Japanese pitch accent contour SVG over the kana morae.
 */
export function PitchAccentChart({ reading, pitchAccent, compact = false }: PitchAccentChartProps) {
  const kernel = parsePitchKernel(pitchAccent);
  const morae = splitJapaneseMorae(reading);

  if (kernel === null || morae.length === 0) {
    if (!pitchAccent) return null;
    return (
      <span className="font-mono-tech inline-flex items-center rounded-md border border-[var(--ja-border)] bg-[var(--ja-soft)] px-1.5 py-0.5 text-xs font-semibold text-[var(--ja-accent)]">
        {formatPitchBadge(pitchAccent)}
      </span>
    );
  }

  const { levels, particle } = computePitchPattern(morae.length, kernel);
  const stepX = compact ? 22 : 28;
  const padX = 14;
  const highY = compact ? 10 : 12;
  const lowY = compact ? 26 : 32;
  const totalSlots = morae.length + 1; // +1 for trailing particle indicator
  const width = padX * 2 + (totalSlots - 1) * stepX;
  const svgHeight = compact ? 34 : 42;

  const points = [
    ...levels.map((lvl, i) => ({
      x: padX + i * stepX,
      y: lvl === 'H' ? highY : lowY,
      isParticle: false,
      isDrop: kernel > 0 && i === kernel - 1,
    })),
    {
      x: padX + morae.length * stepX,
      y: particle === 'H' ? highY : lowY,
      isParticle: true,
      isDrop: false,
    },
  ];

  const pathD = points.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

  return (
    <div className="inline-flex max-w-full flex-col items-start gap-0.5 overflow-x-auto no-scrollbar">
      <div className="inline-flex items-center gap-2">
        <div className="flex flex-col">
          <svg
            width={width}
            height={svgHeight}
            viewBox={`0 0 ${width} ${svgHeight}`}
            className="overflow-visible"
            aria-label={`声调 ${formatPitchBadge(pitchAccent)}`}
          >
            <path
              d={pathD}
              fill="none"
              stroke="var(--ja-accent)"
              strokeWidth={compact ? 1.8 : 2.1}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={0.9}
            />
            {points.map((pt, idx) =>
              pt.isParticle ? (
                <circle
                  key={idx}
                  cx={pt.x}
                  cy={pt.y}
                  r={compact ? 3 : 3.5}
                  fill="var(--bg-surface)"
                  stroke="var(--ja-accent)"
                  strokeWidth={1.6}
                  strokeDasharray="2 1.5"
                />
              ) : (
                <g key={idx}>
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={pt.isDrop ? (compact ? 4 : 4.5) : compact ? 3 : 3.5}
                    fill={pt.isDrop ? 'var(--ja-accent)' : 'var(--bg-surface)'}
                    stroke="var(--ja-accent)"
                    strokeWidth={1.8}
                  />
                </g>
              ),
            )}
          </svg>
          <div
            lang="ja"
            className="font-ja flex items-center select-text"
            style={{ width: `${width}px` }}
          >
            {morae.map((m, idx) => (
              <span
                key={idx}
                style={{
                  width: `${stepX}px`,
                  marginLeft: idx === 0 ? `${padX - stepX / 2}px` : 0,
                }}
                className={`text-center leading-tight ${
                  compact ? 'text-[11px]' : 'text-xs'
                } ${
                  kernel > 0 && idx === kernel - 1
                    ? 'font-semibold text-[var(--ja-accent)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                {m}
              </span>
            ))}
            <span
              style={{ width: `${stepX}px` }}
              className="text-center text-[10px] text-[var(--text-muted)]"
            >
              (が)
            </span>
          </div>
        </div>
        <span className="font-mono-tech self-start rounded-md border border-[var(--ja-border)] bg-[var(--ja-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--ja-accent)]">
          {formatPitchBadge(pitchAccent)}
        </span>
      </div>
    </div>
  );
}
