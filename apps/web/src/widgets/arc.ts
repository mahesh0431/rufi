/** A part of a circle, clockwise from 3 o'clock, as an SVG path. */
export function arcPath(
  centre: number,
  radius: number,
  from: number,
  to: number,
): string {
  const turn = Math.min(360, to - from);
  // SVG draws nothing between a point and itself, where a whole turn ends,
  // so more than half a turn is two arcs.
  const ends = turn > 180 ? [from + turn / 2, from + turn] : [from + turn];
  const point = (degrees: number) => {
    const { x, y } = onCircle(centre, radius, degrees);
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
  };
  const r = String(radius);
  return `M ${point(from)}${ends.map((end) => ` A ${r} ${r} 0 0 1 ${point(end)}`).join("")}`;
}

export function onCircle(centre: number, radius: number, degrees: number) {
  const turn = (degrees * Math.PI) / 180;
  return {
    x: centre + Math.cos(turn) * radius,
    y: centre + Math.sin(turn) * radius,
  };
}
