/**
 * What a design writes for a condition, a number or a line of text, parsed
 * whole or refused. Nothing here loops, calls out or sees more than the
 * values it is given. The iPhone has the same rules in Swift; both are held
 * to `expr-fixtures.json`.
 *
 * - A **value** has paths (`$signals.today.steps`), numbers, `'quoted text'`,
 *   `true`/`false`, `! && || == != > >= < <= + - * /`, brackets, and
 *   `exists(path)`, `ratio(a, b)`, `clamp(value, low, high)`, `if(test, a, b)`.
 * - A **text** is plain words with `${path}` or `${path:int}` in them, a lone
 *   path, `'quoted text'`, or `if(test, text, text)`.
 */
import { utf8Bytes as bytes } from "./bounds.ts";
import {
  type ForEachNode,
  isList,
  isObject,
  type Json,
  type JsonObject,
} from "./spec.ts";

const BYTES = 512;
const DEPTH = 12;
const TEXT_BYTES = 1024;
const ROWS = 12;
const CANDIDATES = 128;
export const SAMPLES = 64;

/** Shown for a missing value, never a zero. */
export const MISSING = "—";

const COMPARE = ["==", "!=", ">=", "<=", ">", "<"] as const;
const FORMATS = ["int", "comma", "pct", "plus1"] as const;
type Compare = (typeof COMPARE)[number];
type Format = (typeof FORMATS)[number];
type Sign = "+" | "-" | "*" | "/";

export type Expression =
  | { is: "literal"; value: string | number | boolean }
  | { is: "path"; path: string }
  | { is: "exists"; path: string }
  | { is: "not"; of: Expression }
  | { is: "and" | "or"; a: Expression; b: Expression }
  | { is: "ratio"; a: Expression; b: Expression }
  | { is: "compare"; op: Compare; a: Expression; b: Expression }
  | { is: "math"; op: Sign; a: Expression; b: Expression }
  | { is: "clamp"; of: Expression; low: Expression; high: Expression }
  | { is: "if"; test: Expression; a: Expression; b: Expression }
  | {
      is: "template";
      pieces: (string | { path: string; format?: Format })[];
    };

/** Why an expression was refused, in words an author can act on. */
export class ExpressionError extends Error {}
const refuse = (message: string): never => {
  throw new ExpressionError(message);
};

const oneOf = <T extends string>(all: readonly T[], text: string) =>
  all.find((each) => each === text);

/** The name of one value, without its `$`. */
function pathName(source: string): string {
  if (
    !/^[A-Za-z][\w.]*$/.test(source) ||
    source.endsWith(".") ||
    source.includes("..")
  ) {
    refuse(`"$${source}" isn't a path; write one like $signals.today.steps`);
  }
  return source;
}

/** Swift trims spaces and tabs around a text, and never a new line. */
const trimmed = (text: string) =>
  text.replace(/^[\t\u200b\p{Zs}]+|[\t\u200b\p{Zs}]+$/gu, "");

type Token =
  | { is: "number"; value: number }
  | { is: "quoted" | "path" | "word" | "sign"; value: string };

function tokens(source: string): Token[] {
  const found: Token[] = [];
  let rest = source;
  const take = (pattern: RegExp) => {
    const run = pattern.exec(rest)?.[0] ?? "";
    rest = rest.slice(run.length);
    return run;
  };
  while (rest !== "") {
    if (take(/^\p{White_Space}+/u) !== "") continue;
    if (rest.startsWith("$")) {
      rest = rest.slice(1);
      found.push({ is: "path", value: pathName(take(/^[\w.]*/)) });
    } else if (rest.startsWith("'")) {
      const text = take(/^'[^']*'/);
      if (text === "") refuse("a ' has no closing '");
      found.push({ is: "quoted", value: text.slice(1, -1) });
    } else if (/^[\d.]/.test(rest)) {
      const digits = take(/^[\d.]+/);
      if (!/^(\d+\.?\d*|\.\d+)$/.test(digits)) {
        refuse(`"${digits}" isn't a number`);
      }
      found.push({ is: "number", value: Number(digits) });
    } else if (/^[A-Za-z]/.test(rest)) {
      found.push({ is: "word", value: take(/^[\w.]+/) });
    } else {
      const sign = take(/^(&&|\|\||==|!=|>=|<=|[()!,<>+\-*/])/);
      if (sign === "") {
        refuse(
          rest.startsWith('"')
            ? "quote text with ' and not \""
            : `"${rest.charAt(0)}" isn't allowed here`,
        );
      }
      found.push({ is: "sign", value: sign });
    }
  }
  return found;
}

/** Calls, by name and number of parts. */
const CALLS: Readonly<
  Record<
    string,
    {
      parts: number;
      use: string;
      make: (
        a?: Expression,
        b?: Expression,
        c?: Expression,
      ) => Expression | undefined;
    }
  >
> = {
  exists: {
    parts: 1,
    use: "exists($path)",
    make: (a) =>
      a?.is === "path" ? { is: "exists", path: a.path } : undefined,
  },
  ratio: {
    parts: 2,
    use: "ratio(a, b)",
    make: (a, b) => a && b && { is: "ratio", a, b },
  },
  clamp: {
    parts: 3,
    use: "clamp(value, low, high)",
    make: (of, low, high) =>
      of && low && high && { is: "clamp", of, low, high },
  },
  if: {
    parts: 3,
    use: "if(test, a, b)",
    make: (test, a, b) => test && a && b && { is: "if", test, a, b },
  },
};

function parseTokens(all: Token[], depth: number): Expression {
  let next = 0;
  const take = <T extends string>(...signs: T[]): T | undefined => {
    const token = all[next];
    if (token?.is !== "sign") return undefined;
    const sign = oneOf(signs, token.value);
    if (sign !== undefined) next += 1;
    return sign;
  };
  const either = (at: number): Expression => {
    if (at >= DEPTH) refuse("it is nested too deeply");
    let left = both(at);
    while (take("||")) left = { is: "or", a: left, b: both(at) };
    return left;
  };
  const both = (at: number): Expression => {
    let left = comparison(at);
    while (take("&&")) left = { is: "and", a: left, b: comparison(at) };
    return left;
  };
  const comparison = (at: number): Expression => {
    const a = sum(at);
    const op = take(...COMPARE);
    return op ? { is: "compare", op, a, b: sum(at) } : a;
  };
  const sum = (at: number): Expression => {
    let a = product(at);
    for (let op = take("+", "-"); op; op = take("+", "-")) {
      a = { is: "math", op, a, b: product(at) };
    }
    return a;
  };
  const product = (at: number): Expression => {
    let a = single(at);
    for (let op = take("*", "/"); op; op = take("*", "/")) {
      a = { is: "math", op, a, b: single(at) };
    }
    return a;
  };
  const single = (at: number): Expression => {
    if (at >= DEPTH) refuse("it is nested too deeply");
    if (take("!")) return { is: "not", of: single(at + 1) };
    if (take("-")) {
      const zero: Expression = { is: "literal", value: 0 };
      return { is: "math", op: "-", a: zero, b: single(at + 1) };
    }
    if (take("(")) {
      const inner = either(at + 1);
      if (!take(")")) refuse("a ( has no closing )");
      return inner;
    }
    const token = all[next];
    next += 1;
    if (token === undefined) return refuse("it stops too early");
    switch (token.is) {
      case "number":
      case "quoted":
        return { is: "literal", value: token.value };
      case "path":
        return { is: "path", path: token.value };
      case "sign":
        return refuse(`"${token.value}" isn't expected here`);
      case "word":
        return token.value === "true" || token.value === "false"
          ? { is: "literal", value: token.value === "true" }
          : call(token.value, at);
    }
  };
  const call = (name: string, at: number): Expression => {
    const known = Object.hasOwn(CALLS, name) ? CALLS[name] : undefined;
    if (!known || !take("(")) {
      return refuse(
        known
          ? `write ${known.use}`
          : `"${name}" isn't known; put $ before a path and '…' around text`,
      );
    }
    const parts = [either(at + 1)];
    while (take(",")) parts.push(either(at + 1));
    if (!take(")")) refuse(`write ${known.use}`);
    const made =
      parts.length === known.parts ? known.make(...parts) : undefined;
    return made ?? refuse(`write ${known.use}`);
  };
  const result = either(depth);
  if (next < all.length) refuse("there is something left over after it");
  return result;
}

const limited = (source: string) => {
  if (bytes(source) > BYTES) refuse(`it is over ${String(BYTES)} bytes`);
  return source;
};

/** A condition or a number. */
export const parseValue = (source: string): Expression =>
  parseTokens(tokens(limited(source)), 0);

/** Words on screen. */
export const parseText = (source: string): Expression =>
  textAt(limited(source), 0);

function textAt(source: string, depth: number): Expression {
  if (depth >= DEPTH) refuse("it is nested too deeply");
  const text = trimmed(source);
  const choice = choiceParts(text);
  if (choice) {
    return {
      is: "if",
      test: parseTokens(tokens(choice.test), depth + 1),
      a: textAt(choice.a, depth + 1),
      b: textAt(choice.b, depth + 1),
    };
  }
  // A calculation belongs in a value; as text it would show its source.
  if (/^(exists|ratio|clamp)\(/.test(text)) {
    refuse("a calculation can't be shown as text");
  }
  if (/^'[^']*'$/.test(text)) {
    return { is: "literal", value: text.slice(1, -1) };
  }
  if (/^\$(?!\{)/.test(text)) {
    return { is: "path", path: pathName(text.slice(1)) };
  }
  return { is: "template", pieces: templatePieces(source) };
}

/** The parts of a text that is `if(test, a, b)`, as they were written. */
function choiceParts(
  text: string,
): { test: string; a: string; b: string } | null {
  if (!text.startsWith("if(")) return null;
  const [test, a, b, ...more] = commaParts(text.slice(3));
  if (test === undefined || a === undefined || b === undefined || more[0]) {
    return refuse(
      "write if(test, text, text), with '…' around a text that has a comma",
    );
  }
  return { test, a, b };
}

/**
 * Turns each name a text can come to into another, and leaves what its
 * conditions compare as it was. A text that can't be read stays as it is.
 */
export function renameResults(
  source: string,
  rename: (name: string) => string | undefined,
): string {
  const renamed = (text: string): string => {
    const choice = choiceParts(text);
    if (choice) {
      return `if(${choice.test}, ${renamed(choice.a)}, ${renamed(choice.b)})`;
    }
    const found = rename(/^'([^']*)'$/.exec(text)?.[1] ?? text);
    return found === undefined ? text : `'${found}'`;
  };
  if (bytes(source) > BYTES) return source;
  try {
    return choiceParts(trimmed(source))
      ? renamed(trimmed(source))
      : (rename(source) ?? source);
  } catch (error) {
    if (error instanceof ExpressionError) return source;
    throw error;
  }
}

function templatePieces(source: string) {
  const pieces: (string | { path: string; format?: Format })[] = [];
  const words = (text: string) => {
    if (/\$\p{L}/u.test(text)) {
      refuse("write ${path} for a value among words");
    }
    if (text !== "") pieces.push(text);
  };
  let rest = source;
  for (let at = rest.indexOf("${"); at >= 0; at = rest.indexOf("${")) {
    words(rest.slice(0, at));
    const end = rest.indexOf("}", at);
    if (end < 0) refuse("a ${ has no closing }");
    const field = rest.slice(at + 2, end);
    const colon = field.indexOf(":");
    const path = pathName(colon < 0 ? field : field.slice(0, colon));
    if (colon < 0) {
      pieces.push({ path });
    } else {
      const format = oneOf(FORMATS, field.slice(colon + 1));
      pieces.push(
        format
          ? { path, format }
          : refuse(`a value's format is one of ${FORMATS.join(", ")}`),
      );
    }
    rest = rest.slice(end + 1);
  }
  words(rest);
  return pieces;
}

/** The parts of `a, b, c)`, up to the bracket that closes them at the end. */
function commaParts(source: string): string[] {
  const parts = [""];
  let open = 0;
  let quoted = false;
  let closed = false;
  for (const character of source) {
    if (closed) refuse("there is something left over after the )");
    if (character === "'") quoted = !quoted;
    if (!quoted) {
      if (character === "(") open += 1;
      if (character === ")") {
        if (open === 0) {
          closed = true;
          continue;
        }
        open -= 1;
      }
      if (character === "," && open === 0) {
        parts.push("");
        continue;
      }
    }
    parts.push((parts.pop() ?? "") + character);
  }
  if (quoted) refuse("a ' has no closing ' (an apostrophe is ’)");
  if (!closed) refuse("a ( has no closing )");
  const all = parts.map(trimmed);
  if (all.includes("")) refuse("a part of the if(…) is empty");
  return all;
}

/** Every path an expression reads, to check that it exists. */
export function pathsIn(expression: Expression): string[] {
  switch (expression.is) {
    case "literal":
      return [];
    case "path":
    case "exists":
      return [expression.path];
    case "not":
      return pathsIn(expression.of);
    case "clamp":
      return [expression.of, expression.low, expression.high].flatMap(pathsIn);
    case "if":
      return [expression.test, expression.a, expression.b].flatMap(pathsIn);
    case "template":
      return expression.pieces.flatMap((piece) =>
        typeof piece === "string" ? [] : [piece.path],
      );
    case "and":
    case "or":
    case "ratio":
    case "compare":
    case "math":
      return [expression.a, expression.b].flatMap(pathsIn);
  }
}

/** Why `source` is refused, or null when it is fine. */
export function validateExpression(
  source: string,
  kind: "value" | "text",
): string | null {
  try {
    (kind === "value" ? parseValue : parseText)(source);
    return null;
  } catch (error) {
    if (error instanceof ExpressionError) return error.message;
    throw error;
  }
}

/** The parsed expression, or null: a mistake never shows its source. */
function parsed(source: string, parse: typeof parseText): Expression | null {
  try {
    return parse(source);
  } catch (error) {
    if (error instanceof ExpressionError) return null;
    throw error;
  }
}

// MARK: Values

type Value = Json | undefined;

const asNumber = (value: Value): number | undefined => {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  return typeof value === "string" &&
    /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value)
    ? Number(value)
    : undefined;
};

const asBoolean = (value: Value): boolean | undefined => {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value !== "string") return undefined;
  const word = value.toLowerCase();
  if (word === "true" || word === "1") return true;
  return word === "false" || word === "0" ? false : undefined;
};

/** A whole number as it is, any other with one decimal (a tie goes to the even one). */
function asText(value: Value): string {
  if (value === undefined || value === null) return MISSING;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (Number.isInteger(value) && Math.abs(value) < 1e12) {
      return String(value === 0 ? 0 : value);
    }
    if (Math.abs(value * 4) % 2 === 1) {
      const low = Math.floor(value * 10);
      return ((low % 2 === 0 ? low : low + 1) / 10).toFixed(1);
    }
    return value.toFixed(1);
  }
  return isList(value)
    ? `[${String(value.length)}]`
    : `{${String(Object.keys(value).length)}}`;
}

/** Half away from zero, as the iPhone rounds. */
const rounded = (n: number) => Math.sign(n) * Math.round(Math.abs(n));
const finite = (n: number | undefined) =>
  n !== undefined && Number.isFinite(n) ? n : undefined;
const field = (value: unknown, key: string): Value =>
  isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;

interface Row {
  id: string;
  item: JsonObject;
}

export interface Page {
  rows: Row[];
  index: number;
  last: number;
  overflow: number;
}

/** The values a widget is drawn from: `{ "signals.today": { … } }`. */
export type Providers = JsonObject;

interface Values {
  providers: Providers;
  local?: Readonly<Record<string, string>> | undefined;
  /** The row of a list this is read in. */
  item?: JsonObject | undefined;
  /** How numbers are grouped; the system's own when left out. */
  locale?: string | undefined;
}

export class ExprContext {
  readonly #from: Values;

  constructor(from: Values) {
    this.#from = from;
  }

  /** The same values inside one row of a list. */
  row(item: JsonObject): ExprContext {
    return new ExprContext({ ...this.#from, item });
  }

  /** One value by its path, with or without the `$`. */
  lookup(raw: string): Value {
    const path = raw.startsWith("$") ? raw.slice(1) : raw;
    if (path.startsWith("local."))
      return field(this.#from.local, path.slice(6));
    if (path.startsWith("item.")) return field(this.#from.item, path.slice(5));
    const { providers } = this.#from;
    const whole = field(providers, path);
    if (whole !== undefined) return whole;
    const [id] = Object.keys(providers)
      .filter((name) => path.startsWith(`${name}.`))
      .sort((a, b) => b.length - a.length);
    return id === undefined
      ? undefined
      : path
          .slice(id.length + 1)
          .split(".")
          .reduce(field, providers[id]);
  }

  /** The words to show; a dash for a missing value or a mistake. */
  text(source: string): string {
    const expression = parsed(source, parseText);
    const text = expression ? asText(this.#value(expression)) : MISSING;
    return bytes(text) <= TEXT_BYTES ? text : MISSING;
  }

  number(source: string): number | null {
    const expression = parsed(source, parseValue);
    return (expression && this.#number(expression)) ?? null;
  }

  test(source: string): boolean {
    const expression = parsed(source, parseValue);
    return expression ? asBoolean(this.#value(expression)) === true : false;
  }

  /** A list of values, with null for each missing one. */
  series(path: string): (number | null)[] {
    return this.#list(path).map((value) => {
      const number = finite(asNumber(value));
      return number !== undefined && Math.abs(number) < 1e12 ? number : null;
    });
  }

  /** A list of words, such as dates. */
  words(path: string): (string | null)[] {
    return this.#list(path).map((value) =>
      typeof value === "string" ? value : null,
    );
  }

  /** Oldest first, so the newest are the ones kept. */
  #list(path: string): readonly Json[] {
    const list = this.lookup(path);
    return isList(list) ? list.slice(-SAMPLES) : [];
  }

  /** The rows a list shows: filtered, sorted, cut to a page. */
  page(list: ForEachNode): Page {
    const source = this.lookup(list.source);
    const seen = new Set<string>();
    const rows: Row[] = [];
    for (const [at, item] of (isList(source) ? source : [])
      .slice(0, CANDIDATES)
      .entries()) {
      if (!isObject(item)) continue;
      const own = item["id"];
      const named = typeof own === "string" && own !== "" && !seen.has(own);
      if (named) seen.add(own);
      if (list.filter !== undefined && !this.row(item).test(list.filter)) {
        continue;
      }
      rows.push({ id: named ? `id:${own}` : `at:${String(at)}`, item });
    }
    for (const { key, direction } of (list.sortBy ?? []).toReversed()) {
      rows.sort((a, b) =>
        compareRows(field(a.item, key), field(b.item, key), direction),
      );
    }
    const count = Math.min(rows.length, Math.max(0, list.limit ?? CANDIDATES));
    const size = Math.max(
      1,
      Math.min(ROWS, list.limit ?? ROWS, list.pageSize ?? ROWS),
    );
    const last = Math.floor(Math.max(0, count - 1) / size);
    const turned =
      list.pageKey === undefined
        ? undefined
        : field(this.#from.local, list.pageKey);
    const sized = new ExprContext({
      ...this.#from,
      providers: { ...this.#from.providers, "page.size": size },
    });
    const wanted =
      typeof turned === "string" && /^\d+$/.test(turned)
        ? Number(turned)
        : (sized.number(list.pageExpr ?? "0") ?? 0);
    const index = Math.floor(Math.min(last, Math.max(0, wanted)));
    const shown = rows.slice(0, count).slice(index * size, (index + 1) * size);
    const counts = (row: Row) =>
      !shown.includes(row) &&
      (list.overflowFilter === undefined ||
        this.row(row.item).test(list.overflowFilter));
    return {
      rows: shown,
      index,
      last,
      overflow: list.pageKey === undefined ? rows.filter(counts).length : 0,
    };
  }

  #number(expression: Expression): number | undefined {
    return finite(asNumber(this.#value(expression)));
  }

  /**
   * Undefined for a missing reading, which stays missing through a
   * calculation and never becomes zero, false or its opposite.
   */
  #value(expression: Expression): Value {
    switch (expression.is) {
      case "literal":
        return expression.value;
      case "path":
        return this.lookup(expression.path) ?? undefined;
      case "exists":
        return (this.lookup(expression.path) ?? null) !== null;
      case "not": {
        const inner = asBoolean(this.#value(expression.of));
        return inner === undefined ? undefined : !inner;
      }
      case "and":
      case "or": {
        const sides = [expression.a, expression.b].map((side) =>
          asBoolean(this.#value(side)),
        );
        const decides = expression.is === "or";
        if (sides.includes(decides)) return decides;
        return sides.includes(undefined) ? undefined : !decides;
      }
      case "compare":
        return compare(
          expression.op,
          this.#value(expression.a),
          this.#value(expression.b),
        );
      case "math":
      case "ratio":
        return calculate(
          expression.is === "ratio" ? "/" : expression.op,
          this.#number(expression.a),
          this.#number(expression.b),
        );
      case "clamp": {
        const value = this.#number(expression.of);
        const low = this.#number(expression.low);
        const high = this.#number(expression.high);
        return value === undefined || low === undefined || high === undefined
          ? undefined
          : Math.min(Math.max(value, low), high);
      }
      case "if":
        return this.#value(
          asBoolean(this.#value(expression.test)) === true
            ? expression.a
            : expression.b,
        );
      case "template": {
        let text = "";
        for (const piece of expression.pieces) {
          if (typeof piece === "string") {
            text += piece;
            continue;
          }
          const found = this.lookup(piece.path) ?? undefined;
          if (found === undefined || piece.format === undefined) {
            text += asText(found);
            continue;
          }
          const number = asNumber(found);
          const whole = number === undefined ? NaN : rounded(number);
          if (!(Math.abs(whole) < 2 ** 63)) return undefined;
          text += this.#formatted(whole, piece.format);
        }
        return text;
      }
    }
  }

  #formatted(whole: number, format: Format): string {
    const plain = String(whole === 0 ? 0 : whole);
    switch (format) {
      case "int":
        return plain;
      case "comma":
        return whole.toLocaleString(this.#from.locale);
      case "pct":
        return `${plain}%`;
      case "plus1":
        return String(whole + 1);
    }
  }
}

function calculate(
  op: Sign,
  a: number | undefined,
  b: number | undefined,
): number | undefined {
  if (a === undefined || b === undefined) return undefined;
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? undefined : a / b;
  }
}

function compare(op: Compare, a: Value, b: Value): boolean | undefined {
  if (a === undefined || b === undefined) return undefined;
  const x = asNumber(a);
  const y = asNumber(b);
  if (x === undefined || y === undefined) {
    const same = asText(a) === asText(b);
    if (op === "==") return same;
    return op === "!=" ? !same : undefined;
  }
  switch (op) {
    case "==":
      return x === y;
    case "!=":
      return x !== y;
    case ">=":
      return x >= y;
    case "<=":
      return x <= y;
    case ">":
      return x > y;
    case "<":
      return x < y;
  }
}

/**
 * Whether no value can equal both. Being unequal isn't enough: `true` equals
 * 1 as a number and 'true' as a word, so only two numbers or two words tell.
 */
export function neverBoth(
  a: string | number | boolean,
  b: string | number | boolean,
): boolean {
  const [x, y] = [asNumber(a), asNumber(b)];
  if (x === undefined && y === undefined) return a !== b;
  return x !== undefined && y !== undefined && x !== y;
}

/** Booleans, then numbers, then words; a missing value is last either way. */
function compareRows(
  a: Value,
  b: Value,
  direction: "asc" | "desc" | undefined,
): number {
  const rank = (value: Value) =>
    ["boolean", "number", "string"].indexOf(typeof value);
  const [x, y] = [rank(a), rank(b)];
  if (x < 0 || y < 0) return (x < 0 ? 1 : 0) - (y < 0 ? 1 : 0);
  const order = x !== y ? x - y : a === b ? 0 : (a ?? 0) < (b ?? 0) ? -1 : 1;
  return direction === "desc" ? -order : order;
}
