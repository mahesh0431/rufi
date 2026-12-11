// How Rufi looks: System (the Mac's light or dark appearance), Light or
// Dark; the size of its text; and how Rufi AI's reply sits in the chat. The
// core keeps the choices and serves every page with them, so the page paints
// in them first time (public/theme.js, packages/brand/tokens.css); here they
// are chosen, and every open page shows a new choice at once.
import { useEffect } from "react";
import { SettingChoice } from "./choice.tsx";
import { useSettings } from "./reads.ts";

/**
 * Shows the chosen appearance, reply shape and text size on this page,
 * as they change.
 */
export function useAppearance(): void {
  const settings = useSettings().data;
  const chosen = settings?.appearance;
  const shape = settings?.replyShape;
  const size = settings?.textSize;
  useEffect(() => {
    const root = document.documentElement.dataset;
    if (shape !== undefined) root["replyShape"] = shape;
    if (chosen !== undefined) root["appearance"] = chosen;
    if (size !== undefined) root["textSize"] = size;
  }, [chosen, shape, size]);
}

/**
 * System, Light or Dark, saved as it is chosen. Named by `labelledBy`, a
 * heading the page already has, or else by its own label.
 */
export function AppearanceChoice({ labelledBy }: { labelledBy?: string }) {
  return (
    <SettingChoice
      setting="appearance"
      label="Appearance"
      labelledBy={labelledBy}
      choices={[
        { value: "system", label: "System" },
        { value: "light", label: "Light" },
        { value: "dark", label: "Dark" },
      ]}
    />
  );
}
