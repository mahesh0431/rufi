import { arrayMove } from "@dnd-kit/sortable";
import type { HomeBlock } from "@rufi/contracts/home";

export const blockKey = (block: HomeBlock) =>
  block.kind === "signal" ? block.metric : block.kind;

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
