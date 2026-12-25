import type { BriefChartReference } from "@rufi/contracts/briefs";
const RANGE_BETWEEN =
  /^\s*(-?\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(-?\d+(?:\.\d+)?)\s*$/i;
const RANGE_UPPER = /^\s*(?:<=?|≤)\s*(-?\d+(?:\.\d+)?)\s*$/;
const RANGE_LOWER = /^\s*(?:>=?|≥)\s*(-?\d+(?:\.\d+)?)\s*$/;

/** Parses simple numeric lab reference ranges while always keeping the printed label. */
export function parseReferenceRange(
  raw: string | null,
): BriefChartReference | undefined {
  if (raw === null) return undefined;
  const label = raw.trim().replace(/\s+/g, " ");
  if (label === "") return undefined;
  const between = RANGE_BETWEEN.exec(label);
  if (between) {
    const low = Number(between[1]);
    const high = Number(between[2]);
    if (Number.isFinite(low) && Number.isFinite(high) && low <= high) {
      return { low, high, label };
    }
  }
  const upper = RANGE_UPPER.exec(label);
  if (upper) {
    const high = Number(upper[1]);
    if (Number.isFinite(high)) return { high, label };
  }
  const lower = RANGE_LOWER.exec(label);
  if (lower) {
    const low = Number(lower[1]);
    if (Number.isFinite(low)) return { low, label };
  }
  return { label };
}
