/**
 * A widget's colours as CSS. A `light|dark` pair follows the appearance of
 * where it is drawn (`color-scheme`), so the same drawing serves both.
 */
import { COLOURS, type Fill, isColour } from "@rufi/widgets";

/** The colour a side means: a name's own pair, else what is written. */
const side = (pair: string, dark: boolean): string => {
  const sides = pair.split("|");
  const own = (dark ? sides[1] : undefined) ?? sides[0] ?? "";
  const named = Object.hasOwn(COLOURS, own) ? COLOURS[own] : undefined;
  return named === undefined ? own : side(named, dark);
};

/**
 * A colour as CSS. Anything that isn't one is drawn as `otherwise`, so no
 * other CSS gets in, whoever wrote it.
 */
export const css = (colour: string | undefined, otherwise = "primary") => {
  const pair = colour !== undefined && isColour(colour) ? colour : otherwise;
  return `light-dark(${side(pair, false)}, ${side(pair, true)})`;
};

/** The same colour, let through by a share from 0 to 1. */
export const wash = (colour: string, share: number) =>
  `color-mix(in srgb, ${css(colour)} ${String(share * 100)}%, transparent)`;

/** The soft dark under a raised card. */
export const SHADOW = "color-mix(in srgb, black 14%, transparent)";

/**
 * A fill for a box this wide and high. The iPhone sets a gradient's ends as
 * shares of the box; CSS wants an angle and its own length, so both are
 * worked out here.
 */
export function fillCss(
  fill: Fill | undefined,
  width: number,
  height: number,
): string {
  if (!fill) return "none";
  const stops = (fill.colors ?? []).map((each) => css(each));
  const [only] = stops;
  if (only === undefined) return css(fill.color);
  if (stops.length === 1) return only;
  if (fill.radial) {
    const reach = Math.max(width, height) * 0.65;
    return `radial-gradient(circle ${String(reach)}px at center, ${stops.join(", ")})`;
  }
  if (fill.angular) {
    return `conic-gradient(from 90deg, ${stops.join(", ")})`;
  }
  const turn = ((fill.angle ?? 135) * Math.PI) / 180;
  const [x, y] = [Math.cos(turn) * width, Math.sin(turn) * height];
  const length = Math.hypot(x, y);
  const angle = Math.atan2(y, x) + Math.PI / 2;
  const line =
    Math.abs(width * Math.sin(angle)) + Math.abs(height * Math.cos(angle));
  const placed = stops.map((stop, at) => {
    const share = at / (stops.length - 1) - 0.5;
    return `${stop} ${(50 + (share * length * 100) / line).toFixed(2)}%`;
  });
  return `linear-gradient(${angle.toFixed(4)}rad, ${placed.join(", ")})`;
}
