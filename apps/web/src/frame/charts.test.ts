import { CHART_PALETTE } from "@rufi/brand/charts";
import { describe, expect, it } from "vitest";
import type { ChartTheme } from "../charts.ts";
import { prepareChartConfig } from "./charts.ts";

const LIGHT_THEME: ChartTheme = {
  ink: "#2e2e32",
  muted: "#6c6c75",
  line: "#e5e7eb",
  accent: "#1f7a8c",
  accentSoft: "#e4f3f6",
  surface: "#ffffff",
  font: "sans-serif",
  size: 11,
  series: CHART_PALETTE.light,
};

describe("visual frame chart defaults", () => {
  it("applies grid defaults only to referenced scales and never injects an unused y axis", () => {
    const config = prepareChartConfig(
      {
        type: "bar",
        data: {
          labels: ["Aug", "Sep"],
          datasets: [
            {
              label: "Glucose",
              yAxisID: "mg",
              data: [98, 104],
            },
          ],
        },
        options: {
          scales: {
            mg: { beginAtZero: true },
          },
        },
      },
      LIGHT_THEME,
    );

    const scales = config.options["scales"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(scales).sort()).toEqual(["mg", "x"]);
    expect(scales["y"]).toBeUndefined();
    expect(scales["x"]?.["grid"]).toEqual({ display: false });
    expect(scales["mg"]?.["grid"]).toEqual({ color: "#e5e7eb" });
    expect(scales["mg"]?.["border"]).toEqual({ display: false });
  });

  it("keeps default bar rounding and line shape defaults when a dataset only overrides colour", () => {
    const bar = prepareChartConfig(
      {
        type: "bar",
        data: {
          labels: ["Mon", "Tue"],
          datasets: [
            {
              label: "Steps",
              backgroundColor: "#4f46e5",
              data: [7000, 8200],
            },
            {
              label: "Explicit radius",
              backgroundColor: "#247b8c",
              borderRadius: 11,
              borderWidth: 2,
              data: [6000, 6400],
            },
          ],
        },
      },
      LIGHT_THEME,
    );

    const barDatasets = bar.data["datasets"] as Record<string, unknown>[];
    expect(barDatasets[0]?.["backgroundColor"]).toBe("#4f46e5");
    expect(barDatasets[0]?.["borderRadius"]).toBe(6);
    expect(barDatasets[0]?.["borderSkipped"]).toBe("bottom");
    expect(barDatasets[0]?.["borderColor"]).toBeUndefined();

    expect(barDatasets[1]?.["borderRadius"]).toBe(11);
    expect(barDatasets[1]?.["borderWidth"]).toBe(2);
    expect(barDatasets[1]?.["borderSkipped"]).toBe("bottom");

    const line = prepareChartConfig(
      {
        type: "line",
        data: {
          labels: ["Aug", "Sep"],
          datasets: [
            {
              label: "TSH",
              borderColor: "#c24a32",
              data: [2.1, 4.6],
            },
          ],
        },
      },
      LIGHT_THEME,
    );

    const lineDatasets = line.data["datasets"] as Record<string, unknown>[];
    expect(lineDatasets[0]?.["borderColor"]).toBe("#c24a32");
    expect(lineDatasets[0]?.["borderWidth"]).toBe(2);
    expect(lineDatasets[0]?.["tension"]).toBe(0.25);
  });

  it("uses 1.35 aspect ratio and at least 11px font on narrow phone viewports while preserving desktop 2:1 and explicit ratios", () => {
    const sample = () => ({
      type: "line",
      data: {
        labels: ["Aug", "Sep"],
        datasets: [{ label: "HbA1c", data: [6.4, 6.1] }],
      },
    });

    const mobile = prepareChartConfig(
      sample(),
      { ...LIGHT_THEME, size: 9 },
      390,
    );
    expect(mobile.options["aspectRatio"]).toBe(1.35);
    expect((mobile.options["font"] as Record<string, unknown>)["size"]).toBe(
      11,
    );

    const mobileLargerText = prepareChartConfig(
      sample(),
      { ...LIGHT_THEME, size: 14 },
      480,
    );
    expect(mobileLargerText.options["aspectRatio"]).toBeCloseTo(
      1.35 * (11 / 14),
    );
    expect(
      (mobileLargerText.options["font"] as Record<string, unknown>)["size"],
    ).toBe(14);

    const desktop = prepareChartConfig(sample(), LIGHT_THEME, 900);
    expect(desktop.options["aspectRatio"]).toBe(2);

    const explicit = prepareChartConfig(
      { ...sample(), options: { aspectRatio: 1.6 } },
      LIGHT_THEME,
      390,
    );
    expect(explicit.options["aspectRatio"]).toBe(1.6);
  });

  it("disables inline tooltips and touch hover on framed iOS charts while keeping expanded/desktop interactive", () => {
    const sample = () => ({
      type: "line",
      data: {
        labels: ["Aug", "Sep"],
        datasets: [{ label: "HbA1c", data: [6.4, 6.1] }],
      },
    });

    const inlineIos = prepareChartConfig(sample(), LIGHT_THEME, 390, true);
    expect(inlineIos.options["events"]).toEqual(["click"]);
    const inlineTooltip = (
      inlineIos.options["plugins"] as Record<string, Record<string, unknown>>
    )["tooltip"];
    expect(inlineTooltip?.["enabled"]).toBe(false);

    const expanded = prepareChartConfig(sample(), LIGHT_THEME, 390, false);
    expect(expanded.options["events"]).toBeUndefined();
    const expandedTooltip = (
      expanded.options["plugins"] as Record<string, Record<string, unknown>>
    )["tooltip"];
    expect(expandedTooltip?.["enabled"]).toBeUndefined();
  });
});
