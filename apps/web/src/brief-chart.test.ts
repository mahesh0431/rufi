import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BriefCharts } from "./brief-chart.tsx";

describe("BriefCharts pure React SVG rendering", () => {
  it("renders grounded lab and declarative charts using pure SVG elements and escapes text safely", () => {
    const html = renderToStaticMarkup(
      createElement(BriefCharts, {
        charts: [
          {
            title: "HbA1c <labs>",
            unit: "%",
            testId: "tst-hba1c",
            reference: { low: 4, high: 5.6, label: "4.0 - 5.6" },
            points: [
              { date: "2025-11-10", value: 7.1, label: "7.1", flag: "High" },
              { date: "2026-08-12", value: 6.8, label: "6.8", flag: "High" },
            ],
          },
          {
            title: "Monthly sleep",
            unit: "hr",
            points: [
              { date: "2026-07", value: 7.1 },
              { date: "2026-08", value: 7.4 },
            ],
          },
        ],
      }),
    );

    expect(html).toContain("<svg");
    expect(html).toContain('role="img"');
    expect(html).toContain("HbA1c &lt;labs&gt;");
    expect(html).not.toContain("<labs>");
    expect(html).toContain("Ref 4.0 - 5.6");
    expect(html).toContain("var(--accent-soft)");
    expect(html).toContain("var(--chart-1)");
    expect(html).toContain("7.1");
    expect(html).toContain("6.8");
    expect(html).toContain("Monthly sleep");
    expect(html).toContain("7.4");
  });

  it("renders nothing when charts is empty", () => {
    expect(
      renderToStaticMarkup(createElement(BriefCharts, { charts: [] })),
    ).toBe("");
  });
});
