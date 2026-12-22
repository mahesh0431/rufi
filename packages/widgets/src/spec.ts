/**
 * A widget as it is sent and drawn: the same JSON the iPhone reads
 * (apps/ios/RufiWidgetShared/WidgetSpec.swift). An AI writes the shorter
 * source instead (compile.ts), which becomes this.
 */
export const SPEC_VERSION = 1;

export const SIZES = {
  small: { width: 158, height: 158 },
  medium: { width: 338, height: 158 },
  large: { width: 338, height: 354 },
} as const;
export type WidgetSize = keyof typeof SIZES;

export interface WidgetSpec {
  /** The format's version; a widget without one is version 1. */
  v?: number;
  /** The sizes it is drawn for; without a list, the caller knows them. */
  sizes?: WidgetSize[];
  id: string;
  title: string;
  widgetURL?: string;
  defaultLocalState?: Record<string, string>;
  background?: Fill;
  backgroundArt?: WidgetNode;
  root: WidgetNode;
}

/** One colour, or several as a gradient. A colour is `light|dark`. */
export interface Fill {
  color?: string;
  colors?: string[];
  angle?: number;
  angular?: boolean;
  radial?: boolean;
}

/** A tab or page the widget remembers. A design can't write health data. */
export interface LocalAction {
  kind: "local";
  op: "setTab" | "set";
  key: string;
  value: string;
  label?: string;
  tint?: string;
}

export interface RowSort {
  key: string;
  direction?: "asc" | "desc";
}

interface Layout {
  spacing?: number;
  padding?: number;
  paddingH?: number;
  paddingV?: number;
  width?: number;
  height?: number;
  alignment?: string;
  flex?: boolean;
}

interface Offset {
  offsetX?: number;
  offsetY?: number;
}

interface Of<T extends string> {
  type: T;
}

export interface StackNode extends Of<"vstack" | "hstack" | "zstack">, Layout {
  children: WidgetNode[];
}
export interface GridNode extends Of<"grid"> {
  columns?: number;
  spacing?: number;
  children: WidgetNode[];
}
export interface CardNode extends Of<"card">, Omit<Layout, "spacing">, Offset {
  cornerRadius?: number;
  strokeWidth?: number;
  shadowRadius?: number;
  fill?: Fill;
  stroke?: string;
  child: WidgetNode;
}
export interface TextNode extends Of<"text"> {
  content: string;
  role?: string;
  weight?: string;
  design?: string;
  color?: string;
  /** What a screen reader says in place of the content. */
  label?: string;
  size?: number;
  tracking?: number;
  lineLimit?: number;
}
export interface BadgeNode extends Of<"badge"> {
  text: string;
  icon?: string;
  fill?: string;
  textColor?: string;
  cornerRadius?: number;
}
export interface IconNode extends Of<"icon">, Offset {
  name: string;
  decorative?: boolean;
  variableDraw?: boolean;
  variableValue?: string;
  weight?: string;
  color?: string;
  secondaryColor?: string;
  renderingMode?: string;
  size?: number;
}
export interface SpacerNode extends Of<"spacer"> {
  minLength?: number;
}
export interface DividerNode extends Of<"divider"> {
  color?: string;
  opacity?: number;
}
export interface ShapeNode extends Of<"shape">, Offset {
  kind: "circle" | "capsule" | "rect" | "rectangle";
  fill?: Fill;
  stroke?: string;
  trimFrom?: number;
  trimTo?: string;
  cornerRadius?: number;
  lineWidth?: number;
  width?: number;
  height?: number;
  blur?: number;
}
export interface VectorPathNode extends Of<"vectorPath">, Offset {
  /** M, L, Q, C and Z in a 100 × 100 square, stretched to the frame. */
  path: string;
  fill?: Fill;
  stroke?: string;
  lineWidth?: number;
  width?: number;
  height?: number;
  blur?: number;
}
export interface RingGaugeNode extends Of<"ringGauge"> {
  fraction: string;
  colors: string[];
  trackColor?: string;
  thickness?: number;
  size?: number;
  glow?: boolean;
  startAngle?: number;
  sweep?: number;
  showMarker?: boolean;
  markerColor?: string;
  /** A tick on the scale, such as the average. */
  referenceFraction?: string;
  referenceColor?: string;
}
export interface ProgressBarNode extends Of<"progressBar"> {
  fraction: string;
  colors: string[];
  trackColor?: string;
  height?: number;
  cornerRadius?: number;
}
export interface SparkChartNode extends Of<"sparkChart"> {
  /** The values, or the high ends when `mode` is `range`. */
  series: string;
  /** The low ends of a `range` chart. */
  lowSeries?: string;
  /** One `2026-01-14` per value: points then sit by date, not evenly. */
  dates?: string;
  /** The range as the report prints it, always neutral; one end may be missing. */
  band?: { low?: string; high?: string };
  colors: string[];
  mode?: "bars" | "line" | "area" | "range";
  baseline?: "zero" | "auto";
  referenceValue?: string;
  labelColor?: string;
  /** The values before the latest one. */
  quietColor?: string;
  summary?: string;
  smooth?: boolean;
  accentLast?: boolean;
  height?: number;
  spacing?: number;
  labels?: string[];
}
export interface ButtonNode extends Of<"button"> {
  action: LocalAction;
  child: WidgetNode;
}
export interface LinkNode extends Of<"link"> {
  url: string;
  child: WidgetNode;
}
export interface ForEachNode extends Of<"forEach"> {
  source: string;
  filter?: string;
  sortBy?: RowSort[];
  limit?: number;
  pageSize?: number;
  /** The page to open on, with `$page.size` for the rows a page holds. */
  pageExpr?: string;
  /** Where the page someone turned to is kept. */
  pageKey?: string;
  emptyText?: string;
  /** Which hidden rows "+N more" counts, and where it goes. */
  overflowFilter?: string;
  overflowURL?: string;
  spacing?: number;
  child: WidgetNode;
}
export interface WhenNode extends Of<"when"> {
  expr: string;
  child: WidgetNode;
}

export type WidgetNode =
  | StackNode
  | GridNode
  | CardNode
  | TextNode
  | BadgeNode
  | IconNode
  | SpacerNode
  | DividerNode
  | ShapeNode
  | VectorPathNode
  | RingGaugeNode
  | ProgressBarNode
  | SparkChartNode
  | ButtonNode
  | LinkNode
  | Of<"doseAction">
  | ForEachNode
  | WhenNode;

/** Any JSON value: what a data source gives and what an AI writes. */
export type Json =
  | string
  | number
  | boolean
  | null
  | readonly Json[]
  | { readonly [key: string]: Json };
export type JsonObject = Readonly<Record<string, Json>>;

export const isList = (value: unknown): value is readonly Json[] =>
  Array.isArray(value);
export const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
