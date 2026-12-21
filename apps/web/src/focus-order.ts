import { arrayMove } from "@dnd-kit/sortable";
import {
  HOME_KINDS,
  HOME_WIDGETS,
  type HomeBlock,
  type DeviceMetricKey,
} from "@rufi/contracts/home";

export const blockKey = (block: HomeBlock) =>
  block.kind === "signal"
    ? block.metric
    : block.kind === "widget"
      ? (`widget:${block.widgetId}` as const)
      : block.kind;

/** Only move visible cards. A conditional card keeps its slot while hidden. */
export function moveFocus(
  blocks: readonly HomeBlock[],
  visible: readonly HomeBlock[],
  from: string,
  to: string,
) {
  const ids = visible.map(blockKey);
  const start = ids.findIndex((key) => key === from);
  const end = ids.findIndex((key) => key === to);
  if (start < 0 || end < 0 || start === end) return;
  const moved = arrayMove([...visible], start, end);
  let next = 0;
  return blocks.map((block) =>
    ids.includes(blockKey(block)) ? (moved[next++] ?? block) : block,
  );
}

/** Hidden conditional blocks are still pinned. */
export function availableFocus(
  blocks: readonly HomeBlock[],
  recorded: readonly DeviceMetricKey[],
) {
  const pinned = new Set(blocks.map(blockKey));
  return {
    essentials: HOME_KINDS.filter(
      (kind) => kind !== "signal" && kind !== "widget",
    )
      .filter((kind) => !pinned.has(kind))
      .map((kind) => ({ kind })),
    widgets: HOME_WIDGETS.map(
      (widgetId) => ({ kind: "widget", widgetId }) as const,
    ).filter((block) => !pinned.has(blockKey(block))),
    signals: recorded
      .filter((key) => !pinned.has(key))
      .map((metric) => ({ kind: "signal", metric }) as const),
  };
}
