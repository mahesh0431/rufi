import type { ExprContext, RingGaugeNode } from "@rufi/widgets";
import type { CSSProperties } from "react";
import { arcPath, onCircle } from "./arc.ts";
import { css, wash } from "./colors.ts";

/** Degrees of the arc drawn in one colour: SVG has no gradient along a line. */
const STEP = 3;

const share = (value: number | null) => Math.min(1, Math.max(0, value ?? 0));

export function RingGaugeSvg({
  node,
  values,
  style,
}: {
  node: RingGaugeNode;
  values: ExprContext;
  style: CSSProperties;
}) {
  const { size = 88, thickness = 12, startAngle = -90, sweep = 360 } = node;
  const { colors, trackColor, markerColor, referenceFraction } = node;
  const [first = "accent"] = colors;
  const fraction = share(values.number(node.fraction));
  const reference =
    referenceFraction === undefined ? null : values.number(referenceFraction);
  const radius = size / 2;
  const at = (degrees: number, far = radius) =>
    onCircle(radius, far, startAngle + degrees);
  const arc = (from: number, to: number) =>
    arcPath(radius, radius, startAngle + from, startAngle + to);
  /** The colour this far round, as the iPhone's gradient around the centre. */
  const colourAt = (degrees: number) => {
    const around = [...colors, first];
    const place = (degrees / 360) * colors.length;
    const next = around[Math.floor(place) + 1] ?? first;
    const mixed = ((place % 1) * 100).toFixed(1);
    return `color-mix(in srgb, ${css(next)} ${mixed}%, ${css(around[Math.floor(place)])})`;
  };
  const length = fraction * sweep;
  const steps = colors.length === 1 ? 1 : Math.ceil(length / STEP);
  const end = at(length);
  const cap = { r: thickness / 2 };
  const reach = thickness / 2 + 3.5;
  const inner = at(share(reference) * sweep, radius - reach);
  const outer = at(share(reference) * sweep, radius + reach);
  return (
    <svg
      aria-hidden
      width={size}
      height={size}
      fill="none"
      style={{ ...style, overflow: "visible" }}
    >
      <path
        d={arc(0, sweep)}
        strokeWidth={thickness}
        strokeLinecap="round"
        style={{
          stroke:
            trackColor === undefined ? wash("primary", 0.16) : css(trackColor),
        }}
      />
      {fraction > 0 && (
        <g
          data-part="ring"
          style={
            node.glow === false
              ? undefined
              : { filter: `drop-shadow(0 0 5px ${wash(first, 0.45)})` }
          }
        >
          <circle
            {...cap}
            cx={at(0).x}
            cy={at(0).y}
            style={{ fill: css(first) }}
          />
          <circle
            {...cap}
            cx={end.x}
            cy={end.y}
            style={{ fill: colourAt(length) }}
          />
          {Array.from({ length: steps }, (_, step) => {
            const from = (length / steps) * step;
            // A hair of overlap, or the background shows between two parts.
            const to = Math.min(length, (length / steps) * (step + 1) + 0.4);
            return (
              <path
                key={step}
                d={arc(from, to)}
                strokeWidth={thickness}
                style={{ stroke: colourAt((from + to) / 2) }}
              />
            );
          })}
        </g>
      )}
      {reference !== null && (
        <line
          data-part="reference"
          x1={inner.x}
          y1={inner.y}
          x2={outer.x}
          y2={outer.y}
          strokeWidth={2}
          strokeLinecap="round"
          style={{ stroke: css(node.referenceColor) }}
        />
      )}
      {node.showMarker && fraction > 0.01 && (
        <circle
          cx={end.x}
          cy={end.y}
          r={Math.max(thickness + 2, 7) / 2}
          style={{
            fill: css(markerColor ?? first),
            filter: `drop-shadow(0 0 3px ${wash(markerColor ?? first, 0.6)})`,
          }}
        />
      )}
    </svg>
  );
}
