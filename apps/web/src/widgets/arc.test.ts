import { expect, test } from "vitest";
import { arcPath } from "./arc.ts";

/** How long a path of arcs is, each the short way round between its ends. */
function lengthOf(path: string, radius: number): number {
  const points = [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)(?= A|$)/g)].map(
    ([, x, y]) => ({ x: Number(x), y: Number(y) }),
  );
  return points.slice(1).reduce((sum, { x, y }, at) => {
    const from = points[at] ?? { x, y };
    const chord = Math.hypot(x - from.x, y - from.y);
    return sum + 2 * radius * Math.asin(Math.min(1, chord / (2 * radius)));
  }, 0);
}

test("a ring is as long as its turn, up to a whole one at any size", () => {
  for (const radius of [5, 20, 44]) {
    for (const turn of [30, 180, 270, 359.9, 360, 400]) {
      const path = arcPath(radius, radius, -90, -90 + turn);
      const wanted = (Math.min(turn, 360) / 180) * Math.PI * radius;
      expect(
        Math.abs(lengthOf(path, radius) - wanted),
        `${String(turn)}° at ${String(radius)}`,
      ).toBeLessThan(0.5);
    }
  }
});
