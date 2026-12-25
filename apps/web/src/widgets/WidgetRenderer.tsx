/**
 * Draws a widget's JSON on the Mac as the iPhone draws it
 * (RufiWidgetEngine.swift): the same nodes, sizes and colours, in plain HTML
 * and SVG. It follows the light or dark of where it stands.
 */
import {
  DOSE_COLOURS,
  ExprContext,
  type Fill,
  type ForEachNode,
  type LocalAction,
  type Providers,
  routeLabel,
  SIZES,
  SPEC_VERSION,
  type WidgetNode,
  type WidgetSize,
  type WidgetSpec,
} from "@rufi/widgets";
import {
  type CSSProperties,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { arcPath } from "./arc.ts";
import { css, fillCss, SHADOW, wash } from "./colors.ts";
import { isReadable } from "./dose-row.ts";
import { iconFor } from "./icons.ts";
import {
  aligned,
  type Axis,
  hasContent,
  hasWords,
  holdsDoses,
  place,
  shows,
} from "./layout.ts";
import { RingGaugeSvg } from "./RingGaugeSvg.tsx";
import { SparkChartSvg } from "./SparkChartSvg.tsx";

/** One dose someone pressed Take or Undo on. */
interface DosePress {
  medicineId: string;
  time: string;
  name: string;
}

export interface WidgetHandlers {
  /** Take or Undo. The row changes when the values do. */
  onDose?: (dose: DosePress, state: "taken" | "cleared") => void;
  /** Where a link leads, such as `rufi://signal/sleep`. */
  onNavigate?: (url: string) => void;
}

export interface WidgetRendererProps extends WidgetHandlers {
  spec: WidgetSpec;
  size: WidgetSize;
  /** The space it is given, as on a phone; else what its size is drawn for. */
  box?: { width: number; height: number };
  providers: Providers;
  /** A design Rufi ships: a dose row needs no ground against the rest of it. */
  shipped?: boolean;
  /** The tabs and pages to open on, in place of the design's own. */
  localState?: Record<string, string>;
}

/** The space around a widget's content; a card inside keeps the round edge. */
const MARGIN = 12;
const RADIUS = 24;

const SANS = "BlinkMacSystemFont, -apple-system, system-ui, sans-serif";
const FONTS: Readonly<Record<string, string>> = {
  rounded: `ui-rounded, "SF Pro Rounded", ${SANS}`,
  monospaced: "ui-monospace, Menlo, monospace",
  serif: "ui-serif, serif",
};
const WEIGHTS: Readonly<Record<string, number>> = {
  ultraLight: 200,
  light: 300,
  medium: 500,
  semibold: 600,
  bold: 700,
  heavy: 800,
  black: 900,
};
const ROLES: Readonly<Record<string, number>> = {
  largeTitle: 34,
  title: 28,
  title2: 22,
  title3: 20,
  callout: 16,
  subheadline: 15,
  footnote: 13,
  caption: 12,
  caption2: 11,
};
const BODY = 17;

/** A button that looks like nothing but its content. */
const BARE: CSSProperties = {
  appearance: "none",
  margin: 0,
  padding: 0,
  border: 0,
  background: "none",
  color: "inherit",
  font: "inherit",
  textAlign: "inherit",
  cursor: "pointer",
  pointerEvents: "auto",
};

interface Draw extends WidgetHandlers {
  values: ExprContext;
  /** The whole widget, for a shape that fills it. */
  box: { width: number; height: number };
  minimal: boolean;
  /** Medium and Large have room for a clock beside a dose. */
  home: boolean;
  /** There are doses to press. */
  doses: boolean;
  shipped: boolean;
  local: Readonly<Record<string, string>>;
  setLocal: (key: string, value: string) => void;
}

export function WidgetRenderer(props: WidgetRendererProps) {
  // Another design starts on its own tabs.
  return <Widget key={props.spec.id} {...props} />;
}

function Widget({
  spec,
  size,
  box = SIZES[size],
  providers,
  shipped = false,
  localState,
  ...handlers
}: WidgetRendererProps) {
  const [local, setState] = useState({
    ...spec.defaultLocalState,
    ...localState,
  });
  const values = new ExprContext({
    providers: {
      ...providers,
      small: size === "small",
      medium: size === "medium",
      large: size === "large",
    },
    local,
  });
  const draw: Draw = {
    ...handlers,
    values,
    box,
    minimal: spec.id.startsWith("minimal-"),
    home: size !== "small",
    doses: holdsDoses(spec.root),
    shipped,
    local,
    setLocal: (key, value) => {
      setState((old) => ({ ...old, [key]: value }));
    },
  };
  const frame = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (frame.current) fitWords(frame.current);
  });
  const newer = (spec.v ?? 1) > SPEC_VERSION;
  const { widgetURL, backgroundArt } = spec;
  const { onNavigate } = handlers;
  return (
    <section
      ref={frame}
      aria-label={spec.title}
      data-widget={spec.id}
      style={{
        ...box,
        position: "relative",
        isolation: "isolate",
        overflow: "hidden",
        flex: "none",
        boxSizing: "border-box",
        borderRadius: RADIUS,
        color: css("primary"),
        fontFamily: SANS,
        fontSize: BODY,
        lineHeight: 1.2,
        textAlign: "start",
        userSelect: "none",
        WebkitFontSmoothing: "antialiased",
      }}
      onClick={({ target }) => {
        // Words and pictures lead where the widget does, as its gaps do.
        const pressed = target instanceof Element && target.closest("button");
        if (!newer && widgetURL !== undefined && !pressed) {
          onNavigate?.(widgetURL);
        }
      }}
    >
      <div
        aria-hidden
        style={{
          position: "absolute",
          inset: 0,
          display: "grid",
          placeItems: "center",
          gridTemplate: "100% / 100%",
          pointerEvents: "none",
          background: newer
            ? css("surface")
            : fillCss(
                spec.background ?? { color: "surface" },
                box.width,
                box.height,
              ),
        }}
      >
        {!newer && backgroundArt && (
          <Node node={backgroundArt} draw={draw} axis="z" />
        )}
      </div>
      {!newer && widgetURL !== undefined && (
        <button
          type="button"
          role="link"
          aria-label={`Open ${spec.title}`}
          style={{
            ...BARE,
            position: "absolute",
            inset: 0,
            borderRadius: RADIUS,
            outlineOffset: -4,
          }}
          onClick={() => onNavigate?.(widgetURL)}
        />
      )}
      <div
        style={{
          position: "absolute",
          inset: MARGIN,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          pointerEvents: "none",
          cursor: widgetURL === undefined ? undefined : "pointer",
        }}
      >
        {newer ? (
          <Instead>Update Rufi</Instead>
        ) : hasContent(spec.root, values) ? (
          <Node node={spec.root} draw={draw} axis="y" />
        ) : (
          <Instead title={spec.title}>No data</Instead>
        )}
      </div>
    </section>
  );
}

/** What stands in for a widget that can't be shown. */
function Instead({ title, children }: { title?: string; children: string }) {
  return (
    <div style={{ margin: "auto", textAlign: "center", fontSize: 12 }}>
      {title !== undefined && <div style={{ fontWeight: 700 }}>{title}</div>}
      <div style={QUIET}>{children}</div>
    </div>
  );
}

const moved = (node: { offsetX?: number; offsetY?: number }): CSSProperties =>
  node.offsetX === undefined && node.offsetY === undefined
    ? {}
    : {
        transform: `translate(${String(node.offsetX ?? 0)}px, ${String(node.offsetY ?? 0)}px)`,
      };
/**
 * Beside doses, a part with a size of its own never spills out of it.
 * Elsewhere it may, or a ring's glow would end in a straight line.
 */
const held = (
  node: { width?: number; height?: number },
  draw: Draw,
): CSSProperties =>
  draw.doses && (node.width !== undefined || node.height !== undefined)
    ? { overflow: "hidden" }
    : {};
const blurred = (blur: number | undefined): CSSProperties =>
  blur === undefined || blur === 0 ? {} : { filter: `blur(${String(blur)}px)` };
const padded = (node: {
  padding?: number;
  paddingH?: number;
  paddingV?: number;
}): CSSProperties => ({
  paddingInline: node.paddingH ?? node.padding,
  paddingBlock: node.paddingV ?? node.padding,
});

function Node({
  node,
  draw,
  axis,
}: {
  node: WidgetNode;
  draw: Draw;
  axis: Axis;
}): ReactNode {
  const { values } = draw;
  const at = place(node, values, axis);
  const inside = (child: WidgetNode, along: Axis, key?: number) => (
    <Node key={key} node={child} draw={draw} axis={along} />
  );
  switch (node.type) {
    case "vstack":
    case "hstack":
    case "zstack": {
      const { across, down } = aligned(node.alignment);
      const frame: CSSProperties = {
        ...at,
        ...padded(node),
        width: node.width,
        height: node.height,
        ...held(node, draw),
        // A fixed size holds, and isn't squeezed by its neighbours.
        ...(node.width !== undefined && axis === "x" ? { flex: "none" } : {}),
      };
      // The frame's size includes its padding only when it grows.
      if (node.type === "zstack") {
        return (
          <div
            style={{
              ...frame,
              display: "grid",
              gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)",
              justifyItems: across,
              alignItems: down,
            }}
          >
            {node.children.map((child, key) => inside(child, "z", key))}
          </div>
        );
      }
      const row = node.type === "hstack";
      return (
        <div
          style={{
            ...frame,
            display: "flex",
            flexDirection: row ? "row" : "column",
            gap: node.spacing ?? 6,
            alignItems: row ? down : across,
            justifyContent: row ? across : "center",
          }}
        >
          {node.children.map((child, key) =>
            inside(child, row ? "x" : "y", key),
          )}
        </div>
      );
    }
    case "grid":
      return (
        <div
          style={{
            ...at,
            display: "grid",
            gridTemplateColumns: `repeat(${String(node.columns ?? 2)}, minmax(0, 1fr))`,
            gap: node.spacing ?? 6,
            justifyItems: "center",
            alignItems: "center",
          }}
        >
          {node.children.map((child, key) => (
            <div key={key} style={{ display: "grid", width: "100%" }}>
              {inside(child, "z")}
            </div>
          ))}
        </div>
      );
    case "card": {
      const { across, down } = aligned(node.alignment);
      const { stroke, shadowRadius } = node;
      const line = node.strokeWidth ?? (stroke === undefined ? 0 : 1);
      return (
        <div
          style={{
            ...at,
            ...moved(node),
            ...held(node, draw),
            width: node.width,
            height: node.height,
            paddingInline: node.paddingH ?? node.padding ?? 12,
            paddingBlock: node.paddingV ?? node.padding ?? 10,
            display: "grid",
            gridTemplate: "minmax(0, 1fr) / minmax(0, 1fr)",
            justifyItems: across,
            alignItems: down,
            borderRadius: node.cornerRadius ?? 14,
            background: fillCss(
              node.fill,
              node.width ?? draw.box.width,
              node.height ?? 100,
            ),
            boxShadow: [
              ...(line > 0
                ? [`inset 0 0 0 ${String(line)}px ${css(stroke)}`]
                : []),
              ...(shadowRadius === undefined
                ? []
                : [`0 4px ${String(shadowRadius * 2)}px ${SHADOW}`]),
            ].join(", "),
          }}
        >
          {inside(node.child, "z")}
        </div>
      );
    }
    case "when":
      return shows(node, values) ? inside(node.child, axis) : null;
    case "spacer":
      return (
        <div
          style={
            axis === "x"
              ? { ...at, minWidth: node.minLength ?? 8 }
              : { ...at, minHeight: node.minLength ?? 8 }
          }
        />
      );
    case "divider":
      return (
        <div
          style={{
            ...at,
            height: 1,
            background: css(node.color, "border"),
            opacity: node.opacity,
          }}
        />
      );
    case "text":
      return (
        <Words
          text={values.text(node.content)}
          label={node.label === undefined ? undefined : values.text(node.label)}
          size={node.size ?? ROLES[node.role ?? ""] ?? BODY}
          lines={node.lineLimit ?? 1}
          style={{
            ...at,
            fontFamily: FONTS[node.design ?? ""],
            fontWeight: WEIGHTS[node.weight ?? ""] ?? 400,
            letterSpacing: node.tracking,
            color: css(
              node.color === undefined ? undefined : values.text(node.color),
            ),
          }}
        />
      );
    case "badge":
      return (
        <div
          style={{
            ...at,
            display: "flex",
            alignItems: "center",
            gap: 4,
            padding: "4px 8px",
            borderRadius: node.cornerRadius ?? 999,
            fontFamily: FONTS["rounded"],
            fontSize: 11,
            fontWeight: 600,
            whiteSpace: "nowrap",
            color: css(
              node.textColor === undefined
                ? undefined
                : values.text(node.textColor),
            ),
            background: css(
              node.fill === undefined ? undefined : values.text(node.fill),
              "soft",
            ),
          }}
        >
          {node.icon !== undefined && (
            <Icon symbol={values.text(node.icon)} size={11} />
          )}
          {values.text(node.text)}
        </div>
      );
    case "icon":
      return (
        <div
          style={{
            ...at,
            ...moved(node),
            display: "flex",
            color: css(
              node.color === undefined ? undefined : values.text(node.color),
            ),
          }}
        >
          <Icon symbol={values.text(node.name)} size={node.size ?? 16} />
        </div>
      );
    case "shape":
      return <Shape node={node} draw={draw} at={at} />;
    case "vectorPath":
      return (
        <svg
          aria-hidden
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          style={{
            ...at,
            ...moved(node),
            ...blurred(node.blur),
            width: node.width ?? "100%",
            height: node.height ?? "100%",
            overflow: "visible",
          }}
        >
          <Painted d={node.path} fill={node.fill} />
          {node.stroke !== undefined && (
            <path
              d={node.path}
              fill="none"
              vectorEffect="non-scaling-stroke"
              strokeWidth={node.lineWidth ?? 2}
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ stroke: css(node.stroke) }}
            />
          )}
        </svg>
      );
    case "ringGauge":
      return <RingGaugeSvg node={node} values={values} style={at} />;
    case "progressBar": {
      const share = Math.min(1, Math.max(0, values.number(node.fraction) ?? 0));
      const [first, second = first] = node.colors;
      const borderRadius = node.cornerRadius ?? 999;
      return (
        <div
          aria-hidden
          style={{
            ...at,
            height: node.height ?? 8,
            borderRadius,
            background: css(node.trackColor, "border"),
          }}
        >
          <div
            data-part="progress"
            style={{
              width: `${String(share * 100)}%`,
              height: "100%",
              borderRadius,
              background: `linear-gradient(to right, ${css(first)}, ${css(second)})`,
            }}
          />
        </div>
      );
    }
    case "sparkChart":
      return <SparkChartSvg node={node} values={values} style={at} />;
    case "link": {
      const { url } = node;
      return (
        <button
          type="button"
          role="link"
          aria-label={
            hasWords(node.child, values) ? undefined : routeLabel(url)
          }
          style={{ ...BARE, ...at, display: "grid" }}
          onClick={() => draw.onNavigate?.(url)}
        >
          {inside(node.child, "z")}
        </button>
      );
    }
    case "button":
      return (
        <Tab action={node.action} at={at} draw={draw}>
          {inside(node.child, "z")}
        </Tab>
      );
    case "forEach":
      return <List node={node} draw={draw} at={at} />;
    case "doseAction":
      return <Dose draw={draw} at={at} />;
  }
}

/** Words on one line, or on as many as the design allows. */
function Words({
  text,
  label,
  size,
  lines,
  style,
}: {
  text: string;
  label?: string | undefined;
  size: number;
  lines: number;
  style: CSSProperties;
}) {
  return (
    <div
      data-words={size}
      aria-label={label}
      role={label === undefined ? undefined : "img"}
      style={{
        ...style,
        fontSize: size,
        overflow: "hidden",
        textOverflow: "ellipsis",
        ...(lines === 1
          ? { whiteSpace: "nowrap" }
          : { maxHeight: `${String(lines * 1.2)}em` }),
      }}
    >
      {text}
    </div>
  );
}

/** As small as words get before they are cut, and the steps to get there. */
const SMALLEST = 0.75;
const STEP = 0.025;

/**
 * Shrinks the words that don't fit, a little at a time and all together, so
 * those in one row stay alike: a long name is read where a short one was
 * planned.
 */
function fitWords(widget: HTMLElement): void {
  const range = document.createRange();
  const all = [...widget.querySelectorAll<HTMLElement>("[data-words]")];
  const setSize = (words: HTMLElement, scale: number) => {
    words.style.fontSize = `${String(Number(words.dataset["words"]) * scale)}px`;
  };
  for (const words of all) setSize(words, 1);
  const cut = (words: HTMLElement) => {
    range.selectNodeContents(words);
    const text = range.getBoundingClientRect();
    const box = words.getBoundingClientRect();
    return text.width > box.width + 0.05 || text.height > box.height + 2;
  };
  for (let scale = 1 - STEP; scale >= SMALLEST; scale -= STEP) {
    const over = all.filter(cut);
    if (over.length === 0) return;
    for (const words of over) setSize(words, scale);
  }
}

function Icon({ symbol, size }: { symbol: string; size: number }) {
  const found = iconFor(symbol);
  if (!found) return null;
  const { Icon: Drawn, solid } = found;
  // An SF Symbol is a little larger than its font size.
  return (
    <Drawn
      aria-hidden
      size={size * 1.18}
      strokeWidth={solid ? 0.8 : 2.4}
      fill={solid ? "currentColor" : "none"}
    />
  );
}

/** A path in its fill; a gradient runs across the whole square. */
function Painted({ d, fill }: { d: string; fill: Fill | undefined }) {
  const id = useId();
  const colours =
    fill?.colors ?? (fill?.color === undefined ? [] : [fill.color]);
  const [first] = colours;
  if (first === undefined) return null;
  const stops = colours.map((colour, at) => (
    <stop
      key={at}
      offset={at / Math.max(1, colours.length - 1)}
      style={{ stopColor: css(colour) }}
    />
  ));
  const turn = ((fill?.angle ?? 135) * Math.PI) / 180;
  const [x, y] = [Math.cos(turn) * 50, Math.sin(turn) * 50];
  const units = { id, gradientUnits: "userSpaceOnUse" } as const;
  return (
    <>
      {fill?.radial ? (
        <radialGradient {...units} cx={50} cy={50} r={65}>
          {stops}
        </radialGradient>
      ) : (
        <linearGradient
          {...units}
          x1={50 - x}
          y1={50 - y}
          x2={50 + x}
          y2={50 + y}
        >
          {stops}
        </linearGradient>
      )}
      <path d={d} fill={`url(#${id})`} />
    </>
  );
}

function Shape({
  node,
  draw,
  at,
}: {
  node: Extract<WidgetNode, { type: "shape" }>;
  draw: Draw;
  at: CSSProperties;
}) {
  const { kind, stroke, trimFrom = 0, trimTo } = node;
  const width = node.width ?? draw.box.width;
  const height = node.height ?? draw.box.height;
  const line = stroke === undefined ? 0 : (node.lineWidth ?? 0);
  const style: CSSProperties = {
    ...at,
    ...moved(node),
    ...blurred(node.blur),
    width: node.width ?? "100%",
    height: node.height ?? "100%",
    flexShrink: node.width === undefined ? undefined : 0,
  };
  if (kind === "circle" && (trimFrom > 0 || trimTo !== undefined)) {
    const to = trimTo === undefined ? 1 : (draw.values.number(trimTo) ?? 0);
    const end = Math.min(1, Math.max(0, to));
    return (
      <svg
        aria-hidden
        viewBox="0 0 100 100"
        style={{ ...style, overflow: "visible" }}
      >
        {end > trimFrom && (
          <path
            d={arcPath(50, 50, trimFrom * 360, end * 360)}
            strokeWidth={line}
            vectorEffect="non-scaling-stroke"
            style={{
              fill: node.fill
                ? css(node.fill.color ?? node.fill.colors?.[0])
                : "none",
              stroke: css(stroke),
            }}
          />
        )}
      </svg>
    );
  }
  const round = kind === "circle" ? "50%" : (node.cornerRadius ?? 8);
  return (
    <div
      style={{
        ...style,
        borderRadius: kind === "capsule" ? 999 : round,
        background: fillCss(node.fill, width, height),
        ...(line > 0
          ? {
              outline: `${String(line)}px solid ${css(stroke)}`,
              outlineOffset: -line / 2,
            }
          : {}),
      }}
    />
  );
}

/** A button that chooses a tab; the chosen one is marked behind its words. */
function Tab({
  action,
  at,
  draw,
  children,
}: {
  action: LocalAction;
  at: CSSProperties;
  draw: Draw;
  children: ReactNode;
}) {
  const value = draw.values.text(action.value);
  const chosen = action.op === "setTab" && draw.local[action.key] === value;
  return (
    <button
      type="button"
      aria-pressed={chosen}
      aria-label={
        action.label === undefined ? undefined : draw.values.text(action.label)
      }
      style={{
        ...BARE,
        ...at,
        display: "grid",
        position: "relative",
        isolation: "isolate",
        borderRadius: 999,
      }}
      onClick={() => {
        draw.setLocal(action.key, value);
      }}
    >
      {chosen && (
        <span
          aria-hidden
          style={{
            position: "absolute",
            zIndex: -1,
            ...(draw.minimal
              ? {
                  inset: "auto 10px 0",
                  height: 2,
                  background: css(action.tint, "accent"),
                }
              : {
                  inset: 0,
                  borderRadius: 999,
                  background: wash("secondary", 0.14),
                }),
          }}
        />
      )}
      {children}
    </button>
  );
}

const QUIET: CSSProperties = { color: wash("primary", 0.72) };

function List({
  node,
  draw,
  at,
}: {
  node: ForEachNode;
  draw: Draw;
  at: CSSProperties;
}) {
  const { values } = draw;
  const { rows, index, last, overflow } = values.page(node);
  const { pageKey, overflowURL } = node;
  const more = `+${String(overflow)} more`;
  const arrow = (to: number, label: string, symbol: string) => (
    <button
      type="button"
      aria-label={label}
      disabled={to < 0 || to > last}
      style={{
        ...BARE,
        display: "grid",
        placeItems: "center",
        width: 44,
        height: 32,
        borderRadius: 999,
        background: draw.minimal ? "none" : wash("secondary", 0.12),
        opacity: to < 0 || to > last ? 0.35 : 1,
      }}
      onClick={() => {
        if (pageKey !== undefined) draw.setLocal(pageKey, String(to));
      }}
    >
      <Icon symbol={symbol} size={11} />
    </button>
  );
  return (
    <div
      style={{
        ...at,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 2,
      }}
    >
      {rows.length === 0 && node.emptyText !== undefined && (
        <div style={{ ...QUIET, fontSize: 12, pointerEvents: "auto" }}>
          {values.text(node.emptyText)}
        </div>
      )}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "start",
          alignSelf: "stretch",
          gap: node.spacing ?? 6,
        }}
      >
        {rows.map(({ id, item }) => (
          <Node
            key={id}
            node={node.child}
            draw={{ ...draw, values: values.row(item) }}
            axis="y"
          />
        ))}
      </div>
      {overflow > 0 &&
        (overflowURL === undefined ? (
          <div style={{ fontSize: 12, pointerEvents: "auto" }}>{more}</div>
        ) : (
          <button
            type="button"
            role="link"
            style={{
              ...BARE,
              fontSize: 12,
              fontWeight: 600,
              color: css("accent"),
            }}
            onClick={() => draw.onNavigate?.(overflowURL)}
          >
            {more}
          </button>
        ))}
      {pageKey !== undefined && last > 0 && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            marginTop: "auto",
          }}
        >
          {arrow(index - 1, "Previous page", "chevron.backward")}
          <span
            style={{
              ...QUIET,
              fontSize: 11,
              fontWeight: 500,
              fontVariantNumeric: "tabular-nums",
              pointerEvents: "auto",
            }}
          >
            {`${String(index + 1)} / ${String(last + 1)}`}
          </span>
          {arrow(index + 1, "Next page", "chevron.forward")}
        </div>
      )}
    </div>
  );
}

const STATUS: Readonly<Record<string, string>> = {
  open: "Take",
  taken: "Undo",
  pending: "Pending",
  skipped: "Skipped",
};

/** One dose: on one line while it fits, else its name above its time. */
function Dose({ draw, at }: { draw: Draw; at: CSSProperties }) {
  const { values, home } = draw;
  const row = useRef<HTMLDivElement>(null);
  // Not to be pressed until it has been seen to be readable.
  const [readable, setReadable] = useState(false);
  useLayoutEffect(() => {
    const drawn = row.current;
    if (!drawn) return;
    // Called at once, and when the name goes over its time, before painting.
    const watch = new ResizeObserver(() => {
      setReadable(isReadable(drawn));
    });
    watch.observe(drawn);
    return () => {
      watch.disconnect();
    };
  });
  const word = (name: string) => {
    const found = values.lookup(`$item.${name}`);
    return typeof found === "string" ? found : null;
  };
  const [medicineId, time, name] = ["medicineId", "time", "name"].map(word);
  const [strength, amount] = ["strength", "amount"].map(word);
  const status = STATUS[word("state") ?? ""];
  if (!medicineId || !time || !name || status === undefined) return null;
  const label = [[name, strength].filter(Boolean).join(" "), amount]
    .filter(Boolean)
    .join(" · ");
  const taken = status === "Undo";
  const live = taken || status === "Take";
  const tint = taken ? DOSE_COLOURS.undo : DOSE_COLOURS.take;
  const control: CSSProperties = {
    ...BARE,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    flex: "none",
    boxSizing: "border-box",
    minWidth: 48,
    minHeight: 26,
    padding: live ? "0 7px" : 0,
    borderRadius: 999,
    fontWeight: 600,
    whiteSpace: "nowrap",
  };
  return (
    <div
      ref={row}
      data-dose={`${medicineId}@${time}`}
      style={{
        ...at,
        display: "flex",
        alignItems: "center",
        gap: 5,
        minHeight: 29,
        fontSize: 12,
        position: "relative",
        color: css("primary"),
      }}
    >
      {/* Its own ground, so no design can hide its words or show others. */}
      {!draw.shipped && (
        <span
          aria-hidden
          data-part="dose-ground"
          style={{
            position: "absolute",
            zIndex: -1,
            inset: "0 -6px",
            borderRadius: 10,
            background: css("surface"),
          }}
        />
      )}
      {home && (
        <span
          aria-hidden
          style={{
            display: "flex",
            color: css(DOSE_COLOURS.due),
            opacity: status === "Take" && values.test("$item.past") ? 1 : 0,
          }}
        >
          <Icon symbol="clock.fill" size={11} />
        </span>
      )}
      <DoseWords
        key={label}
        time={time}
        name={name}
        label={label}
        detail={[time, strength, amount].filter(Boolean).join(" · ")}
        home={home}
      />
      {live ? (
        <button
          type="button"
          data-part="dose-control"
          aria-label={`${label}, ${time}, ${status}`}
          disabled={!readable}
          style={{
            ...control,
            color: css(tint),
            background: wash(tint, 0.14),
            opacity: readable ? 1 : 0.35,
          }}
          onClick={(event) => {
            // The second click of a double one is never a press of its own:
            // Undo may have taken Take's place between them.
            if (event.detail > 1) return;
            if (!row.current || !isReadable(row.current)) return;
            draw.onDose?.(
              { medicineId, time, name },
              taken ? "cleared" : "taken",
            );
          }}
        >
          {taken && <Icon symbol="checkmark" size={11} />}
          {status}
        </button>
      ) : (
        <span style={{ ...control, ...QUIET, cursor: "default" }}>
          {status}
        </span>
      )}
    </div>
  );
}

/** As much as a row gives to a name, or to a time, strength and amount. */
const TWO_LINES = {
  display: "-webkit-box",
  WebkitBoxOrient: "vertical",
  WebkitLineClamp: 2,
  overflow: "hidden",
} as const;

function DoseWords({
  time,
  name,
  label,
  detail,
  home,
}: {
  time: string;
  name: string;
  label: string;
  /** What goes under the name when one line can't hold it all. */
  detail: string;
  home: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const box = ref.current;
    if (box && box.scrollWidth > box.clientWidth + 1) setFits(false);
  }, []);
  const number: CSSProperties = {
    ...QUIET,
    fontVariantNumeric: "tabular-nums",
  };
  return (
    <div
      ref={ref}
      data-part="dose-words"
      style={{
        flex: "1 1 0",
        minWidth: 0,
        overflow: "hidden",
        whiteSpace: fits ? "nowrap" : undefined,
        overflowWrap: "anywhere",
      }}
    >
      {fits ? (
        <>
          <span style={{ ...number, fontWeight: 600, marginRight: 6 }}>
            {time}
          </span>
          <span style={{ fontWeight: 500 }}>{label}</span>
        </>
      ) : (
        <>
          <div
            style={{
              ...TWO_LINES,
              fontWeight: 500,
              fontSize: home ? 12 : 11,
            }}
          >
            {name}
          </div>
          <div
            style={{
              ...number,
              ...TWO_LINES,
              fontSize: 11,
            }}
          >
            {detail}
          </div>
        </>
      )}
    </div>
  );
}
