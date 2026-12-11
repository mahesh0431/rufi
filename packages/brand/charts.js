// Curated soothing 6-colour chart palette matching tokens.css (--chart-1..--chart-6),
// exported from @rufi/brand so charts and visual frames share one source of truth.

export const CHART_PALETTE = {
  light: ["#247b8c", "#4f46e5", "#c24a32", "#2b7a54", "#a66810", "#7c4d94"],
  dark: ["#5ac8d8", "#818cf8", "#f08a73", "#5ac18e", "#eab354", "#b88cce"],
};

/**
 * Converts `#rrggbb` to `rgba(r, g, b, alpha)`; leaves other formats unchanged.
 *
 * @param {string} colour
 * @param {number} alpha
 * @returns {string}
 */
export function withAlpha(colour, alpha) {
  const clean = colour.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(clean)) return colour;
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}
