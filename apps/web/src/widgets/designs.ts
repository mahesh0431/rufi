/**
 * The widgets the iPhone ships, read where it keeps them, so both draw one
 * design: `visual-sleep.json`, `minimal-doses-large.json`, …
 */
import type { WidgetSize, WidgetSpec } from "@rufi/widgets";
import type { FocusSize, FocusStyle, RichWidget } from "../focus-look.ts";

const FILES = import.meta.glob<WidgetSpec>(
  "../../../ios/RufiWidgetShared/WidgetDesigns/{visual,minimal}-*.json",
  { eager: true, import: "default" },
);
export const DESIGNS: ReadonlyMap<string, WidgetSpec> = new Map(
  Object.values(FILES).map((spec) => [spec.id, spec]),
);

export const WIDGET_SIZES = {
  compact: "small",
  wide: "medium",
  large: "large",
} as const satisfies Record<FocusSize, WidgetSize>;

/** Sleep and Health Signals have one design for both of their sizes. */
export function designFor(
  widget: RichWidget,
  size: FocusSize,
  style: FocusStyle,
): WidgetSpec | undefined {
  const base =
    widget === "sleep" || widget === "signals"
      ? widget
      : `${widget}-${WIDGET_SIZES[size]}`;
  return DESIGNS.get(`${style}-${base}`);
}
