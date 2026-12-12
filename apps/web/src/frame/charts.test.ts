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
  page: "#fafafa",
  side: "#f5f6f8",
  accentInk: "#17606e",
  onAccent: "#ffffff",
  font: "sans-serif",
  size: 11,
  series: CHART_PALETTE.light,
};

const DARK_THEME: ChartTheme = {
  ink: "#e7e7e9",
  muted: "#a1a1aa",
  line: "#2d2d34",
  accent: "#5ac8d8",
  accentSoft: "#14333a",
  surface: "#1a1a1e",
  page: "#0e0e10",
  side: "#16161a",
  accentInk: "#7cd4e2",
  onAccent: "#0e0e10",
  font: "sans-serif",
  size: 11,
  series: CHART_PALETTE.dark,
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

    const desktop = prepareChartConfig(sample(), LIGHT_THEME, 640);
    expect(desktop.options["aspectRatio"]).toBe(2);

    const wideDesktop = prepareChartConfig(sample(), LIGHT_THEME, 900);
    expect(wideDesktop.options["aspectRatio"] as number).toBeCloseTo(
      900 / 340,
      2,
    );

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

  it("resolves single CSS var() colours and fill objects on datasets", () => {
    const config = prepareChartConfig(
      {
        type: "line",
        data: {
          labels: ["Aug", "Sep"],
          datasets: [
            {
              label: "TSH",
              backgroundColor: "var(--chart-1)",
              borderColor: "var(--chart-2)",
              pointBackgroundColor: "var(--surface)",
              pointBorderColor: "var(--chart-2)",
              hoverBackgroundColor: "var(--accent)",
              hoverBorderColor: "var(--ink)",
              fill: {
                target: "origin",
                above: "var(--accent-soft)",
                below: "var(--side)",
              },
              data: [2.1, 4.6],
            },
          ],
        },
      },
      LIGHT_THEME,
    );

    const ds = (config.data["datasets"] as Record<string, unknown>[])[0];
    expect(ds?.["backgroundColor"]).toBe(CHART_PALETTE.light[0]);
    expect(ds?.["borderColor"]).toBe(CHART_PALETTE.light[1]);
    expect(ds?.["pointBackgroundColor"]).toBe(LIGHT_THEME.surface);
    expect(ds?.["pointBorderColor"]).toBe(CHART_PALETTE.light[1]);
    expect(ds?.["hoverBackgroundColor"]).toBe(LIGHT_THEME.accent);
    expect(ds?.["hoverBorderColor"]).toBe(LIGHT_THEME.ink);
    expect(ds?.["fill"]).toEqual({
      target: "origin",
      above: LIGHT_THEME.accentSoft,
      below: LIGHT_THEME.side,
    });
  });

  it("resolves multi-colour CSS var() arrays on bar datasets", () => {
    const config = prepareChartConfig(
      {
        type: "bar",
        data: {
          labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
          datasets: [
            {
              label: "Activity",
              backgroundColor: [
                "var(--chart-1)",
                "var(--chart-2)",
                "var(--chart-3)",
                "var(--chart-4)",
                "var(--chart-5)",
              ],
              data: [5, 7, 6, 8, 9],
            },
          ],
        },
      },
      LIGHT_THEME,
    );

    const ds = (config.data["datasets"] as Record<string, unknown>[])[0];
    expect(ds?.["backgroundColor"]).toEqual(CHART_PALETTE.light.slice(0, 5));
  });

  it("uses fallback values in var(--missing, fallback) including nested vars", () => {
    const config = prepareChartConfig(
      {
        type: "bar",
        data: {
          labels: ["A", "B"],
          datasets: [
            {
              label: "Fallback test",
              backgroundColor: "var(--missing, #123456)",
              borderColor: "var(--also-missing, var(--chart-3))",
              hoverBackgroundColor: "var(--missing-rgb, rgb(12, 34, 56))",
              data: [1, 2],
            },
          ],
        },
      },
      LIGHT_THEME,
    );

    const ds = (config.data["datasets"] as Record<string, unknown>[])[0];
    expect(ds?.["backgroundColor"]).toBe("#123456");
    expect(ds?.["borderColor"]).toBe(CHART_PALETTE.light[2]);
    expect(ds?.["hoverBackgroundColor"]).toBe("rgb(12, 34, 56)");
  });

  it("falls back to themed palette when unknown var() has no fallback", () => {
    const config = prepareChartConfig(
      {
        type: "bar",
        data: {
          labels: ["A", "B"],
          datasets: [
            {
              label: "Scalar unknown",
              backgroundColor: "var(--nonexistent)",
              data: [1, 2],
            },
            {
              label: "Array unknown",
              backgroundColor: ["var(--chart-1)", "var(--nonexistent)"],
              data: [3, 4],
            },
          ],
        },
      },
      LIGHT_THEME,
    );

    const [scalarDs, arrayDs] = config.data["datasets"] as Record<
      string,
      unknown
    >[];
    expect(scalarDs?.["backgroundColor"]).toBe("rgba(36, 123, 140, 0.88)");
    expect(arrayDs?.["backgroundColor"]).toEqual([
      CHART_PALETTE.light[0],
      CHART_PALETTE.light[1],
    ]);
  });

  it("resolves CSS variables inside scale and plugin colour options", () => {
    const config = prepareChartConfig(
      {
        type: "line",
        data: {
          labels: ["Aug", "Sep"],
          datasets: [{ label: "HbA1c", data: [6.4, 6.1] }],
        },
        options: {
          scales: {
            y: {
              grid: { color: "var(--line)" },
              ticks: { color: "var(--muted)" },
              border: { color: "var(--line)" },
              title: {
                display: true,
                text: "HbA1c (%)",
                color: "var(--ink)",
              },
            },
          },
          plugins: {
            legend: { labels: { color: "var(--ink)" } },
            title: {
              display: true,
              text: "Trend",
              color: "var(--accent-ink)",
            },
            subtitle: {
              display: true,
              text: "Last 6 months",
              color: "var(--muted)",
            },
          },
        },
      },
      LIGHT_THEME,
    );

    const scales = config.options["scales"] as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    expect(scales["y"]?.["grid"]?.["color"]).toBe(LIGHT_THEME.line);
    expect(scales["y"]?.["ticks"]?.["color"]).toBe(LIGHT_THEME.muted);
    expect(scales["y"]?.["border"]?.["color"]).toBe(LIGHT_THEME.line);
    expect(scales["y"]?.["title"]?.["color"]).toBe(LIGHT_THEME.ink);

    const plugins = config.options["plugins"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(
      (plugins["legend"]?.["labels"] as Record<string, unknown> | undefined)?.[
        "color"
      ],
    ).toBe(LIGHT_THEME.ink);
    expect(plugins["title"]?.["color"]).toBe(LIGHT_THEME.accentInk);
    expect(plugins["subtitle"]?.["color"]).toBe(LIGHT_THEME.muted);
  });

  it("resolves distinct colours for light vs dark themes", () => {
    const make = () => ({
      type: "bar",
      data: {
        labels: ["Mon", "Tue"],
        datasets: [
          {
            label: "Steps",
            backgroundColor: ["var(--chart-1)", "var(--chart-2)"],
            borderColor: "var(--accent)",
            data: [8000, 9200],
          },
        ],
      },
      options: {
        scales: {
          y: {
            grid: { color: "var(--line)" },
            ticks: { color: "var(--muted)" },
          },
        },
      },
    });

    const light = prepareChartConfig(make(), LIGHT_THEME);
    const dark = prepareChartConfig(make(), DARK_THEME);

    const lightDs = (light.data["datasets"] as Record<string, unknown>[])[0];
    const darkDs = (dark.data["datasets"] as Record<string, unknown>[])[0];
    expect(lightDs?.["backgroundColor"]).toEqual(
      CHART_PALETTE.light.slice(0, 2),
    );
    expect(darkDs?.["backgroundColor"]).toEqual(CHART_PALETTE.dark.slice(0, 2));
    expect(lightDs?.["backgroundColor"]).not.toEqual(
      darkDs?.["backgroundColor"],
    );
    expect(lightDs?.["borderColor"]).toBe(LIGHT_THEME.accent);
    expect(darkDs?.["borderColor"]).toBe(DARK_THEME.accent);

    const lightY = (
      light.options["scales"] as Record<
        string,
        Record<string, Record<string, unknown>>
      >
    )["y"];
    const darkY = (
      dark.options["scales"] as Record<
        string,
        Record<string, Record<string, unknown>>
      >
    )["y"];
    expect(lightY?.["grid"]?.["color"]).toBe(LIGHT_THEME.line);
    expect(darkY?.["grid"]?.["color"]).toBe(DARK_THEME.line);
    expect(lightY?.["ticks"]?.["color"]).toBe(LIGHT_THEME.muted);
    expect(darkY?.["ticks"]?.["color"]).toBe(DARK_THEME.muted);
  });

  it("never mutates non-colour strings like dataset labels, point text, or titles", () => {
    const config = prepareChartConfig(
      {
        type: "line",
        data: {
          labels: ["var(--chart-1)", "var(--ink)"],
          datasets: [
            {
              label: "var(--chart-1) literal label",
              borderColor: "var(--chart-1)",
              data: [
                { x: "2026-01-01", y: 5.5, text: "var(--ink) literal text" },
              ],
            },
          ],
        },
        options: {
          plugins: {
            title: { display: true, text: "var(--accent) heading" },
          },
          scales: {
            y: {
              title: { display: true, text: "var(--muted) axis" },
            },
          },
        },
      },
      LIGHT_THEME,
    );

    expect(config.data["labels"]).toEqual(["var(--chart-1)", "var(--ink)"]);
    const ds = (config.data["datasets"] as Record<string, unknown>[])[0];
    expect(ds?.["label"]).toBe("var(--chart-1) literal label");
    expect(ds?.["borderColor"]).toBe(CHART_PALETTE.light[0]);
    expect(ds?.["data"]).toEqual([
      { x: "2026-01-01", y: 5.5, text: "var(--ink) literal text" },
    ]);
    const plugins = config.options["plugins"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(plugins["title"]?.["text"]).toBe("var(--accent) heading");
    const scales = config.options["scales"] as Record<
      string,
      Record<string, Record<string, unknown>>
    >;
    expect(scales["y"]?.["title"]?.["text"]).toBe("var(--muted) axis");
  });

  it("honours explicit fixed-height containers and caps wide desktop chart height", () => {
    const base = {
      type: "bar",
      data: {
        labels: ["2022", "2023", "2024"],
        datasets: [{ label: "Steps", data: [4000, 5200, 4800] }],
      },
      options: { aspectRatio: 1.35 },
    };

    const fixed = prepareChartConfig(
      structuredClone(base),
      LIGHT_THEME,
      960,
      false,
      undefined,
      { fixedHeight: true, containerWidth: 960 },
    );
    expect(fixed.options["maintainAspectRatio"]).toBe(false);
    expect(fixed.options["aspectRatio"]).toBeUndefined();

    const wideAuto = prepareChartConfig(
      structuredClone(base),
      LIGHT_THEME,
      960,
      false,
      undefined,
      { fixedHeight: false, containerWidth: 960 },
    );
    expect(wideAuto.options["maintainAspectRatio"]).toBe(true);
    expect(wideAuto.options["aspectRatio"] as number).toBeCloseTo(960 / 340, 2);

    const mobileAuto = prepareChartConfig(
      structuredClone(base),
      LIGHT_THEME,
      375,
      true,
      undefined,
      { fixedHeight: false, containerWidth: 343 },
    );
    expect(mobileAuto.options["aspectRatio"]).toBe(1.35);
  });
});
