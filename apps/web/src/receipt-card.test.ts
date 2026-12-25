import type { ReceiptData } from "@rufi/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  RECEIPT_CARD_VISIBLE,
  ReceiptCardView,
  ReceiptEntryView,
  resolveReceiptTarget,
} from "./receipt-card.tsx";

describe("resolveReceiptTarget", () => {
  it("scopes in-app paths strictly to the active person and resolves profile settings", () => {
    expect(resolveReceiptTarget("asha", "/tests/tst-hba1c?open=res-1")).toEqual(
      {
        kind: "page",
        href: "/people/asha/tests/tst-hba1c?open=res-1",
      },
    );
    expect(
      resolveReceiptTarget("asha", "/record/medicine_use?open=med-1"),
    ).toEqual({
      kind: "page",
      href: "/people/asha/record/medicine_use?open=med-1",
    });
    expect(resolveReceiptTarget("asha", "/visits/vis-1")).toEqual({
      kind: "page",
      href: "/people/asha/visits/vis-1",
    });
    expect(resolveReceiptTarget("asha", "/follow-ups?open=fu-1")).toEqual({
      kind: "page",
      href: "/people/asha/follow-ups?open=fu-1",
    });
    expect(resolveReceiptTarget("asha", "/record/allergy")).toEqual({
      kind: "page",
      href: "/people/asha/record/allergy",
    });
    expect(resolveReceiptTarget("asha", "/settings/profile")).toEqual({
      kind: "settings",
      group: "general",
    });
  });

  it("rejects traversal, external schemes, protocol-relative paths, unknown settings, and missing personId", () => {
    const rejected = [
      undefined,
      "",
      "https://evil.example/tests/1",
      "http://127.0.0.1/api/people",
      "javascript:alert(1)",
      "//evil.example/tests/1",
      "/../ravi/record/allergy",
      "/%2e%2e/ravi/record/allergy",
      "/record/../../ravi/tests/1",
      "/record\\allergy",
      "/settings/unknown",
    ];
    for (const path of rejected) {
      expect(resolveReceiptTarget("asha", path), String(path)).toBeNull();
    }
    expect(
      resolveReceiptTarget("", "/record/medicine_use?open=med-1"),
    ).toBeNull();
  });
});

describe("ReceiptCardView", () => {
  it("renders a crisp single-item card with scoped link, detail and source, and no word for an add", () => {
    const receipt: ReceiptData = {
      title: "Saved",
      items: [
        {
          action: "add",
          category: "Medicine",
          label: "Vitamin D3 10,000 IU",
          detail: "directions daily · start 12 Dec 2026",
          source: "Your message",
          path: "/record/medicine_use?open=med-1",
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(ReceiptCardView, {
        id: "rcpt-1",
        receipt,
        personId: "asha",
        expanded: false,
      }),
    );

    expect(html).toContain('data-receipt-card=""');
    expect(html).toContain("Saved");
    expect(html).not.toContain("tabular-nums");
    expect(html).toContain("Vitamin D3 10,000 IU");
    expect(html).toContain("Medicine");
    expect(html).toContain(
      "directions daily · start 12 Dec 2026 · Your message",
    );
    expect(html).not.toContain("Added");
    expect(html).toContain(
      'href="/people/asha/record/medicine_use?open=med-1"',
    );
    expect(html).not.toContain("Show ");
  });

  it("leads a result with its test and its value, apart from the lab's flag", () => {
    const html = renderToStaticMarkup(
      createElement(ReceiptCardView, {
        id: "rcpt-ldl",
        receipt: {
          title: "Saved",
          items: [
            {
              action: "add",
              category: "Lab result",
              label: "LDL 162 mg/dL · High",
              name: "LDL",
              value: "162 mg/dL",
              flag: "High",
              detail: "range <100 · Fasting · 11 Dec 2026",
            },
          ],
        },
        personId: "ravi",
        expanded: false,
      }),
    );
    const said = html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");
    expect(said).toBe(
      "|Saved|LDL|range &lt;100 · Fasting · 11 Dec 2026|High|162 mg/dL|",
    );
  });

  it("renders sub-agent label, count badge, non-navigable removed row, and blocks hostile paths", () => {
    const receipt: ReceiptData = {
      title: "Saved from Sunrise Labs.pdf",
      by: "Lab helper",
      items: [
        {
          action: "remove",
          category: "Medicine",
          label: "Creatine 5 g",
        },
        {
          action: "change",
          category: "Lab result",
          label: "HbA1c 6.4 %",
          detail: "value 5.9 % → 6.4 %",
          path: "/../ravi/tests/tst-hba1c",
        },
        {
          action: "change",
          category: "Profile",
          label: "Your profile",
          detail: "blood group Not set → O+",
          path: "/settings/profile",
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(ReceiptCardView, {
        id: "rcpt-2",
        receipt,
        personId: "asha",
        expanded: false,
      }),
    );

    expect(html).toContain("Saved from Sunrise Labs.pdf");
    expect(html).toContain("Lab helper");
    expect(html).toContain("3 items");
    expect(html).toContain("Removed");
    expect(html).toContain("Changed");
    expect(html).not.toContain("href=");
    // Profile row renders a Settings button.
    expect(html).toContain("<button");
    expect(html).toContain("Your profile");
  });

  it("folds saves past 4 rows behind Show N more and reveals all rows when expanded", () => {
    const items = Array.from({ length: RECEIPT_CARD_VISIBLE + 2 }, (_, i) => ({
      action: "add" as const,
      category: "Lab result",
      label: `Marker ${String(i + 1)}`,
      detail: `value ${String(i + 1)}`,
      path: `/tests/tst-${String(i + 1)}?open=res-${String(i + 1)}`,
    }));
    const receipt: ReceiptData = {
      title: "Saved from annual-labs.pdf",
      items,
    };

    const collapsed = renderToStaticMarkup(
      createElement(ReceiptCardView, {
        id: "rcpt-many",
        receipt,
        personId: "asha",
        expanded: false,
      }),
    );
    expect(collapsed).toContain("6 items");
    expect(collapsed).toContain("Marker 4");
    expect(collapsed).not.toContain("Marker 5");
    expect(collapsed).toContain("Show 2 more");
    expect(collapsed).toContain('aria-expanded="false"');

    const expanded = renderToStaticMarkup(
      createElement(ReceiptCardView, {
        id: "rcpt-many",
        receipt,
        personId: "asha",
        expanded: true,
      }),
    );
    expect(expanded).toContain("Marker 5");
    expect(expanded).toContain("Marker 6");
    expect(expanded).toContain("Show less");
    expect(expanded).toContain('aria-expanded="true"');
  });

  it("keeps legacy Markdown receipt rendering intact when structured receipt is absent or empty", () => {
    const legacy = renderToStaticMarkup(
      createElement(ReceiptEntryView, {
        id: "rcpt-legacy",
        text: "**Saved**\n\n- Added medicine use **Vitamin D 10,000 IU**: directions *daily*",
        personId: "asha",
        expanded: false,
      }),
    );
    expect(legacy).toContain("<strong>Saved</strong>");
    expect(legacy).toContain("Vitamin D 10,000 IU");
    expect(legacy).not.toContain('data-receipt-card=""');

    const emptyItems = renderToStaticMarkup(
      createElement(ReceiptEntryView, {
        id: "rcpt-empty",
        text: "**Saved**\n\n- Fallback line",
        receipt: { title: "Saved", items: [] },
        personId: "asha",
        expanded: false,
      }),
    );
    expect(emptyItems).toContain("Fallback line");
    expect(emptyItems).not.toContain('data-receipt-card=""');
  });
});
