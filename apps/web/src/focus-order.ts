import { arrayMove } from "@dnd-kit/sortable";
import type { DeviceMetricKey, HomeBlock } from "@rufi/contracts/home";

const LISTS = [
  { kind: "needs" },
  { kind: "upcoming" },
  { kind: "recent" },
] as const;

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

/** What Add to Focus offers besides the widgets. Hidden cards are on Focus. */
export function availableFocus(
  blocks: readonly HomeBlock[],
  recorded: readonly DeviceMetricKey[],
) {
  const pinned = new Set<string>(blocks.map(blockKey));
  return {
    lists: LISTS.filter(({ kind }) => !pinned.has(kind)),
    signals: recorded
      // Sleep is one of the widgets.
      .filter((key) => key !== "sleep" && !pinned.has(key))
      .map((metric) => ({ kind: "signal", metric }) as const),
  };
}
