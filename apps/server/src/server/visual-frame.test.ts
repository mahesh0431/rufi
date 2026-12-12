import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { App } from "./http.ts";
import { visualCardRoute, visualFrameRoute } from "./visual-frame.ts";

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

  it("validates finite non-negative numeric heights in the iPhone card wrapper", async () => {
    const app: App = new Hono();
    visualCardRoute(app);
    const response = await app.request("/visual-card.html");
    expect(response.status).toBe(200);

    const csp = response.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");

    const html = await response.text();
    expect(html).toContain(
      'typeof data.height === "number" && Number.isFinite(data.height) && data.height >= 0',
    );
    expect(html).not.toContain("Number(data.height) || 0");
  });
});
