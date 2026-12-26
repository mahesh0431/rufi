// The Rufi mark. Not under the Apache License: the Rufi name and everything in
// packages/brand/mark/ belong to mahesh0431. All rights reserved. See TRADEMARKS.md.

// Types for rufi.js, the mark's one source.

/** A palette: the ground, the page, the fold and the eyes. */
export interface Palette {
  name?: string;
  bg: string;
  paper: string;
  accent: string;
  ink: string;
  /** How strong the pale line at the ground's edge is, 0 to 1; left out: none. */
  rim?: number;
  /** The fine line around a page with no ground, and how strong it is, 0 to 1. */
  line?: string;
  lineAt?: number;
  /** The app icon's soft shadow, and how strong it is under the page and under the fold, 0 to 1. */
  cast?: string;
  castAt?: number;
  foldAt?: number;
}

export type PaletteKey = "light" | "dark";

export type ExpressionKey =
  | "calm"
  | "hello"
  | "listening"
  | "typing"
  | "thinking"
  | "reading"
  | "found"
  | "question"
  | "done"
  | "playful"
  | "tip"
  | "steady"
  | "sorry"
  | "sleepy"
  | "resting"
  | "alert";

/** The poses behind an edge of the screen, for peek(). */
export type PeekKey =
  | "ducked"
  | "greeting"
  | "asking"
  | "scanning"
  | "tucked"
  | "waiting"
  | "reaching"
  | "reachingLeft"
  | "hanging";

export interface Expression {
  name: string;
  /** The CSS moves in motion.css. */
  motion: string;
  use: string;
}

export interface SvgOptions {
  palette?: PaletteKey | Partial<Palette>;
  expression?: ExpressionKey;
  /** Pixels: the height. */
  size?: number;
  /** tile: the rounded app icon; circle: a badge; square: full-bleed, for a system that cuts its own shape; none: the page alone. Calm on a tile or a square is the app icon: the still page behind frosted glass. */
  ground?: "none" | "tile" | "circle" | "square";
  /** false: still; class names such as "blink perk": that motion; left out: the expression's own. */
  motion?: false | string;
}

export const PALETTES: Record<PaletteKey, Palette>;
export const EXPRESSIONS: Record<ExpressionKey, Expression>;
export const PEEKS: Record<PeekKey, Expression>;

export interface PeekOptions {
  palette?: PaletteKey | Partial<Palette>;
  expression?: ExpressionKey | PeekKey;
  /** Pixels: the page's own width. */
  width?: number;
  /** Pixels of the drawing that go behind the edge. */
  depth?: number;
  /** Down from a top edge, its fold on the free lower corner. */
  hang?: boolean;
  /** The page without its eyes, or the eyes alone; left out: both. */
  part?: "page" | "eyes";
}

/** A complete <svg> of the mark, named "Rufi" for screen readers. */
export function svg(options?: SvgOptions): string;

/** Rufi behind an edge of the screen, with no ground: put the drawing's bottom (its top, when it hangs) `depth` pixels behind the edge. */
export function peek(options?: PeekOptions): string;

/** The mark in one colour (currentColor) on an 18 px grid, for a menu bar or a control. */
export function stencil(state?: "ready" | "working" | "asleep", size?: number): string;

/** Rufi moves on an <svg> made by svg() or peek(): smooth changes between expressions, blinks, glances, the pointer. Still under reduced motion. */
export function live(
  svg: Element,
  options?: { expression?: ExpressionKey | PeekKey; pointer?: boolean; max?: number },
): { set(expression: ExpressionKey | PeekKey): void; readonly expression: ExpressionKey | PeekKey | undefined; stop(): void };

/** The eyes follow the pointer (live() with that expression); returns a function that stops it. Still under reduced motion. */
export function follow(
  svg: Element,
  options?: { max?: number; expression?: ExpressionKey },
): () => void;
