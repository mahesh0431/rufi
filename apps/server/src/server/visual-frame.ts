// The page a reply's visual draws in (ADR 0034). A visual is the AI's HTML
// and CSS, in a `rufi-visual` block of its reply; the screens show it in a
// frame of this page, which holds nothing until the reply's screen sends it
// the HTML and Rufi's theme. Two layers keep a visual from reaching the
// network or Rufi. First, the page parses the HTML where nothing loads or
// runs, and takes out the elements that have no job in a drawing and can
// reach out (REFUSED), before any of it is live. Then its policy, in place of
// the screens' own, makes it an opaque origin (no cookies, storage or reach
// into Rufi's page) that loads and sends nothing, and runs only Rufi's own
// scripts, by their hashes: this page's, the card script and the visual's
// own script (the screens' build of apps/web src/frame/visual.ts), which
// styles the AI's Tailwind classes with Rufi's theme (ADR 0037). The
// screens' frame-src keeps the frame from moving itself to another origin.
// The card script sets the theme and tells the screen the visual's height
// and whether part of it didn't load. Every screen that draws a visual uses
// this page (ADR 0034).
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { CHART_PALETTE } from "@rufi/brand/charts";
import { acceptsGzip, type App } from "./http.ts";

/** Where the page is, on either listener. */
const VISUAL_FRAME_PATH = "/visual-frame.html";

/** Where the written document keeps the theme it starts with. */
const THEME_ID = "rufi-theme";

/** Maximum length accepted for a `data-rufi-open` in-app route. */
const VISUAL_OPEN_MAX_CHARS = 256;

/** Maximum length kept for a `data-rufi-ask` follow-up prompt. */
export const VISUAL_ASK_MAX_CHARS = 240;

/** HTML elements allowed to carry `data-rufi-open` or `data-rufi-ask`. */
const SAFE_ACTION_TAGS = [
  "BUTTON",
  "SPAN",
  "DIV",
  "TD",
  "TR",
  "LI",
  "P",
  "SECTION",
  "ARTICLE",
  "DT",
  "DD",
] as const;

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
 * Validates a `data-rufi-open` attribute value: strictly allows only Rufi's
 * read-only in-app routes (`tests`, `documents`, `visits`, `record`,
 * `follow-ups`, `settings`), rejecting traversal, control chars, hashes,
 * external schemes, and arbitrary query params.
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

/**
 * Sanitizes a `data-rufi-ask` follow-up prompt: normalizes whitespace, strips
 * control chars, trims, caps at `VISUAL_ASK_MAX_CHARS`, and rejects empty text.
 */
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

/**
 * Shared validator snippet embedded in the frame sanitizer, card script, and
 * iPhone card wrapper so every hop enforces the exact same allowlist.
 */
const ACTION_VALIDATORS_JS = `const ACTION_TAGS = new Set(${JSON.stringify(SAFE_ACTION_TAGS)});
  const OPEN_ROUTE = /^rufi:\\/(?:(?:tests|visits|record)\\/[A-Za-z0-9._~:@!$&'()*+,;=%-]+|documents(?:\\/[A-Za-z0-9._~:@!$&'()*+,;=%-]+)?|follow-ups|settings(?:\\/(general|ai|iphone|data|sign-in|profile|appearance|chat|advanced))?)$/;
  const OPEN_QUERY_ROUTE = /^rufi:\\/(record|tests|follow-ups)(?:\\/|$)/;
  const OPEN_QUERY = /^open=[A-Za-z0-9._-]+(?:&kind=[a-z_]+)?$/;
  const OPEN_SETTINGS = /^rufi:\\/settings(?:\\/(general|ai|iphone|data|sign-in|profile|appearance|chat|advanced))?$/;
  const CTRL = /[\\u0000-\\u001F\\u007F-\\u009F\\u061C\\u200B-\\u200F\\u202A-\\u202E\\u2060\\u2066-\\u2069\\uFEFF]/;
  const CTRL_G = /[\\u0000-\\u001F\\u007F-\\u009F\\u061C\\u200B-\\u200F\\u202A-\\u202E\\u2060\\u2066-\\u2069\\uFEFF]/g;
  const validOpen = (raw) => {
    if (typeof raw !== "string") return null;
    const value = raw.trim();
    if (!value || value.length > ${String(VISUAL_OPEN_MAX_CHARS)} || CTRL.test(value) || value.includes("#") || value.includes("..")) return null;
    const q = value.indexOf("?");
    const pathPart = q === -1 ? value : value.slice(0, q);
    const queryPart = q === -1 ? null : value.slice(q + 1);
    if (!OPEN_ROUTE.test(pathPart) || pathPart.includes("//")) return null;
    if (pathPart.startsWith("rufi:/settings") && !OPEN_SETTINGS.test(pathPart)) return null;
    if (queryPart !== null && (!OPEN_QUERY_ROUTE.test(pathPart) || !OPEN_QUERY.test(queryPart))) return null;
    const segments = pathPart.slice(6).split("/");
    for (const seg of segments) {
      if (!seg || seg === "." || seg === "..") return null;
      let decoded;
      try { decoded = decodeURIComponent(seg); } catch { return null; }
      if (!decoded || decoded === "." || decoded === ".." || decoded.includes("..") || /[\\\\/]/.test(decoded) || CTRL.test(decoded)) return null;
      if (decoded.includes("%")) {
        let twice;
        try { twice = decodeURIComponent(decoded); } catch { return null; }
        if (!twice || twice === "." || twice === ".." || twice.includes("..") || /[\\\\/]/.test(twice) || CTRL.test(twice)) return null;
      }
    }
    return value;
  };
  const validAsk = (raw) => {
    if (typeof raw !== "string") return null;
    const cleaned = raw.replace(/[\\r\\n\\t]+/g, " ").replace(CTRL_G, "").replace(/\\s+/g, " ").trim();
    if (!cleaned) return null;
    const capped = Array.from(cleaned).slice(0, ${String(VISUAL_ASK_MAX_CHARS)}).join("").trim();
    return capped || null;
  };`;

/**
 * Tailwind in a visual: keeps Tailwind's default colours and shadows so
 * visuals can use standard utility classes alongside Rufi's semantic theme
 * aliases (bg-surface, text-ink, bg-chart-1, …) from apps/web/src/themes.css.
 * `dark:` follows Rufi's theme, not the system's (the card script's
 * data-theme). Tailwind's base (Preflight) comes with it, as Tailwind always
 * has it; the card script's base and the visual's own style come after it.
 * Preflight takes a table cell's room away, so a table with no style of its
 * own runs its values together ("Aug 20266.4 %"): Rufi's base gives cells
 * a little, under any class or style of the visual's.
 */
const TAILWIND =
  '@import "tailwindcss";@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));@theme inline{--color-page:var(--page);--color-side:var(--side);--color-surface:var(--surface);--color-line:var(--line);--color-ink:var(--ink);--color-muted:var(--muted);--color-accent:var(--accent);--color-accent-soft:var(--accent-soft);--color-accent-ink:var(--accent-ink);--color-on-accent:var(--on-accent);--color-chart-1:var(--chart-1);--color-chart-2:var(--chart-2);--color-chart-3:var(--chart-3);--color-chart-4:var(--chart-4);--color-chart-5:var(--chart-5);--color-chart-6:var(--chart-6);--font-sans:var(--font-ui)}@layer base{th,td{padding:0.25rem 0.5rem}}';

// Clear the column gap even on older visuals with inline flex spacing.
const ACTION_STYLES = `
[data-rufi-open],[data-rufi-ask]{cursor:pointer;transition:background-color .15s ease}
[data-rufi-open]:focus-visible,[data-rufi-ask]:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button[data-rufi-ask],button[data-rufi-open]{box-sizing:border-box;align-items:center;font:inherit;font-weight:550;line-height:1.35;text-align:start;box-shadow:none}
button[data-rufi-ask]{display:flex;width:100%;min-height:44px;justify-content:space-between;gap:10px;padding:10px 4px;color:var(--ink);background:transparent;border:0;border-block:1px solid var(--line);border-radius:0}
:has(> button[data-rufi-ask] + button[data-rufi-ask]){row-gap:0!important}
button[data-rufi-ask]:has(+ button[data-rufi-ask]){border-block:0}
button[data-rufi-ask] + button[data-rufi-ask]{border-top:1px solid var(--line);border-bottom:0}
button[data-rufi-open]{display:inline-flex;gap:6px;padding:5px 10px;border:1px solid var(--line);border-radius:9px;background:var(--surface);color:var(--accent-ink)}
button[data-rufi-ask]::after,button[data-rufi-open]::after{content:'›' / '';color:var(--accent-ink);font-size:1.2em;line-height:1;flex-shrink:0}
:is([data-rufi-open],[data-rufi-ask]):is(:hover,:active){background-color:color-mix(in srgb,var(--ink) 5%,transparent)}
@media (prefers-reduced-motion:reduce){[data-rufi-open],[data-rufi-ask]{transition:none}}
`;

/**
 * The visual's own document runs this first. Rufi's theme as CSS variables,
 * under its own names (tokens.css), and the base look: no background,
 * Rufi's text and font at the chat's size. As on the screens
 * (apps/web/src/styles.css), the root is the text size × 16 / 13 and the
 * body's text 0.8125rem, so a Tailwind size in a visual is the screens'. Then the height, each time it
 * changes, and once, that something was refused or didn't load.
 */
const CARD = `(() => {
  const parent = window.parent;
  ${ACTION_VALIDATORS_JS}
  const style = document.createElement("style");
  document.head.append(style);
  const BASE = "html{background:transparent;color:var(--ink);font-family:var(--font-ui);line-height:1.5;-webkit-text-size-adjust:100%}body{margin:0;display:flow-root;font-size:0.8125rem;font-variant-numeric:tabular-nums}:root{--card-bg:var(--surface);--card-border:var(--line);--card-radius:16px}.rufi-card{background:var(--card-bg);border:1px solid var(--card-border);border-radius:var(--card-radius);padding:16px}@media (max-width:480px){.rufi-card{padding:12px}}html[data-framed=ios],html[data-framed=ios] body{overflow:hidden}html[data-framed=ios] .rufi-card{border:0;border-radius:0}" + ${JSON.stringify(ACTION_STYLES)};
  const CHARTS = ${JSON.stringify(CHART_PALETTE)};
  const paint = (t) => {
    if (!t || typeof t !== "object") return;
    const scheme = t.scheme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = scheme;
    document.documentElement.dataset.framed = t.framed === "ios" ? "ios" : "";
    let css = ":root{color-scheme:" + scheme + ";";
    CHARTS[scheme].forEach((c, i) => { css += "--chart-" + (i + 1) + ":" + c + ";"; });
    const size = typeof t.fontSize === "string" ? parseFloat(t.fontSize) : NaN;
    if (Number.isFinite(size) && size > 0) css += "font-size:" + (size * 16) / 13 + "px;";
    const variables = t.variables && typeof t.variables === "object" ? t.variables : {};
    for (const [name, value] of Object.entries(variables)) {
      if (/^--[a-z0-9-]+$/.test(name)) css += name + ":" + String(value).replace(/[;{}<>]/g, "") + ";";
    }
    style.textContent = css + "}" + BASE;
  };
  try { paint(JSON.parse(document.getElementById("${THEME_ID}").textContent)); } catch {}
  addEventListener("message", (event) => {
    if (event.source === parent && event.data && event.data.type === "rufi-visual-theme") paint(event.data.theme);
  });
  let height = -1;
  let raf = 0;
  let retry = 0;
  let observer = null;
  const settleUntil = Date.now() + 120;
  const twPending = () => {
    if (!document.head) return false;
    for (const el of document.head.querySelectorAll("style")) {
      if (el !== style && !el.type && !el.textContent) return true;
    }
    return false;
  };
  const emit = () => {
    raf = 0;
    if (!document.body) return;
    if (height < 0 && twPending() && Date.now() < settleUntil) {
      if (!retry) retry = setTimeout(() => { retry = 0; schedule(); }, 24);
      return;
    }
    const now = Math.ceil(document.body.getBoundingClientRect().height);
    if (now === height) return;
    height = now;
    parent.postMessage({ type: "rufi-visual-height", height: now }, "*");
  };
  const schedule = () => {
    if (raf) return;
    raf = requestAnimationFrame(emit);
  };
  const attach = () => {
    if (!document.body) return;
    if (!observer) {
      observer = new ResizeObserver(schedule);
      observer.observe(document.body);
    }
    schedule();
  };
  let broken = false;
  const broke = () => {
    if (broken) return;
    broken = true;
    parent.postMessage({ type: "rufi-visual-broken" }, "*");
  };
  document.addEventListener("securitypolicyviolation", broke);
  addEventListener("error", broke, true);
  const INNER_CONTROL = "canvas, button, input, select, textarea, summary, label, [role='button'], [tabindex]";
  const actionTarget = (start) => {
    if (!(start instanceof Element)) return null;
    const target = start.closest("[data-rufi-open], [data-rufi-ask]");
    if (!target) return null;
    if (target.closest("summary") && target.tagName.toUpperCase() !== "BUTTON") return null;
    for (let node = start; node && node !== target; node = node.parentElement) {
      if (node.matches(INNER_CONTROL)) return null;
    }
    return target;
  };
  const activate = (target, event) => {
    if (!target || target.namespaceURI !== "http://www.w3.org/1999/xhtml" || !ACTION_TAGS.has(target.tagName.toUpperCase())) return;
    const openUrl = validOpen(target.getAttribute("data-rufi-open"));
    if (openUrl) {
      event.preventDefault();
      parent.postMessage({ type: "rufi-open", url: openUrl }, "*");
      return;
    }
    const askPrompt = validAsk(target.getAttribute("data-rufi-ask"));
    if (askPrompt) {
      event.preventDefault();
      parent.postMessage({ type: "rufi-ask", prompt: askPrompt }, "*");
    }
  };
  document.addEventListener("click", (event) => {
    const target = actionTarget(event.target);
    if (target) activate(target, event);
  });
  addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      parent.postMessage({ type: "rufi-visual-escape" }, "*");
      return;
    }
    if (event.repeat) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = actionTarget(event.target);
    if (!target || target.tagName.toUpperCase() === "BUTTON") return;
    activate(target, event);
  });
  if (document.body) attach();
  document.addEventListener("DOMContentLoaded", attach);
  addEventListener("load", attach);
})();`;

/**
 * What a visual's HTML loses before it is live: the elements that have no
 * job in a drawing of HTML, CSS and SVG and can reach out. A link's hints
 * (preconnect, dns-prefetch) reach the network in WebKit whatever the policy
 * says, a script's integrity can match a hash the policy allows, and a meta
 * can refresh or set a policy of its own. A visual has no links either: its
 * `a` elements, HTML and SVG, give way to what they hold, and an image map's
 * `area` goes. A click on one reaches Rufi's own address, value in hand, and
 * one for a new window connects in WebKit though the window never opens.
 */
const REFUSED = "link, meta, base, script, iframe, frame, object, embed, area";

/** JSON that can sit inside a script element: no "</script>" in it. */
const inScript = (value: unknown) =>
  JSON.stringify(value).replace(/</g, "\\u003c");

/**
 * The page's own script: it takes the visual once, from the screen that
 * framed it. It parses the HTML in a template, which loads and runs nothing,
 * takes out what REFUSED names, and unwraps every link. It writes in a
 * document with the theme as data, the card script, Rufi's Tailwind theme
 * and the visual's own script (`kit`), which keep this page's policy, and
 * then puts the visual in its body as parsed, never parsing it a second time,
 * and has the visual's own script draw its charts. A chart's JSON block
 * becomes a canvas holding the JSON as text before any script is taken out.
 */
const hostOf = (kit: string) => `(() => {
  const parent = window.parent;
  if (parent === window) return;
  ${ACTION_VALIDATORS_JS}
  const card = ${inScript(CARD)};
  const kit = ${inScript(kit)};
  const take = (event) => {
    const data = event.data;
    if (event.source !== parent || !data || data.type !== "rufi-visual" || typeof data.html !== "string") return;
    removeEventListener("message", take);
    const inert = document.createElement("template");
    inert.innerHTML = data.html;
    // A chart's JSON (ADR 0037): a canvas in its place, holding the JSON as
    // text, before every script is taken out; it is never parsed as HTML.
    for (const block of inert.content.querySelectorAll("script[data-rufi-chart]")) {
      if ((block.getAttribute("type") || "").toLowerCase() !== "application/json") continue;
      const box = document.createElement("div");
      box.style.position = "relative";
      const canvas = document.createElement("canvas");
      canvas.setAttribute("role", "img");
      const label = block.getAttribute("aria-label");
      if (label) canvas.setAttribute("aria-label", label);
      canvas.setAttribute("data-rufi-chart", block.textContent);
      box.append(canvas);
      block.replaceWith(box);
    }
    for (const element of inert.content.querySelectorAll(${JSON.stringify(REFUSED)})) element.remove();
    for (const link of inert.content.querySelectorAll("a")) link.replaceWith(...link.childNodes);
    for (const element of inert.content.querySelectorAll("[data-rufi-open], [data-rufi-ask]")) {
      const tag = element.tagName.toUpperCase();
      const nestedInButton = Boolean(element.parentElement && element.parentElement.closest("button"));
      const allowed = element.namespaceURI === "http://www.w3.org/1999/xhtml" && ACTION_TAGS.has(tag) && !nestedInButton;
      const openUrl = allowed ? validOpen(element.getAttribute("data-rufi-open")) : null;
      const askPrompt = allowed && !openUrl ? validAsk(element.getAttribute("data-rufi-ask")) : null;
      if (openUrl) {
        element.setAttribute("data-rufi-open", openUrl);
        element.removeAttribute("data-rufi-ask");
      } else {
        element.removeAttribute("data-rufi-open");
        if (askPrompt) {
          element.setAttribute("data-rufi-ask", askPrompt);
        } else {
          element.removeAttribute("data-rufi-ask");
        }
      }
      if (openUrl || askPrompt) {
        if (tag === "BUTTON") {
          if (!element.hasAttribute("type")) element.setAttribute("type", "button");
        } else if (!element.closest("summary")) {
          if (!element.hasAttribute("role")) element.setAttribute("role", "button");
          if (!element.hasAttribute("tabindex")) element.setAttribute("tabindex", "0");
        }
      }
    }
    const theme = JSON.stringify(data.theme ?? null).replace(/</g, "\\\\u003c");
    document.open();
    document.write('<!doctype html><html><head><meta charset="utf-8"><script type="application/json" id="${THEME_ID}">' + theme + '</' + 'script><script>' + card + '</' + 'script><style type="text/tailwindcss">${TAILWIND}</style><script>' + kit + '</' + 'script></head><body></body></html>');
    document.close();
    document.body.append(inert.content);
    // Rufi's charts, now the visual is in.
    if (window.rufiVisual) window.rufiVisual.draw();
  };
  addEventListener("message", take);
})();`;

const pageOf = (host: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Visual</title></head><body><script>${host}</script></body></html>`;

const hash = (script: string) =>
  `'sha256-${createHash("sha256").update(script).digest("base64")}'`;

/**
 * Its own policy, in place of the screens', not beside it: only Rufi's
 * scripts (the page's, the card script and the visual's own), inline
 * styles, and pictures and fonts in the visual itself.
 * Connections, frames and workers fall back to none. A second policy, which
 * the browser enforces as well, allows no script from a file: a hash alone
 * allows a script file whose `integrity` names it, and its request leaves
 * before the file is checked.
 */
const policyOf = (host: string, kit: string) =>
  [
    "sandbox allow-scripts",
    "default-src 'none'",
    `script-src ${hash(host)} ${hash(CARD)} ${hash(kit)}`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
const NO_SCRIPT_FILES = "script-src 'unsafe-inline'";

/** Cached visual.js contents keyed by path + file mtime. */
const kitCache = new Map<string, { mtimeMs: number; kit: string }>();

/** Cached compiled visual-frame HTML + CSP + pre-gzipped bytes keyed by kit text. */
const frameCache = new Map<
  string,
  { page: string; policy: string; gzipped: Uint8Array<ArrayBuffer> }
>();

const gzipBytes = (text: string): Uint8Array<ArrayBuffer> => {
  const buf = gzipSync(Buffer.from(text, "utf8"));
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
};

/**
 * The visual's own script, as the screens' build made it
 * (apps/web/vite.config.ts): read and cached by file mtime so both Mac and
 * remote listeners reuse it without re-reading disk. With no screens (tests
 * that only use the API), none.
 */
export function visualKit(screens: string | undefined): string {
  if (screens === undefined) return "";
  const path = join(screens, "frame", "visual.js");
  let mtimeMs: number;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch (cause) {
    throw new Error(
      `The screens have no script for visuals (${path}): build them with pnpm --filter @rufi/web build.`,
      { cause },
    );
  }
  const cached = kitCache.get(path);
  if (cached?.mtimeMs === mtimeMs) return cached.kit;
  let kit: string;
  try {
    kit = readFileSync(path, "utf8");
  } catch (cause) {
    throw new Error(
      `The screens have no script for visuals (${path}): build them with pnpm --filter @rufi/web build.`,
      { cause },
    );
  }
  // It is written into the visual's document as a script element's text.
  if (/<\/script/i.test(kit)) {
    throw new Error(
      `The script for visuals can't end its own element (${path}).`,
    );
  }
  kitCache.set(path, { mtimeMs, kit });
  return kit;
}

/** Serves the page a visual draws in, with its own policy and `kit`. */
export function visualFrameRoute(app: App, kit: string): void {
  let compiled = frameCache.get(kit);
  if (!compiled) {
    const host = hostOf(kit);
    const page = pageOf(host);
    const policy = `${policyOf(host, kit)}, ${NO_SCRIPT_FILES}`;
    compiled = { page, policy, gzipped: gzipBytes(page) };
    frameCache.set(kit, compiled);
  }
  const { page, policy, gzipped } = compiled;
  app.get(VISUAL_FRAME_PATH, (c) => {
    // Two policies, by a comma: each holds on its own.
    c.header("Content-Security-Policy", policy);
    // A link's DNS lookup is no request a policy sees.
    c.header("X-DNS-Prefetch-Control", "off");
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "text/html; charset=utf-8");
    if (
      c.req.method !== "HEAD" &&
      acceptsGzip(c.req.header("accept-encoding"))
    ) {
      c.header("Content-Encoding", "gzip");
      c.header("Content-Length", String(gzipped.byteLength));
      c.header("Vary", "Accept-Encoding");
      return c.body(gzipped);
    }
    return c.body(page);
  });
}

/** Where the iPhone's native chat loads a visual's card, on the door. */
const VISUAL_CARD_PATH = "/visual-card.html";

/**
 * The card's own script, on the iPhone (ADR 0034, "For a screen of its
 * own"): the app gives it a visual and the theme (`rufiCard.show`), and it
 * sends them to the frame of the visual's page on every load of the frame,
 * and a new theme as it comes (`rufiCard.theme`). It passes the frame's two
 * messages, the height and that part didn't load, to the app, from that
 * frame alone.
 */
const CARD_HOST = `(() => {
  ${ACTION_VALIDATORS_JS}
  let frame = document.querySelector("iframe");
  let visual = null;
  let frameUsed = false;
  let showToken = null;
  const send = (event) => {
    if (event && event.target !== frame) return;
    if (!visual) return;
    frameUsed = true;
    frame.contentWindow?.postMessage({ type: "rufi-visual", html: visual.html, theme: visual.theme }, "*");
  };
  frame.addEventListener("load", send);
  window.rufiCard = {
    show(html, theme, token) {
      visual = { html, theme };
      showToken = typeof token === "number" ? token : null;
      if (!frameUsed) {
        send();
        return true;
      }
      const next = document.createElement("iframe");
      next.src = "${VISUAL_FRAME_PATH}";
      next.setAttribute("sandbox", "allow-scripts");
      next.referrerPolicy = "no-referrer";
      next.title = "Visual";
      next.addEventListener("load", send);
      frame.replaceWith(next);
      frame = next;
      frameUsed = false;
      return true;
    },
    theme(theme) {
      if (!visual) return;
      visual.theme = theme;
      frame.contentWindow?.postMessage({ type: "rufi-visual-theme", theme }, "*");
    },
  };
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== frame.contentWindow || !data) return;
    const post = (payload) => {
      if (showToken !== null) payload.token = showToken;
      window.webkit?.messageHandlers?.card?.postMessage(payload);
    };
    if (data.type === "rufi-visual-height") {
      if (typeof data.height === "number" && Number.isFinite(data.height) && data.height >= 0) {
        post({ type: data.type, height: data.height });
      }
    } else if (data.type === "rufi-visual-broken") {
      post({ type: data.type, height: 0 });
    } else if (data.type === "rufi-open" && typeof data.url === "string") {
      const url = validOpen(data.url);
      if (url) post({ type: "rufi-open", url });
    } else if (data.type === "rufi-ask" && typeof data.prompt === "string") {
      const prompt = validAsk(data.prompt);
      if (prompt) post({ type: "rufi-ask", prompt });
    }
  });
})();`;

const CARD_STYLE =
  "html,body{margin:0;background:transparent}iframe{display:block;border:0;width:100%;height:100vh}";

const CARD_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Visual</title><style>${CARD_STYLE}</style></head><body><iframe src="${VISUAL_FRAME_PATH}" sandbox="allow-scripts" referrerpolicy="no-referrer" title="Visual"></iframe><script>${CARD_HOST}</script></body></html>`;

/**
 * Its policy: its own script and style by their hashes, a frame of the
 * door's own pages only (the visual's), nothing else in or out, and no page
 * may frame it.
 */
const CARD_CSP = [
  "default-src 'none'",
  `script-src ${hash(CARD_HOST)}`,
  `style-src ${hash(CARD_STYLE)}`,
  "frame-src 'self'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const CARD_PAGE_GZIPPED = gzipBytes(CARD_PAGE);

/**
 * Serves the page the iPhone's native chat loads a visual's card in: it
 * frames the visual's page, from the door's own origin as that page asks,
 * and holds nothing itself.
 */
export function visualCardRoute(app: App): void {
  app.get(VISUAL_CARD_PATH, (c) => {
    c.header("Content-Security-Policy", CARD_CSP);
    c.header("X-DNS-Prefetch-Control", "off");
    c.header("Cache-Control", "no-store");
    c.header("Content-Type", "text/html; charset=utf-8");
    if (
      c.req.method !== "HEAD" &&
      acceptsGzip(c.req.header("accept-encoding"))
    ) {
      c.header("Content-Encoding", "gzip");
      c.header("Content-Length", String(CARD_PAGE_GZIPPED.byteLength));
      c.header("Vary", "Accept-Encoding");
      return c.body(CARD_PAGE_GZIPPED);
    }
    return c.body(CARD_PAGE);
  });
}
