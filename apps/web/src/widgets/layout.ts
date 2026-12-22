/**
 * How a widget's parts take room. On the iPhone a stack is as small as its
 * parts, except where one of them grows (a spacer, a shape, a chart); these
 * rules say the same in flex boxes.
 */
import type { ExprContext, WidgetNode } from "@rufi/widgets";
import type { CSSProperties } from "react";

interface Grows {
  x: boolean;
  y: boolean;
}

/** Which way a part lies in what is around it: across, down, or on top. */
export type Axis = "x" | "y" | "z";

function grows(node: WidgetNode, values: ExprContext, axis: Axis): Grows {
  const any = (
    nodes: readonly WidgetNode[],
    inside: Axis,
    {
      width,
      height,
      flex,
    }: { width?: number; height?: number; flex?: boolean },
  ): Grows => {
    const each = nodes
      .filter((child) => shows(child, values))
      .map((child) => grows(child, values, inside));
    return {
      x: flex === true || (width === undefined && each.some(({ x }) => x)),
      y: height === undefined && each.some(({ y }) => y),
    };
  };
  switch (node.type) {
    case "spacer":
      return { x: axis === "x", y: axis === "y" };
    case "divider":
      return { x: true, y: false };
    case "shape":
    case "vectorPath":
      return { x: node.width === undefined, y: node.height === undefined };
    case "progressBar":
    case "doseAction":
    case "grid":
      return { x: true, y: false };
    case "sparkChart":
      return { x: true, y: node.height === undefined };
    case "vstack":
      return any(node.children, "y", node);
    case "hstack":
      return any(node.children, "x", node);
    case "zstack":
      return any(node.children, "z", node);
    case "card":
      return any([node.child], "z", node);
    case "link":
    case "button":
    case "when":
      return grows(node.child, values, axis);
    case "forEach": {
      const { rows, last } = values.page(node);
      return {
        x: rows.some(({ item }) => grows(node.child, values.row(item), "y").x),
        // Its page arrows sit at the bottom of what is left.
        y: node.pageKey !== undefined && last > 0,
      };
    }
    case "text":
    case "badge":
    case "icon":
    case "ringGauge":
      return { x: false, y: false };
  }
}

/** Whether a part is there at all: a `when` that isn't true takes no room. */
export const shows = (node: WidgetNode, values: ExprContext): boolean =>
  node.type !== "when" || (values.test(node.expr) && shows(node.child, values));

/** Whether there is anything to see, or the widget says "No data". */
export function hasContent(node: WidgetNode, values: ExprContext): boolean {
  switch (node.type) {
    case "spacer":
    case "divider":
      return false;
    case "when":
      return values.test(node.expr) && hasContent(node.child, values);
    case "forEach":
      return (
        node.emptyText !== undefined ||
        values
          .page(node)
          .rows.some(({ item }) => hasContent(node.child, values.row(item)))
      );
    case "card":
    case "button":
    case "link":
      return hasContent(node.child, values);
    case "vstack":
    case "hstack":
    case "zstack":
    case "grid":
      return node.children.some((child) => hasContent(child, values));
    case "text":
    case "badge":
    case "icon":
    case "shape":
    case "vectorPath":
    case "ringGauge":
    case "progressBar":
    case "sparkChart":
    case "doseAction":
      return true;
  }
}

export const holdsDoses = (node: WidgetNode): boolean =>
  node.type === "doseAction" ||
  ("child" in node && holdsDoses(node.child)) ||
  ("children" in node && node.children.some(holdsDoses));

/** Whether a part has words of its own to be called by. */
export function hasWords(node: WidgetNode, values: ExprContext): boolean {
  const says = (text: string | undefined) =>
    text !== undefined && values.text(text).trim() !== "";
  switch (node.type) {
    case "text":
      return says(node.label ?? node.content);
    case "badge":
      return says(node.text);
    case "sparkChart":
    case "doseAction":
      return true;
    case "when":
      return shows(node, values) && hasWords(node.child, values);
    case "card":
    case "button":
    case "link":
      return hasWords(node.child, values);
    case "vstack":
    case "hstack":
    case "zstack":
    case "grid":
      return node.children.some((child) => hasWords(child, values));
    case "forEach": {
      const { rows, overflow } = values.page(node);
      return (
        overflow > 0 ||
        (rows.length === 0 && says(node.emptyText)) ||
        rows.some(({ item }) => hasWords(node.child, values.row(item)))
      );
    }
    case "spacer":
    case "divider":
    case "icon":
    case "shape":
    case "vectorPath":
    case "ringGauge":
    case "progressBar":
      return false;
  }
}

/** What only arranges other parts: it paints nothing, so a press goes by. */
const ARRANGES: readonly WidgetNode["type"][] = [
  "vstack",
  "hstack",
  "zstack",
  "grid",
  "forEach",
  "spacer",
];

/** The box of a part inside its row, column or pile. */
export function place(
  node: WidgetNode,
  values: ExprContext,
  axis: Axis,
): CSSProperties {
  const { x, y } = grows(node, values, axis);
  const stretch = (yes: boolean) => (yes ? "stretch" : undefined);
  const box: CSSProperties = {
    minWidth: 0,
    minHeight: 0,
    boxSizing: "border-box",
    // Later parts lie on earlier ones, whichever of them is moved or blurred,
    // and what is painted on top is also what is pressed.
    isolation: "isolate",
    pointerEvents: ARRANGES.includes(node.type) ? "none" : "auto",
  };
  if (axis === "z") {
    return {
      ...box,
      gridArea: "1 / 1",
      justifySelf: stretch(x),
      alignSelf: stretch(y),
    };
  }
  if (axis === "x") {
    const text =
      node.type === "icon" || node.type === "ringGauge"
        ? "0 0 auto"
        : "0 1 auto";
    return { ...box, flex: x ? "1 1 0" : text, alignSelf: stretch(y) };
  }
  return {
    ...box,
    // Sharing the height never makes a part lower than what is in it.
    minHeight: y ? "auto" : 0,
    maxWidth: "100%",
    flex: y ? "1 1 0" : "0 0 auto",
    alignSelf: stretch(x),
  };
}

const ENDS = { leading: "start", trailing: "end", top: "start", bottom: "end" };

/** `leading`, `top` or both, as CSS across and down; the middle otherwise. */
export function aligned(name: string | undefined): {
  across: string;
  down: string;
} {
  const find = (all: ("leading" | "trailing" | "top" | "bottom")[]) => {
    const end = all.find((each) => name?.toLowerCase().includes(each));
    return end === undefined ? "center" : ENDS[end];
  };
  return {
    across: find(["leading", "trailing"]),
    down: find(["top", "bottom"]),
  };
}
