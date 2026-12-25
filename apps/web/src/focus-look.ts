// A card on Focus: its name, the sizes and styles it offers, and how a
// change to them is saved.
import {
  type DeviceMetricKey,
  HOME_WIDGETS,
  type HomeBlock,
  homeSize,
  homeStyle,
} from "@rufi/contracts/home";

const names: Record<
  Exclude<HomeBlock["kind"], "signal" | "widget"> | DeviceMetricKey,
  string
> = {
  doses: "Today’s Doses",
  needs: "Needs you",
  upcoming: "Coming up",
  recent: "Recent saves",
  sleep: "Sleep",
  steps: "Steps",
  workout: "Workouts",
  resting_heart_rate: "Resting HR",
  active_energy: "Active energy",
  heart_rate: "Heart rate",
  walking_heart_rate_average: "Walking heart rate",
  hrv_sdnn: "HRV",
  spo2: "Blood oxygen",
  respiratory_rate: "Respiratory rate",
  vo2_max: "VO₂ max",
  wrist_temperature: "Wrist temperature",
  distance_walking_running: "Walking + running distance",
  exercise_minutes: "Exercise minutes",
  flights_climbed: "Flights climbed",
  blood_pressure: "Blood pressure",
  weight: "Weight",
  body_fat: "Body fat",
  blood_glucose: "Blood glucose",
  afib_burden: "AFib burden",
  high_heart_rate_alert: "High heart rate alert",
  low_heart_rate_alert: "Low heart rate alert",
  irregular_rhythm_alert: "Irregular rhythm alert",
  hypertension_alert: "Hypertension alert",
  ecg: "ECG",
};
export const blockName = (block: HomeBlock) =>
  block.kind === "widget"
    ? block.widgetId === "morning-brief"
      ? "Morning Brief"
      : block.widgetId === "signals"
        ? "Health Signals"
        : block.widgetId
    : names[block.kind === "signal" ? block.metric : block.kind];

export type FocusSize = NonNullable<ReturnType<typeof homeSize>>;
export type FocusStyle = NonNullable<ReturnType<typeof homeStyle>>;
export interface Look {
  size?: FocusSize;
  style?: FocusStyle;
}

export const SIZE_NAMES: Readonly<Record<FocusSize, string>> = {
  compact: "Small",
  wide: "Medium",
  large: "Large",
};
export const STYLE_NAMES: Readonly<Record<FocusStyle, string>> = {
  visual: "Visual",
  minimal: "Minimal",
};
export const STYLES = ["visual", "minimal"] as const;

/** The widgets with a Visual and a Minimal design, as they join Focus. */
export const RICH_BLOCKS = {
  "morning-brief": { kind: "widget", widgetId: "morning-brief" },
  doses: { kind: "doses" },
  sleep: { kind: "signal", metric: "sleep" },
  signals: { kind: "widget", widgetId: "signals" },
} as const satisfies Record<string, HomeBlock>;
export type RichWidget = keyof typeof RICH_BLOCKS;

/** Which of them a card is; none for a list, a reading or a newer widget. */
export function richWidget(block: HomeBlock): RichWidget | undefined {
  if (block.kind === "doses") return "doses";
  if (block.kind === "widget") {
    return HOME_WIDGETS.find((id) => id === block.widgetId);
  }
  return block.kind === "signal" && block.metric === "sleep"
    ? "sleep"
    : undefined;
}

/** The sizes a card can take. */
export function sizesOf(block: HomeBlock): readonly FocusSize[] {
  if (block.kind === "signal") return ["compact", "wide"];
  return richWidget(block) ? ["wide", "large"] : [];
}

/**
 * The card with another look. A setting that stays as it shows keeps what is
 * stored, also when that is nothing or an earlier name.
 */
export function withLook(block: HomeBlock, { size, style }: Look): HomeBlock {
  const styled = style !== homeStyle(block) && richWidget(block) && style;
  const resized = size !== homeSize(block) && size;
  if (block.kind === "signal") {
    return {
      ...block,
      ...(resized && resized !== "large" && { size: resized }),
      ...(styled && { style: styled }),
    };
  }
  if (block.kind === "doses" || block.kind === "widget") {
    return {
      ...block,
      ...(resized && resized !== "compact" && { size: resized }),
      ...(styled && { style: styled }),
    };
  }
  return block;
}

/**
 * Whether the Mac draws the card itself, as tall as what it holds: Minimal
 * doses at Medium, and Minimal sleep. Other looks are the iPhone's designs.
 */
export const isOwnCard = (block: HomeBlock) =>
  homeStyle(block) === "minimal" &&
  ((block.kind === "doses" && homeSize(block) === "wide") ||
    block.kind === "signal");
