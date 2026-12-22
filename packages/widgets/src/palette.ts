/**
 * A widget's colours. One hue per signal, the same as its chart in the app
 * (`--chart-1` … in packages/brand/tokens.css): sleep teal, steps indigo,
 * resting heart rate coral, HRV green; labs a neutral slate teal. A hue says
 * which signal it is, never whether a value is good or bad (DESIGN.md).
 *
 * Every colour is `light|dark`, the form the iPhone reads.
 */

/** The names a widget's JSON may use for a colour, as the iPhone draws them. */
export const COLOURS: Readonly<Record<string, string>> = {
  primary: "#000000|#ffffff",
  secondary: "#3c3c4399|#ebebf599",
  tertiary: "#3c3c434d|#ebebf54d",
  surface: "#ffffff|#1a1a1e",
  surfaceElevated: "#f5f6f8|#16161a",
  border: "#e5e7eb|#2d2d34",
  accent: "#1f7a8c|#5ac8d8",
  soft: "#e4f3f6|#14333a",
  indigo: "#4f46e5|#818cf8",
  violet: "#7c4d94|#b88cce",
  sleep: "#247b8c|#5ac8d8",
  steps: "#4f46e5|#818cf8",
  restingHr: "#c24a32|#f08a73",
  hrv: "#2b7a54|#5ac18e",
  sleepQuiet: "#a9ccd3|#2f626b",
  stepsQuiet: "#bfbcf5|#474c86",
  clear: "#00000000",
};

/** What a dose row draws itself: the clock when due, Take and Undo. */
export const DOSE_COLOURS = {
  due: "#a4630a|#f5b041",
  take: "#17606e|#5ac8d8",
  undo: "#045c45|#62dab0",
} as const;

export interface Palette {
  /** The signal's own colour: icons, the latest value, a line. */
  tint: string;
  /** Text. */
  ink: string;
  /** Quieter text. */
  quiet: string;
  /** A card on the art. */
  surface: string;
  /** A card's edge, and dividers. */
  line: string;
  /** Rufi's accent, for something to press. */
  accent: string;
  /** The days before the latest one. */
  past: string;
  /** The selected tab, under white words. */
  selected: string;
  /** A line's colours, top to bottom. */
  curve: readonly [string, string];
}

const ACCENT = "#1F7A8C|#5AC8D8";
const QUIET = "#3F4A54|#CBD5DC";

export const WORLDS = {
  steps: {
    tint: "#4F46E5|#A5ADFB",
    ink: "#17163A|#FFFFFF",
    quiet: QUIET,
    surface: "#FFFFFFD9|#10102EC7",
    line: "#FFFFFFE0|#818CF83D",
    accent: ACCENT,
    past: "#BFBCF5|#474C86",
    selected: "#4338CA|#4F46E5",
    curve: ["#4F46E5|#A5ADFB", "#7C74F0|#818CF8"],
  },
  sleep: {
    tint: "#247B8C|#5AC8D8",
    ink: "#0B2A33|#FFFFFF",
    quiet: QUIET,
    surface: "#FFFFFFD9|#08202AC7",
    line: "#FFFFFFE0|#5AC8D83D",
    accent: ACCENT,
    past: "#A9CCD3|#2F626B",
    selected: "#17606E|#1F7A8C",
    curve: ["#247B8C|#A6EAF3", "#4FA5B5|#5AC8D8"],
  },
  resting_heart_rate: {
    tint: "#C24A32|#F08A73",
    ink: "#2E110A|#FFFFFF",
    quiet: QUIET,
    surface: "#FFFFFFD9|#210E09C7",
    line: "#FFFFFFE0|#F08A733D",
    accent: ACCENT,
    past: "#EBBDB2|#7A4438",
    selected: "#B23F28|#B5442C",
    curve: ["#C24A32|#F5A995", "#E07A62|#F08A73"],
  },
  hrv_sdnn: {
    tint: "#2B7A54|#5AC18E",
    ink: "#0B2417|#FFFFFF",
    quiet: QUIET,
    surface: "#FFFFFFD9|#0A2016C7",
    line: "#FFFFFFE0|#5AC18E3D",
    accent: ACCENT,
    past: "#AFD3C0|#2F6148",
    selected: "#256B49|#2B7A54",
    curve: ["#2B7A54|#8ADBB0", "#5AA880|#5AC18E"],
  },
  lab: {
    tint: "#3F6675|#9CC3D0",
    ink: "#14262E|#FFFFFF",
    quiet: "#35444C|#CFDBE0",
    surface: "#FFFFFFD9|#0C1A21C7",
    line: "#FFFFFFE0|#9CC3D03D",
    accent: ACCENT,
    past: "#A9BFC8|#4D6B78",
    selected: "#355766|#3F6675",
    curve: ["#3F6675|#C2DCE5", "#6D93A2|#9CC3D0"],
  },
  plain: {
    tint: ACCENT,
    ink: "#202128|#F7F5EF",
    quiet: "#5E606B|#B9B9C4",
    surface: "#F5F6F8|#232328",
    line: "#24222B1C|#FFFFFF20",
    accent: ACCENT,
    past: "#A9CCD3|#2F626B",
    selected: "#1F7A8C|#1F7A8C",
    curve: ["#1F7A8C|#5AC8D8", "#4FA5B5|#5AC8D8"],
  },
} as const satisfies Record<string, Palette>;

export type World = keyof typeof WORLDS;
export const WORLD_NAMES = Object.keys(WORLDS);
export const isWorld = (name: unknown): name is World =>
  typeof name === "string" && Object.hasOwn(WORLDS, name);

/** The colours an author names; `sleep.tint` is another signal's, `tint/20` a wash. */
export const TOKENS = [
  "tint",
  "ink",
  "quiet",
  "surface",
  "line",
  "accent",
  "past",
] as const;

/**
 * A named colour as `light|dark`, or undefined when no such name exists. A
 * signal's own name is its tint.
 */
export function colourFor(name: string, own: Palette): string | undefined {
  if (isWorld(name)) return WORLDS[name].tint;
  const parts = /^(?:(\w+)\.)?([a-z]+)(?:\/(\d{1,2}))?$/.exec(name);
  if (!parts) return undefined;
  const [, from] = parts;
  const token = TOKENS.find((each) => each === parts[2]);
  if (!token || (from !== undefined && !isWorld(from))) return undefined;
  const pair = (from === undefined ? own : WORLDS[from])[token];
  if (parts[3] === undefined) return pair;
  const alpha = Math.round((Number(parts[3]) / 100) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
  return pair
    .split("|")
    .map((side) => side.slice(0, 7) + alpha)
    .join("|");
}

const HEX = /^#(?:[\da-f]{6}|[\da-f]{8})$/i;

/** Whether the iPhone can draw this colour: a name, a hex value, or a pair. */
export const isColour = (text: string): boolean => {
  const sides = text.split("|");
  return (
    sides.length <= 2 &&
    sides.every((side) => HEX.test(side) || Object.hasOwn(COLOURS, side))
  );
};
