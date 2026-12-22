/**
 * Limits on JSON of any shape, checked without following it further than
 * they allow: a deep or endlessly repeated value is refused, never walked.
 */
import { isList, isObject, type Json } from "./spec.ts";

export const utf8Bytes = (text: string) =>
  new TextEncoder().encode(text).length;

/** Far more levels of JSON than a widget has: 12 nodes, each with a list. */
export const JSON_DEPTH = 64;

/** Which limit a value goes past, in levels or in characters, or null. */
export function overLimit(
  value: Json,
  levels: number,
  size: number,
): "deep" | "large" | null {
  const left: { value: Json; level: number }[] = [{ value, level: 1 }];
  let room = size;
  for (let next = left.pop(); next; next = left.pop()) {
    const { value: at, level } = next;
    if (level > levels) return "deep";
    const names = isObject(at) ? Object.keys(at) : [];
    const inside = isList(at) ? at : isObject(at) ? Object.values(at) : [];
    room -= 1 + (typeof at === "string" ? at.length : names.join("").length);
    if (inside.length > room) return "large";
    for (const each of inside) left.push({ value: each, level: level + 1 });
  }
  return room < 0 ? "large" : null;
}

/** What was written, or its kind when that is too much to repeat. */
export function inBrief(value: Json): Json {
  if (overLimit(value, 6, 600) === null) return value;
  if (typeof value === "string") return `${value.slice(0, 80)}…`;
  return isList(value) ? `a list of ${String(value.length)}` : "an object";
}
