// A reply's visual: the AI's HTML, drawn in a frame of the core's visual
// page (apps/server/src/server/visual-frame.ts, ADR 0034), which loads and
// sends nothing and can't reach Rufi's page or session. The screen sends it
// the HTML when the frame loads, and Rufi's theme then and on each change;
// it reads back only the visual's height and that part of it didn't load,
// from that frame alone. Until its height comes, and while its block is
// written, a quiet box holds its place; a change of height above what you
// read keeps your place (KeepPlace, from the transcript).
import { Dialog } from "@base-ui/react/dialog";
import { Maximize2, X } from "lucide-react";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { IconButton } from "./ui.tsx";
import {
  sanitizeVisualAskPrompt,
  validateVisualOpenUrl,
} from "./visual-actions.ts";

const FRAME = "/visual-frame.html";
/** Maximum rendered height for a visual frame, so tall visuals expand without an inner scrollbar. */
const TALLEST = 20_000;
/** The box that holds a visual's place until its height comes. */
const WAITING = 160;
/** Rufi's theme, by its own names (packages/brand/tokens.css). */
const TOKENS = [
  "--page",
  "--surface",
  "--side",
  "--line",
  "--ink",
  "--muted",
  "--accent",
  "--accent-soft",
  "--accent-ink",
  "--on-accent",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-6",
  "--font-ui",
];

/** Moves the view by `change` when `node` is above what you read. */
export const KeepPlace = createContext<(node: Element, change: number) => void>(
  () => undefined,
);

/** Rufi's theme where the visual is: its colours, font and text size. */
function themeAt(element: Element) {
  const style = getComputedStyle(element);
  return {
    scheme:
      document.documentElement.dataset["theme"] === "dark" ? "dark" : "light",
    fontSize: style.fontSize,
    variables: Object.fromEntries(
      TOKENS.map((name) => [name, style.getPropertyValue(name).trim()]),
    ),
  };
}

/** A visual's place while its block is written. */
export function VisualWaiting() {
  return (
    <div
      className="visual visual-shimmer relative flex items-center justify-center rounded-lg border border-line/60 bg-side text-sm text-muted"
      style={{ height: WAITING }}
      role="status"
      aria-live="polite"
    >
      <span>Loading…</span>
    </div>
  );
}

export function Visual({
  html,
  onOpen,
  onAsk,
}: {
  html: string;
  onOpen?: (url: string) => void;
  onAsk?: (prompt: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const loads = useRef(0);
  const onOpenRef = useRef(onOpen);
  const onAskRef = useRef(onAsk);
  useEffect(() => {
    onOpenRef.current = onOpen;
    onAskRef.current = onAsk;
  }, [onOpen, onAsk]);
  const [height, setHeight] = useState<number>();
  const [broken, setBroken] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [overlayDone, setOverlayDone] = useState(false);
  const keepPlace = use(KeepPlace);
  const loading = height === undefined && !broken;
  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const showOverlay =
    loading || (!overlayDone && !broken && height !== 0 && !reducedMotion);

  useEffect(() => {
    if (loading || overlayDone || broken || height === 0 || reducedMotion) {
      return;
    }
    const timer = setTimeout(() => {
      setOverlayDone(true);
    }, 240);
    return () => {
      clearTimeout(timer);
    };
  }, [loading, overlayDone, broken, height, reducedMotion]);

  useEffect(() => {
    const heard = (event: MessageEvent) => {
      const own = frame.current?.contentWindow;
      if (!own || event.source !== own) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const {
        type,
        height: told,
        url,
        prompt,
      } = data as {
        type?: unknown;
        height?: unknown;
        url?: unknown;
        prompt?: unknown;
      };
      if (
        type === "rufi-visual-height" &&
        typeof told === "number" &&
        Number.isFinite(told) &&
        told >= 0
      ) {
        setHeight(Math.min(TALLEST, Math.max(0, Math.ceil(told))));
      } else if (type === "rufi-visual-broken") {
        setBroken(true);
      } else if (type === "rufi-open" && typeof url === "string") {
        const safe = validateVisualOpenUrl(url);
        if (safe !== null) onOpenRef.current?.(safe);
      } else if (type === "rufi-ask" && typeof prompt === "string") {
        const safe = sanitizeVisualAskPrompt(prompt);
        if (safe !== null) onAskRef.current?.(safe);
      }
    };
    addEventListener("message", heard);
    // A new theme or text size reaches a visual already drawn.
    const changes = new MutationObserver(() => {
      if (loads.current === 0 || !box.current) return;
      frame.current?.contentWindow?.postMessage(
        { type: "rufi-visual-theme", theme: themeAt(box.current) },
        "*",
      );
    });
    changes.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-text-size", "style"],
    });
    return () => {
      removeEventListener("message", heard);
      changes.disconnect();
    };
  }, []);

  const shown = height ?? WAITING;
  const before = useRef(shown);
  useLayoutEffect(() => {
    if (box.current && before.current !== shown) {
      keepPlace(box.current, shown - before.current);
    }
    before.current = shown;
  }, [shown, keepPlace]);

  return (
    <div ref={box} className="visual group relative">
      <iframe
        ref={frame}
        src={FRAME}
        title="Visual"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className={`block w-full rounded-lg border-0 ${height === undefined ? "bg-side" : ""}`}
        style={{ height: shown }}
        onLoad={() => {
          // On every load: a frame the browser loaded again (as when it
          // moves in the page) is empty until it gets the visual again. A
          // visual already written in takes no second one.
          if (!box.current) return;
          loads.current += 1;
          frame.current?.contentWindow?.postMessage(
            { type: "rufi-visual", html, theme: themeAt(box.current) },
            "*",
          );
        }}
      />
      {showOverlay && (
        <div
          className={`${loading ? "visual-shimmer opacity-100" : "opacity-0"} pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg border border-line/60 bg-side text-sm text-muted transition-opacity duration-200 ease-out motion-reduce:transition-none`}
          role={loading ? "status" : undefined}
          aria-live={loading ? "polite" : undefined}
          aria-hidden={!loading || undefined}
          onTransitionEnd={() => {
            if (!loading) setOverlayDone(true);
          }}
        >
          <span>Loading…</span>
        </div>
      )}
      {height !== undefined && height > 0 && (
        <button
          type="button"
          aria-label="Expand visual"
          title="Expand visual"
          onClick={() => {
            setExpanded(true);
          }}
          className="absolute top-2 right-2 grid size-7 cursor-pointer place-items-center rounded-full border border-line bg-surface/85 text-muted opacity-0 backdrop-blur-sm transition-opacity duration-150 group-hover:opacity-100 hover:bg-surface hover:text-ink focus-visible:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none"
        >
          <Maximize2 size={13} aria-hidden />
        </button>
      )}
      {/* A drawn visual of no height is blank: it says so too. */}
      {(broken || height === 0) && (
        <p className="mt-1 text-muted">Part of this visual didn't load</p>
      )}
      {expanded && (
        <ExpandedVisual
          html={html}
          {...(onOpen !== undefined && { onOpen })}
          {...(onAsk !== undefined && { onAsk })}
          onClose={() => {
            setExpanded(false);
          }}
        />
      )}
    </div>
  );
}

const EXPANDED_BACKDROP = "fixed inset-0 z-40 bg-ink/35 backdrop-blur-[2px]";
const EXPANDED_POPUP =
  "fixed top-1/2 left-1/2 z-40 flex max-h-[90vh] w-[min(960px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[16px] border border-line bg-surface shadow-menu outline-none";

function ExpandedVisual({
  html,
  onOpen,
  onAsk,
  onClose,
}: {
  html: string;
  onOpen?: (url: string) => void;
  onAsk?: (prompt: string) => void;
  onClose: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const loads = useRef(0);
  const closeRef = useRef(onClose);
  const onOpenRef = useRef(onOpen);
  const onAskRef = useRef(onAsk);
  useEffect(() => {
    closeRef.current = onClose;
    onOpenRef.current = onOpen;
    onAskRef.current = onAsk;
  }, [onClose, onOpen, onAsk]);
  const [height, setHeight] = useState<number>();
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    const heard = (event: MessageEvent) => {
      const own = frame.current?.contentWindow;
      if (!own || event.source !== own) return;
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const {
        type,
        height: told,
        url,
        prompt,
      } = data as {
        type?: unknown;
        height?: unknown;
        url?: unknown;
        prompt?: unknown;
      };
      if (
        type === "rufi-visual-height" &&
        typeof told === "number" &&
        Number.isFinite(told) &&
        told >= 0
      ) {
        setHeight(Math.min(TALLEST, Math.max(0, Math.ceil(told))));
      } else if (type === "rufi-visual-broken") {
        setBroken(true);
      } else if (type === "rufi-visual-escape") {
        closeRef.current();
      } else if (type === "rufi-open" && typeof url === "string") {
        const safe = validateVisualOpenUrl(url);
        if (safe !== null) {
          closeRef.current();
          onOpenRef.current?.(safe);
        }
      } else if (type === "rufi-ask" && typeof prompt === "string") {
        const safe = sanitizeVisualAskPrompt(prompt);
        if (safe !== null) {
          closeRef.current();
          requestAnimationFrame(() => {
            onAskRef.current?.(safe);
          });
        }
      }
    };
    addEventListener("message", heard);
    const changes = new MutationObserver(() => {
      if (loads.current === 0 || !container.current) return;
      frame.current?.contentWindow?.postMessage(
        { type: "rufi-visual-theme", theme: themeAt(container.current) },
        "*",
      );
    });
    changes.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-text-size", "style"],
    });
    return () => {
      removeEventListener("message", heard);
      changes.disconnect();
    };
  }, []);

  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop data-over-chat className={EXPANDED_BACKDROP} />
        <Dialog.Popup data-over-chat className={EXPANDED_POPUP}>
          <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
            <Dialog.Title className="min-w-0 flex-1 font-semibold text-ink">
              Visual
            </Dialog.Title>
            <Dialog.Close render={<IconButton label="Close" icon={X} />} />
          </div>
          <div
            ref={container}
            className="min-h-[240px] flex-1 overflow-auto p-4"
          >
            <iframe
              ref={frame}
              src={FRAME}
              title="Expanded visual"
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              className={`block w-full rounded-lg border-0 ${height === undefined ? "bg-side" : ""}`}
              style={{ height: height ?? WAITING }}
              onLoad={() => {
                if (!container.current) return;
                loads.current += 1;
                frame.current?.contentWindow?.postMessage(
                  {
                    type: "rufi-visual",
                    html,
                    theme: themeAt(container.current),
                  },
                  "*",
                );
              }}
            />
            {(broken || height === 0) && (
              <p className="mt-1 text-muted">Part of this visual didn't load</p>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
