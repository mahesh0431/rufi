// Rufi's mark on the screens, drawn by the brand package's one source (never
// redrawn here): in its light colours or its dark ones. Both are in the page
// and the theme on <html data-theme> shows one (styles.css), so the right one
// is there from the first paint and follows a change at once. A large one
// moves with `live()`, without following the pointer. Under reduced motion it
// holds its pose. The tile is only for the app's icon and the favicon.
import {
  type ExpressionKey,
  live,
  type PaletteKey,
  peek,
  type PeekKey,
  svg,
} from "@rufi/brand/mark";
import { type RefObject, useEffect, useRef, useState } from "react";

/** Each drawing is made once and kept: a new face swaps a kept string. */
const drawings = new Map<string, string>();
function kept(key: string, draw: () => string): string {
  let made = drawings.get(key);
  if (made === undefined) {
    made = draw();
    drawings.set(key, made);
  }
  return made;
}

/** The same drawing in the light colours and in the dark ones; one shows. */
function Drawn({
  name,
  draw,
}: {
  name: string;
  draw: (palette: PaletteKey) => string;
}) {
  const one = (palette: PaletteKey) => (
    <span
      data-mark={palette}
      dangerouslySetInnerHTML={{
        __html: kept(`${palette}:${name}`, () => draw(palette)),
      }}
    />
  );
  return (
    <>
      {one("light")}
      {one("dark")}
    </>
  );
}

type Face = ExpressionKey | PeekKey;

/**
 * Moves the drawing the theme shows, starting from `from` and going to
 * `face`, and to each later face from the one before. `live()` holds still
 * under reduced motion. Stopped when it goes.
 */
function useLive(
  mark: RefObject<HTMLElement | null>,
  from: Face,
  face: Face,
): void {
  const shown = useRef<{ now: Face; moving?: ReturnType<typeof live> }>({
    now: from,
  });
  useEffect(() => {
    const state = shown.current;
    const start = () => {
      state.moving?.stop();
      const drawing = [...(mark.current?.querySelectorAll("svg") ?? [])].find(
        (one) => one.getClientRects().length > 0,
      );
      if (drawing) {
        state.moving = live(drawing, { expression: state.now, pointer: false });
      }
    };
    start();
    const theme = new MutationObserver(start);
    theme.observe(document.documentElement, {
      attributeFilter: ["data-theme"],
    });
    return () => {
      theme.disconnect();
      state.moving?.stop();
    };
  }, [mark]);
  useEffect(() => {
    shown.current.now = face;
    shown.current.moving?.set(face);
  }, [face]);
}

/**
 * Rufi at the top of a page with nothing behind it to peek from (the first
 * run, an empty list): the page alone, standing on a line.
 */
export function StandingRufi({ mood = "hello" }: { mood?: ExpressionKey }) {
  const mark = useRef<HTMLSpanElement>(null);
  useLive(mark, mood, mood);
  return (
    <span ref={mark} className="rufi-edge flex w-fit border-b border-line">
      <Drawn
        name="standing"
        draw={(palette) =>
          peek({ palette, expression: "hello", width: 44, depth: 0 })
        }
      />
    </span>
  );
}

/** How long Rufi takes to be behind its edge; then the drawing goes. */
const DUCK_MS = 700;

/**
 * Rufi behind the top edge of what it is placed in: it rises when it gets a
 * face, moves from face to face, and ducks when it has none. Put it before
 * what it stands behind, both in one `relative` parent, and that `relative`
 * too, so it covers Rufi's lower end. It takes no clicks.
 */
export function PeekingRufi({
  face,
  width,
  className,
}: {
  /** Nothing: down behind the edge. */
  face: Face | undefined;
  /** Pixels: the page's own width. */
  width: number;
  /** Where it stands: its left or right. */
  className: string;
}) {
  const [here, setHere] = useState(face !== undefined);
  if (face !== undefined && !here) setHere(true);
  useEffect(() => {
    if (face !== undefined) return;
    const gone = setTimeout(() => {
      setHere(false);
    }, DUCK_MS);
    return () => {
      clearTimeout(gone);
    };
  }, [face]);
  if (!here) return null;
  return <Peek face={face ?? "ducked"} width={width} className={className} />;
}

/** Pixels of the drawing behind the edge. */
const DEPTH = 20;

function Peek({
  face,
  width,
  className,
}: {
  face: Face;
  width: number;
  className: string;
}) {
  const mark = useRef<HTMLDivElement>(null);
  useLive(mark, "ducked", face);
  return (
    <div
      ref={mark}
      data-peek={face}
      aria-hidden={face === "ducked"}
      className={`rufi-edge pointer-events-none absolute bottom-[calc(100%-20px)] ${className}`}
    >
      <Drawn
        name={`peek:${String(width)}`}
        draw={(palette) =>
          peek({ palette, expression: "ducked", width, depth: DEPTH })
        }
      />
    </div>
  );
}

/**
 * Rufi on its round badge: on Ask Rufi, and on a question opened again.
 * Decorative, as the words beside it name it.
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
        name={`badge:${String(size)}:${String(still)}`}
        draw={(palette) =>
          svg({
            palette,
            size,
            ground: "circle",
            ...(still && { motion: false }),
          })
        }
      />
    </span>
  );
}
