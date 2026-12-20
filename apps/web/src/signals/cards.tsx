/** Miniature 7-bar or sparkline SVG in Rufi's chart token palette. */
export function MiniChart({
  values,
  colorVar,
  kind,
}: {
  values: readonly (number | null)[];
  colorVar: string;
  kind: "bars" | "line";
}) {
  const w = 100;
  const h = 24;
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) {
    if (kind === "bars") {
      const count = 7;
      const gap = 3;
      const bw = (w - gap * (count - 1)) / count;
      return (
        <svg
          width="100%"
          height={h}
          viewBox={`0 0 ${String(w)} ${String(h)}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {Array.from({ length: count }, (_, idx) => (
            <rect
              key={idx}
              x={(idx * (bw + gap)).toFixed(1)}
              y={h - 3.5}
              width={bw.toFixed(1)}
              height={3.5}
              rx={1.75}
              fill={colorVar}
              opacity={0.16}
            />
          ))}
        </svg>
      );
    }
    return (
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${String(w)} ${String(h)}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <line
          x1="2"
          y1={h - 4}
          x2={w - 2}
          y2={h - 4}
          stroke={colorVar}
          strokeWidth="2"
          strokeLinecap="round"
          opacity={0.18}
        />
      </svg>
    );
  }

  if (kind === "line") {
    const path: string[] = [];
    const dots: { x: number; y: number }[] = [];
    const max = Math.max(...present) + 1.5;
    const min = Math.min(...present) - 1.5;
    const span = max - min || 1;
    const denom = Math.max(1, values.length - 1);
    values.forEach((v, idx) => {
      if (v === null) return;
      const x = (idx / denom) * (w - 8) + 4;
      const y = h - 4 - ((v - min) / span) * (h - 8);
      const first = values[idx - 1] == null;
      if (first && values[idx + 1] == null) dots.push({ x, y });
      else path.push(`${first ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
    });
    return (
      <svg
        width="100%"
        height={h}
        viewBox={`0 0 ${String(w)} ${String(h)}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {dots.map(({ x, y }) => (
          <circle key={x} cx={x} cy={y} r="3" fill={colorVar} />
        ))}
        <path
          d={path.join(" ")}
          fill="none"
          stroke={colorVar}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  const max = Math.max(...present) * 1.08 || 1;
  const min = Math.min(...present) * 0.55;
  const span = max - min || 1;
  const count = Math.max(1, values.length);
  const gap = 3;
  const bw = (w - gap * (count - 1)) / count;
  const lastPresentIdx = values.findLastIndex((v) => v !== null);

  return (
    <svg
      width="100%"
      height={h}
      viewBox={`0 0 ${String(w)} ${String(h)}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {values.map((v, idx) => {
        const x = idx * (bw + gap);
        if (v === null) {
          return (
            <rect
              key={idx}
              x={x.toFixed(1)}
              y={h - 3}
              width={bw.toFixed(1)}
              height={3}
              rx={1.5}
              fill="var(--line)"
              opacity={0.7}
            />
          );
        }
        const bh = Math.max(4, ((v - min) / span) * (h - 2));
        return (
          <rect
            key={idx}
            x={x.toFixed(1)}
            y={(h - bh).toFixed(1)}
            width={bw.toFixed(1)}
            height={bh.toFixed(1)}
            rx={2.5}
            fill={colorVar}
            opacity={idx === lastPresentIdx ? 0.95 : 0.38}
          />
        );
      })}
    </svg>
  );
}

export function SignalMetricCard({
  label,
  dotClass,
  icon,
  value,
  unit,
  detail,
  footer,
  chart,
  wide = false,
}: {
  wide?: boolean;
  label: string;
  dotClass: string;
  icon?: React.ReactNode;
  value: string;
  unit?: string;
  detail?: string;
  footer: string;
  chart: React.ReactNode;
}) {
  const fullReading = unit !== undefined ? `${value} ${unit}` : value;
  return (
    <div
      className={`gap-1.5 rounded-[14px] border border-line bg-surface px-3 py-2.5 transition-[box-shadow,border-color] duration-200 ${wide ? "grid h-[6rem] grid-cols-[minmax(0,1fr)_min(45%,240px)] grid-rows-[auto_1fr_auto] items-center gap-x-5" : "flex h-[7.5rem] flex-col"}`}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-[0.71875rem] font-semibold text-muted">
        {icon ?? (
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-[3px] ${dotClass}`}
          />
        )}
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
      {wide ? (
        <div className="col-start-2 row-span-3 row-start-1 [&_svg]:h-10">
          {chart}
        </div>
      ) : (
        <div className="h-6 shrink-0">{chart}</div>
      )}
      <div
        className={`min-w-0 truncate text-[0.6875rem] text-muted ${wide ? "" : "mt-auto"}`}
      >
        {detail && `${detail} · `}
        {footer}
      </div>
    </div>
  );
}
