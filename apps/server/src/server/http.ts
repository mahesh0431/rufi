// What every listener of Rufi's API shares: the answer to an error, the
// headers on every response (the CSP first of all), and the body limits.
// A listener puts its own checks of where a request comes from and who
// sends it (`guard`) between the headers and the limits, so a refused
// request still carries the headers.
import { promisify } from "node:util";
import { gzip as gzipCallback } from "node:zlib";
import type { HttpBindings } from "@hono/node-server";
import { Result, Schema } from "effect";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { etag, RETAINED_304_HEADERS } from "hono/etag";
import { except } from "hono/combine";
import { errorCode, type Log } from "../platform/logs.ts";

const gzip = promisify(gzipCallback);

/** Minimum response body size in bytes before applying gzip compression. */
const GZIP_MIN_BYTES = 1024;
/** Compressible text/JSON/JS/CSS/SVG types; excludes streams and pre-compressed binaries. */
const COMPRESSIBLE =
  /^(?:text\/(?!event-stream\b)|application\/(?:json|javascript|xml)\b|image\/svg\+xml\b)/i;

/** Whether `Accept-Encoding` permits gzip per RFC 9110 (respecting q=0). */
export function acceptsGzip(header: string | undefined): boolean {
  if (!header) return false;
  let gzipQ: number | undefined;
  let wildcardQ: number | undefined;
  for (const part of header.split(",")) {
    const [rawCoding = "", ...params] = part.split(";");
    const coding = rawCoding.trim().toLowerCase();
    if (coding !== "gzip" && coding !== "x-gzip" && coding !== "*") continue;
    let q = 1;
    for (const param of params) {
      const [k, v] = param.split("=");
      if (k?.trim().toLowerCase() === "q" && v !== undefined) {
        const parsed = Number(v.trim());
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) q = parsed;
      }
    }
    if (coding === "*") wildcardQ = q;
    else gzipQ = q;
  }
  if (gzipQ !== undefined) return gzipQ > 0;
  return wildcardQ !== undefined && wildcardQ > 0;
}

/** Merges `token` into a `Vary` header without clobbering existing tokens. */
function mergedVary(existing: string | null, token: string): string {
  if (!existing) return token;
  const parts = existing.split(",").map((part) => part.trim().toLowerCase());
  return parts.includes(token.toLowerCase())
    ? existing
    : `${existing}, ${token}`;
}

const validate = etag({
  weak: true,
  retainedHeaders: [
    ...RETAINED_304_HEADERS,
    "content-security-policy",
    "x-content-type-options",
    "referrer-policy",
    "cross-origin-opener-policy",
  ],
});

/** Run after the route has checked person scope, before shared gzip. */
export const conditional: MiddlewareHandler = async (c, next) => {
  await next();
  if (
    c.req.method !== "GET" ||
    c.res.status !== 200 ||
    !c.res.headers.get("content-type")?.startsWith("application/json")
  )
    return;
  c.res.headers.set(
    "Vary",
    mergedVary(c.res.headers.get("Vary"), "Accept-Encoding"),
  );
  await validate(c, async () => {});
};

/** A listener of Rufi's API. */
export type App = Hono<{ Bindings: HttpBindings }>;

/**
 * The screens' policy: only Rufi's own code and styles. Frames: a
 * document's original (a blob the page made) and Rufi's own pages, which
 * only a reply's visual frames (visual-frame.ts); every other page refuses
 * to be framed. A frame can't move itself to another origin either.
 */
const APP_CSP =
  "default-src 'self'; img-src 'self' data: blob:; frame-src blob: 'self'; connect-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** The most one add of documents may hold: many photos, or a long PDF. */
const MAX_ADD_BYTES = 256 * 1024 * 1024;
/** The address documents are added at; it takes files, so a larger body. */
const ADD_PATH = /^\/api\/people\/[^/]+\/documents$/;

export class HttpError extends Error {
  readonly status:
    | 400
    | 401
    | 403
    | 404
    | 409
    | 410
    | 413
    | 422
    | 500
    | 502
    | 503;
  /** More of the answer, beside the error. */
  readonly more: Record<string, unknown>;
  constructor(
    status: HttpError["status"],
    message: string,
    more: Record<string, unknown> = {},
  ) {
    super(message);
    this.status = status;
    this.more = more;
  }
}

/**
 * Sets up `app` with what every listener shares, `guard` in its place, and
 * gives the larger body limit an add of documents takes.
 */
export function shared(
  app: App,
  { log, guard }: { log: Log; guard: MiddlewareHandler },
): { adds: MiddlewareHandler } {
  app.onError((error, c) => {
    if (error instanceof HttpError) {
      return c.json({ ...error.more, error: error.message }, error.status);
    }
    log("api.failed", { error: errorCode(error) });
    return c.json({ error: "Rufi had a problem with that request." }, 500);
  });
  app.notFound((c) => c.json({ error: "Not found." }, 404));

  // Every response: no framing, no sniffing, no referrer, no caching of API data,
  // and gzip compression for compressible responses >= 1 KB.
  app.use("*", async (c, next) => {
    c.header("Content-Security-Policy", APP_CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cross-Origin-Opener-Policy", "same-origin");
    if (c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-store");
    await next();
    const res = c.res;
    if (
      res.status < 200 ||
      res.status === 204 ||
      res.status === 304 ||
      res.headers.has("content-encoding")
    ) {
      return;
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (!COMPRESSIBLE.test(contentType)) return;
    if (c.req.method === "HEAD") {
      const vary = mergedVary(res.headers.get("Vary"), "Accept-Encoding");
      res.headers.set("Vary", vary);
      return;
    }
    if (!res.body) return;
    const raw = new Uint8Array(await res.arrayBuffer());
    const vary = mergedVary(res.headers.get("Vary"), "Accept-Encoding");
    if (
      raw.byteLength < GZIP_MIN_BYTES ||
      !acceptsGzip(c.req.header("accept-encoding"))
    ) {
      const headers = new Headers(res.headers);
      if (raw.byteLength >= GZIP_MIN_BYTES) headers.set("Vary", vary);
      c.res = new Response(raw, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
      if (raw.byteLength >= GZIP_MIN_BYTES) c.res.headers.set("Vary", vary);
      return;
    }
    const compressed = new Uint8Array(await gzip(raw));
    const headers = new Headers(res.headers);
    headers.set("Content-Encoding", "gzip");
    headers.set("Content-Length", String(compressed.byteLength));
    headers.set("Vary", vary);
    c.res = new Response(compressed, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
    // Hono's `c.res` setter copies earlier response headers onto the replacement;
    // enforce the final compressed representation headers afterward.
    c.res.headers.set("Content-Encoding", "gzip");
    c.res.headers.set("Content-Length", String(compressed.byteLength));
    c.res.headers.set("Vary", vary);
  });
  app.use("*", guard);

  const limit = (
    maxSize: number,
    refusal: string,
    more: Record<string, unknown> = {},
  ) =>
    bodyLimit({
      maxSize,
      onError: () => {
        throw new HttpError(413, refusal, more);
      },
    });
  const requests = limit(1024 * 1024, "That request is too large.");
  const adds = limit(
    MAX_ADD_BYTES,
    "Those files are too large to add at once (256 MB at most). Add fewer at a time.",
  );
  // An add of documents has its own, larger limit (`adds`, on its route).
  app.use(
    "/api/*",
    except(
      (c) => c.req.method === "POST" && ADD_PATH.test(c.req.path),
      requests,
    ),
  );
  return { adds };
}

/** The request's JSON body as `schema` reads it; a 400 with `refusal` if not. */
export async function body<S extends Schema.Codec<unknown, unknown>>(
  c: Context,
  schema: S,
  refusal = "That request isn't valid.",
): Promise<S["Type"]> {
  const parsed = Schema.decodeUnknownResult(schema)(
    await c.req.json().catch(() => undefined),
  );
  if (Result.isFailure(parsed)) {
    throw new HttpError(400, refusal);
  }
  return parsed.success;
}
