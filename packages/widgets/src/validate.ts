/**
 * Checks a widget before it is sent or drawn, against what the iPhone can
 * draw (WidgetLimits.swift). It finds every mistake at once, each with its
 * place and something to try, so an AI can fix them in one go.
 */
import { inBrief, JSON_DEPTH, overLimit, utf8Bytes } from "./bounds.ts";
import {
  DOSE_ROWS,
  type FieldKind,
  isRoute,
  readable,
  ROUTE_HINTS,
} from "./catalog.ts";
import { DOSE_WIDTH, doseWidth, neverTogether } from "./covered.ts";
import {
  type Expression,
  ExpressionError,
  parseText,
  parseValue,
  pathsIn,
  SAMPLES,
} from "./expr.ts";
import { ICONS, ICON_NAMES, lucideFor } from "./icons.ts";
import { COLOURS, isColour, TOKENS } from "./palette.ts";
import {
  isList,
  isObject,
  type Json,
  type JsonObject,
  SIZES,
  SPEC_VERSION,
  type WidgetSpec,
} from "./spec.ts";

export const LIMITS = {
  /** Without whitespace: how a widget is sent. */
  bytes: 32 * 1024,
  depth: 12,
  nodes: 128,
  artDepth: 8,
  artNodes: 48,
  rows: 12,
  candidates: 128,
  samples: SAMPLES,
  segments: 128,
} as const;

export interface Problem {
  /** Where it is, such as `root.children[1].color`. */
  path: string;
  /** What is wrong, as one code, such as `unknown_colour`. */
  problem: string;
  /** What was written there. */
  got: Json;
  /** What would work: the nearest names, or how to write it. */
  try?: string | string[];
}

export type Checked =
  | { ok: true; spec: WidgetSpec }
  | { ok: false; errors: Problem[] };

export interface ValidateOptions {
  /** The lists the widget brings itself: `a1c` for `$data.a1c`. */
  data?: readonly string[];
  /** Where a node was written, when it was compiled from a source. */
  written?: WeakMap<object, string>;
}

/** The nearest names first, so a typo's fix leads. */
export function nearest(
  got: string,
  all: Iterable<string>,
  most = 3,
): string[] {
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, at) => at);
    for (const [i, x] of a.split("").entries()) {
      const next = [i + 1];
      for (const [j, y] of b.split("").entries()) {
        next.push(
          Math.min(
            (row[j] ?? 0) + (x === y ? 0 : 1),
            (row[j + 1] ?? 0) + 1,
            (next[j] ?? 0) + 1,
          ),
        );
      }
      row = next;
    }
    return row.at(-1) ?? 0;
  };
  const wanted = got.toLowerCase().slice(0, 64);
  return [...all]
    .map((name) => ({ name, far: distance(wanted, name.toLowerCase()) }))
    .sort((a, b) => a.far - b.far)
    .slice(0, most)
    .map(({ name }) => name);
}

interface Scope {
  /** How many times the node is drawn, at most. */
  copies: number;
  depth: number;
  part: "root" | "art";
  inControl: boolean;
  /** The list this node is a row of. */
  rows?: string;
}

type Check = (value: Json, path: string, walk: Walk, scope: Scope) => void;

const report = (
  walk: Walk,
  path: string,
  problem: string,
  got: Json,
  hint?: string | string[],
) => {
  walk.errors.push({
    path,
    problem,
    got: inBrief(got),
    ...(hint === undefined || hint.length === 0 ? {} : { try: hint }),
  });
};

// MARK: Fields

const typed =
  <T extends Json>(
    name: string,
    is: (value: Json) => value is T,
    then?: (value: T, path: string, walk: Walk, scope: Scope) => void,
  ): Check =>
  (value, path, walk, scope) => {
    if (is(value)) then?.(value, path, walk, scope);
    else report(walk, path, "wrong_type", value, name);
  };

const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number";

const flag = typed(
  "true or false",
  (v): v is boolean => typeof v === "boolean",
);
const text = (
  then: (value: string, path: string, walk: Walk, scope: Scope) => void,
) => typed("text", isString, then);
const number = (low: number, high: number, whole = false) =>
  typed("a number", isNumber, (value, path, walk) => {
    if (
      !(value >= low && value <= high) ||
      (whole && !Number.isInteger(value))
    ) {
      const kind = whole ? "a whole number" : "a number";
      report(
        walk,
        path,
        "out_of_range",
        value,
        `${kind}, ${String(low)} to ${String(high)}`,
      );
    }
  });
const length = (most: number) =>
  text((value, path, walk) => {
    if (value === "" || utf8Bytes(value) > most) {
      report(walk, path, "bad_length", value, `1 to ${String(most)} bytes`);
    }
  });
const oneOf = (problem: string, all: readonly string[]) =>
  text((value, path, walk) => {
    if (!all.includes(value)) report(walk, path, problem, value, [...all]);
  });
const some = (each: Check, most: number, least = 1): Check =>
  typed("a list", isList, (values, path, walk, scope) => {
    if (values.length < least || values.length > most) {
      report(
        walk,
        path,
        "out_of_range",
        values.length,
        `${String(least)} to ${String(most)} of them`,
      );
    }
    values.slice(0, most).forEach((value, at) => {
      each(value, `${path}[${String(at)}]`, walk, scope);
    });
  });

const size = number(0, 512);
const offset = number(-200, 200);
const radius = number(0, 999);
const blur = number(0, 36);
const font = number(1, 96);

const unknownColour = (walk: Walk, path: string, got: string) => {
  const names = walk.written
    ? TOKENS
    : Object.keys(COLOURS).filter((name) => name !== "clear");
  report(walk, path, "unknown_colour", got, [
    ...nearest(got, names, names.length),
    ...(walk.written ? [] : ["#1F7A8C|#5AC8D8"]),
  ]);
};
const colour = text((value, path, walk) => {
  if (!isColour(value)) unknownColour(walk, path, value);
});

/**
 * What the expression can come to, for one that must be a known word: null
 * for anything read from data or a tab, which could be any words at all.
 */
const outcomes = (expression: Expression): (string | null)[] => {
  if (expression.is === "if") {
    return [expression.a, expression.b].flatMap(outcomes);
  }
  if (expression.is === "literal") return [String(expression.value)];
  if (expression.is !== "template") return [null];
  const [only, ...more] = expression.pieces;
  return typeof only === "string" && more.length === 0 ? [only] : [null];
};

/** Parses an expression, and checks every value it reads. */
function expression(
  source: string,
  path: string,
  walk: Walk,
  scope: Scope,
  kind: "value" | "text",
): Expression | null {
  try {
    const parsed = (kind === "value" ? parseValue : parseText)(source);
    for (const name of new Set(pathsIn(parsed))) {
      walk.reads(`$${name}`, path, scope);
    }
    walk.compares(parsed, path);
    return parsed;
  } catch (error) {
    if (!(error instanceof ExpressionError)) throw error;
    report(walk, path, "bad_expression", source, error.message);
    return null;
  }
}

const words = text((value, path, walk, scope) => {
  if (value === "") report(walk, path, "bad_length", value, "some text");
  else expression(value, path, walk, scope, "text");
});
const value = text((source, path, walk, scope) => {
  expression(source, path, walk, scope, "value");
});
/** Words that must be a known name whichever way the expression goes. */
const chosen = (check: (name: string, path: string, walk: Walk) => void) =>
  text((source, path, walk, scope) => {
    const parsed = expression(source, path, walk, scope, "text");
    if (!parsed) return;
    for (const name of outcomes(parsed)) check(name ?? source, path, walk);
  });
const colourText = chosen((name, path, walk) => {
  if (!isColour(name)) unknownColour(walk, path, name);
});
const icon = chosen((name, path, walk) => {
  if (lucideFor(name) !== undefined) return;
  const symbols = Object.values(ICONS).map(({ symbol }) => symbol);
  const known: readonly string[] = walk.written ? ICON_NAMES : symbols;
  report(walk, path, "unknown_icon", name, nearest(name, known, known.length));
});
const listOf = (kind: FieldKind) =>
  text((source, path, walk, scope) => {
    walk.reads(source, path, scope, kind);
  });
const route = text((url, path, walk) => {
  if (!isRoute(url)) {
    report(walk, path, "unknown_route", url, nearest(url, ROUTE_HINTS));
  }
});

/** An object with only these fields. */
const shape = (
  all: Readonly<Record<string, Check>>,
  needs: readonly string[] = [],
): Check =>
  typed("an object", isObject, (object, path, walk, scope) => {
    fieldsOf(object, path, walk, scope, all, needs);
  });

function fieldsOf(
  object: JsonObject,
  path: string,
  walk: Walk,
  scope: Scope,
  all: Readonly<Record<string, Check>>,
  needs: readonly string[],
): void {
  const at = (name: string) => (path === "" ? name : `${path}.${name}`);
  for (const [name, given] of Object.entries(object)) {
    const check = Object.hasOwn(all, name) ? all[name] : undefined;
    if (check) check(given, at(name), walk, scope);
    else {
      report(
        walk,
        at(name),
        "unknown_property",
        given,
        nearest(name, Object.keys(all)),
      );
    }
  }
  for (const name of needs) {
    if (!Object.hasOwn(object, name)) {
      report(walk, at(name), "missing_property", null, `add ${name}`);
    }
  }
}

const fill = shape({
  color: colour,
  colors: some(colour, 8),
  angle: number(-360, 360),
  angular: flag,
  radial: flag,
});

const key = length(64);
const localAction = shape(
  {
    kind: oneOf("unknown_action", ["local"]),
    op: oneOf("unknown_action", ["setTab", "set"]),
    key,
    value: (given, path, walk, scope) => {
      length(64)(given, path, walk, scope);
      if (isString(given)) expression(given, path, walk, scope, "text");
    },
    label: words,
    tint: colour,
  },
  ["kind", "op", "key", "value"],
);
const action: Check = (given, path, walk, scope) => {
  if (isObject(given) && (given["kind"] === "hook" || "payload" in given)) {
    report(
      walk,
      path,
      "health_write",
      given,
      `a button only sets a tab; a doseAction in a forEach over ${DOSE_ROWS} logs a dose`,
    );
    return;
  }
  localAction(given, path, walk, scope);
  if (!isObject(given)) return;
  const { key: name, value: set } = given;
  if (isString(name) && isString(set)) walk.sets(name, set, `${path}.key`);
};

// MARK: Nodes

const node: Check = (given, path, walk, scope) => {
  walk.node(given, path, scope);
};
const nodes: Check = (given, path, walk, scope) => {
  some(node, LIMITS.nodes)(given, path, walk, scope);
};

const WEIGHTS = "ultraLight light regular medium semibold bold heavy black";
const ROLES =
  "largeTitle title title2 title3 headline subheadline body callout footnote caption caption2";
const ANYWHERE =
  "topLeading top topTrailing leading center trailing bottomLeading bottom bottomTrailing";

const weight = oneOf("unknown_weight", WEIGHTS.split(" "));
const align = (all: string) => oneOf("unknown_alignment", all.split(" "));
const box = {
  padding: size,
  paddingH: size,
  paddingV: size,
  width: size,
  height: size,
  flex: flag,
};
const moved = { offsetX: offset, offsetY: offset };
const stack = (alignment: string) => ({
  fields: {
    ...box,
    spacing: size,
    alignment: align(alignment),
    children: nodes,
  },
  needs: ["children"],
});
const design = oneOf("unknown_design", [
  "default",
  "rounded",
  "monospaced",
  "serif",
]);

const NODES: Readonly<
  Record<string, { fields: Readonly<Record<string, Check>>; needs?: string[] }>
> = {
  vstack: stack("leading center trailing"),
  // A row that takes the width (`flex`) is also placed along it.
  hstack: stack("top center bottom leading trailing"),
  zstack: stack(ANYWHERE),
  grid: {
    fields: { columns: number(1, 12, true), spacing: size, children: nodes },
    needs: ["children"],
  },
  card: {
    fields: {
      ...box,
      ...moved,
      alignment: align(ANYWHERE),
      cornerRadius: radius,
      strokeWidth: size,
      shadowRadius: number(0, 24),
      fill,
      stroke: colour,
      child: node,
    },
    needs: ["child"],
  },
  text: {
    fields: {
      content: words,
      role: oneOf("unknown_role", ROLES.split(" ")),
      weight,
      design,
      color: colourText,
      label: words,
      size: font,
      tracking: number(-16, 16),
      lineLimit: number(1, 8, true),
    },
    needs: ["content"],
  },
  badge: {
    fields: {
      text: words,
      icon,
      fill: colourText,
      textColor: colourText,
      cornerRadius: radius,
    },
    needs: ["text"],
  },
  icon: {
    fields: {
      ...moved,
      name: icon,
      decorative: flag,
      variableDraw: flag,
      variableValue: value,
      weight,
      color: colourText,
      secondaryColor: colourText,
      renderingMode: oneOf("unknown_mode", [
        "monochrome",
        "hierarchical",
        "palette",
        "multicolor",
      ]),
      size: font,
    },
    needs: ["name"],
  },
  spacer: { fields: { minLength: size } },
  divider: { fields: { color: colour, opacity: number(0, 1) } },
  shape: {
    fields: {
      ...moved,
      kind: oneOf("unknown_shape", ["circle", "capsule", "rect", "rectangle"]),
      fill,
      stroke: colour,
      trimFrom: number(0, 1),
      trimTo: value,
      cornerRadius: size,
      lineWidth: size,
      width: size,
      height: size,
      blur,
    },
    needs: ["kind"],
  },
  vectorPath: {
    fields: {
      ...moved,
      path: text((path, at, walk) => {
        const wrong = pathProblem(path);
        if (wrong !== null)
          report(walk, at, "bad_path", path.slice(0, 80), wrong);
      }),
      fill,
      stroke: colour,
      lineWidth: size,
      width: size,
      height: size,
      blur,
    },
    needs: ["path"],
  },
  ringGauge: {
    fields: {
      fraction: value,
      colors: some(colour, 8),
      trackColor: colour,
      thickness: size,
      size,
      glow: flag,
      startAngle: number(-360, 360),
      sweep: number(1, 360),
      showMarker: flag,
      markerColor: colour,
      referenceFraction: value,
      referenceColor: colour,
    },
    needs: ["fraction", "colors"],
  },
  progressBar: {
    fields: {
      fraction: value,
      colors: some(colour, 8),
      trackColor: colour,
      height: size,
      cornerRadius: size,
    },
    needs: ["fraction", "colors"],
  },
  sparkChart: {
    fields: {
      series: listOf("list"),
      lowSeries: listOf("list"),
      dates: listOf("list"),
      band: shape({ low: value, high: value }),
      colors: some(colour, 8),
      mode: oneOf("unknown_mode", ["bars", "line", "area", "range"]),
      baseline: oneOf("unknown_mode", ["zero", "auto"]),
      referenceValue: value,
      labelColor: colour,
      quietColor: colour,
      summary: words,
      smooth: flag,
      accentLast: flag,
      height: size,
      spacing: size,
      labels: some(words, LIMITS.samples),
    },
    needs: ["series", "colors"],
  },
  button: { fields: { action, child: node }, needs: ["action", "child"] },
  link: { fields: { url: route, child: node }, needs: ["url", "child"] },
  doseAction: { fields: {} },
  forEach: {
    fields: {
      source: listOf("rows"),
      filter: value,
      sortBy: some(
        shape({ key, direction: oneOf("unknown_direction", ["asc", "desc"]) }, [
          "key",
        ]),
        4,
      ),
      limit: number(1, LIMITS.candidates, true),
      pageSize: number(1, LIMITS.rows, true),
      pageExpr: value,
      pageKey: key,
      emptyText: words,
      overflowFilter: value,
      overflowURL: route,
      spacing: size,
      child: node,
    },
    needs: ["source", "child"],
  },
  when: { fields: { expr: value, child: node }, needs: ["expr", "child"] },
};

export const NODE_NAMES = Object.keys(NODES);
/** Why a path can't be drawn, or null. */
function pathProblem(path: string): string | null {
  if (utf8Bytes(path) > 4096) return "at most 4096 bytes";
  const points: Readonly<Record<string, number>> = {
    M: 2,
    L: 2,
    Q: 4,
    C: 6,
    Z: 0,
  };
  const parts = path.split(/[ \t\r\n,]+/).filter((part) => part !== "");
  const use =
    "M, L, Q, C and Z with spaces between: M 0 100 L 50 20 L 100 100 Z";
  let count = 0;
  for (let at = 0; at < parts.length;) {
    const command = parts[at] ?? "";
    const wanted = Object.hasOwn(points, command) ? points[command] : undefined;
    if (wanted === undefined || (count === 0 && command !== "M")) return use;
    const numbers = parts.slice(at + 1, at + 1 + wanted);
    if (
      numbers.length < wanted ||
      !numbers.every(
        (part) =>
          /^-?(\d+\.?\d*|\.\d+)$/.test(part) && Number.isFinite(Number(part)),
      )
    ) {
      return `${command} takes ${String(wanted)} numbers`;
    }
    at += 1 + wanted;
    count += 1;
  }
  if (count > LIMITS.segments)
    return `at most ${String(LIMITS.segments)} commands`;
  return count >= 2 ? null : use;
}

// MARK: The walk

class Walk {
  readonly errors: Problem[] = [];
  readonly written: WeakMap<object, string> | undefined;
  readonly #data: readonly string[];
  readonly #state: ReadonlySet<string>;
  readonly #count = { root: 0, art: 0 };
  readonly #tooDeep = new Set<string>();
  #hasDose = false;
  /** The parts around the one being looked at, from the outside in. */
  readonly #around: { node: JsonObject; path: string }[] = [];
  /** The places in each pile whose doses were looked at. */
  readonly #piles = new Map<JsonObject, Set<number>>();
  /** Parts moved from where they stand, which could land on a dose. */
  readonly #moved: string[] = [];
  /** The values each tab's buttons set, and those the design compares it to. */
  readonly #choices = new Map<string, Set<string>>();
  readonly #pages = new Set<string>();
  readonly #compared: { path: string; key: string; value: string }[] = [];
  readonly #local: { path: string; key: string; value?: string }[] = [];

  constructor(state: ReadonlySet<string>, options: ValidateOptions) {
    this.#state = state;
    this.#data = options.data ?? [];
    this.written = options.written;
  }

  node(given: Json, at: string, scope: Scope): void {
    if (!isObject(given)) {
      report(this, at, "wrong_type", given, `an object with a type`);
      return;
    }
    const path = this.written?.get(given) ?? at;
    const most = scope.part === "art" ? LIMITS.artDepth : LIMITS.depth;
    if (scope.depth > most) {
      // What is deeper isn't looked at; its neighbours still are.
      if (!this.#tooDeep.has(scope.part)) {
        this.#tooDeep.add(scope.part);
        const levels = `at most ${String(most)} levels`;
        report(this, path, "too_deep", scope.depth, levels);
      }
      return;
    }
    const type = given["type"];
    const kind =
      isString(type) && Object.hasOwn(NODES, type) ? NODES[type] : undefined;
    if (!kind || !isString(type)) {
      report(
        this,
        `${path}.type`,
        type === undefined ? "missing_property" : "unknown_node",
        type ?? null,
        nearest(isString(type) ? type : "", NODE_NAMES),
      );
      return;
    }
    this.#count[scope.part] += scope.copies * this.#cost(given, type);
    this.#placed(given, type, path, scope);
    const { type: _, ...own } = given;
    this.#around.push({ node: given, path });
    fieldsOf(
      own,
      path,
      this,
      this.#inside(given, type, scope),
      kind.fields,
      kind.needs ?? [],
    );
    this.#around.pop();
  }

  /** A list's arrows and a chart's labels are drawn as nodes too. */
  #cost(given: JsonObject, type: string): number {
    if (type === "forEach") {
      return (
        1 +
        (given["pageKey"] === undefined ? 0 : 3) +
        (given["overflowURL"] === undefined ? 0 : 1)
      );
    }
    const labels = type === "sparkChart" ? given["labels"] : undefined;
    return 1 + (isList(labels) ? labels.length : 0);
  }

  #inside(given: JsonObject, type: string, scope: Scope): Scope {
    const inside = { ...scope, depth: scope.depth + 1 };
    if (type === "button" || type === "link") inside.inControl = true;
    if (type === "forEach") {
      const most = (name: string) => {
        const cut = given[name];
        return isNumber(cut) && cut >= 1 ? cut : LIMITS.rows;
      };
      inside.copies *= Math.min(LIMITS.rows, most("limit"), most("pageSize"));
      const source = given["source"];
      if (isString(source)) inside.rows = source;
    }
    return inside;
  }

  /** Where a node may stand. */
  #placed(given: JsonObject, type: string, path: string, scope: Scope): void {
    const presses = ["button", "link", "doseAction"].includes(type);
    if (scope.part === "art" && (presses || type === "forEach")) {
      report(this, path, "not_in_art", type, "art only draws; put it in root");
    } else if (presses && scope.inControl) {
      report(
        this,
        path,
        "nested_control",
        type,
        "take it out of the button or link around it",
      );
    }
    if (scope.part === "root") {
      const { offsetX = 0, offsetY = 0 } = given;
      if (offsetX !== 0 || offsetY !== 0) this.#moved.push(path);
      if (type === "doseAction") this.#dose(path);
    }
    if (type === "doseAction" && scope.rows !== DOSE_ROWS) {
      report(
        this,
        path,
        "misplaced_dose",
        type,
        `put it in a forEach with source ${DOSE_ROWS}`,
      );
    }
    if (type === "forEach") {
      const pageKey = given["pageKey"];
      if (isString(pageKey)) this.#pages.add(pageKey);
      if (pageKey !== undefined && given["pageSize"] === undefined) {
        report(
          this,
          `${path}.pageSize`,
          "missing_property",
          null,
          "add pageSize, the rows on a page",
        );
      }
      if (
        scope.inControl &&
        (pageKey !== undefined || given["overflowURL"] !== undefined)
      ) {
        report(
          this,
          path,
          "nested_control",
          type,
          "a list that turns pages can't be inside a button or link",
        );
      }
    }
    if (type === "sparkChart") {
      const { mode } = given;
      if (mode === "bars" && given["baseline"] === "auto") {
        report(
          this,
          `${path}.baseline`,
          "cut_bars",
          "auto",
          "bars start at zero; use a line for a close-up",
        );
      }
      if ((mode === "range") !== (given["lowSeries"] !== undefined)) {
        report(
          this,
          `${path}.lowSeries`,
          "missing_property",
          given["lowSeries"] ?? null,
          "lowSeries and mode range go together",
        );
      }
    }
  }

  /** A dose has its room, and nothing is later in a pile around it. */
  #dose(path: string): void {
    this.#hasDose = true;
    const around = this.#around.map(({ node }) => node);
    if (doseWidth(around) < DOSE_WIDTH) {
      report(
        this,
        path,
        "narrow_dose",
        "doseAction",
        `a dose needs ${String(DOSE_WIDTH)} points across for its time, name and button; put it below what is beside it, or give that a width`,
      );
    }
    for (const [at, { node, path: pile }] of this.#around.entries()) {
      const { type, children } = node;
      const dose = around[at + 1];
      if (type !== "zstack" || !isList(children) || dose === undefined)
        continue;
      const place = children.indexOf(dose);
      // Once is enough, however many doses are there. By the part itself: a
      // def used twice has one path, and its conditions may differ.
      const seen = this.#piles.get(node) ?? new Set();
      if (seen.has(place)) continue;
      this.#piles.set(node, seen.add(place));
      for (const [later, each] of children.slice(0, LIMITS.nodes).entries()) {
        const own = isObject(each) ? this.written?.get(each) : undefined;
        const over = own ?? `${pile}.children[${String(later)}]`;
        if (later <= place || neverTogether(dose, each, LIMITS.depth)) continue;
        report(
          this,
          over,
          "covers_dose",
          isObject(each) ? (each["type"] ?? null) : each,
          "put it before the doses or beside them, or in a when that is never true together with theirs",
        );
      }
    }
  }

  reads(
    path: string,
    at: string,
    scope: Scope,
    kind: FieldKind = "value",
  ): void {
    // A tab is one word, never a list.
    if (path.startsWith("$local.") && kind === "value") {
      this.#local.push({ path: at, key: path.slice(7) });
      return;
    }
    if (path === "$page.size" && at.endsWith(".pageExpr")) return;
    const known = readable(this.#data, scope.rows);
    const found = known.get(path);
    if (found === kind) return;
    const same = [...known]
      .filter(([, is]) => is === kind)
      .map(([name]) => name);
    report(
      this,
      at,
      found === undefined
        ? "unknown_data"
        : kind === "value"
          ? "not_one_value"
          : "not_a_list",
      path,
      nearest(path, same),
    );
  }

  sets(name: string, given: string, path: string): void {
    this.#local.push({ path, key: name });
    this.#choices.set(name, (this.#choices.get(name) ?? new Set()).add(given));
  }

  /** Notes each `$local.tab == 'steps'`, to check the tab exists. */
  compares(of: Expression, path: string): void {
    if (of.is === "compare") {
      for (const [a, b] of [
        [of.a, of.b],
        [of.b, of.a],
      ] as const) {
        if (
          a.is === "path" &&
          a.path.startsWith("local.") &&
          b.is === "literal"
        ) {
          this.#compared.push({
            path,
            key: a.path.slice(6),
            value: String(b.value),
          });
        }
      }
    }
    if (of.is === "not") this.compares(of.of, path);
    if (of.is === "if") this.compares(of.test, path);
    if ("a" in of) {
      this.compares(of.a, path);
      this.compares(of.b, path);
    }
  }

  /** What only the whole widget can tell. */
  finish(state: JsonObject): void {
    for (const { path, key: name } of this.#local) {
      if (this.#state.has(name) || this.#pages.has(name)) continue;
      report(this, path, "unknown_tab_key", name, [
        ...nearest(name, [...this.#state, ...this.#pages]),
        `add "${name}" to defaultLocalState`,
      ]);
    }
    const first = Object.entries(state).flatMap(([name, given]) =>
      isString(given)
        ? [{ path: `defaultLocalState.${name}`, key: name, value: given }]
        : [],
    );
    for (const { path, key: name, value: given } of [
      ...first,
      ...this.#compared,
    ]) {
      const choices = this.#choices.get(name);
      if (
        choices &&
        !choices.has(given) &&
        ![...choices].some((each) => each.includes("$"))
      ) {
        report(
          this,
          path,
          "unknown_tab",
          given,
          nearest(given, choices, choices.size),
        );
      }
    }
    for (const path of this.#hasDose ? this.#moved : []) {
      report(
        this,
        path,
        "covers_dose",
        "offset",
        "nothing is moved in a root with doses; art goes in backgroundArt",
      );
    }
    const parts = [
      ["root", this.#count.root, LIMITS.nodes],
      ["backgroundArt", this.#count.art, LIMITS.artNodes],
    ] as const;
    for (const [path, count, most] of parts) {
      if (count > most) {
        report(
          this,
          path,
          "too_many_nodes",
          count,
          `at most ${String(most)}, with a list's rows counted at its fullest`,
        );
      }
    }
  }
}

const top =
  (part: Scope["part"]): Check =>
  (given, path, walk) => {
    walk.node(given, path, { copies: 1, depth: 1, part, inControl: false });
  };

const SPEC: Readonly<Record<string, Check>> = {
  v: number(1, SPEC_VERSION, true),
  sizes: some(oneOf("unknown_size", Object.keys(SIZES)), 3),
  id: text((id, path, walk, scope) => {
    length(64)(id, path, walk, scope);
    if (id === "unavailable") report(walk, path, "reserved", id, "another id");
  }),
  title: length(100),
  widgetURL: route,
  defaultLocalState: typed("an object", isObject, (state, path, walk) => {
    const all = Object.entries(state);
    if (all.length > 8)
      report(walk, path, "out_of_range", all.length, "at most 8");
    for (const [name, given] of all) {
      if (
        !isString(given) ||
        name === "" ||
        utf8Bytes(name) > 64 ||
        utf8Bytes(given) > 64
      ) {
        report(
          walk,
          `${path}.${name}`,
          "wrong_type",
          given,
          "text of at most 64 bytes",
        );
      }
    }
  }),
  background: fill,
  backgroundArt: top("art"),
  root: top("root"),
};

/** Every mistake in a widget's JSON, or the widget. */
export function validateRuntimeSpec(
  given: unknown,
  options: ValidateOptions = {},
): Checked {
  if (!isObject(given)) {
    return {
      ok: false,
      errors: [
        {
          path: "",
          problem: "wrong_type",
          got: null,
          try: "an object with id, title and root",
        },
      ],
    };
  }
  const state = given["defaultLocalState"];
  const local = isObject(state) ? state : {};
  const walk = new Walk(new Set(Object.keys(local)), options);
  const scope: Scope = { copies: 1, depth: 0, part: "root", inControl: false };
  fieldsOf(given, "", walk, scope, SPEC, ["id", "title", "root"]);
  walk.finish(local);
  // Written out to be measured only when that can end. No field goes this
  // deep, so what does is already a mistake above.
  const over = overLimit(given, JSON_DEPTH, LIMITS.bytes);
  const bytes = over === null ? utf8Bytes(JSON.stringify(given)) : null;
  if (over === "large" || (bytes ?? 0) > LIMITS.bytes) {
    report(
      walk,
      "",
      "too_large",
      bytes,
      `at most ${String(LIMITS.bytes)} bytes without whitespace`,
    );
  }
  // Every field was checked above, so the JSON is a widget.
  return walk.errors.length === 0
    ? { ok: true, spec: given as unknown as WidgetSpec }
    : { ok: false, errors: walk.errors };
}
