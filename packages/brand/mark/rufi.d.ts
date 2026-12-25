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
  /** tile: the rounded app icon; circle: a badge; square: full-bleed, for a system that cuts its own shape; none: the page alone. */
  ground?: "none" | "tile" | "circle" | "square";
  /** false: still; class names such as "blink perk": that motion; left out: the expression's own. */
  motion?: false | string;
}

export const PALETTES: Record<PaletteKey, Palette>;
export const EXPRESSIONS: Record<ExpressionKey, Expression>;

/** A complete <svg> of the mark, named "Rufi" for screen readers. */
export function svg(options?: SvgOptions): string;

/** The mark in one colour (currentColor) on an 18 px grid, for a menu bar or a control. */
export function stencil(state?: "ready" | "working" | "asleep", size?: number): string;

/** Rufi moves on an <svg> made by svg(): smooth changes between expressions, blinks, glances, the pointer. Still under reduced motion. */
export function live(
  svg: Element,
  options?: { expression?: ExpressionKey; pointer?: boolean; max?: number },
): { set(expression: ExpressionKey): void; readonly expression: ExpressionKey | undefined; stop(): void };

/** The eyes follow the pointer (live() with that expression); returns a function that stops it. Still under reduced motion. */
export function follow(
  svg: Element,
  options?: { max?: number; expression?: ExpressionKey },
): () => void;
