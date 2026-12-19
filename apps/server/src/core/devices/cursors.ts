import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
// Per-process HMAC key binding opaque pagination cursors to person & filters.
const CURSOR_SECRET = randomBytes(32);

export function signHmac(payload: object): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", CURSOR_SECRET)
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

export function verifyHmac(token: string): Record<string, unknown> | undefined {
  const parts = token.split(".");
  if (parts.length !== 2) return undefined;
  const [body = "", sig = ""] = parts;
  const want = createHmac("sha256", CURSOR_SECRET)
    .update(body)
    .digest("base64url");
  const sigBuf = Buffer.from(sig);
  const wantBuf = Buffer.from(want);
  if (sigBuf.length !== wantBuf.length || !timingSafeEqual(sigBuf, wantBuf)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  return parsed as Record<string, unknown>;
}
