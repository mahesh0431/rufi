/**
 * The scenes behind a widget: a sky, soft light and land in its signal's own
 * hue. An author names one (`"look": { "world": "sleep" }`); the shapes here
 * are the plain nodes the iPhone already draws.
 */
import type { World } from "./palette.ts";
import type { Fill, WidgetNode } from "./spec.ts";

interface Scene {
  sky: string[];
  /** Two lights, one in each corner: the colour at its centre. */
  lights: readonly [Light, Light];
  /** The land, from the back to the front, each a filled wave. */
  land: { path: string; colours: string[] }[];
  /** Something small in the open sky, for a scene that isn't behind cards. */
  detail?: WidgetNode;
}
interface Light {
  colour: string;
  x: number;
  y: number;
  size: number;
}

/** A path's command with its numbers, cut to two decimals. */
const draw = (command: string, ...numbers: number[]) =>
  [command, ...numbers.map((n) => String(Number(n.toFixed(2))))].join(" ");

/** A small star with four points. */
const star = (x: number, y: number, r: number) => {
  const i = r / 3;
  return [
    draw("M", x, y - r),
    draw("L", x + i, y - i),
    draw("L", x + r, y),
    draw("L", x + i, y + i),
    draw("L", x, y + r),
    draw("L", x - i, y + i),
    draw("L", x - r, y),
    draw("L", x - i, y - i),
    "Z",
  ].join(" ");
};

const circle = (x: number, y: number, r: number) => {
  const k = r * 0.5523;
  return [
    draw("M", x, y - r),
    draw("C", x + k, y - r, x + r, y - k, x + r, y),
    draw("C", x + r, y + k, x + k, y + r, x, y + r),
    draw("C", x - k, y + r, x - r, y + k, x - r, y),
    draw("C", x - r, y - k, x - k, y - r, x, y - r),
    "Z",
  ].join(" ");
};

const SCENES: Readonly<Record<World, Scene>> = {
  // Hills with the light coming up behind them.
  steps: {
    sky: ["#F3F2FF|#0A0A22", "#DEDFFD|#1B1B49", "#CFD1FA|#2B2B6C"],
    lights: [
      { colour: "#818CF8A0|#6366F180", x: -104, y: -58, size: 210 },
      { colour: "#C4B5FDA8|#A78BFA5C", x: 104, y: 58, size: 220 },
    ],
    land: [
      {
        path: "M 0 100 L 0 78 Q 16 68 32 74 Q 50 81 66 66 Q 82 52 100 60 L 100 100 Z",
        colours: ["#818CF840|#6366F14A", "#6366F124|#3730A324"],
      },
      {
        path: "M 0 100 L 0 86 Q 22 74 46 82 Q 70 91 100 74 L 100 100 Z",
        colours: ["#818CF84C|#818CF84C", "#6366F12A|#312E8130"],
      },
      {
        path: "M 0 100 L 0 92 Q 30 86 56 92 Q 80 97 100 88 L 100 100 Z",
        colours: ["#6366F150|#A5ADFB40", "#4F46E530|#312E8140"],
      },
    ],
  },
  // A clear night over still water.
  sleep: {
    sky: ["#E6F5F8|#03101A", "#CDE9EF|#082733", "#B5DDE6|#124B59"],
    lights: [
      { colour: "#5AC8D88C|#2BA6BD80", x: 104, y: -62, size: 220 },
      { colour: "#FFFFFFB8|#7FE3F046", x: -92, y: 56, size: 210 },
    ],
    detail: {
      type: "vectorPath",
      path: [
        star(10, 12, 2.2),
        star(26, 30, 1.2),
        star(48, 9, 1.4),
        star(67, 24, 2),
        star(82, 10, 1.2),
        star(93, 34, 1.7),
      ].join(" "),
      width: 158,
      height: 158,
      fill: { color: "#FFFFFFF0|#EAFBFFD8" },
    },
    land: [
      {
        path: "M 0 100 L 0 76 Q 14 67 28 72 Q 42 77 56 65 Q 70 56 84 68 Q 93 74 100 68 L 100 100 Z",
        colours: ["#7CBBC75C|#1D5E6CA0", "#6FB3C03C|#123F4B80"],
      },
      {
        path: "M 0 100 L 0 84 Q 20 73 42 82 Q 62 91 82 78 Q 92 72 100 78 L 100 100 Z",
        colours: ["#5FA5B552|#11424FC8", "#4A8E9D4C|#0B2C37D0"],
      },
      {
        path: "M 0 100 L 0 92 Q 26 85 52 92 Q 78 98 100 88 L 100 100 Z",
        colours: ["#5FA5B558|#0A2C37E0", "#3F889840|#061A22F0"],
      },
    ],
  },
  // Slow warm swells, one after another.
  resting_heart_rate: {
    sky: ["#FFF5F1|#1A0A06", "#FCE1D9|#34130B", "#F7CDC1|#521F13"],
    lights: [
      { colour: "#F08A7388|#D8553A78", x: -100, y: -58, size: 215 },
      { colour: "#FFD9CDC0|#F5A99550", x: 100, y: 58, size: 215 },
    ],
    land: [
      {
        path: "M 0 100 L 0 72 C 16 60 28 60 42 72 C 56 84 70 84 84 72 C 91 66 96 65 100 66 L 100 100 Z",
        colours: ["#F08A7348|#C24A3250", "#E07A6224|#7A2A1928"],
      },
      {
        path: "M 0 100 L 0 84 C 14 92 30 92 46 82 C 62 72 78 72 100 86 L 100 100 Z",
        colours: ["#D8553A44|#F08A7348", "#C24A3226|#7A2A1930"],
      },
    ],
  },
  // Quick, uneven grass-green ripples.
  hrv_sdnn: {
    sky: ["#F0FAF4|#05150C", "#D8F0E2|#0D2C1C", "#C2E6D1|#1A4A31"],
    lights: [
      { colour: "#5AC18E88|#34A56E78", x: 102, y: -58, size: 215 },
      { colour: "#D5F5E3C8|#8ADBB048", x: -96, y: 58, size: 215 },
    ],
    land: [
      {
        path: "M 0 100 L 0 74 Q 9 62 18 72 Q 28 83 38 70 Q 50 56 62 71 Q 72 82 82 70 Q 91 60 100 68 L 100 100 Z",
        colours: ["#5AC18E4C|#2B7A545C", "#3E9A6C24|#1A4A3130"],
      },
      {
        path: "M 0 100 L 0 86 Q 16 77 32 86 Q 48 95 66 83 Q 84 73 100 84 L 100 100 Z",
        colours: ["#3E9A6C50|#5AC18E44", "#2B7A5430|#1A4A3134"],
      },
    ],
  },
  // A quiet bench: clear liquid, a few bubbles rising.
  lab: {
    sky: ["#F4F8F9|#091318", "#E1EBEF|#122830", "#CEDDE3|#20414D"],
    lights: [
      { colour: "#9CC3D090|#5D8FA070", x: -100, y: -60, size: 215 },
      { colour: "#FFFFFFD0|#9CC3D042", x: 104, y: 58, size: 215 },
    ],
    // Beside the reading in Small; elsewhere a card would cover it.
    detail: {
      type: "when",
      expr: "$small",
      child: {
        type: "vectorPath",
        path: [
          circle(84, 33, 4.6),
          circle(93, 26, 2),
          circle(76, 27, 1.5),
          circle(92, 43, 1.6),
        ].join(" "),
        fill: {
          colors: ["#FFFFFFC0|#C2DCE548", "#FFFFFF58|#C2DCE518"],
          angle: 90,
        },
      },
    },
    land: [
      {
        path: "M 0 100 L 0 80 Q 24 71 50 79 Q 76 87 100 75 L 100 100 Z",
        colours: ["#7FA6B544|#3F667560", "#6D93A224|#2A485438"],
      },
      {
        path: "M 0 100 L 0 88 Q 26 95 52 88 Q 78 81 100 89 L 100 100 Z",
        colours: ["#5D8A9B4C|#5D8A9B48", "#3F667530|#2A485440"],
      },
    ],
  },
  plain: {
    sky: ["#FAFBFC|#121317", "#EEF2F5|#1C2026"],
    lights: [
      { colour: "#BFE3EA80|#1F7A8C50", x: -104, y: -62, size: 215 },
      { colour: "#FFFFFFD0|#5AC8D826", x: 104, y: 62, size: 215 },
    ],
    land: [],
  },
};

/** The same colour, faded out: the edge of a light. */
const faded = (pair: string) =>
  pair
    .split("|")
    .map((side) => `${side.slice(0, 7)}00`)
    .join("|");

const light = ({ colour, x, y, size }: Light): WidgetNode => ({
  type: "shape",
  kind: "circle",
  width: size,
  height: size,
  offsetX: x,
  offsetY: y,
  blur: 26,
  fill: { colors: [colour, faded(colour)], radial: true },
});

export const sky = (world: World): Fill => ({
  colors: [...SCENES[world].sky],
  angle: 125,
});

/** What stands in front of the sky; `open` when nothing covers it. */
export function scene(world: World, open: boolean): WidgetNode[] {
  const { lights, land, detail } = SCENES[world];
  const [first, second] = lights;
  return [
    light(first),
    light(second),
    // Large is twice as tall: its lower corner needs a light too.
    {
      type: "when",
      expr: "$large",
      child: light({ ...second, y: 140, size: 260 }),
    },
    ...(open && detail ? [detail] : []),
    ...land.map(({ path, colours }): WidgetNode => ({
      type: "vectorPath",
      path,
      fill: { colors: colours, angle: 90 },
    })),
  ];
}
