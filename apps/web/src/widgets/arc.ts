/** A part of a circle, clockwise from 3 o'clock, as an SVG path. */
export function arcPath(
  centre: number,
  radius: number,
  from: number,
  to: number,
): string {
  // A whole turn ends where it starts, so it stops just short.
  const end = Math.min(to, from + 359.99);
  const point = (degrees: number) => {
    const { x, y } = onCircle(centre, radius, degrees);
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
  };
  const r = String(radius);
  return `M ${point(from)} A ${r} ${r} 0 ${end - from > 180 ? "1" : "0"} 1 ${point(end)}`;
}

export function onCircle(centre: number, radius: number, degrees: number) {
  const turn = (degrees * Math.PI) / 180;
  return {
    x: centre + Math.cos(turn) * radius,
    y: centre + Math.sin(turn) * radius,
  };
}
