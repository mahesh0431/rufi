/**
 * Rufi's own names for the icons a widget may use, each with its SF Symbol
 * (what the widget's JSON carries) and its Lucide icon (what the Mac draws).
 */
export const ICONS = {
  steps: { symbol: "figure.walk", lucide: "Footprints" },
  sleep: { symbol: "moon.stars.fill", lucide: "Moon" },
  moon: { symbol: "moon.fill", lucide: "Moon" },
  heart: { symbol: "heart.fill", lucide: "Heart" },
  hrv: { symbol: "waveform.path.ecg", lucide: "Activity" },
  pills: { symbol: "pills.fill", lucide: "Pill" },
  calendar: { symbol: "calendar", lucide: "CalendarDays" },
  sparkles: { symbol: "sparkles", lucide: "Sparkles" },
  lab: { symbol: "testtube.2", lucide: "TestTubeDiagonal" },
  trend: { symbol: "chart.line.uptrend.xyaxis", lucide: "ChartLine" },
  clock: { symbol: "clock.fill", lucide: "Clock" },
  check: { symbol: "checkmark", lucide: "Check" },
  done: { symbol: "checkmark.circle.fill", lucide: "CircleCheck" },
  chat: { symbol: "bubble.left.fill", lucide: "MessageCircle" },
  "chevron-left": { symbol: "chevron.backward", lucide: "ChevronLeft" },
  "chevron-right": { symbol: "chevron.forward", lucide: "ChevronRight" },
} as const;

type IconName = keyof typeof ICONS;
export type LucideName = (typeof ICONS)[IconName]["lucide"];

export const ICON_NAMES = Object.keys(ICONS);

const bySymbol = new Map<string, LucideName>(
  Object.values(ICONS).map(({ symbol, lucide }) => [symbol, lucide]),
);

/** The Lucide icon for an SF Symbol, or undefined for one Rufi doesn't use. */
export const lucideFor = (symbol: string) => bySymbol.get(symbol);

/** The SF Symbol for one of Rufi's names, or undefined. */
export const symbolFor = (name: string): string | undefined =>
  Object.entries(ICONS).find(([own]) => own === name)?.[1].symbol;
