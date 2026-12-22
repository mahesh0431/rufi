/**
 * Whether a dose row can be read where it was drawn. Take and Undo work only
 * then: nobody logs a dose whose medicine or time they can't see.
 */

/** Room for a long name to be known by its start; a short one needs less. */
const NAME = 72;
/** What two boxes may share by rounding alone. */
const HAIR = 1;

export function isReadable(row: HTMLElement): boolean {
  const widget = row.closest<HTMLElement>("[data-widget]");
  const words = row.querySelector<HTMLElement>("[data-part=dose-words]");
  const control = row.querySelector<HTMLElement>("[data-part=dose-control]");
  if (!widget || !words || !control) return false;
  const lines = [words, ...words.querySelectorAll<HTMLElement>("*")];
  const cut = lines.some((line) => line.scrollWidth > line.clientWidth + HAIR);
  if (cut && words.clientWidth < NAME) return false;
  const seen = [words, control].map((part) => part.getBoundingClientRect());
  // Whole inside everything that cuts it off, the widget's edge last.
  for (
    let around = row.parentElement;
    around;
    around = around === widget ? null : around.parentElement
  ) {
    if (getComputedStyle(around).overflowX === "visible") continue;
    const edge = around.getBoundingClientRect();
    const inside = seen.every(
      (part) =>
        part.width > 0 &&
        part.left >= edge.left - HAIR &&
        part.right <= edge.right + HAIR &&
        part.top >= edge.top - HAIR &&
        part.bottom <= edge.bottom + HAIR,
    );
    if (!inside) return false;
  }
  // Later parts are painted on top, and what is painted takes presses.
  return ![...widget.querySelectorAll("*")].some((part) => {
    const later =
      row.compareDocumentPosition(part) & Node.DOCUMENT_POSITION_FOLLOWING;
    if (!later || row.contains(part)) return false;
    const over = part.getBoundingClientRect();
    return (
      seen.some(
        (own) =>
          Math.min(own.right, over.right) - Math.max(own.left, over.left) >
            HAIR &&
          Math.min(own.bottom, over.bottom) - Math.max(own.top, over.top) >
            HAIR,
      ) && getComputedStyle(part).pointerEvents !== "none"
    );
  });
}
