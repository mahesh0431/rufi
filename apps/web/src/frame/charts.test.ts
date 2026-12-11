import { CHART_PALETTE } from "@rufi/brand/charts";
import { describe, expect, it } from "vitest";
import type { ChartTheme } from "../charts.ts";
import { prepareChartConfig } from "./charts.ts";

const LIGHT_THEME: ChartTheme = {
  ink: "#222222",
  muted: "#5f5f5f",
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
});
