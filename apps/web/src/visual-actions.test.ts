import { describe, expect, it } from "vitest";
import {
  ownPage,
  resolveVisualOpen,
  sanitizeVisualAskPrompt,
  validateVisualOpenUrl,
} from "./visual-actions.ts";

describe("visual action validation and routing", () => {
  it("resolves allowlisted in-app routes strictly within the active person", () => {
    expect(resolveVisualOpen("asha", "rufi:/tests/tst-hba1c")).toEqual({
      kind: "page",
      href: "/people/asha/tests/tst-hba1c",
    });
    expect(resolveVisualOpen("asha", "rufi:/documents/doc-asha-aug")).toEqual({
      kind: "page",
      href: "/people/asha/documents/doc-asha-aug",
    });
    expect(resolveVisualOpen("asha", "rufi:/visits/vis-a1")).toEqual({
      kind: "page",
      href: "/people/asha/visits/vis-a1",
    });
    expect(
      resolveVisualOpen("asha", "rufi:/record/condition?open=cond-a1"),
    ).toEqual({
      kind: "page",
      href: "/people/asha/record/condition?open=cond-a1",
    });
    expect(resolveVisualOpen("asha", "rufi:/follow-ups")).toEqual({
      kind: "page",
      href: "/people/asha/follow-ups",
    });
    expect(resolveVisualOpen("asha", "rufi:/settings/profile")).toEqual({
      kind: "settings",
      group: "general",
    });
    expect(resolveVisualOpen("asha", "rufi:/settings/chat")).toEqual({
      kind: "settings",
      group: "ai",
    });
  });

  it("rejects external schemes, cross-person attempts, traversal, and query/hash tricks", () => {
    const hostile = [
      "https://evil.example",
      "http://127.0.0.1:4312/api/people",
      "javascript:alert(1)",
      "data:text/html,hi",
      "rufi://tests/1",
      "rufi:/people/ravi/tests/tst-hba1c",
      "rufi:/chat",
      "rufi:/api/people",
      "rufi:/tests/../people/ravi/tests/tst-hba1c",
      "rufi:/tests/%2e%2e/people/ravi/tests/tst-hba1c",
      "rufi:/tests/%252e%252e/people/ravi",
      "rufi:/tests/tst-hba1c?hba1c=6.4",
      "rufi:/tests/tst-hba1c?settings=data",
      "rufi:/tests/tst-hba1c#top",
      "rufi:/settings/unknown",
      "rufi:/documents/doc-1?open=1",
      "rufi:/tests",
      "rufi:/tests/a/b",
      "rufi:/visits",
      "rufi:/record",
      "rufi:/follow-ups/extra",
    ];
    for (const url of hostile) {
      expect(validateVisualOpenUrl(url), `validate: ${url}`).toBeNull();
      expect(resolveVisualOpen("asha", url), `resolve: ${url}`).toBeNull();
    }
    expect(resolveVisualOpen("", "rufi:/tests/tst-hba1c")).toBeNull();
    expect(ownPage("asha", "/../ravi/tests/tst-hba1c")).toBeUndefined();
    expect(ownPage("asha", "/%2e%2e/ravi/tests/tst-hba1c")).toBeUndefined();
  });

  it("sanitizes and caps visual follow-up prompts", () => {
    expect(sanitizeVisualAskPrompt("  Compare\nLDL\tand ApoB  ")).toBe(
      "Compare LDL and ApoB",
    );
    expect(sanitizeVisualAskPrompt("a".repeat(300))).toBe("a".repeat(240));
    expect(sanitizeVisualAskPrompt("  \n\t\u0000 ")).toBeNull();
    // Strips bidi overrides, C1 controls, zero-width chars, and never splits surrogate pairs.
    expect(sanitizeVisualAskPrompt("\u202E")).toBeNull();
    expect(sanitizeVisualAskPrompt("\u200B\u2066\uFEFF")).toBeNull();
    expect(sanitizeVisualAskPrompt("Check \u202EL\u0085DL")).toBe("Check LDL");
    const emojiEdge = `${"a".repeat(239)}🩺tail`;
    const capped = sanitizeVisualAskPrompt(emojiEdge);
    expect(capped).toBe(`${"a".repeat(239)}🩺`);
    expect(Array.from(capped ?? "")).toHaveLength(240);
  });
});
