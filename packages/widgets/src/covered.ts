/**
 * What could hide a dose. A person must see the medicine they press Take
 * for, so a design may not draw over a dose row or squeeze its words out.
 * The Mac also looks at what it drew before a dose can be pressed.
 */
import {
  type Expression,
  ExpressionError,
  neverBoth,
  parseValue,
} from "./expr.ts";
import { isList, isObject, type Json, type JsonObject, SIZES } from "./spec.ts";

/** A row's clock, time, name and button, with room to read the name. */
export const DOSE_WIDTH = 150;
/** The widest a widget's content gets, inside its margins. */
const CONTENT = SIZES.large.width - 24;

const numberIn = (node: JsonObject, name: string): number | undefined => {
  const value = node[name];
  return typeof value === "number" ? value : undefined;
};

/** The width a part always takes in a row, or undefined when it varies. */
function widthOf(node: Json): number | undefined {
  let part = node;
  for (let wraps = 0; isObject(part) && wraps < 12; wraps += 1) {
    const own = numberIn(part, "width");
    if (own !== undefined) return own;
    const { type } = part;
    // An SF Symbol is a little wider than its size.
    if (type === "icon") return (numberIn(part, "size") ?? 16) * 1.2;
    if (type === "ringGauge") {
      return (
        (numberIn(part, "size") ?? 88) + (numberIn(part, "thickness") ?? 12)
      );
    }
    if (type !== "when" && type !== "link" && type !== "button") break;
    part = part["child"] ?? null;
  }
  return undefined;
}

/**
 * How wide a dose row is at least, through the parts around it from the
 * outside in; 0 beside something that could take all the room.
 */
export function doseWidth(around: readonly JsonObject[]): number {
  let room = CONTENT;
  for (const [at, node] of around.entries()) {
    room = Math.min(room, numberIn(node, "width") ?? room);
    const otherwise = node["type"] === "card" ? 12 : 0;
    const padding = numberIn(node, "padding") ?? otherwise;
    room -= 2 * (numberIn(node, "paddingH") ?? padding);
    const { children } = node;
    const spacing = numberIn(node, "spacing") ?? 6;
    if (node["type"] === "grid") {
      const columns = numberIn(node, "columns") ?? 2;
      room = (room - spacing * (columns - 1)) / columns;
    }
    if (node["type"] !== "hstack" || !isList(children)) continue;
    // A spacer shares what is left with the doses.
    let shares = 1;
    for (const beside of children) {
      if (beside === around[at + 1]) continue;
      const spacer = isObject(beside) && beside["type"] === "spacer";
      if (spacer) shares += 1;
      room -= spacing + (spacer ? 0 : (widthOf(beside) ?? Infinity));
    }
    room /= shares;
  }
  return Math.max(0, room);
}

/** One thing that is so whenever a part is drawn. */
interface Fact {
  of: Expression;
  is: boolean;
}

function facts(of: Expression, is: boolean): Fact[] {
  if (of.is === "not") return facts(of.of, !is);
  if ((of.is === "and" && is) || (of.is === "or" && !is)) {
    return [...facts(of.a, is), ...facts(of.b, is)];
  }
  return [{ of, is }];
}

/** What every `when` around a part asks for. */
function needs(node: Json, levels: number): Fact[] {
  if (!isObject(node) || node["type"] !== "when" || levels === 0) return [];
  const { expr, child } = node;
  const inside = needs(child ?? null, levels - 1);
  try {
    return typeof expr === "string"
      ? [...facts(parseValue(expr), true), ...inside]
      : inside;
  } catch (error) {
    // The mistake is reported where the expression is checked.
    if (error instanceof ExpressionError) return inside;
    throw error;
  }
}

/** The path a fact can't be known without. */
const pathOf = ({ of, is }: Fact): string | undefined => {
  if (of.is === "path" || (of.is === "exists" && is)) return of.path;
  return of.is === "compare" && of.a.is === "path" ? of.a.path : undefined;
};

/** `$local.tab == 'steps'` as its path and value. */
const equals = ({ of, is }: Fact) =>
  is &&
  of.is === "compare" &&
  of.op === "==" &&
  of.a.is === "path" &&
  of.b.is === "literal"
    ? { path: of.a.path, value: of.b.value }
    : undefined;

function clash(a: Fact, b: Fact): boolean {
  if (a.is !== b.is && JSON.stringify(a.of) === JSON.stringify(b.of)) {
    return true;
  }
  const known = pathOf(b);
  if (a.of.is === "exists" && !a.is && known !== undefined) {
    // A tab's or a row's own name may have a dot in it.
    const within = !/^(local|item)\./.test(a.of.path);
    return known === a.of.path || (within && known.startsWith(`${a.of.path}.`));
  }
  const [x, y] = [equals(a), equals(b)];
  return (
    x !== undefined &&
    y !== undefined &&
    x.path === y.path &&
    neverBoth(x.value, y.value)
  );
}

/** Whether two parts are never drawn at the same time. */
export function neverTogether(a: Json, b: Json, levels: number): boolean {
  const others = needs(b, levels);
  return needs(a, levels).some((one) =>
    others.some((other) => clash(one, other) || clash(other, one)),
  );
}
