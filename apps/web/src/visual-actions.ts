// Validation and routing helpers for declarative visual actions
// (`data-rufi-open` and `data-rufi-ask`) received from a sandboxed visual
// frame (apps/server/src/server/visual-frame.ts).
import { type Group, settingsGroupOf } from "./settings-link.tsx";

const VISUAL_OPEN_MAX_CHARS = 256;
const VISUAL_ASK_MAX_CHARS = 240;

const OPEN_ROUTE =
  /^rufi:\/(?:(?:tests|visits|record)\/[A-Za-z0-9._~:@!$&'()*+,;=%-]+|documents(?:\/[A-Za-z0-9._~:@!$&'()*+,;=%-]+)?|follow-ups|settings(?:\/(general|ai|iphone|data|sign-in|profile|appearance|chat|advanced))?)$/;
const OPEN_QUERY_ROUTE = /^rufi:\/(record|tests|follow-ups)(?:\/|$)/;
const OPEN_QUERY = /^open=[A-Za-z0-9._-]+(?:&kind=[a-z_]+)?$/;
const OPEN_SETTINGS =
  /^rufi:\/settings(?:\/(general|ai|iphone|data|sign-in|profile|appearance|chat|advanced))?$/;

const isForbiddenAskChar = (code: number): boolean =>
  code <= 0x1f ||
  (code >= 0x7f && code <= 0x9f) ||
  code === 0x061c ||
  code === 0x200e ||
  code === 0x200f ||
  (code >= 0x200b && code <= 0x200d) ||
  (code >= 0x202a && code <= 0x202e) ||
  code === 0x2060 ||
  (code >= 0x2066 && code <= 0x2069) ||
  code === 0xfeff;

const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (isForbiddenAskChar(code)) return true;
  }
  return false;
};

const stripControlChars = (value: string): string => {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (!isForbiddenAskChar(code)) out += ch;
  }
  return out;
};

/**
 * The address of the chat person's page at `path`, or undefined when it
 * would leave their pages ("/../", also written "%2e%2e"): the router
 * resolves those segments, so they are refused, decoded or not.
 */
export function ownPage(personId: string, path: string): string | undefined {
  let url: URL;
  let decoded: string;
  try {
    url = new URL(`/people/${personId}${path}`, "http://rufi.invalid");
    decoded = decodeURIComponent(url.pathname);
  } catch {
    return undefined; // Not a path Rufi has.
  }
  const own = `/people/${personId}/`;
  if (!url.pathname.startsWith(own) || /[\\]|(^|\/)\.\.?(\/|$)/.test(decoded)) {
    return undefined;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Validates a `rufi-open` URL sent from a sandboxed visual frame. Matches the
 * server's strict allowlist so only Rufi's own read-only in-app routes pass.
 */
export function validateVisualOpenUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (
    value === "" ||
    value.length > VISUAL_OPEN_MAX_CHARS ||
    hasControlChar(value) ||
    value.includes("#") ||
    value.includes("..")
  ) {
    return null;
  }
  const qIndex = value.indexOf("?");
  const pathPart = qIndex === -1 ? value : value.slice(0, qIndex);
  const queryPart = qIndex === -1 ? null : value.slice(qIndex + 1);
  if (!OPEN_ROUTE.test(pathPart) || pathPart.includes("//")) return null;
  if (pathPart.startsWith("rufi:/settings") && !OPEN_SETTINGS.test(pathPart)) {
    return null;
  }
  if (
    queryPart !== null &&
    (!OPEN_QUERY_ROUTE.test(pathPart) || !OPEN_QUERY.test(queryPart))
  ) {
    return null;
  }
  const segments = pathPart.slice("rufi:/".length).split("/");
  for (const seg of segments) {
    if (seg === "" || seg === "." || seg === "..") return null;
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (
      decoded === "" ||
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("..") ||
      /[\\/]/.test(decoded) ||
      hasControlChar(decoded)
    ) {
      return null;
    }
    if (decoded.includes("%")) {
      let twice: string;
      try {
        twice = decodeURIComponent(decoded);
      } catch {
        return null;
      }
      if (
        twice === "" ||
        twice === "." ||
        twice === ".." ||
        twice.includes("..") ||
        /[\\/]/.test(twice) ||
        hasControlChar(twice)
      ) {
        return null;
      }
    }
  }
  return value;
}

/** Sanitizes a `rufi-ask` follow-up prompt sent from a sandboxed visual frame. */
export function sanitizeVisualAskPrompt(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = stripControlChars(raw.replace(/[\r\n\t]+/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned === "") return null;
  const capped = Array.from(cleaned)
    .slice(0, VISUAL_ASK_MAX_CHARS)
    .join("")
    .trim();
  return capped === "" ? null : capped;
}

export type VisualOpenTarget =
  | { kind: "settings"; group: Group }
  | { kind: "page"; href: string };

/**
 * Resolves a validated `rufi-open` URL for `personId` into either a Settings
 * tab or an in-app page scoped strictly to `personId`.
 */
export function resolveVisualOpen(
  personId: string,
  rawUrl: unknown,
): VisualOpenTarget | null {
  const url = validateVisualOpenUrl(rawUrl);
  if (url === null) return null;
  const group = settingsGroupOf(url);
  if (group !== undefined) return { kind: "settings", group };
  if (personId === "") return null;
  const href = ownPage(personId, url.slice("rufi:".length));
  return href === undefined ? null : { kind: "page", href };
}
