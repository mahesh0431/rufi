/**
 * Ready-made parts an author names in one line. Each is made of the plain
 * nodes anyone may write, so a recipe is a start and never a fence.
 */
import { JSON_DEPTH } from "./bounds.ts";
import {
  isMetric,
  type Metric,
  METRIC_NAMES,
  METRICS,
  type MetricName,
  metricURL,
} from "./catalog.ts";
import { symbolFor } from "./icons.ts";
import { type Palette, WORLDS } from "./palette.ts";
import {
  isList,
  isObject,
  type Json,
  type JsonObject,
  type TextNode,
  type WidgetNode,
} from "./spec.ts";

/** What a recipe can ask of the compiler. */
export interface Kitchen {
  minimal: boolean;
  /** The lists the widget brings itself. */
  data: readonly string[];
  /** Metrics by the tab key that chooses between them. */
  tabs: Map<string, readonly MetricName[]>;
  wrong(field: string, problem: string, got: Json, hint?: string[]): void;
  /** The names nearest to a mistake. */
  near(got: Json, all: readonly string[]): string[];
}

type Recipe = (given: JsonObject, kitchen: Kitchen) => WidgetNode;

const TYPE = {
  reading: { size: 20, weight: "bold", design: "rounded" },
  title: { size: 14, weight: "semibold" },
  note: { size: 11, weight: "medium", design: "rounded" },
} as const;
type TypeToken = keyof typeof TYPE;
export const TYPE_TOKENS = Object.keys(TYPE);

/** A text style by its name, in a palette's ink. */
export const textStyle = (name: string, palette: Palette) => {
  if (name !== "reading" && name !== "title" && name !== "note") return null;
  return {
    ...TYPE[name],
    color: name === "note" ? palette.quiet : palette.ink,
  };
};

const say = (
  content: string,
  style: TypeToken,
  color: string,
  more: Partial<TextNode> = {},
): TextNode => ({ type: "text", content, ...TYPE[style], color, ...more });

const icon = (name: string, size: number, color: string): WidgetNode => ({
  type: "icon",
  name: symbolFor(name) ?? name,
  size,
  color,
  decorative: true,
});

const when = (expr: string, child: WidgetNode): WidgetNode => ({
  type: "when",
  expr,
  child,
});

/** Only these fields, so a typo is found and not ignored. */
function only(given: JsonObject, fields: string[], kitchen: Kitchen): void {
  for (const [name, value] of Object.entries(given)) {
    if (name !== "type" && !fields.includes(name)) {
      kitchen.wrong(
        name,
        "unknown_property",
        value,
        kitchen.near(name, fields),
      );
    }
  }
}

function metricsOf(
  given: JsonObject,
  kitchen: Kitchen,
  otherwise: readonly MetricName[] = METRIC_NAMES,
): MetricName[] {
  const named = given["metrics"];
  if (named === undefined) return [...otherwise];
  if (!isList(named) || named.length === 0) {
    kitchen.wrong("metrics", "wrong_type", named, [...METRIC_NAMES]);
    return [];
  }
  return named.filter((name: Json, at): name is MetricName => {
    if (isMetric(name)) return true;
    kitchen.wrong(
      `metrics[${String(at)}]`,
      "unknown_metric",
      name,
      kitchen.near(name, METRIC_NAMES),
    );
    return false;
  });
}

function wordOf(
  given: JsonObject,
  field: string,
  kitchen: Kitchen,
): string | undefined {
  const word = given[field];
  if (word === undefined || typeof word === "string") return word;
  kitchen.wrong(field, "wrong_type", word, ["text"]);
  return undefined;
}

/** A reading, or a dash where there is none. */
const reading = ({ has, value }: Metric) => `if(exists(${has}), ${value}, '—')`;

const LETTERS = Array.from(
  { length: 7 },
  (_, day) => `$signals.today.weekday${String(day)}`,
);

/** A row of tabs, one per signal, the chosen one in its colour. */
const metricTabs: Recipe = (given, kitchen) => {
  only(given, ["key", "metrics"], kitchen);
  const key = wordOf(given, "key", kitchen) ?? "tab";
  const metrics = metricsOf(given, kitchen);
  kitchen.tabs.set(key, metrics);
  return {
    type: "grid",
    columns: Math.max(1, metrics.length),
    children: metrics.map((metric): WidgetNode => {
      const { label, short } = METRICS[metric];
      const palette = WORLDS[metric];
      const chosen = `$local.${key} == '${metric}'`;
      const on = kitchen.minimal ? palette.tint : "#FFFFFF";
      const off = kitchen.minimal ? WORLDS.plain.quiet : "#25303A|#E2E8F0";
      return {
        type: "button",
        action: {
          kind: "local",
          op: "setTab",
          key,
          value: metric,
          // Both, so the tab can also be asked for by what it shows.
          label: label === short ? label : `${label}, ${short}`,
        },
        child: {
          type: "zstack",
          height: 24,
          flex: true,
          children: [
            ...(kitchen.minimal
              ? []
              : [
                  when(chosen, {
                    type: "shape",
                    kind: "capsule",
                    fill: { color: palette.selected },
                  }),
                ]),
            {
              type: "text",
              content: short,
              size: 11.5,
              weight: "semibold",
              color: `if(${chosen}, '${on}', '${off}')`,
            },
          ],
        },
      };
    }),
  };
};

function week(metric: MetricName, minimal: boolean): WidgetNode {
  const about: Metric = METRICS[metric];
  const palette: Palette = WORLDS[metric];
  const name = `$signals.today.${about.name}`;
  const ink = minimal ? WORLDS.plain.ink : palette.ink;
  const quiet = minimal ? WORLDS.plain.quiet : palette.quiet;
  const bars = about.mark === "bars";
  const body: WidgetNode = {
    type: "vstack",
    spacing: 5,
    alignment: "leading",
    children: [
      {
        type: "hstack",
        children: [
          icon(about.icon, 14, palette.tint),
          say(reading(about), "reading", ink),
          // An earlier day's reading says its day, not a difference.
          when(
            `exists(${name}Day) || exists(${name}DeltaText)`,
            say(
              `if(exists(${name}Day), ${name}Day, ${name}DeltaText)`,
              "note",
              quiet,
              { size: 11.5 },
            ),
          ),
          { type: "spacer" },
          say(
            `if(exists(${about.hasAverage}), ${about.average}, '')`,
            "note",
            quiet,
          ),
        ],
      },
      {
        type: "sparkChart",
        series: `${name}Week`,
        colors: bars ? [palette.tint] : [...palette.curve],
        quietColor: palette.past,
        mode: about.mark,
        baseline: bars ? "zero" : "auto",
        referenceValue: about.averageValue,
        accentLast: true,
        ...(bars ? { spacing: 8 } : { smooth: true }),
        labels: LETTERS,
        labelColor: ink,
        summary: `if(exists(${about.has}), 7-day ${about.label} · latest ${about.value}, 7-day ${about.label} · no readings)`,
      },
    ],
  };
  return {
    type: "link",
    url: metricURL(metric),
    child: minimal
      ? { ...body, flex: true }
      : {
          type: "card",
          flex: true,
          paddingH: 12,
          paddingV: 8,
          cornerRadius: 12,
          fill: { color: palette.surface },
          stroke: palette.line,
          child: body,
        },
  };
}

/** One signal's reading, average and last seven days. */
const metricWeek: Recipe = (given, kitchen) => {
  only(given, ["metric", "selected", "metrics"], kitchen);
  const one = given["metric"];
  if (one !== undefined) {
    if (isMetric(one)) return week(one, kitchen.minimal);
    kitchen.wrong(
      "metric",
      "unknown_metric",
      one,
      kitchen.near(one, METRIC_NAMES),
    );
    return { type: "spacer" };
  }
  const key = wordOf(given, "selected", kitchen);
  if (key === undefined) {
    kitchen.wrong("metric", "missing_property", null, [
      "add metric for one signal, or selected with a tab's key",
    ]);
    return { type: "spacer" };
  }
  return {
    type: "vstack",
    spacing: 0,
    children: metricsOf(given, kitchen, kitchen.tabs.get(key)).map((metric) =>
      when(`$local.${key} == '${metric}'`, week(metric, kitchen.minimal)),
    ),
  };
};

/** Small words straight on a scene's land, dark enough on every hue. */
const ON_LAND = "#28313A|#DCE4EA";

/** Signals side by side, each with its latest reading. */
const metricRow: Recipe = (given, kitchen) => {
  only(given, ["metrics", "except"], kitchen);
  const except = wordOf(given, "except", kitchen);
  const known = except === undefined ? undefined : kitchen.tabs.get(except);
  return {
    type: "hstack",
    spacing: 10,
    paddingH: kitchen.minimal ? 0 : 12,
    paddingV: 4,
    children: metricsOf(given, kitchen, known).map((metric): WidgetNode => {
      const about = METRICS[metric];
      const palette = WORLDS[metric];
      const day = `signals.today.${about.name}Day`;
      const part: WidgetNode = {
        type: "link",
        url: metricURL(metric),
        child: {
          type: "vstack",
          alignment: "leading",
          spacing: 2,
          flex: true,
          children: [
            say(
              `if(exists($${day}), ${about.short} · \${${day}}, ${about.short})`,
              "note",
              kitchen.minimal ? palette.tint : ON_LAND,
              { weight: "semibold" },
            ),
            say(reading(about), "reading", WORLDS.plain.ink, { size: 16 }),
          ],
        },
      };
      return except === undefined
        ? part
        : when(`$local.${except} != '${metric}'`, part);
    }),
  };
};

/** A lab test over time: the printed values by date, on the printed range. */
const labTrendCard: Recipe = (given, kitchen) => {
  only(given, ["data", "title"], kitchen);
  const name = wordOf(given, "data", kitchen);
  if (name === undefined || !kitchen.data.includes(name)) {
    kitchen.wrong("data", "unknown_data", name ?? null, [
      ...kitchen.near(name ?? "", kitchen.data),
      `add "${name ?? "name"}" to the widget's data`,
    ]);
    return { type: "spacer" };
  }
  const title = wordOf(given, "title", kitchen) ?? name;
  const from = `$data.${name}`;
  const { minimal } = kitchen;
  const palette: Palette = minimal
    ? { ...WORLDS.plain, tint: WORLDS.lab.tint, curve: WORLDS.lab.curve }
    : WORLDS.lab;
  const heading: WidgetNode = {
    type: "hstack",
    spacing: 5,
    children: [
      icon("lab", 12, palette.tint),
      say(title, "title", palette.ink, { size: 13 }),
    ],
  };
  const day = say(`${from}.day`, "note", palette.quiet);
  const latest = (size: number) =>
    say(`${from}.text`, "reading", palette.ink, { size });
  const range = (content: string) =>
    when(`exists(${from}.range)`, say(content, "note", palette.quiet));
  const chart: WidgetNode = {
    type: "sparkChart",
    series: `${from}.values`,
    dates: `${from}.dates`,
    band: { low: `${from}.low`, high: `${from}.high` },
    colors: [...palette.curve],
    mode: "line",
    baseline: "auto",
    accentLast: true,
    labelColor: palette.quiet,
    summary: `${title} over time, latest \${data.${name}.text} on \${data.${name}.day}`,
  };
  const panel = (child: WidgetNode): WidgetNode =>
    minimal
      ? child
      : {
          type: "card",
          flex: true,
          paddingH: 10,
          paddingV: 9,
          cornerRadius: 12,
          fill: { color: palette.surface },
          stroke: palette.line,
          child,
        };
  const spread = (...children: WidgetNode[]): WidgetNode => {
    const [first, ...rest] = children;
    return {
      type: "hstack",
      children: [...(first ? [first] : []), { type: "spacer" }, ...rest],
    };
  };
  return when(`exists(${from}.text)`, {
    type: "vstack",
    spacing: 0,
    children: [
      when("$small", {
        type: "vstack",
        spacing: 3,
        alignment: "leading",
        children: [
          spread(heading, day),
          latest(27),
          range(`Range \${data.${name}.range}`),
          chart,
        ],
      }),
      when("$medium", {
        type: "hstack",
        spacing: 12,
        children: [
          {
            type: "vstack",
            spacing: 2,
            alignment: "leading",
            width: 100,
            children: [
              heading,
              { type: "spacer", minLength: 0 },
              latest(31),
              day,
              { type: "spacer", minLength: 0 },
              range("Printed range"),
              when(
                `exists(${from}.range)`,
                say(`${from}.range`, "note", palette.ink, {
                  weight: "semibold",
                }),
              ),
            ],
          },
          panel(chart),
        ],
      }),
      when("$large", {
        type: "vstack",
        spacing: 9,
        alignment: "leading",
        children: [
          spread(heading, day),
          spread(latest(34), range(`Printed range \${data.${name}.range}`)),
          panel(chart),
          {
            type: "forEach",
            source: `${from}.items`,
            // The latest is above; these are the ones before it.
            filter: "!$item.latest",
            limit: 3,
            overflowFilter: "false",
            spacing: 7,
            child: {
              type: "hstack",
              paddingH: minimal ? 0 : 10,
              children: [
                say("$item.day", "note", palette.quiet, { size: 12 }),
                { type: "spacer" },
                say("$item.text", "note", palette.ink, {
                  size: 13,
                  weight: "semibold",
                }),
              ],
            },
          },
        ],
      }),
    ],
  });
};

export const RECIPES: Readonly<Record<string, Recipe>> = {
  metricTabs,
  metricWeek,
  metricRow,
  labTrendCard,
};
export const RECIPE_NAMES = Object.keys(RECIPES);

/** The keys of every tab row in a source, so order doesn't matter. */
export function tabsIn(given: Json): Map<string, readonly MetricName[]> {
  const found = new Map<string, readonly MetricName[]>();
  const look = (value: Json, level: number) => {
    if (level > JSON_DEPTH) return;
    const inside = (each: Json) => {
      look(each, level + 1);
    };
    if (isList(value)) value.forEach(inside);
    if (!isObject(value)) return;
    if (value["type"] === "metricTabs") {
      const { key, metrics } = value;
      found.set(
        typeof key === "string" ? key : "tab",
        isList(metrics) ? metrics.filter(isMetric) : METRIC_NAMES,
      );
    }
    Object.values(value).forEach(inside);
  };
  look(given, 0);
  return found;
}
