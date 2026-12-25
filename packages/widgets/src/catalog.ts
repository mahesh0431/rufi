/** What a widget can read and where it can go. */
import type { World } from "./palette.ts";

/** The four signals with a week of values, and how each is written. */
export interface Metric {
  label: string;
  /** The label where there is little room. */
  short: string;
  icon: string;
  /** Totals are bars from zero; a rate is a line on its own scale. */
  mark: "bars" | "area";
  /** The reading, and what tells that there is one. */
  value: string;
  has: string;
  average: string;
  hasAverage: string;
  /** The average as a number, on the chart's scale. */
  averageValue: string;
  /** The name its other values start with, such as `stepsWeek`. */
  name: string;
}

const rate = (name: string, unit: string) => ({
  name,
  value: `\${signals.today.${name}:int} ${unit}`,
  has: `$signals.today.${name}`,
  average: `7d avg \${signals.today.${name}Avg:int} ${unit}`,
  hasAverage: `$signals.today.${name}Avg`,
  averageValue: `$signals.today.${name}Avg`,
});

export const METRICS = {
  steps: {
    ...rate("steps", ""),
    label: "Steps",
    short: "Steps",
    icon: "steps",
    mark: "bars",
    value: "${signals.today.steps:comma}",
    average: "7d avg ${signals.today.stepsAvg:comma}",
  },
  sleep: {
    label: "Sleep",
    short: "Sleep",
    icon: "sleep",
    mark: "bars",
    name: "sleep",
    value: "${signals.today.sleepText}",
    has: "$signals.today.sleepText",
    average: "7d avg ${signals.today.sleepAvgText}",
    hasAverage: "$signals.today.sleepAvgText",
    averageValue: "$signals.today.sleepAvgMinutes",
  },
  resting_heart_rate: {
    ...rate("restingHr", "bpm"),
    label: "Resting HR",
    short: "RHR",
    icon: "heart",
    mark: "area",
  },
  hrv_sdnn: {
    ...rate("hrv", "ms"),
    label: "HRV",
    short: "HRV",
    icon: "hrv",
    mark: "area",
  },
} as const satisfies Partial<Record<World, Metric>>;

export type MetricName = keyof typeof METRICS;
export const METRIC_NAMES = [
  "steps",
  "sleep",
  "resting_heart_rate",
  "hrv_sdnn",
] as const satisfies readonly MetricName[];
export const isMetric = (name: unknown): name is MetricName =>
  typeof name === "string" && Object.hasOwn(METRICS, name);

export const metricURL = (name: MetricName) => `rufi://signal/${name}`;

/** One value, a list of them for a chart, or rows for a `forEach`. */
export type FieldKind = "value" | "list" | "rows";

const fields = (kind: FieldKind, names: string): [string, FieldKind][] =>
  names.split(" ").map((name) => [name, kind]);

const DATA_FIELDS = [
  ...fields("value", "text value day range low high previous previousDay"),
  ...fields("list", "values lows dates"),
  ...fields("rows", "items"),
];
const DATA_ROW = "id text value low day range latest";

const SOURCES: Readonly<Record<string, [string, FieldKind][]>> = {
  meta: fields("value", "day zone isStale updatedAt"),
  "signals.today": [
    ...fields(
      "value",
      "sleepText sleepClock sleepAvgText sleepMinutes sleepAvgMinutes steps stepsAvg restingHr restingHrAvg hrv hrvAvg sleepAboveAvg stepsAboveAvg hasEarlier weekday0 weekday1 weekday2 weekday3 weekday4 weekday5 weekday6",
    ),
    ...Object.values(METRICS).flatMap(({ name }) => [
      ...fields("value", `${name}DeltaText ${name}Note ${name}Day ${name}Date`),
      ...fields("list", `${name}Week`),
    ]),
  ],
  "doses.today": [
    ...fields(
      "value",
      "day zone takenCount pendingCount skippedCount remainingCount totalCount hasDoses allDone held nextIndex",
    ),
    ...fields("rows", "items"),
  ],
  "comingUp.next": fields("value", "hasNext title dueLabel"),
};

export const DOSE_ROWS = "$doses.today.items";
const ROW_FIELDS: Readonly<Record<string, string>> = {
  [DOSE_ROWS]:
    "id medicineId doseAt time name strength amount past state taken pending open done statusText",
};

/**
 * Every path a widget may read, by what it holds. `data` names the lists the
 * widget brings itself (`$data.a1c.text`); inside a list, `rows` is its source.
 */
export function readable(
  data: readonly string[],
  rows?: string,
): Map<string, FieldKind> {
  const paths = new Map<string, FieldKind>([
    ["$small", "value"],
    ["$medium", "value"],
    ["$large", "value"],
  ]);
  const sources = {
    ...SOURCES,
    ...Object.fromEntries(data.map((name) => [`data.${name}`, DATA_FIELDS])),
  };
  for (const [source, all] of Object.entries(sources)) {
    paths.set(`$${source}`, "value");
    for (const [name, kind] of all) paths.set(`$${source}.${name}`, kind);
  }
  if (rows !== undefined) {
    for (const name of (Object.hasOwn(ROW_FIELDS, rows)
      ? (ROW_FIELDS[rows] ?? DATA_ROW)
      : DATA_ROW
    ).split(" ")) {
      paths.set(`$item.${name}`, "value");
    }
  }
  return paths;
}

/** Where a widget can lead, and what that place is called. */
const PLACES = new Map([
  ["rufi://focus", "Focus"],
  ["rufi://medicines", "Medicines"],
  ["rufi://follow-ups", "Follow-ups"],
  ["rufi://signals", "Signals"],
  ["rufi://chat", "Chat"],
  ...METRIC_NAMES.map(
    (name) => [metricURL(name), METRICS[name].label] as const,
  ),
  ["rufi://signal/active_energy", "Active energy"],
]);
const ROUTES = [...PLACES.keys()];
const PROMPT = "rufi://chat?prompt=";
export const ROUTE_HINTS = [...ROUTES, `${PROMPT}Show%20my%20HbA1c`];

/** What a link without words of its own is called. */
export const routeLabel = (url: string): string =>
  `Open ${PLACES.get(url) ?? (url.startsWith(PROMPT) ? "Chat" : "Rufi")}`;

/** Routes are written out in full; none is built from a person's data. */
export function isRoute(url: string): boolean {
  if (ROUTES.includes(url)) return true;
  if (!url.startsWith(PROMPT) || url.length > 512) return false;
  const prompt = url.slice(PROMPT.length);
  // One value, percent-encoded, with no second one and no fragment.
  if (!/^(?:[\w.~!$'()*+,;:@/?-]|%[\da-f]{2})+$/i.test(prompt)) return false;
  try {
    // Control and format characters, as the iPhone refuses them.
    return !/[\p{Cc}\p{Cf}]/u.test(decodeURIComponent(prompt));
  } catch (error) {
    if (error instanceof URIError) return false;
    throw error;
  }
}
