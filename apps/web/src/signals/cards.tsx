/**
 * A signal's last days in its own colour, filling the width and height it is
 * given: totals as bars from zero, a rate as a line on its own scale. A day
 * without a reading stays an empty gap.
 */
export function MiniChart({
  values,
  colorVar,
  kind,
  className = "h-6",
}: {
  values: readonly (number | null)[];
  colorVar: string;
  kind: "bars" | "line";
  className?: string;
}) {
  const known = values.filter((value) => value !== null);
  const last = values.findLastIndex((value) => value !== null);
  if (known.length === 0) {
    return (
      <div aria-hidden className={`flex items-end ${className}`}>
        <span
          className="h-0.5 w-full rounded-full opacity-20"
          style={{ background: colorVar }}
        />
      </div>
    );
  }
  if (kind === "bars") {
    const most = Math.max(...known) || 1;
    return (
      <div
        aria-hidden
        className={`flex items-end ${className}`}
        style={{ gap: `${String(24 / values.length)}%` }}
      >
        {values.map((value, at) => (
          <span
            key={at}
            className={`flex-1 rounded-[min(4px,25%)] ${at === last ? "" : "opacity-35"}`}
            style={
              value === null
                ? undefined
                : {
                    height: `max(2px, ${String((value / most) * 100)}%)`,
                    background: colorVar,
                  }
            }
          />
        ))}
      </div>
    );
  }
  const low = Math.min(...known);
  const span = Math.max(...known) - low;
  const points = values.map((value, at) =>
    value === null
      ? null
      : {
          x: values.length === 1 ? 50 : (at / (values.length - 1)) * 100,
          y: span === 0 ? 50 : 88 - ((value - low) / span) * 76,
        },
  );
  // Days in a row are joined; a gap starts another line.
  const line = points
    .flatMap((point, at) =>
      point
        ? [`${points[at - 1] ? "L" : "M"}${String(point.x)},${String(point.y)}`]
        : [],
    )
    .join(" ");
  const dots = points.flatMap((point, at) =>
    point && (at === last || (!points[at - 1] && !points[at + 1]))
      ? [{ ...point, latest: at === last }]
      : [],
  );
  return (
    <div aria-hidden className={`px-1 ${className}`}>
      <div className="relative h-full">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 size-full overflow-visible"
        >
          <path
            d={line}
            fill="none"
            stroke={colorVar}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {dots.map(({ x, y, latest }) => (
          <span
            key={x}
            className={`absolute size-2 -translate-1/2 rounded-full border-2 ${latest ? "bg-surface" : ""}`}
            style={{
              left: `${String(x)}%`,
              top: `${String(y)}%`,
              borderColor: colorVar,
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function SignalMetricCard({
  label,
  dotClass,
  value,
  unit,
  footer,
  chart,
}: {
  label: string;
  dotClass: string;
  value: string;
  unit?: string;
  footer: string;
  chart: React.ReactNode;
}) {
  const fullReading = unit !== undefined ? `${value} ${unit}` : value;
  return (
    <div className="flex h-[7.5rem] flex-col gap-1.5 rounded-[14px] border border-line bg-surface px-3 py-2.5 transition-[box-shadow,border-color] duration-200">
      <div className="flex min-w-0 items-center gap-1.5 text-[0.71875rem] font-semibold text-muted">
        <span
          aria-hidden
          className={`size-2 shrink-0 rounded-[3px] ${dotClass}`}
        />
        <span className="truncate">{label}</span>
      </div>
      <div
        title={fullReading}
        className="flex min-w-0 items-baseline gap-1 text-[1.1875rem] leading-tight font-bold tracking-[-0.02em] tabular-nums"
      >
        <span className="min-w-0 truncate">{value}</span>
        {unit !== undefined && (
          <span className="max-w-[48%] shrink-0 truncate text-[0.6875rem] font-semibold text-muted">
            {unit}
          </span>
        )}
      </div>
      <div className="h-6 shrink-0">{chart}</div>
      <div className="mt-auto min-w-0 truncate text-[0.6875rem] text-muted">
        {footer}
      </div>
    </div>
  );
}
