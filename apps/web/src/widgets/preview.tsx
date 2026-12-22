/**
 * Widgets drawn on their own, for pictures and tests: no app, no server and
 * no record around them. `show` draws one into an element of any page.
 */
import type { Providers, WidgetSize, WidgetSpec } from "@rufi/widgets";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { type WidgetHandlers, WidgetRenderer } from "./WidgetRenderer.tsx";

export interface PreviewCard {
  spec: WidgetSpec;
  size: WidgetSize;
  providers: Providers;
  localState?: Record<string, string>;
}

/** Draws the card at once, and again with other values. */
export function show(
  element: Element,
  card: PreviewCard,
  handlers: WidgetHandlers = {},
): (providers: Providers) => void {
  const root = createRoot(element);
  const draw = (providers: Providers) => {
    flushSync(() => {
      root.render(
        <WidgetRenderer {...card} {...handlers} providers={providers} />,
      );
    });
  };
  draw(card.providers);
  return draw;
}
