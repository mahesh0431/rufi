import type { ExprContext, SparkChartNode } from "@rufi/widgets";
import {
  type CSSProperties,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { css, wash } from "./colors.ts";
import { dateLabels, sparkPaths } from "./spark-paths.ts";

/** The size a part is given; a chart's marks are drawn for exactly that. */
export function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = box;
      setSize((old) =>
        old.width === width && old.height === height ? old : { width, height },
      );
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => {
      watch.disconnect();
    };
  }, []);
  return { ref, size };
}

const LABEL: CSSProperties = { fontSize: 11, lineHeight: "13px" };

export function SparkChartSvg({
  node,
  values: from,
  style,
}: {
  node: SparkChartNode;
  values: ExprContext;
  style: CSSProperties;
}) {
  const id = useId();
  const { ref, size } = useSize();
  const { mode = "line", band, colors } = node;
  const number = (source: string | undefined) =>
    source === undefined ? null : from.number(source);
  const values = from.series(node.series);
  const dates = node.dates === undefined ? undefined : from.words(node.dates);
  const drawn = sparkPaths({
    values,
    lows:
      node.lowSeries === undefined ? undefined : from.series(node.lowSeries),
    dates,
    band: band && { low: number(band.low), high: number(band.high) },
    mode,
    fit: node.baseline === "auto" || (mode === "range" && !node.baseline),
    reference: number(node.referenceValue),
    smooth: node.smooth === true,
    spacing: node.spacing ?? 6,
    ...size,
  });
  // The reading shown beside the chart: the last one, or none when that has no
  // number. Only a signal's week says an earlier day's in its place.
  const last = values.findLastIndex((value) => value !== null);
  const week = node.series.startsWith("$signals.");
  const latest =
    node.accentLast && (week || last === values.length - 1) ? last : -1;
  const gradient = `url(#${id})`;
  const stops = colors.length > 1 ? colors : [...colors, ...colors];
  const bar = (at: number): CSSProperties =>
    at === latest || latest < 0
      ? { fill: gradient }
      : node.quietColor === undefined
        ? { fill: gradient, opacity: 0.56 }
        : { fill: css(node.quietColor) };
  const alone = drawn.points.filter(
    ({ at }) =>
      (values[at - 1] ?? null) === null && (values[at + 1] ?? null) === null,
  );
  return (
    <div
      role="img"
      aria-label={from.text(node.summary ?? "Chart")}
      style={{ ...style, display: "flex", flexDirection: "column", gap: 3 }}
    >
      <div
        ref={ref}
        style={{
          position: "relative",
          minHeight: 0,
          ...(node.height === undefined
            ? { flex: "1 1 0" }
            : { height: node.height }),
        }}
      >
        <svg
          width={size.width}
          height={size.height}
          style={{ position: "absolute", inset: 0, overflow: "visible" }}
        >
          <linearGradient
            id={id}
            gradientUnits="userSpaceOnUse"
            x1={0}
            y1={0}
            x2={0}
            y2={size.height}
          >
            {stops.map((colour, at) => (
              <stop
                key={at}
                offset={at / (stops.length - 1)}
                style={{ stopColor: css(colour) }}
              />
            ))}
          </linearGradient>
          {drawn.band && (
            <g data-part="band">
              <rect
                width={size.width}
                y={drawn.band.y}
                height={drawn.band.height}
                rx={4}
                style={{ fill: wash("primary", 0.07) }}
              />
            </g>
          )}
          {drawn.reference !== null && (
            <line
              x2={size.width}
              y1={drawn.reference}
              y2={drawn.reference}
              strokeDasharray="3 3"
              style={{ stroke: wash("secondary", 0.5) }}
            />
          )}
          {drawn.gaps.map(({ x, y, at }) => (
            <circle
              key={at}
              data-part="gap"
              cx={x}
              cy={y}
              r={1}
              style={{ fill: wash("secondary", 0.6) }}
            />
          ))}
          {drawn.zeros.map(({ x, y, at, width }) => (
            <line
              key={at}
              data-part="zero"
              x1={x}
              x2={x + width}
              y1={y}
              y2={y}
              strokeWidth={1.5}
              style={{ stroke: css("secondary") }}
            />
          ))}
          {drawn.bars.map(({ x, y, at, width, height }) => (
            <rect
              key={at}
              data-part="bar"
              x={x}
              y={y}
              width={width}
              height={height}
              rx={Math.min(mode === "range" ? width / 2 : 3, height / 2)}
              style={bar(at)}
            />
          ))}
          {mode === "area" && (
            <path d={drawn.area} fill={gradient} opacity={0.15} />
          )}
          <path
            d={drawn.line}
            fill="none"
            stroke={gradient}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* By date, readings are far apart: each one shows. */}
          {(dates ? drawn.points : alone).map(({ x, y, at }) => (
            <circle
              key={at}
              data-part="point"
              cx={x}
              cy={y}
              r={dates ? 2.5 : 1.8}
              fill={gradient}
            />
          ))}
          {drawn.points
            .filter(({ at }) => at === latest)
            .map(({ x, y, at }) => (
              <g key={at} style={{ fill: css(colors[0]) }}>
                {dates && <circle cx={x} cy={y} r={7} opacity={0.18} />}
                <circle data-part="latest" cx={x} cy={y} r={dates ? 4 : 3} />
              </g>
            ))}
        </svg>
      </div>
      {node.labels ? (
        <div style={{ ...LABEL, display: "flex", color: css(node.labelColor) }}>
          {node.labels.map((label, at, { length }) => (
            <span
              key={at}
              style={{
                flex: "1 1 0",
                textAlign: "center",
                ...(at === length - 1 ? { fontWeight: 700 } : { opacity: 0.7 }),
              }}
            >
              {from.text(label)}
            </span>
          ))}
        </div>
      ) : (
        dates && (
          <div
            style={{
              ...LABEL,
              position: "relative",
              height: 13,
              color: css(node.labelColor),
            }}
          >
            {dateLabels(dates, drawn.x).map(({ at, text }) => (
              <span
                key={at}
                style={{
                  position: "absolute",
                  left: drawn.x[at],
                  transform: "translateX(-50%)",
                  whiteSpace: "nowrap",
                  ...(at === dates.length - 1 ? { fontWeight: 600 } : {}),
                }}
              >
                {text}
              </span>
            ))}
          </div>
        )
      )}
    </div>
  );
}
