import { Schema } from "effect";
import { READING_METRICS, SUMMARY_METRICS } from "./devices.ts";

export const HOME_METRICS = [
  ...SUMMARY_METRICS,
  ...READING_METRICS,
  "workout",
] as const;
export type DeviceMetricKey = (typeof HOME_METRICS)[number];
export const HOME_KINDS = [
  "doses",
  "needs",
  "upcoming",
  "recent",
  "signal",
  "widget",
] as const;

export const HOME_WIDGETS = ["morning-brief", "signals"] as const;
const style = Schema.optionalKey(
  Schema.Literals(["standard", "visual", "minimal"]),
);
const fullSize = Schema.optionalKey(Schema.Literals(["wide", "large"]));
const SignalSettings = {
  style,
  /** Pins stay visible unless explicitly conditional. Omitted size is compact. */
  when: Schema.optionalKey(Schema.Literals(["always", "available"])),
  size: Schema.optionalKey(Schema.Literals(["compact", "wide"])),
};

export const HomeBlock = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("doses"), style, size: fullSize }),
  Schema.Struct({
    kind: Schema.Literal("widget"),
    size: fullSize,
    widgetId: Schema.String.check(Schema.isMinLength(1)),
    style: Schema.optionalKey(Schema.Literals(["visual", "minimal"])),
  }),
  Schema.Struct({ kind: Schema.Literal("needs") }),
  Schema.Struct({ kind: Schema.Literal("upcoming") }),
  Schema.Struct({ kind: Schema.Literal("recent") }),
  Schema.Struct({
    kind: Schema.Literal("signal"),
    metric: Schema.Literals(HOME_METRICS),
    ...SignalSettings,
  }),
]);
export type HomeBlock = typeof HomeBlock.Type;

export const homeSize = (block: HomeBlock) =>
  block.kind === "signal"
    ? (block.size ?? "compact")
    : block.kind === "widget" || block.kind === "doses"
      ? (block.size ?? "wide")
      : undefined;
export const homeStyle = (block: HomeBlock) =>
  block.kind === "widget"
    ? (block.style ?? "visual")
    : block.kind === "signal" || block.kind === "doses"
      ? block.style === "visual"
        ? "visual"
        : "minimal"
      : undefined;

export const HomeLayoutV1 = Schema.Struct({
  v: Schema.Literal(1),
  blocks: Schema.Array(HomeBlock),
});
export type HomeLayoutV1 = typeof HomeLayoutV1.Type;

export const DEFAULT_HOME_LAYOUT: HomeLayoutV1 = {
  v: 1,
  blocks: [
    { kind: "doses" },
    { kind: "needs" },
    { kind: "upcoming" },
    { kind: "signal", metric: "sleep", when: "available" },
    { kind: "signal", metric: "steps", when: "available" },
  ],
};

const revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const HomeLayoutState = Schema.Struct({
  revision,
  layout: HomeLayoutV1,
  isDefault: Schema.Boolean,
  canUndo: Schema.Boolean,
  updatedAt: Schema.NullOr(Schema.String),
});
export type HomeLayoutState = typeof HomeLayoutState.Type;

const Diff = Schema.Struct({
  added: Schema.Array(HomeBlock),
  removed: Schema.Array(HomeBlock),
  moved: Schema.Array(HomeBlock),
  resized: Schema.Array(HomeBlock),
  styleChanged: Schema.optionalKey(Schema.Array(HomeBlock)),
  visibilityChanged: Schema.Array(HomeBlock),
});
export const HomeLayoutProposal = Schema.Struct({
  id: Schema.String,
  baseRevision: revision,
  layout: HomeLayoutV1,
  diffSummary: Diff,
  state: Schema.Literals(["pending", "applied", "cancelled", "superseded"]),
  appliedRevision: Schema.NullOr(revision),
});
export type HomeLayoutProposal = typeof HomeLayoutProposal.Type;

export const HomeLayoutResponse = Schema.Struct({
  ...HomeLayoutState.fields,
  pendingProposal: Schema.NullOr(HomeLayoutProposal),
});

export const HomeLayoutEvent = Schema.Struct({
  type: Schema.Literal("home_layout"),
  personId: Schema.String,
  revision,
});
export type HomeLayoutEvent = typeof HomeLayoutEvent.Type;

export const ApplyHomeProposal = Schema.Struct({
  requestId: Schema.String.check(Schema.isMinLength(1)),
});
export const UndoHomeLayout = Schema.Struct({
  ...ApplyHomeProposal.fields,
  targetRevision: revision,
});

// Keep unsupported names until validation so both entry points can name them.
export const HomeBlockInput = Schema.Struct({
  kind: Schema.String,
  widgetId: Schema.optionalKey(Schema.String),
  metric: Schema.optionalKey(Schema.String),
  ...SignalSettings,
  size: Schema.optionalKey(Schema.Literals(["compact", "wide", "large"])),
});
export const SaveHomeLayout = Schema.Struct({
  ...ApplyHomeProposal.fields,
  baseRevision: revision,
  layout: Schema.Struct({
    v: Schema.Literal(1),
    blocks: Schema.Array(HomeBlockInput),
  }),
});
