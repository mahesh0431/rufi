// A visual's charts (ADR 0037), drawn by Rufi in the visual's frame. The
// AI writes each chart as a Chart.js config in JSON, where the chart goes
// (<script type="application/json" data-rufi-chart>); the frame's page puts
// a canvas in its place, holding the JSON as text, before anything is live.
// Here it is parsed, and only its type, data and options go to Chart.js:
// JSON holds no function, nothing is loaded or revived, and nothing is merged
// deeply. Rufi owns how a chart sizes and moves, its series' look where the
// AI gave none, and its tooltip, which says only what the record holds: a
// point's date as written, at its precision, and its value as printed (its
// "text"). A chart that can't be drawn is reported as the visual's error, so
// the screen says part of it didn't load.
import {
  Chart,
  type ChartTheme,
  seriesLook,
  seriesShape,
  themeAt,
  themeCharts,
} from "../charts.ts";
import { namedPoints } from "../chart-drawing.ts";
import { printedDate } from "../dates.ts";

type Json = Record<string, unknown>;

/** A chart's text size, in pixels, at the screens' default text size. */
const DEFAULT_SIZE = 11;
/** Narrow phone viewport threshold, in CSS pixels. */
const NARROW_VIEWPORT_PX = 480;
/** Default chart aspect ratio on narrow phones vs desktop. */
const MOBILE_ASPECT_RATIO = 1.35;
const DESKTOP_ASPECT_RATIO = 2;
/** Maximum auto-sized chart height on wide desktop viewports, in CSS pixels. */
const DESKTOP_MAX_CHART_HEIGHT = 340;

const isNarrowViewport = (viewportWidth: number | undefined): boolean =>
  viewportWidth !== undefined &&
  viewportWidth > 0 &&
  viewportWidth <= NARROW_VIEWPORT_PX;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type TokenResolver = (name: string) => string | undefined;

const MAX_VAR_DEPTH = 8;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Maps Rufi's ChartTheme tokens back to their CSS custom property names. */
function themeTokenMap(theme: ChartTheme): Map<string, string> {
  const map = new Map<string, string>();
  const set = (name: string, value: string | undefined) => {
    if (value !== undefined && value !== "") map.set(name, value);
  };
  set("--ink", theme.ink);
  set("--muted", theme.muted);
  set("--line", theme.line);
  set("--accent", theme.accent);
  set("--accent-soft", theme.accentSoft);
  set("--surface", theme.surface);
  set("--page", theme.page ?? theme.surface);
  set("--side", theme.side ?? theme.line);
  set("--accent-ink", theme.accentInk ?? theme.accent);
  set("--on-accent", theme.onAccent ?? theme.surface);
  theme.series.forEach((colour, index) => {
    set(`--chart-${String(index + 1)}`, colour);
  });
  return map;
}

/**
 * Resolves a CSS custom property name from the live document theme when in a
 * browser, falling back to `theme`'s resolved token map (also used in tests).
 */
function defaultTokenResolver(theme: ChartTheme): TokenResolver {
  const fallback = themeTokenMap(theme);
  const computed =
    typeof document !== "undefined" && typeof getComputedStyle === "function"
      ? getComputedStyle(document.documentElement)
      : undefined;
  return (name: string) => {
    const live = computed?.getPropertyValue(name).trim();
    if (live !== undefined && live !== "") return live;
    return fallback.get(name);
  };
}

/**
 * Resolves CSS `var(--token)` and `var(--token, fallback)` syntax so HTML
 * `<canvas>` 2D contexts receive concrete colour values instead of falling
 * back to black.
 */
function resolveCssVars(
  input: string,
  resolve: TokenResolver,
  depth = 0,
): string {
  if (depth >= MAX_VAR_DEPTH || !/var\(/i.test(input)) return input;
  let out = "";
  let cursor = 0;
  while (cursor < input.length) {
    const match = /var\(/i.exec(input.slice(cursor));
    if (!match) {
      out += input.slice(cursor);
      break;
    }
    const start = cursor + match.index;
    out += input.slice(cursor, start);
    const openParen = start + match[0].length - 1;
    let parenDepth = 1;
    let end = openParen + 1;
    let comma = -1;
    while (end < input.length && parenDepth > 0) {
      const ch = input[end];
      if (ch === "(") parenDepth += 1;
      else if (ch === ")") parenDepth -= 1;
      else if (ch === "," && parenDepth === 1 && comma === -1) comma = end;
      end += 1;
    }
    if (parenDepth !== 0) {
      out += input.slice(start);
      break;
    }
    const rawName = (
      comma === -1
        ? input.slice(openParen + 1, end - 1)
        : input.slice(openParen + 1, comma)
    ).trim();
    const rawFallback =
      comma === -1 ? undefined : input.slice(comma + 1, end - 1).trim();
    if (!rawName.startsWith("--")) {
      out += input.slice(start, end);
    } else {
      const found = resolve(rawName);
      if (found !== undefined && found !== "") {
        out += resolveCssVars(found, resolve, depth + 1);
      } else if (rawFallback !== undefined && rawFallback !== "") {
        out += resolveCssVars(rawFallback, resolve, depth + 1);
      } else {
        out += input.slice(start, end);
      }
    }
    cursor = end;
  }
  return out;
}

function isColourKey(key: string, parentKey?: string): boolean {
  if (
    key === "color" ||
    key.endsWith("Color") ||
    key === "multiKeyBackground"
  ) {
    return true;
  }
  return parentKey === "fill" && (key === "above" || key === "below");
}

function resolveColourValue(
  value: unknown,
  resolve: TokenResolver,
  theme: ChartTheme,
): { resolved: unknown; unset: boolean } {
  if (typeof value === "string") {
    const next = resolveCssVars(value, resolve);
    if (/var\(/i.test(next)) {
      return { resolved: undefined, unset: true };
    }
    return { resolved: next, unset: false };
  }
  if (Array.isArray(value)) {
    const palette = theme.series.length > 0 ? theme.series : [theme.accent];
    return {
      resolved: value.map((item: unknown, idx): unknown => {
        if (typeof item !== "string") return item;
        const next = resolveCssVars(item, resolve);
        if (/var\(/i.test(next)) {
          return palette[idx % palette.length];
        }
        return next;
      }),
      unset: false,
    };
  }
  return { resolved: value, unset: false };
}

/**
 * Recursively resolves CSS custom properties inside Chart.js colour/style
 * fields while leaving data points, labels, and text properties untouched.
 * Unresolved scalar tokens without fallbacks are removed so themed defaults
 * take over; unresolved array entries fall back to Rufi's chart palette.
 */
function resolveColoursInObject(
  obj: Json,
  resolve: TokenResolver,
  theme: ChartTheme,
  parentKey?: string,
): void {
  for (const [key, value] of Object.entries(obj)) {
    if (UNSAFE_KEYS.has(key)) continue;
    if (
      (parentKey === "datasets" && key === "data") ||
      (parentKey === undefined && key === "labels")
    ) {
      continue;
    }
    if (isColourKey(key, parentKey)) {
      const { resolved, unset } = resolveColourValue(value, resolve, theme);
      if (unset) {
        Reflect.deleteProperty(obj, key);
      } else {
        obj[key] = resolved;
      }
      continue;
    }
    if (isObject(value)) {
      resolveColoursInObject(value, resolve, theme, key);
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (isObject(item)) {
          resolveColoursInObject(item, resolve, theme, key);
        }
      }
    }
  }
}

/** A point the AI gave its value as printed: the only kind with a tooltip. */
const textOf = (raw: unknown) =>
  isObject(raw) && typeof raw["text"] === "string" ? raw["text"] : undefined;

interface Item {
  raw: unknown;
  dataset: { label?: unknown; indexAxis?: unknown };
  chart: { options: { indexAxis?: unknown } };
}

/**
 * Rufi's tooltip: the point's date as written, at its precision, from its
 * index field (y for a horizontal chart), and its value as printed. With no
 * date as written there is no title: never a coordinate turned into one.
 */
const callbacks = {
  title: (items: Item[]) => {
    const item = items[0];
    if (!item || !isObject(item.raw)) return "";
    const axis = item.dataset.indexAxis ?? item.chart.options.indexAxis;
    const date = item.raw[axis === "y" ? "y" : "x"];
    return typeof date === "string" ? printedDate(date) : "";
  },
  label: (item: Item) => {
    const text = textOf(item.raw) ?? "";
    const label = item.dataset.label;
    return typeof label === "string" && label !== ""
      ? `${label}: ${text}`
      : text;
  },
};

/** One line alone: the chart the app draws itself, so it says the same words. */
function onlyLine(type: string, options: Json, datasets: unknown[]) {
  const [line] = datasets;
  if (datasets.length !== 1 || !isObject(line)) return undefined;
  if ((line["type"] ?? type) !== "line") return undefined;
  if ((line["indexAxis"] ?? options["indexAxis"]) === "y") return undefined;
  return line;
}

/** The points of a line that say their value and date, as the app's do. */
const namedOf = (values: readonly (number | null)[]) => {
  const known = values.flatMap((value, at) =>
    value === null || Number.isNaN(value) ? [] : [{ value, at }],
  );
  return namedPoints(
    known.map(({ value }) => ({ value, date: "", text: "" })),
  ).flatMap((index) => known[index] ?? []);
};

/** Writes the highest, lowest and latest value on a line, each with its date. */
const pointWords = (theme: ChartTheme) => ({
  id: "rufi-point-words",
  afterDatasetsDraw(chart: Chart) {
    const { ctx, chartArea } = chart;
    const meta = chart.getDatasetMeta(0);
    const raw: readonly unknown[] = chart.data.datasets[0]?.data ?? [];
    const named = namedOf(
      meta.data.map((_, at) => {
        const parsed = meta._parsed[at] as { y?: unknown } | undefined;
        return typeof parsed?.y === "number" ? parsed.y : null;
      }),
    );
    if (named.length === 0) return;
    const low = Math.min(...named.map(({ value }) => value));
    const size = theme.size + 1;
    ctx.save();
    ctx.textBaseline = "alphabetic";
    ctx.lineJoin = "round";
    ctx.lineWidth = 4;
    ctx.strokeStyle = theme.page ?? theme.surface;
    for (const { value, at } of named) {
      const point = meta.data[at];
      const given = raw[at];
      const words = textOf(given) ?? String(value);
      const label =
        isObject(given) && typeof given["x"] === "string"
          ? given["x"]
          : chart.data.labels?.[at];
      const date = typeof label === "string" ? printedDate(label) : "";
      if (!point) continue;
      const bold = `600 ${String(size)}px ${theme.font}`;
      const plain = `${String(size)}px ${theme.font}`;
      ctx.font = bold;
      const first = ctx.measureText(`${words}  `).width;
      ctx.font = plain;
      const whole = first + ctx.measureText(date).width;
      const x = Math.max(
        chartArea.left,
        Math.min(point.x - whole / 2, chartArea.right - whole),
      );
      const under = value === low && named.length > 1;
      const y = point.y + (under ? size + 9 : -10);
      const write = (text: string, from: number, font: string, ink: string) => {
        ctx.font = font;
        ctx.fillStyle = ink;
        ctx.strokeText(text, from, y);
        ctx.fillText(text, from, y);
      };
      write(words, x, bold, theme.ink);
      write(date, x + first, plain, theme.muted);
    }
    ctx.restore();
  },
});

/** Prepares a parsed Chart.js JSON config with Rufi's defaults and callbacks. */
export function prepareChartConfig(
  given: unknown,
  theme: ChartTheme,
  viewportWidth: number | undefined = typeof window !== "undefined"
    ? window.innerWidth
    : undefined,
  inlineIos: boolean = typeof document !== "undefined" &&
    document.documentElement.dataset["framed"] === "ios",
  resolveToken: TokenResolver = defaultTokenResolver(theme),
  layout?: { fixedHeight?: boolean; containerWidth?: number },
): { type: string; data: Json; options: Json } {
  if (
    !isObject(given) ||
    typeof given["type"] !== "string" ||
    !isObject(given["data"])
  ) {
    throw new Error("A chart's JSON needs its type and data.");
  }
  const type = given["type"];
  const data = given["data"];
  const options = isObject(given["options"]) ? given["options"] : {};
  options["responsive"] = true;
  options["animation"] = false;
  const narrow = isNarrowViewport(viewportWidth);
  const effectiveSize = narrow
    ? Math.max(DEFAULT_SIZE, theme.size)
    : theme.size;
  if (layout?.fixedHeight) {
    options["maintainAspectRatio"] = false;
    delete options["aspectRatio"];
  } else {
    options["maintainAspectRatio"] = true;
    // A chart's shape (the AI's, else 1.35:1 on narrow phones or Chart.js's
    // 2:1 on desktop) at the default text size; a larger text makes it taller
    // by as much, so its labels never squash the plot. On wide screens, cap
    // auto-sized height so mobile-authored charts do not stretch giant.
    const shape =
      typeof options["aspectRatio"] === "number"
        ? options["aspectRatio"]
        : narrow
          ? MOBILE_ASPECT_RATIO
          : DESKTOP_ASPECT_RATIO;
    let ratio = shape * Math.min(1, DEFAULT_SIZE / effectiveSize);
    const widthForCap = layout?.containerWidth ?? viewportWidth;
    if (!narrow && widthForCap !== undefined && widthForCap > 0) {
      ratio = Math.max(ratio, widthForCap / DESKTOP_MAX_CHART_HEIGHT);
    }
    options["aspectRatio"] = ratio;
  }
  if (narrow) {
    const font = isObject(options["font"]) ? options["font"] : {};
    const existingSize =
      typeof font["size"] === "number" ? font["size"] : undefined;
    options["font"] = {
      ...font,
      size: Math.max(DEFAULT_SIZE, existingSize ?? effectiveSize),
    };
  }
  const plugins = isObject(options["plugins"]) ? options["plugins"] : {};
  options["plugins"] = plugins;
  const legend = isObject(plugins["legend"]) ? plugins["legend"] : {};
  plugins["legend"] = legend;
  legend["labels"] = {
    ...(isObject(legend["labels"]) ? legend["labels"] : {}),
    usePointStyle: true,
    boxHeight: 7,
  };
  if (inlineIos) {
    // Keep deliberate clicks (e.g. legend toggles) and all other HTML interactions
    // working while preventing touchstart/touchmove scrolls from sticking tooltips.
    options["events"] = ["click"];
  }
  plugins["tooltip"] = {
    ...(isObject(plugins["tooltip"]) ? plugins["tooltip"] : {}),
    ...(inlineIos ? { enabled: false } : {}),
    filter: (item: { raw: unknown }) => textOf(item.raw) !== undefined,
    callbacks,
  };
  const datasets = Array.isArray(data["datasets"]) ? data["datasets"] : [];
  // Clean subtle horizontal gridlines: apply grid/border defaults only to the
  // scales actually referenced by the datasets (never inject an unused `x` or
  // `y` axis when a chart uses custom `xAxisID` / `yAxisID`).
  const categoryIds = new Set<string>();
  const valueIds = new Set<string>();
  for (const dataset of datasets) {
    if (!isObject(dataset)) continue;
    const horizontal = (dataset["indexAxis"] ?? options["indexAxis"]) === "y";
    const xId =
      typeof dataset["xAxisID"] === "string" && dataset["xAxisID"] !== ""
        ? dataset["xAxisID"]
        : "x";
    const yId =
      typeof dataset["yAxisID"] === "string" && dataset["yAxisID"] !== ""
        ? dataset["yAxisID"]
        : "y";
    if (horizontal) {
      categoryIds.add(yId);
      valueIds.add(xId);
    } else {
      categoryIds.add(xId);
      valueIds.add(yId);
    }
  }
  if (categoryIds.size === 0 && valueIds.size === 0) {
    const horizontal = options["indexAxis"] === "y";
    categoryIds.add(horizontal ? "y" : "x");
    valueIds.add(horizontal ? "x" : "y");
  }
  const scales = isObject(options["scales"]) ? options["scales"] : {};
  options["scales"] = scales;
  for (const categoryKey of categoryIds) {
    const categoryScale = isObject(scales[categoryKey])
      ? scales[categoryKey]
      : {};
    const categoryGrid = isObject(categoryScale["grid"])
      ? categoryScale["grid"]
      : {};
    if (categoryGrid["display"] === undefined) {
      categoryScale["grid"] = { ...categoryGrid, display: false };
      scales[categoryKey] = categoryScale;
    }
  }
  for (const valueKey of valueIds) {
    const valueScale = isObject(scales[valueKey]) ? scales[valueKey] : {};
    const valueGrid = isObject(valueScale["grid"]) ? valueScale["grid"] : {};
    if (valueGrid["color"] === undefined) {
      valueScale["grid"] = { ...valueGrid, color: theme.line };
      scales[valueKey] = valueScale;
    }
    const valueBorder = isObject(valueScale["border"])
      ? valueScale["border"]
      : {};
    if (valueBorder["display"] === undefined) {
      valueScale["border"] = { ...valueBorder, display: false };
      scales[valueKey] = valueScale;
    }
  }
  const line = onlyLine(type, options, datasets);
  if (line) {
    // Room over and under the line for its words, and few enough steps.
    for (const key of valueIds) {
      const scale = isObject(scales[key]) ? scales[key] : {};
      const ticks = isObject(scale["ticks"]) ? scale["ticks"] : {};
      scales[key] = {
        grace: "18%",
        ...scale,
        ticks: { maxTicksLimit: 6, ...ticks },
      };
    }
    legend["align"] ??= "start";
  }
  resolveColoursInObject(data, resolveToken, theme);
  resolveColoursInObject(options, resolveToken, theme);
  datasets.forEach((dataset: unknown, index) => {
    if (!isObject(dataset)) return;
    // A series' own tooltip callbacks come before the chart's: Rufi's
    // there too.
    if (isObject(dataset["tooltip"])) {
      dataset["tooltip"] = { ...dataset["tooltip"], callbacks };
    }
    const look = typeof dataset["type"] === "string" ? dataset["type"] : type;
    const hasColour =
      dataset["borderColor"] !== undefined ||
      dataset["backgroundColor"] !== undefined;
    const defaults = hasColour
      ? seriesShape(look)
      : seriesLook(index, look, theme);
    for (const [key, value] of Object.entries(defaults)) {
      if (dataset[key] === undefined) dataset[key] = value;
    }
    // The latest point is filled, as on the app's own charts.
    if (dataset === line && !hasColour && Array.isArray(dataset["data"])) {
      const last = dataset["data"].length - 1;
      dataset["pointBackgroundColor"] = dataset["data"].map((_, at) =>
        at === last ? dataset["borderColor"] : theme.surface,
      );
    }
  });
  return { type, data, options };
}

/** Detects whether a chart's sole parent container specifies an explicit CSS height (excluding padding). */
function hasExplicitParentHeight(box: HTMLElement | null): boolean {
  const parent = box?.parentElement;
  if (
    !box ||
    !parent ||
    parent === document.body ||
    parent.children.length !== 1
  ) {
    return false;
  }
  const prevDisplay = box.style.display;
  box.style.display = "none";
  const style = getComputedStyle(parent);
  const contentHeight =
    parent.clientHeight -
    (Number.parseFloat(style.paddingTop) || 0) -
    (Number.parseFloat(style.paddingBottom) || 0);
  box.style.display = prevDisplay;
  return contentHeight > 1;
}

const drawnLayout = new WeakMap<
  HTMLCanvasElement,
  { fixedHeight: boolean; width: number }
>();
let layoutObserver: ResizeObserver | undefined;
let headObserver: MutationObserver | undefined;
let syncFrame = 0;

/** One chart, from its canvas's JSON. */
function chartOn(
  canvas: HTMLCanvasElement,
  theme: ChartTheme,
  viewportWidth: number | undefined,
): void {
  const given: unknown = JSON.parse(
    canvas.getAttribute("data-rufi-chart") ?? "",
  );
  const box = canvas.parentElement;
  const fixedHeight = hasExplicitParentHeight(box);
  if (box) {
    box.style.height = fixedHeight ? "100%" : "";
  }
  const measuredWidth = box && box.clientWidth > 0 ? box.clientWidth : 0;
  drawnLayout.set(canvas, {
    fixedHeight,
    width: Math.round(measuredWidth),
  });
  const containerWidth = measuredWidth > 0 ? measuredWidth : viewportWidth;
  const { type, data, options } = prepareChartConfig(
    given,
    theme,
    viewportWidth,
    undefined,
    undefined,
    { fixedHeight, ...(containerWidth !== undefined && { containerWidth }) },
  );
  const datasets = Array.isArray(data["datasets"]) ? data["datasets"] : [];
  if (!canvas.hasAttribute("aria-label")) {
    const names = datasets.flatMap((dataset: unknown) =>
      isObject(dataset) && typeof dataset["label"] === "string"
        ? [dataset["label"]]
        : [],
    );
    canvas.setAttribute("aria-label", `Chart: ${names.join(", ")}`);
  }
  const plugins = onlyLine(type, options, datasets) ? [pointWords(theme)] : [];
  new Chart(canvas, { type, data, options, plugins } as never);
}

function currentTheme(viewportWidth: number | undefined): ChartTheme {
  const rawTheme = themeAt(document.body);
  return isNarrowViewport(viewportWidth)
    ? { ...rawTheme, size: Math.max(DEFAULT_SIZE, rawTheme.size) }
    : rawTheme;
}

/** Re-evaluates charts whose container width changed or gained an explicit Tailwind height. */
function syncChartLayouts(): void {
  syncFrame = 0;
  const viewportWidth =
    typeof window !== "undefined" ? window.innerWidth : undefined;
  let theme: ChartTheme | undefined;
  for (const canvas of document.querySelectorAll<HTMLCanvasElement>(
    "canvas[data-rufi-chart]",
  )) {
    const box = canvas.parentElement;
    const prev = drawnLayout.get(canvas);
    const nextFixed = hasExplicitParentHeight(box);
    const nextWidth = Math.round(
      box && box.clientWidth > 0 ? box.clientWidth : 0,
    );
    const needsRedraw =
      prev === undefined ||
      nextFixed !== prev.fixedHeight ||
      (!nextFixed && Math.abs(nextWidth - prev.width) >= 2);
    if (!needsRedraw) continue;
    try {
      if (theme === undefined) {
        theme = currentTheme(viewportWidth);
        themeCharts(theme);
      }
      Chart.getChart(canvas)?.destroy();
      chartOn(canvas, theme, viewportWidth);
    } catch (error) {
      reportError(error);
    }
  }
}

function scheduleLayoutSync(): void {
  if (syncFrame !== 0 || typeof requestAnimationFrame !== "function") return;
  syncFrame = requestAnimationFrame(syncChartLayouts);
}

function watchChartContainers(): void {
  if (typeof ResizeObserver === "function") {
    layoutObserver?.disconnect();
    layoutObserver = new ResizeObserver(scheduleLayoutSync);
    for (const canvas of document.querySelectorAll<HTMLCanvasElement>(
      "canvas[data-rufi-chart]",
    )) {
      const box = canvas.parentElement;
      if (box) layoutObserver.observe(box);
      const parent = box?.parentElement;
      if (parent && parent !== document.body) layoutObserver.observe(parent);
    }
  }
  if (headObserver === undefined && typeof MutationObserver === "function") {
    headObserver = new MutationObserver(scheduleLayoutSync);
    headObserver.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }
}

/**
 * Draws every chart in the visual, in the theme as it is now: once it is in
 * the body (the frame's page calls it), and again on a new theme.
 */
export function draw(): void {
  const viewportWidth =
    typeof window !== "undefined" ? window.innerWidth : undefined;
  const theme = currentTheme(viewportWidth);
  themeCharts(theme);
  for (const canvas of document.querySelectorAll<HTMLCanvasElement>(
    "canvas[data-rufi-chart]",
  )) {
    try {
      Chart.getChart(canvas)?.destroy();
      chartOn(canvas, theme, viewportWidth);
    } catch (error) {
      reportError(error);
    }
  }
  watchChartContainers();
}

// A new theme: the card script has painted it (its listener came first), so
// every chart is drawn again from its JSON. Chart.js copies a theme's
// colours into a chart's scales when it first draws it, so an update alone
// would keep the old ones there.
if (typeof addEventListener === "function") {
  addEventListener("message", (event: MessageEvent<unknown>) => {
    const message = event.data;
    if (
      event.source !== window.parent ||
      !isObject(message) ||
      message["type"] !== "rufi-visual-theme"
    ) {
      return;
    }
    draw();
  });
  if (typeof matchMedia === "function") {
    matchMedia(`(max-width: ${String(NARROW_VIEWPORT_PX)}px)`).addEventListener(
      "change",
      () => {
        draw();
      },
    );
  }
}
