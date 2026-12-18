import { createHash } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { App } from "./http.ts";
import {
  sanitizeVisualAskPrompt,
  VISUAL_ASK_MAX_CHARS,
  validateVisualOpenUrl,
  visualCardRoute,
  visualFrameRoute,
} from "./visual-frame.ts";

const sha256 = (text: string) =>
  `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

describe("visual frame and card pages", () => {
  it("keeps full Tailwind palette and shadows alongside Rufi semantic tokens and strict CSP", async () => {
    const app: App = new Hono();
    visualFrameRoute(app, "window.rufiVisual = { draw() {} };");
    const response = await app.request("/visual-frame.html");
    expect(response.status).toBe(200);

    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("sandbox allow-scripts; default-src 'none'");
    expect(csp).toContain(", script-src 'unsafe-inline'");
    expect([...csp.matchAll(/'sha256-[^']+'/g)]).toHaveLength(3);
    expect(response.headers.get("x-dns-prefetch-control")).toBe("off");
    expect(response.headers.get("cache-control")).toBe("no-store");

    const html = await response.text();
    const hostScript = /<script>([\s\S]*)<\/script><\/body>/.exec(html)?.[1];
    expect(hostScript).toBeDefined();
    expect(csp).toContain(sha256(hostScript ?? ""));

    expect(html).toContain(
      "@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));",
    );
    expect(html).toContain("--color-surface:var(--surface)");
    expect(html).toContain("--color-chart-1:var(--chart-1)");
    expect(html).toContain("--color-chart-6:var(--chart-6)");
    expect(html).toContain("--font-sans:var(--font-ui)");
    expect(html).toContain("@layer base{th,td{padding:0.25rem 0.5rem}}");
    for (const reset of [
      "--color-*:initial",
      "--shadow-*:initial",
      "--inset-shadow-*:initial",
      "--drop-shadow-*:initial",
      "--text-shadow-*:initial",
    ]) {
      expect(html).not.toContain(reset);
    }
  });

  it("validates finite non-negative numeric heights and interactive actions in the iPhone card wrapper", async () => {
    const app: App = new Hono();
    visualCardRoute(app);
    const response = await app.request("/visual-card.html");
    expect(response.status).toBe(200);

    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");

    const html = await response.text();
    const cardScript = /<script>([\s\S]*)<\/script><\/body>/.exec(html)?.[1];
    expect(cardScript).toBeDefined();
    expect(csp).toContain(sha256(cardScript ?? ""));
    expect(html).toContain("frame.replaceWith(");
    expect(html).toContain("payload.token");
    expect(html).toContain(
      'typeof data.height === "number" && Number.isFinite(data.height) && data.height >= 0',
    );
    expect(html).not.toContain("Number(data.height) || 0");
    expect(html).toContain('data.type === "rufi-open"');
    expect(html).toContain('data.type === "rufi-ask"');
  });

  it("accepts only strictly allowlisted read-only Rufi routes for data-rufi-open", () => {
    const accepted = [
      "rufi:/tests/tst-hba1c",
      "rufi:/tests/tst-hba1c?open=res-a5",
      "rufi:/documents",
      "rufi:/documents/doc-asha-aug",
      "rufi:/visits/vis-a1",
      "rufi:/record/lab_result",
      "rufi:/record/condition?open=cond-a1",
      "rufi:/record/measurement?open=res-a5&kind=result",
      "rufi:/follow-ups",
      "rufi:/follow-ups?open=fu-1",
      "rufi:/settings",
      "rufi:/settings/profile",
      "rufi:/settings/ai",
      "  rufi:/tests/tst-tsh  ",
    ];
    for (const raw of accepted) {
      expect(validateVisualOpenUrl(raw)).toBe(raw.trim());
    }

    const rejected: unknown[] = [
      null,
      undefined,
      123,
      "",
      "   ",
      "https://evil.example/tests/1",
      "http://127.0.0.1:4312/api/people",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "RUFI:/tests/tst-hba1c",
      "rufi://tests/tst-hba1c",
      "rufi:/people/ravi/tests/tst-hba1c",
      "rufi:/chat",
      "rufi:/api/people",
      "rufi:/sign-in",
      "rufi:/settings/unknown",
      "rufi:/tests/..",
      "rufi:/tests/../people/ravi/tests/tst-1",
      "rufi:/tests/.",
      "rufi:/tests/%2e%2e/people/ravi",
      "rufi:/tests/%252e%252e/people/ravi",
      "rufi:/tests/a%2fb",
      "rufi:/tests/a%5cb",
      "rufi:/tests/%ZZ",
      "rufi:/tests//tst-1",
      "rufi:/tests/",
      "rufi:/tests/tst-1?hba1c=6.4",
      "rufi:/tests/tst-1?settings=data",
      "rufi:/tests/tst-1?open=../other",
      "rufi:/tests/tst-1?open=a&extra=1",
      "rufi:/tests/tst-1#section",
      "rufi:/documents/doc-1?open=1",
      "rufi:/settings/profile?open=1",
      "rufi:/tests/tst-1\nfoo",
      `rufi:/tests/${"a".repeat(300)}`,
    ];
    for (const raw of rejected) {
      expect(
        validateVisualOpenUrl(raw),
        `expected reject: ${String(raw)}`,
      ).toBe(null);
    }
  });

  it("sanitizes data-rufi-ask prompts by stripping control chars and capping length", () => {
    expect(sanitizeVisualAskPrompt("  Ask about\nmy\tLDL  ")).toBe(
      "Ask about my LDL",
    );
    expect(sanitizeVisualAskPrompt("Explain \u0000HbA1c\u0007 trend")).toBe(
      "Explain HbA1c trend",
    );
    expect(sanitizeVisualAskPrompt("a".repeat(VISUAL_ASK_MAX_CHARS + 50))).toBe(
      "a".repeat(VISUAL_ASK_MAX_CHARS),
    );
    expect(sanitizeVisualAskPrompt("")).toBeNull();
    expect(sanitizeVisualAskPrompt("   \n\t  ")).toBeNull();
    expect(sanitizeVisualAskPrompt("\u0000\u001f\u007f")).toBeNull();
    expect(sanitizeVisualAskPrompt(42)).toBeNull();
  });

  it("includes uniform tinted button styles and chevron affordance for visual actions in CARD", async () => {
    const app: App = new Hono();
    visualFrameRoute(app, "window.rufiVisual = { draw() {} };");
    const response = await app.request("/visual-frame.html");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("button[data-rufi-ask]{");
    expect(html).toContain("width:100%");
    expect(html).toContain("button[data-rufi-ask]::after{content:'›'");
    expect(html).toContain("button[data-rufi-open]{");
  });
});
