// Rufi's mark on the screens, drawn by the brand package's one source (never
// redrawn here): in its light colours or its dark ones. Both are in the page
// and the theme on <html data-theme> shows one (styles.css), so the right one
// is there from the first paint and follows a change at once. A small mark
// moves by CSS only (motion.css); a large one people look at moves with
// `live()`. Under reduced motion neither moves.
import {
  type ExpressionKey,
  live,
  type PaletteKey,
  svg,
  type SvgOptions,
} from "@rufi/brand/mark";
import { useEffect, useRef } from "react";

/** Each drawing is made once and kept: a new face swaps a kept string. */
const drawings = new Map<string, string>();
function drawing(options: SvgOptions): string {
  const key = JSON.stringify(options);
  let made = drawings.get(key);
  if (made === undefined) {
    made = svg(options);
    drawings.set(key, made);
  }
  return made;
}

/** The same drawing in the light colours and in the dark ones; one shows. */
function Drawn(options: Omit<SvgOptions, "palette">) {
  const one = (palette: PaletteKey) => (
    <span
      data-mark={palette}
      dangerouslySetInnerHTML={{ __html: drawing({ ...options, palette }) }}
    />
  );
  return (
    <>
      {one("light")}
      {one("dark")}
    </>
  );
}

/** Rufi on its tile, named "Rufi" for screen readers. */
export function RufiMark({
  mood = "calm",
  size,
}: {
  mood?: ExpressionKey;
  /** Pixels. */
  size: number;
}) {
  return (
    <span className="flex shrink-0">
      <Drawn expression={mood} size={size} ground="tile" />
    </span>
  );
}

/**
 * A large mark people look at (an empty page, the first run): it moves
 * smoothly and its eyes follow the pointer, on the drawing the theme shows.
 * Stopped when it goes, and never started under reduced motion.
 */
export function LiveMark({
  mood = "hello",
  size,
}: {
  mood?: ExpressionKey;
  size: number;
}) {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = mark.current;
    if (!root) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    let face: ReturnType<typeof live> | undefined;
    const start = () => {
      face?.stop();
      face = undefined;
      if (reduce.matches) return;
      const shown = [...root.querySelectorAll("svg")].find(
        (one) => one.getClientRects().length > 0,
      );
      if (shown) face = live(shown, { expression: mood });
    };
    start();
    reduce.addEventListener("change", start);
    const theme = new MutationObserver(start);
    theme.observe(document.documentElement, {
      attributeFilter: ["data-theme"],
    });
    return () => {
      reduce.removeEventListener("change", start);
      theme.disconnect();
      face?.stop();
    };
  }, [mood]);
  return (
    <span ref={mark} className="flex shrink-0">
      <RufiMark mood={mood} size={size} />
    </span>
  );
}

/**
 * Rufi on its round badge: beside its own question (the question panel, a
 * quote of it) and on Ask Rufi. Decorative, as the words beside it name it.
 */
export function RufiBadge({
  size,
  still = false,
}: {
  size: number;
  still?: boolean;
}) {
  return (
    <span aria-hidden className="flex shrink-0">
      <Drawn
        size={size}
        ground="circle"
        {...(still ? { motion: false } : {})}
      />
    </span>
  );
}
