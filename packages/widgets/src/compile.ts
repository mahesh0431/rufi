/**
 * Turns the short source an AI writes into the widget's full JSON. The same
 * source always gives the same widget, and every mistake comes back at once,
 * at its place in the source.
 *
 * A source has `id`, `title` and `root`, and may have `widgetURL`, `sizes`,
 * `look`, `data`, `defs` and `defaultLocalState`. `root` is a node, or a list
 * to stack. A node is a recipe (`metricWeek`), one of the author's own `defs`,
 * or a plain node with Rufi's names in place of raw values:
 *
 * - colours: `tint`, `ink`, `quiet`, `surface`, `line`, `accent`, `past`;
 *   `sleep.tint` for another signal's, `tint/20` for a wash of it
 * - text styles: `"style": "reading" | "title" | "note"`
 * - icons: `steps`, `sleep`, `heart`, …
 *
 * A def is a node with `@name` where its parts go: `"defs": { "stat": { …,
 * "content": "@value" } }`, used as `{ "type": "stat", "value": "…" }`.
 */
import { inBrief, JSON_DEPTH } from "./bounds.ts";
import { METRIC_NAMES, type MetricName } from "./catalog.ts";
import { symbolFor } from "./icons.ts";
import { scene, sky } from "./look.ts";
import {
  colourFor,
  isWorld,
  type Palette,
  TOKENS,
  type World,
  WORLD_NAMES,
  WORLDS,
} from "./palette.ts";
import {
  type Kitchen,
  RECIPE_NAMES,
  RECIPES,
  tabsIn,
  textStyle,
  TYPE_TOKENS,
} from "./recipes.ts";
import {
  isList,
  isObject,
  type Json,
  type JsonObject,
  SIZES,
  SPEC_VERSION,
  type WidgetNode,
  type WidgetSpec,
} from "./spec.ts";
import {
  LIMITS,
  nearest,
  NODE_NAMES,
  type Problem,
  validateRuntimeSpec,
} from "./validate.ts";

export type Compiled =
  | {
      ok: true;
      spec: WidgetSpec;
      /** The lists to fill before drawing it: `a1c` for `$data.a1c`. */
      data: string[];
    }
  | { ok: false; errors: Problem[] };

const FIELDS = [
  "id",
  "title",
  "widgetURL",
  "sizes",
  "look",
  "data",
  "defs",
  "defaultLocalState",
  "root",
];

const COLOUR_FIELDS = new Set([
  "color",
  "colors",
  "stroke",
  "trackColor",
  "markerColor",
  "referenceColor",
  "labelColor",
  "quietColor",
  "secondaryColor",
  "textColor",
  "tint",
]);

/** The nodes Rufi writes are plain JSON; their types only say more. */
const json = (node: object) => node as JsonObject;

/** A deeper use of defs inside defs is a loop, or as good as one. */
const DEF_DEPTH = 6;
/** Nodes made before stopping: enough past the limit to find every mistake. */
const MOST_NODES = LIMITS.nodes * 4;
/** Characters a def's parts add to one text: past what any text may have. */
const PART_ROOM = 4097;

/** A part by its name, and never what every JavaScript object has. */
const part = (given: JsonObject, name: string): Json | undefined =>
  Object.hasOwn(given, name) ? given[name] : undefined;

class Compiler implements Kitchen {
  readonly errors: Problem[] = [];
  readonly written = new WeakMap<object, string>();
  readonly minimal: boolean;
  readonly world: World;
  readonly data: string[];
  readonly tabs: Map<string, readonly MetricName[]>;
  readonly #defs: JsonObject;
  readonly #names: string[];
  #at = "";
  #made = 0;

  constructor(source: JsonObject) {
    const look = this.#object(source, "look");
    for (const name of Object.keys(look)) {
      if (name !== "style" && name !== "world") {
        this.#report(`look.${name}`, "unknown_property", look[name] ?? null, [
          "style",
          "world",
        ]);
      }
    }
    const { style = "visual", world = "plain" } = look;
    if (style !== "visual" && style !== "minimal") {
      this.#report("look.style", "unknown_style", style, ["visual", "minimal"]);
    }
    this.minimal = style === "minimal";
    this.tabs = tabsIn([source["root"] ?? null, source["defs"] ?? null]);
    this.world = isWorld(world) ? world : "plain";
    if (!isWorld(world) && this.#tabOf(world) === undefined) {
      this.#report("look.world", "unknown_world", world, [
        ...this.near(world, WORLD_NAMES),
        "$local.tab to follow a tab",
      ]);
    }
    this.data = this.#lists(source["data"]);
    this.#defs = this.#object(source, "defs");
    this.#names = [...RECIPE_NAMES, ...NODE_NAMES, ...Object.keys(this.#defs)];
    for (const name of Object.keys(this.#defs)) {
      if (RECIPE_NAMES.includes(name) || NODE_NAMES.includes(name)) {
        this.#report(`defs.${name}`, "name_taken", name, ["another name"]);
      }
    }
  }

  /** The widget's JSON, right or not: the validator has the last word. */
  widget(source: JsonObject): JsonObject {
    for (const [name, given] of Object.entries(source)) {
      if (!FIELDS.includes(name)) {
        this.#report(name, "unknown_property", given, this.near(name, FIELDS));
      }
    }
    const given = source["root"];
    const root: Json | undefined = isList(given)
      ? {
          type: "vstack",
          spacing: 9,
          alignment: "leading",
          children: given.map((each: Json, at) =>
            this.#node(each, `root[${String(at)}]`, [], 2),
          ),
        }
      : given === undefined
        ? undefined
        : this.#node(given, "root", [], 1);
    const state = source["defaultLocalState"];
    const first = [...this.tabs].flatMap(([key, [metric]]) =>
      metric === undefined ? [] : [[key, metric] as const],
    );
    const local =
      state === undefined || isObject(state)
        ? { ...Object.fromEntries(first), ...state }
        : state;
    const carried = ["id", "title", "widgetURL"].flatMap((name) =>
      source[name] === undefined ? [] : [[name, source[name]] as const],
    );
    return {
      v: SPEC_VERSION,
      sizes: source["sizes"] ?? Object.keys(SIZES),
      ...Object.fromEntries(carried),
      ...(isObject(local) && Object.keys(local).length === 0
        ? {}
        : { defaultLocalState: local }),
      ...this.#behind(source),
      ...(root === undefined ? {} : { root }),
    };
  }

  // MARK: For recipes

  wrong(field: string, problem: string, got: Json, hint?: string[]): void {
    this.#report(`${this.#at}.${field}`, problem, got, hint);
  }

  near(got: Json, all: readonly string[]): string[] {
    return nearest(typeof got === "string" ? got : "", all, 4);
  }

  // MARK: Parts of the source

  #report(path: string, problem: string, got: Json, hint: string[] = []): void {
    this.errors.push({
      path,
      problem,
      got: inBrief(got),
      ...(hint.length > 0 ? { try: hint } : {}),
    });
  }

  #object(source: JsonObject, name: string): JsonObject {
    const given = source[name];
    if (given === undefined || isObject(given)) return given ?? {};
    this.#report(name, "wrong_type", given, ["an object"]);
    return {};
  }

  #lists(given: Json | undefined): string[] {
    if (given === undefined) return [];
    if (!isList(given)) {
      this.#report("data", "wrong_type", given, [
        'a list of names, such as ["a1c"]',
      ]);
      return [];
    }
    return given.filter((name: Json, at): name is string => {
      const good = typeof name === "string" && /^[a-z]\w{0,31}$/i.test(name);
      if (!good) {
        this.#report(`data[${String(at)}]`, "bad_name", name, [
          "a short name such as a1c",
        ]);
      }
      return good;
    });
  }

  /** The metrics behind `$local.tab`, when a look follows a tab. */
  #tabOf(
    world: Json,
  ): { key: string; metrics: readonly MetricName[] } | undefined {
    const key =
      typeof world === "string"
        ? /^\$local\.(\w+)$/.exec(world)?.[1]
        : undefined;
    return key === undefined
      ? undefined
      : { key, metrics: this.tabs.get(key) ?? METRIC_NAMES };
  }

  #behind(source: JsonObject): JsonObject {
    if (this.minimal) return { background: { color: "surface" } };
    const look = source["look"];
    const tab = this.#tabOf(isObject(look) ? (look["world"] ?? null) : null);
    const single = tab === undefined;
    const children: WidgetNode[] = single
      ? scene(this.world, true)
      : tab.metrics.map((metric) => ({
          type: "when",
          expr: `$local.${tab.key} == '${metric}'`,
          child: {
            type: "zstack",
            children: [
              {
                type: "shape",
                kind: "rect",
                cornerRadius: 0,
                fill: sky(metric),
              },
              ...scene(metric, false),
            ],
          },
        }));
    const art: WidgetNode = { type: "zstack", children };
    for (const node of [art, ...children]) this.written.set(node, "look.world");
    const background = sky(single ? this.world : (tab.metrics[0] ?? "plain"));
    return json({ background, backgroundArt: art });
  }

  // MARK: Nodes

  #node(
    given: Json,
    path: string,
    within: readonly string[],
    depth: number,
  ): Json {
    // What isn't a node is left for the validator to name.
    if (!isObject(given)) return given;
    this.#made += 1;
    if (this.#made === MOST_NODES + 1) {
      this.#report("root", "too_many_nodes", this.#made, [
        `at most ${String(LIMITS.nodes)}`,
      ]);
    }
    // Nothing past a limit is made; the validator names one that is too deep.
    if (depth > LIMITS.depth || this.#made > MOST_NODES) {
      return this.#mark({ type: "spacer" }, path);
    }
    const type = given["type"];
    if (typeof type !== "string") return this.#mark({ ...given }, path);
    const recipe = Object.hasOwn(RECIPES, type) ? RECIPES[type] : undefined;
    if (recipe) {
      this.#at = path;
      const made = recipe(given, this);
      const mark = (value: unknown) => {
        if (isList(value)) value.forEach(mark);
        else if (typeof value === "object" && value !== null) {
          if ("type" in value) this.written.set(value, path);
          Object.values(value).forEach(mark);
        }
      };
      mark(made);
      return json({ ...made });
    }
    const def = Object.hasOwn(this.#defs, type) ? this.#defs[type] : undefined;
    if (def !== undefined && !NODE_NAMES.includes(type)) {
      return this.#own(given, type, def, path, within, depth);
    }
    if (!NODE_NAMES.includes(type)) {
      this.#report(
        `${path}.type`,
        "unknown_node",
        type,
        this.near(type, this.#names),
      );
      return this.#mark({ type: "spacer" }, path);
    }
    return this.#plain(given, type, path, within, depth);
  }

  #mark(node: JsonObject, path: string): JsonObject {
    this.written.set(node, path);
    return node;
  }

  /** One of the author's own defs, with its parts put in. */
  #own(
    given: JsonObject,
    name: string,
    def: Json,
    path: string,
    within: readonly string[],
    depth: number,
  ): Json {
    if (within.includes(name) || within.length >= DEF_DEPTH) {
      this.#report(`${path}.type`, "def_loop", name, [
        "a def can't use itself",
      ]);
      return this.#mark({ type: "spacer" }, path);
    }
    const wanted = new Set<string>();
    const fill = (value: Json, level: number): Json => {
      if (level > JSON_DEPTH) return null;
      if (typeof value === "string") {
        const whole = /^@(\w+)$/.exec(value)?.[1];
        if (whole !== undefined) {
          wanted.add(whole);
          return part(given, whole) ?? "—";
        }
        let room = PART_ROOM;
        return value.replace(/@\{(\w+)\}/g, (_, name: string) => {
          wanted.add(name);
          const word = part(given, name);
          const words =
            typeof word === "string" || typeof word === "number"
              ? String(word).slice(0, room)
              : "—";
          room = Math.max(0, room - words.length);
          return words;
        });
      }
      if (isList(value)) {
        return value.map((each: Json) => fill(each, level + 1));
      }
      if (!isObject(value)) return value;
      return Object.fromEntries(
        Object.entries(value).map(([field, inner]) => [
          field,
          fill(inner, level + 1),
        ]),
      );
    };
    const filled = fill(def, 0);
    for (const each of wanted) {
      if (part(given, each) === undefined) {
        this.#report(`${path}.${each}`, "missing_property", null, [
          `add ${each}`,
        ]);
      }
    }
    for (const [field, value] of Object.entries(given)) {
      if (field !== "type" && !wanted.has(field)) {
        this.#report(
          `${path}.${field}`,
          "unknown_property",
          value,
          this.near(field, [...wanted]),
        );
      }
    }
    // The def and what it makes are one node.
    this.#made -= 1;
    return this.#node(filled, `defs.${name}`, [...within, name], depth);
  }

  /** A plain node, with Rufi's names turned into what the iPhone draws. */
  #plain(
    given: JsonObject,
    type: string,
    path: string,
    within: readonly string[],
    depth: number,
  ): JsonObject {
    // Set in a map, so a field called `__proto__` stays a field.
    const node = new Map<string, Json>(
      Object.entries(type === "text" ? this.#style(given, path) : {}),
    ).set("type", type);
    for (const [field, value] of Object.entries(given)) {
      const at = `${path}.${field}`;
      if (field === "type" || (field === "style" && type === "text")) continue;
      if (field === "children" && isList(value)) {
        node.set(
          field,
          value.map((child: Json, index) =>
            this.#node(child, `${at}[${String(index)}]`, within, depth + 1),
          ),
        );
      } else if (field === "child") {
        node.set(field, this.#node(value, at, within, depth + 1));
      } else if (this.#isIcon(type, field)) {
        node.set(field, this.#named(value, symbolFor));
      } else if (field === "action" && isObject(value)) {
        node.set(field, this.#colours(value, at));
      } else if (field === "fill" && isObject(value)) {
        node.set(field, this.#colours(value, at));
      } else if (COLOUR_FIELDS.has(field) || field === "fill") {
        node.set(field, this.#colour(value, at));
      } else {
        node.set(field, value);
      }
    }
    return this.#mark(Object.fromEntries(node), path);
  }

  #isIcon(type: string, field: string): boolean {
    return (
      (type === "icon" && field === "name") ||
      (type === "badge" && field === "icon")
    );
  }

  #style(given: JsonObject, path: string): JsonObject {
    const palette = this.#palette();
    const name = given["style"];
    if (name === undefined) return { color: palette.ink };
    const style = typeof name === "string" ? textStyle(name, palette) : null;
    if (!style)
      this.#report(`${path}.style`, "unknown_style", name, TYPE_TOKENS);
    return style ?? {};
  }

  /** Minimal keeps the signal's hue on Rufi's plain surface. */
  #palette(): Palette {
    const world = WORLDS[this.world];
    return this.minimal
      ? { ...WORLDS.plain, tint: world.tint, past: world.past }
      : world;
  }

  #colours(given: JsonObject, path: string): JsonObject {
    return Object.fromEntries(
      Object.entries(given).map(([field, value]) => [
        field,
        COLOUR_FIELDS.has(field)
          ? this.#colour(value, `${path}.${field}`)
          : value,
      ]),
    );
  }

  #colour(value: Json, path: string): Json {
    if (isList(value)) {
      return value.map((each: Json, at) =>
        isList(each) ? each : this.#colour(each, `${path}[${String(at)}]`),
      );
    }
    // A raw value could judge a reading, or be lost in the dark.
    if (typeof value === "string" && /#[\da-f]{3}/i.test(value)) {
      this.#report(path, "raw_colour", value, [...TOKENS]);
      return value;
    }
    return this.#named(value, (name) => colourFor(name, this.#palette()));
  }

  /** Turns a name, or each name an `if(…)` can come to, into its value. */
  #named(value: Json, find: (name: string) => string | undefined): Json {
    if (typeof value !== "string") return value;
    return value.startsWith("if(")
      ? value.replace(
          // Only what the if can come to, never what it compares.
          /(,\s*)'?([\w./-]+)'?(?=\s*[,)])/g,
          (whole, comma: string, name: string) => {
            const found = find(name);
            return found === undefined ? whole : `${comma}'${found}'`;
          },
        )
      : (find(value) ?? value);
  }
}

/** Every mistake in a source, or the widget it makes. */
export function compileWidgetSource(source: unknown): Compiled {
  if (!isObject(source)) {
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
  const compiler = new Compiler(source);
  const widget = compiler.widget(source);
  const checked = validateRuntimeSpec(widget, {
    data: compiler.data,
    written: compiler.written,
  });
  const seen = new Set<string>();
  const errors = [
    ...compiler.errors,
    ...(checked.ok ? [] : checked.errors),
  ].filter(({ path, problem }) => {
    const mistake = `${path} ${problem}`;
    return seen.has(mistake) ? false : seen.add(mistake);
  });
  return checked.ok && errors.length === 0
    ? { ok: true, spec: checked.spec, data: compiler.data }
    : { ok: false, errors };
}
