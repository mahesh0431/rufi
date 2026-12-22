/**
 * What could hide a dose. A person must see the medicine they press Take
 * for, so nothing in a design may be drawn over a dose row.
 */
import { type Expression, ExpressionError, parseValue } from "./expr.ts";
import { isList, isObject, type Json } from "./spec.ts";

/** Whether a dose row is in here, looking no deeper than a widget goes. */
export function holdsDose(node: Json, levels: number): boolean {
  if (!isObject(node) || levels === 0) return false;
  if (node["type"] === "doseAction") return true;
  const { child, children } = node;
  return [child ?? null, ...(isList(children) ? children : [])].some((each) =>
    holdsDose(each, levels - 1),
  );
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
    ? { path: of.a.path, value: String(of.b.value) }
    : undefined;

function clash(a: Fact, b: Fact): boolean {
  if (a.is !== b.is && JSON.stringify(a.of) === JSON.stringify(b.of)) {
    return true;
  }
  const known = pathOf(b);
  if (a.of.is === "exists" && !a.is && known !== undefined) {
    return known === a.of.path || known.startsWith(`${a.of.path}.`);
  }
  const [x, y] = [equals(a), equals(b)];
  return (
    x !== undefined &&
    y !== undefined &&
    x.path === y.path &&
    x.value !== y.value &&
    Number(x.value) !== Number(y.value)
  );
}

/** Whether two parts are never drawn at the same time. */
export function neverTogether(a: Json, b: Json, levels: number): boolean {
  const others = needs(b, levels);
  return needs(a, levels).some((one) =>
    others.some((other) => clash(one, other) || clash(other, one)),
  );
}
