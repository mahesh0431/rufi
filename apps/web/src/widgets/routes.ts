/** Where a widget's link leads on the Mac: a page of Rufi, never the system. */
import { isRoute } from "@rufi/widgets";

export type WidgetPlace =
  | { page: "focus" | "medicines" | "follow-ups" | "signals" }
  | { page: "signal"; metric: string }
  | { page: "chat"; prompt: string };

/** The place a `rufi://` link names, or null for a link widgets can't have. */
export function placeOf(link: string): WidgetPlace | null {
  // A signal's page is also written under Signals.
  const url = link.replace(/^rufi:\/\/signals\//, "rufi://signal/");
  if (!isRoute(url)) return null;
  const { host, pathname, searchParams } = new URL(url);
  switch (host) {
    case "focus":
    case "medicines":
    case "follow-ups":
    case "signals":
      return { page: host };
    case "signal":
      return { page: "signal", metric: pathname.slice(1) };
    case "chat":
      return { page: "chat", prompt: searchParams.get("prompt") ?? "" };
    default:
      return null;
  }
}
