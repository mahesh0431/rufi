// The chat's transcript as the core stored it: your messages, the AI's
// replies in Markdown, with their visuals (visual.tsx) and the pictures they
// show (files.tsx), each picture the AI generated, and above each
// answer its Activity; Rufi's receipt for
// each save to the record, Rufi's own event lines (never your words), the
// line of each visit brief, which opens it, and how a reply ended when it
// didn't finish. Rufi AI's question cards aren't drawn here: the open one is
// the question panel in the box's place (question.tsx). A message that
// answers a card starts with its quote, Rufi's badge and the card's key, which
// opens the whole question (QuestionSheet). A line between days, and a quiet line where a new AI thread
// started, and where Codex compacts or compacted the chat history. Activity is what the AI's agent reported,
// in order: its progress notes in full, its thinking headings and its steps,
// each step opening to all the agent gave about it (activity.tsx). From the
// moment you send until the reply ends, one working line shows the AI is at
// it, with a timer: Thinking, until the reply's first step, then its
// Activity, a calm one-line summary while the AI works and once the reply
// ends (or open when Settings says Always open); a click opens or folds it. It is plain
// content in the chat, never a box of its own. The chat opens at the latest
// page; older pages load as you scroll up, and the view stays where it is.
// Each entry reads only itself from the live store, so a streaming reply
// re-renders alone.
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowUpRight,
  Bell,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUp,
  FileText,
  Hourglass,
  LoaderCircle,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import Markdown, {
  defaultUrlTransform,
  type Components,
  type Options,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import remend from "remend";
import {
  AgentLog,
  modelOf,
  type ActivityShown,
  type AgentLine,
  type Chip,
  type Entry,
  type ReceiptData,
} from "@rufi/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { StoreApi } from "zustand/vanilla";
import { useStore } from "zustand";
import { useShallow } from "zustand/shallow";
import { StepDetails, took } from "./activity.tsx";
import { FocusPreview } from "./focus.tsx";
import { boxFor } from "./boxes.ts";
import { ChipView } from "./chips.tsx";
import { fileIn, NativePicture, Picture } from "./files.tsx";
import { rehypeVisuals, visualHtml } from "./visual-blocks.ts";
import {
  finishedBlocks,
  hasTrailingVisualBlock,
  useWordByWord,
} from "./reply-flow.ts";
import { KeepPlace, Visual, VisualWaiting } from "./visual.tsx";
import {
  ownPage,
  resolveVisualOpen,
  sanitizeVisualAskPrompt,
} from "./visual-actions.ts";
import { askRufi } from "./panel.ts";
import { cardOf, openCardOf, openQuestion } from "./question-card.ts";
import { dayLine, dayOf, printedTime } from "./dates.ts";
import {
  openAgent,
  statusWords,
  useChatAgents,
  useElapsed,
  working,
} from "./agents-state.ts";
import { chatPath, type Live } from "./live.ts";
import { read } from "./api.ts";
import { RetryButton } from "./reading.tsx";
import { useSettings } from "./reads.ts";
import { latestHeading } from "./thinking.ts";
import { friendlyStep } from "./step-words.ts";
import {
  activityIds,
  activityTurnId,
  type Clock,
  clockOf,
  foldedReplies,
  goingNow,
  isActivitySegmentRunning,
  isSegmentedTurn,
  lines,
  streamingTailLabel,
  workingOf,
} from "./transcript-state.ts";
import {
  type GelSpringState,
  gelTailYieldPx,
  IDLE_GEL_SPRING,
  retargetGelSpring,
  stepGelSpring,
  stopGelSpring,
} from "./gel-spring.ts";
import { effortName } from "./model-menu.tsx";
import { settingsGroupOf, SettingsLink } from "./settings-link.tsx";
import { Receipt, ReceiptEntryView } from "./receipt-card.tsx";
import { DocumentChip } from "./proof.tsx";
import { Button, buttonLook, ICON, Problem } from "./ui.tsx";

export { Receipt };

// The AI's text is shown as Markdown, never as HTML: no raw HTML, no remote
// images, and links only to http(s) pages, opened outside Rufi with no opener
// or referrer. A reply also shows a picture the AI made (an image or a link
// to its path), links a page of Rufi for the person
// whose chat it is (rufi:/documents/<id>), which opens in place, and a
// group of Settings (rufi:/settings/<group>), which opens over it. Anything
// else shows as its text.
const WEB = /^https?:\/\//i;
const webLink: Components["a"] = ({ href, children }) =>
  href !== undefined && WEB.test(href) ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
const components: Components = { a: webLink };
const REMARK = [remarkGfm];

/** Text of a Markdown element, as written. */
const textOf = (node: {
  type: string;
  value?: string;
  children?: unknown[];
}): string =>
  node.type === "text"
    ? (node.value ?? "")
    : (node.children ?? [])
        .map((child) => textOf(child as Parameters<typeof textOf>[0]))
        .join("");

/** A page of Rufi, as a reply links it: rufi:/documents/<id>. */
const RUFI = /^rufi:(\/[^/].*)$/i;
/** A document, and the page of it a reply cites. */
const DOCUMENT = /^\/documents\/([^/?#]+)(?:\?page=(\d+))?$/;

/** Opens a page of Rufi a reply links, in place. */
function useOpenPage() {
  const navigate = useNavigate();
  return (href: string) => {
    void navigate({ href });
  };
}

/**
 * A visual in a reply: handles validated `data-rufi-open` navigation (strictly
 * scoped to the active person or Settings) and `data-rufi-ask` composer
 * pre-filling (never auto-sending).
 */
function ReplyVisual({ html }: { html: string }) {
  const personId = use(Whose);
  const live = use(TranscriptLive);
  const navigate = useNavigate();
  return (
    <Visual
      html={html}
      onOpen={(rawUrl) => {
        const target = resolveVisualOpen(personId, rawUrl);
        if (target === null) return;
        if (target.kind === "settings") {
          void navigate({
            to: ".",
            search: (previous) => ({ ...previous, settings: target.group }),
          });
        } else {
          void navigate({ href: target.href });
        }
      }}
      onAsk={(rawPrompt) => {
        const prompt = sanitizeVisualAskPrompt(rawPrompt);
        if (prompt === null || personId === "") return;
        // Never silently append to the hidden regular draft while a question card owns the input.
        if (live !== null && openCardOf(live.getState()) !== undefined) return;
        askRufi(personId, [], prompt);
      }}
    />
  );
}

/**
 * A link to a page of Rufi in a reply: a document as its chip, which opens
 * the page cited beside the chat; else the person's page at that path,
 * opened in place by Rufi's router. A wrong path shows Rufi's "no page";
 * one that would leave the person's pages is its words only.
 */
function RufiLink({
  path,
  words,
  children,
}: {
  path: string;
  /** Its words, as text. */
  words: string;
  children: ReactNode;
}) {
  const personId = use(Whose);
  const openPage = useOpenPage();
  const href = personId === "" ? undefined : ownPage(personId, path);
  if (href === undefined) return <span>{children}</span>;
  const cited = DOCUMENT.exec(path);
  if (cited?.[1] !== undefined) {
    return (
      <DocumentChip
        personId={personId}
        documentId={decodeURIComponent(cited[1])}
        page={cited[2] === undefined ? undefined : Number(cited[2])}
        file={words}
      />
    );
  }
  return (
    <a
      href={href}
      onClick={(event) => {
        event.preventDefault();
        openPage(href);
      }}
    >
      {children}
    </a>
  );
}

/** A reply's parts: its links, the files it names and its visuals. */
const REPLY: Components = {
  pre: ({ node, children, ...rest }) => {
    const visual = node?.properties["dataVisual"];
    if (visual === "wait") return <VisualWaiting />;
    if (visual === "draw" && node)
      return <ReplyVisual html={visualHtml(node)} />;
    return <pre {...rest}>{children}</pre>;
  },
  a: ({ href, children, node, ...rest }) => {
    const group = href === undefined ? undefined : settingsGroupOf(href);
    if (group !== undefined) {
      return <SettingsLink group={group}>{children}</SettingsLink>;
    }
    const page = href === undefined ? null : RUFI.exec(href);
    if (page?.[1] !== undefined) {
      return (
        <RufiLink path={page[1]} words={node ? textOf(node) : ""}>
          {children}
        </RufiLink>
      );
    }
    const path = fileIn(href);
    if (path === undefined) return webLink({ href, children, node, ...rest });
    return <Picture path={path} caption={node ? textOf(node) : ""} />;
  },
  img: ({ src, alt }) => {
    const path = fileIn(typeof src === "string" ? src : undefined);
    if (path === undefined) return null;
    return <Picture path={path} caption={alt ?? ""} />;
  },
};

/** A file's path or a page of Rufi, kept as written; the parts above check it. */
const keepFiles = (url: string) =>
  /^(file|rufi):/i.test(url) ? url : defaultUrlTransform(url);

/** The same Markdown tree and file rules as the reply renderer above. */
const parser = unified()
  .use(remarkParse)
  .use(REMARK)
  .use(remarkRehype, { allowDangerousHtml: true });
function picturesIn(text: string): string[] {
  const tree = parser.runSync(parser.parse(text));
  const paths = new Set<string>();
  const visit = (node: (typeof tree)["children"][number] | typeof tree) => {
    if (
      node.type === "element" &&
      (node.tagName === "a" || node.tagName === "img")
    ) {
      const url = node.properties[node.tagName === "a" ? "href" : "src"];
      const path = fileIn(typeof url === "string" ? keepFiles(url) : undefined);
      if (path !== undefined) {
        paths.add(path);
        return; // A picture replaces this element and its children.
      }
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(tree);
  return [...paths];
}

const WRITTEN: Options["rehypePlugins"] = [
  [rehypeVisuals, { streaming: false }],
];
const WHILE_WRITTEN: Options["rehypePlugins"] = [
  [rehypeVisuals, { streaming: true }],
];

const readableReply = (text: string, streaming: boolean) =>
  streaming ? remend(text, { linkMode: "text-only" }) : text;

/**
 * Markdown shown safely. Rufi's receipt shows no links at all: a web address
 * saved in a record is its text, not a link Rufi vouches for.
 */
export function Marked({
  text,
  links = true,
  reply,
  streaming = false,
}: {
  text: string;
  links?: boolean;
  /** A reply: it shows the files it names, and draws its visuals. */
  reply?: boolean;
  /** A reply still being written: a visual draws once it is whole. */
  streaming?: boolean;
}) {
  if (reply) {
    return (
      <Markdown
        remarkPlugins={REMARK}
        rehypePlugins={streaming ? WHILE_WRITTEN : WRITTEN}
        components={REPLY}
        urlTransform={keepFiles}
        skipHtml
      >
        {text}
      </Markdown>
    );
  }
  return (
    <Markdown
      remarkPlugins={REMARK}
      components={components}
      disallowedElements={links ? ["img"] : ["img", "a"]}
      unwrapDisallowed
      skipHtml
    >
      {text}
    </Markdown>
  );
}

/** Top-level prose tags eligible for one-shot Gel emergence while streaming. */
const GEL_PROSE_TAGS = new Set([
  "P",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
]);

/**
 * A reply as it shows while written, as Settings chose (reply-flow.ts):
 * paragraph by paragraph its whole blocks, word by word its words, or
 * nothing until it is done. Once done, all of it.
 */
function Reply({
  id,
  text,
  streaming,
}: {
  id: string;
  text: string;
  streaming: boolean;
}) {
  const flow = useSettings().data?.replyFlow ?? "paragraphs";
  const words = useWordByWord(text, streaming && flow === "words");
  // Only Word by word shows text still open, which remend closes; whole
  // blocks show as written.
  const shown = !streaming
    ? text
    : flow === "words"
      ? readableReply(words, true)
      : flow === "paragraphs"
        ? finishedBlocks(text)
        : "";
  const trailingVisual =
    streaming && flow === "paragraphs" && hasTrailingVisualBlock(text);

  const containerRef = useRef<HTMLDivElement>(null);
  const seededRef = useRef(false);
  const prevNodesRef = useRef<Element[]>([]);
  const prevShownRef = useRef(shown);
  const wasStreamingRef = useRef(streaming);

  // Clear any in-flight .gel-enter classes immediately when Reduce Motion turns on.
  useEffect(() => {
    const mediaQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    if (!mediaQuery) return;
    const onChange = (event: MediaQueryListEvent) => {
      if (!event.matches) return;
      const container = containerRef.current;
      if (!container) return;
      for (const child of Array.from(container.children)) {
        child.classList.remove("gel-enter");
      }
    };
    mediaQuery.addEventListener("change", onChange);
    return () => {
      mediaQuery.removeEventListener("change", onChange);
    };
  }, []);

  useLayoutEffect(() => {
    if (shown === "" && !trailingVisual) {
      if (streaming) {
        seededRef.current = true;
        prevNodesRef.current = [];
        prevShownRef.current = "";
        wasStreamingRef.current = true;
      }
      return;
    }
    const container = containerRef.current;
    if (!container) return;
    const children = Array.from(container.children);
    if (!seededRef.current) {
      // Seed existing nodes without motion on mount or reload so history never animates.
      seededRef.current = true;
      prevNodesRef.current = children;
      prevShownRef.current = shown;
      wasStreamingRef.current = streaming;
      return;
    }
    const prev = prevNodesRef.current;
    const prevShown = prevShownRef.current;
    const allowEmerge = streaming || wasStreamingRef.current;
    prevNodesRef.current = children;
    prevShownRef.current = shown;
    wasStreamingRef.current = streaming;
    const reducedMotion =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (
      reducedMotion ||
      !allowEmerge ||
      children.length <= prev.length ||
      !shown.startsWith(prevShown)
    ) {
      return;
    }
    for (let i = 0; i < prev.length; i += 1) {
      if (children[i] !== prev[i]) return;
    }
    for (let i = prev.length; i < children.length; i += 1) {
      const node = children[i];
      if (
        node &&
        GEL_PROSE_TAGS.has(node.tagName) &&
        !node.classList.contains("visual")
      ) {
        const clear = () => {
          node.classList.remove("gel-enter");
        };
        node.classList.add("gel-enter");
        node.addEventListener("animationend", clear, { once: true });
        node.addEventListener("animationcancel", clear, { once: true });
      }
    }
  }, [shown, trailingVisual, streaming]);

  if (shown === "" && !trailingVisual) return null;
  return (
    // data-reply: Rufi's own container around the reply, shaped as Settings
    // chose (styles.css).
    <div ref={containerRef} className="reply" data-entry={id} data-reply="">
      {/* A reply as one Markdown document, its visuals in place (visual-blocks.ts). */}
      {shown !== "" && (
        <Marked text={shown} reply streaming={streaming && flow === "words"} />
      )}
      {trailingVisual && <VisualWaiting />}
    </div>
  );
}

/** Where a scrolling area is, how tall its content is, and how tall its view. */
type View = { top: number; height: number; view: number };
const viewOf = (element: HTMLElement): View => ({
  top: element.scrollTop,
  height: element.scrollHeight,
  view: element.clientHeight,
});
const maxScrollTop = (element: HTMLElement) =>
  Math.max(0, element.scrollHeight - element.clientHeight);
const isEditableTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
};
/**
 * It moved up further than the browser moves it to keep the end in view
 * when the view grows (the box shrinks after a send) or the content gets
 * shorter (Activity folds): you scrolled.
 */
const scrolledUp = (was: View, now: View) =>
  now.top <
  was.top -
    Math.max(0, now.view - was.view) -
    Math.max(0, was.height - now.height) -
    1;

export function TranscriptView({
  live,
  personId,
  onOlder,
  className,
  inner,
  room = 0,
  onFollowing,
  at,
}: {
  live: StoreApi<Live>;
  /** Whose chat it is, for the links its lines open. */
  personId: string;
  /** Loads the page before what is shown. */
  onOlder: () => void;
  /** The scrolling area's classes, and those of what it holds. */
  className?: string;
  inner?: string;
  /** Room under the last message, for what floats over the chat's end. */
  room?: number;
  /** Told when the view starts or stops following the chat's end. */
  onFollowing: (following: boolean) => void;
  /** An entry to show, however far up: a record's source opened it. */
  at?: string | undefined;
}) {
  const shown = useStore(live, useShallow(lines));
  const status = useStore(live, (state) => state.status);
  // Nothing in the chat yet.
  const empty = useStore(live, (state) => state.order.length === 0);
  const before = useStore(live, (state) => state.before);
  const older = useStore(live, (state) => state.older);
  const clock = useWorkingClock(live, personId);
  const going = useStore(live, useShallow(goingNow));
  const opening = useStore(live, (state) => state.window);
  const now = useToday();
  // A first message on its way: the working line shows in place of hello.
  const blank = empty && clock === null;

  // Follows the reply as it streams, unless you scrolled up to read.
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const seen = useRef<View>({ top: 0, height: 0, view: 0 });
  const springRef = useRef<GelSpringState>(IDLE_GEL_SPRING);
  const rafIdRef = useRef<number | null>(null);
  const lastFrameMsRef = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const lastWrittenTopRef = useRef<number | null>(null);
  const activePointerRef = useRef(false);
  const activeTouchRef = useRef(false);
  const movedDuringTouchRef = useRef(false);
  const wheelPauseUntilRef = useRef(0);
  const reducedMotionRef = useRef(false);
  const hasOpenedRef = useRef(false);
  const liveActiveRef = useRef(false);
  const liveTurnHadRunningRef = useRef(false);
  const lastLiveRevisionRef = useRef<number | null>(null);
  const liveGrowthWindowUntilRef = useRef(0);
  const stopChaseRef = useRef<() => void>(() => undefined);

  // Track whether a live turn is running (or just committed its final reply) so
  // only committed live reply growth and its visual resizes trigger Gel motion,
  // never unrelated later Activity expansions or prepends.
  useEffect(() => {
    const syncLive = () => {
      const state = live.getState();
      if (state.status !== "open") {
        liveActiveRef.current = false;
        liveTurnHadRunningRef.current = false;
        lastLiveRevisionRef.current = null;
        return;
      }
      const hasRunning = Object.values(state.turns).some(
        (turn) => turn.status === "running",
      );
      const revChanged =
        lastLiveRevisionRef.current !== null &&
        state.streamRevision !== lastLiveRevisionRef.current;
      lastLiveRevisionRef.current = state.streamRevision;
      if (hasRunning) {
        liveActiveRef.current = true;
        liveTurnHadRunningRef.current = true;
        if (revChanged) {
          liveGrowthWindowUntilRef.current = performance.now() + 900;
        }
      } else if (liveTurnHadRunningRef.current) {
        // Allow one brief window for the final turn-completion reply / visual height commit.
        liveTurnHadRunningRef.current = false;
        liveGrowthWindowUntilRef.current = performance.now() + 600;
        liveActiveRef.current = false;
      } else {
        liveActiveRef.current = false;
      }
    };
    syncLive();
    return live.subscribe(syncLive);
  }, [live]);

  const syncFollowing = useCallback(
    (following: boolean) => {
      if (scroller.current) {
        scroller.current.dataset["gelFollowing"] = String(following);
      }
      // You scroll now: coming back to the very end is yours, not the chat's.
      if (!following) lastWrittenTopRef.current = null;
      onFollowing(following);
    },
    [onFollowing],
  );

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;

    const isInteracting = () =>
      activePointerRef.current || activeTouchRef.current;

    const setTailYield = (px: number) => {
      if (px > 0.01) {
        element.style.setProperty("--gel-tail-yield", `${px.toFixed(2)}px`);
      } else {
        element.style.removeProperty("--gel-tail-yield");
      }
    };
    const stopChase = () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      lastFrameMsRef.current = null;
      dirtyRef.current = false;
      springRef.current = stopGelSpring(springRef.current);
      setTailYield(0);
    };
    stopChaseRef.current = stopChase;

    const snapToBottom = () => {
      stopChase();
      const target = maxScrollTop(element);
      element.scrollTop = target;
      lastWrittenTopRef.current = element.scrollTop;
      seen.current = viewOf(element);
      syncFollowing(pinned.current);
    };

    const tick = (timestamp: number) => {
      rafIdRef.current = null;
      if (
        !pinned.current ||
        isInteracting() ||
        reducedMotionRef.current ||
        performance.now() < wheelPauseUntilRef.current
      ) {
        stopChase();
        return;
      }
      const current = viewOf(element);
      const maxTop = Math.max(0, current.height - current.view);
      if (
        lastWrittenTopRef.current !== null &&
        current.top < lastWrittenTopRef.current - 1.5
      ) {
        pinned.current = false;
        syncFollowing(false);
        stopChase();
        return;
      }
      if (dirtyRef.current || !springRef.current.active) {
        dirtyRef.current = false;
        const retargeted = retargetGelSpring(
          springRef.current,
          maxTop,
          current.top,
        );
        springRef.current = retargeted.state;
        if (retargeted.snapped) {
          element.scrollTop = retargeted.state.position;
          lastWrittenTopRef.current = element.scrollTop;
          seen.current = viewOf(element);
          setTailYield(0);
          lastFrameMsRef.current = null;
          return;
        }
      }
      const dt =
        lastFrameMsRef.current === null
          ? 1 / 60
          : (timestamp - lastFrameMsRef.current) / 1000;
      lastFrameMsRef.current = timestamp;
      const { state: next, settled } = stepGelSpring(springRef.current, dt);
      springRef.current = next;
      element.scrollTop = next.position;
      lastWrittenTopRef.current = element.scrollTop;
      seen.current = viewOf(element);
      setTailYield(gelTailYieldPx(next));
      if (!settled) {
        rafIdRef.current = requestAnimationFrame(tick);
      } else {
        setTailYield(0);
        lastFrameMsRef.current = null;
      }
    };

    const scheduleChase = () => {
      dirtyRef.current = true;
      if (rafIdRef.current === null) {
        rafIdRef.current = requestAnimationFrame(tick);
      }
    };

    const follow = () => {
      if (
        !pinned.current ||
        isInteracting() ||
        performance.now() < wheelPauseUntilRef.current
      ) {
        return;
      }
      const current = viewOf(element);
      // Scrolled up since, before the scroll was even reported: you read.
      if (!springRef.current.active && scrolledUp(seen.current, current)) {
        pinned.current = false;
        syncFollowing(false);
        return;
      }
      const viewportChanged = Math.abs(current.view - seen.current.view) > 0.5;
      const withinLiveWindow =
        liveActiveRef.current ||
        performance.now() <= liveGrowthWindowUntilRef.current;
      const canGel =
        hasOpenedRef.current &&
        !reducedMotionRef.current &&
        withinLiveWindow &&
        !viewportChanged;
      if (canGel) {
        scheduleChase();
        return;
      }
      snapToBottom();
    };

    // Observe live prefers-reduced-motion changes.
    const mediaQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    reducedMotionRef.current = mediaQuery?.matches ?? false;
    const onReduceMotionChange = (event: MediaQueryListEvent) => {
      reducedMotionRef.current = event.matches;
      if (event.matches) {
        const wasChasing =
          springRef.current.active || rafIdRef.current !== null;
        stopChase();
        if (wasChasing && pinned.current && !isInteracting()) {
          snapToBottom();
        }
      }
    };
    mediaQuery?.addEventListener("change", onReduceMotionChange);

    // Immediate pointer/touch/keyboard interruption before the next rAF frame.
    const onPointerDown = () => {
      activePointerRef.current = true;
      movedDuringTouchRef.current = false;
      stopChase();
    };
    const onTouchStart = () => {
      activeTouchRef.current = true;
      movedDuringTouchRef.current = false;
      stopChase();
    };
    const finishInteraction = (wasCancelled: boolean) => {
      if (isInteracting()) return;
      const now = viewOf(element);
      seen.current = now;
      const distFromBottom = now.height - now.top - now.view;
      if (distFromBottom < 40) {
        pinned.current = true;
        syncFollowing(true);
      }
      if (
        !wasCancelled &&
        !movedDuringTouchRef.current &&
        pinned.current &&
        hasOpenedRef.current &&
        maxScrollTop(element) > now.top + 0.5
      ) {
        follow();
      }
    };
    const onPointerUp = () => {
      if (!activePointerRef.current) return;
      activePointerRef.current = false;
      finishInteraction(false);
    };
    const onPointerCancel = () => {
      if (!activePointerRef.current) return;
      activePointerRef.current = false;
      // Native touch pan emits pointercancel while the finger is still down: never resume here.
      if (!activeTouchRef.current) {
        finishInteraction(true);
      }
    };
    const onTouchEnd = () => {
      if (!activeTouchRef.current) return;
      activeTouchRef.current = false;
      finishInteraction(false);
    };
    const onTouchCancel = () => {
      if (!activeTouchRef.current) return;
      activeTouchRef.current = false;
      finishInteraction(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isEditableTarget(event.target)) return;
      const target = event.target;
      const inScroller =
        target instanceof Node
          ? element.contains(target) ||
            target === document.body ||
            target === document.documentElement
          : false;
      if (!inScroller) return;
      if (
        event.key === "ArrowUp" ||
        event.key === "ArrowDown" ||
        event.key === "PageUp" ||
        event.key === "PageDown" ||
        event.key === "Home" ||
        event.key === "End" ||
        event.key === " "
      ) {
        stopChase();
      }
    };

    syncFollowing(pinned.current);
    snapToBottom();
    hasOpenedRef.current = true;

    element.addEventListener("pointerdown", onPointerDown, { passive: true });
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerCancel, {
      passive: true,
    });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchCancel, { passive: true });
    window.addEventListener("keydown", onKeyDown);

    // New text, a smaller view (the box grows), and more room at the end.
    const changes = new MutationObserver(follow);
    changes.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const resizes = new ResizeObserver(follow);
    resizes.observe(element);
    if (content.current) resizes.observe(content.current);
    return () => {
      stopChase();
      stopChaseRef.current = () => undefined;
      mediaQuery?.removeEventListener("change", onReduceMotionChange);
      element.removeEventListener("pointerdown", onPointerDown);
      element.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchCancel);
      window.removeEventListener("keydown", onKeyDown);
      changes.disconnect();
      resizes.disconnect();
    };
  }, [syncFollowing]);
  // What you send is followed, also if you had scrolled up before it.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    return boxFor(personId).store.subscribe((state, before) => {
      if (state.sends === before.sends) return;
      stopChaseRef.current();
      liveActiveRef.current = false;
      pinned.current = true;
      syncFollowing(true);
      element.scrollTop = maxScrollTop(element);
      lastWrittenTopRef.current = element.scrollTop;
      seen.current = viewOf(element);
    });
  }, [personId, syncFollowing]);

  // Near the top, the page before loads; again after each one, until the
  // view is full or the chat's start is there.
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = top.current;
    const root = scroller.current;
    if (!element || !root || older !== "idle") return;
    const seen = new IntersectionObserver(
      (found) => {
        if (found.some((one) => one.isIntersecting)) onOlder();
      },
      { root, rootMargin: "400px 0px 0px 0px" },
    );
    seen.observe(element);
    return () => {
      seen.disconnect();
    };
  }, [before, older, onOlder]);

  // A visual that starts above what you read and changes height moves the
  // view with it, so what you read stays still; at the end, the chat follows
  // anyway.
  const keepPlace = (node: Element, change: number) => {
    const root = scroller.current;
    if (!root || pinned.current) return;
    if (node.getBoundingClientRect().top >= root.getBoundingClientRect().top) {
      return;
    }
    root.scrollTop += change;
    lastWrittenTopRef.current = root.scrollTop;
    seen.current = viewOf(root);
  };

  // What you read stays where it is when a page comes in above it: the
  // first entry is measured before, and the view moves by what was added.
  // A new latest page (a reconnect) opens at its end, as the chat opens.
  const anchor = useRef<{ node: Element; top: number } | null>(null);
  const opened = useRef(opening);
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root) return;
    const topOf = (node: Element) =>
      node.getBoundingClientRect().top -
      root.getBoundingClientRect().top +
      root.scrollTop;
    const kept = anchor.current;
    if (opened.current !== opening) {
      opened.current = opening;
      stopChaseRef.current();
      liveActiveRef.current = false;
      pinned.current = true;
      syncFollowing(true);
      root.scrollTop = maxScrollTop(root);
      lastWrittenTopRef.current = root.scrollTop;
      seen.current = viewOf(root);
    } else if (kept?.node.isConnected) {
      const delta = topOf(kept.node) - kept.top;
      if (Math.abs(delta) > 0.01) {
        // Prepend above the surviving first entry always wins over following/chasing,
        // even when pinned, so the reader's current content never jumps.
        stopChaseRef.current();
        liveGrowthWindowUntilRef.current = 0;
        root.scrollTop += delta;
        lastWrittenTopRef.current = root.scrollTop;
        seen.current = viewOf(root);
      }
    }
    const node = log.current?.querySelector("[data-entry]");
    anchor.current = node ? { node, top: topOf(node) } : null;
  });

  // The entry asked for: older pages until it is there, then into view once.
  const found = useRef<string | undefined>(undefined);
  useEffect(() => {
    const root = scroller.current;
    if (!root || at === undefined || found.current === at) return;
    const node = log.current?.querySelector<HTMLElement>(
      `[data-entry="${CSS.escape(at)}"]`,
    );
    if (!node) {
      if (status === "open" && before !== null && older === "idle") onOlder();
      return;
    }
    found.current = at;
    stopChaseRef.current();
    pinned.current = false;
    syncFollowing(false);
    node.scrollIntoView({ block: "center" });
    seen.current = viewOf(root);
    node.animate(
      [
        { boxShadow: "0 0 0 2px var(--accent)", offset: 0.6 },
        { boxShadow: "0 0 0 2px transparent" },
      ],
      { duration: 2500 },
    );
  }, [at, shown, status, before, older, onOlder, syncFollowing]);

  // Positioned, so what is placed in the transcript (the screen-reader words
  // of each step) scrolls with it and never makes the page around it scroll.
  return (
    <div
      ref={scroller}
      className={`${className ?? ""} relative [overflow-anchor:none]`}
      onScroll={(event) => {
        const element = event.currentTarget;
        const now = viewOf(element);
        if (
          lastWrittenTopRef.current !== null &&
          Math.abs(now.top - lastWrittenTopRef.current) <= 1.5
        ) {
          lastWrittenTopRef.current = null;
          seen.current = now;
          return;
        }
        if (
          (activePointerRef.current || activeTouchRef.current) &&
          Math.abs(now.top - seen.current.top) > 1
        ) {
          movedDuringTouchRef.current = true;
        }
        if (scrolledUp(seen.current, now)) {
          stopChaseRef.current();
          pinned.current = false;
          syncFollowing(false);
        } else if (
          !activePointerRef.current &&
          !activeTouchRef.current &&
          !springRef.current.active &&
          now.height - now.top - now.view < 40
        ) {
          pinned.current = true;
          syncFollowing(true);
        }
        seen.current = now;
      }}
      // Any wheel event interrupts an active Gel chase immediately; wheeling up unpins,
      // and wheeling down pauses chase briefly so native wheel momentum stays in control.
      onWheel={(event) => {
        stopChaseRef.current();
        wheelPauseUntilRef.current = performance.now() + 180;
        if (event.deltaY < 0 && event.currentTarget.scrollTop > 0) {
          pinned.current = false;
          syncFollowing(false);
        }
      }}
    >
      <div ref={content} className={inner ?? ""}>
        {status === "missing" ? (
          <p className="text-muted">There is no chat here.</p>
        ) : // A new chat: Rufi says hello from behind the box (chat-peek.tsx).
        status === "open" && blank ? null : (
          <div
            ref={log}
            role="log"
            aria-label="Messages"
            aria-busy={clock !== null}
            className="flex flex-col gap-3"
          >
            {before !== null && (
              <div ref={top} className="min-h-px text-center text-muted">
                {older === "loading" ? (
                  <p className="flex items-center justify-center gap-1.5">
                    <LoaderCircle
                      size={13}
                      className="animate-spin"
                      aria-hidden
                    />
                    Loading earlier messages…
                  </p>
                ) : older === "failed" ? (
                  <p
                    role="alert"
                    className="flex items-center justify-center gap-1.5"
                  >
                    Rufi couldn't load earlier messages.
                    <Button look="quiet" icon={RotateCw} onClick={onOlder}>
                      Retry
                    </Button>
                  </p>
                ) : null}
              </div>
            )}
            <KeepPlace value={keepPlace}>
              <TranscriptLive value={live}>
                <Whose value={personId}>
                  <Today value={now}>
                    <WorkingClock value={clock}>
                      {shown.map((line) => (
                        <Line key={line} live={live} line={line} />
                      ))}
                    </WorkingClock>
                  </Today>
                </Whose>
              </TranscriptLive>
            </KeepPlace>
            {status === "open" && (
              <StreamingTailView
                live={live}
                terminal={going.length === 0 && clock?.key !== "starting"}
                room={room}
              />
            )}
            {/* Being given to the AI: sent, before the chat has it. */}
            <Whose value={personId}>
              {going.map((item) => (
                <MessageView
                  key={item.id}
                  id={item.id}
                  text={item.text}
                  refs={item.refs}
                />
              ))}
            </Whose>
            {/* Before the reply runs: under your message. */}
            {status === "open" && clock?.key === "starting" && (
              <ThinkingLine since={clock.since} />
            )}
          </div>
        )}
        {status === "open" && !blank && (
          <div aria-hidden className="chat-room" style={{ height: room }} />
        )}
      </div>
    </div>
  );
}

function Line({ live, line }: { live: StoreApi<Live>; line: string }) {
  const id = line.slice(2);
  switch (line.slice(0, 2)) {
    case "d:":
      return <DayLine live={live} id={id} />;
    case "m:":
      return <ModelChanged live={live} turnId={id} />;
    case "k:":
      return <QuietLine>Compacting chat history…</QuietLine>;
    case "c:":
      return <QuietLine>Chat history compacted</QuietLine>;
    case "s:":
      return <ActivityView live={live} activityKey={id} />;
    case "x:":
      return <Ending live={live} turnId={id} />;
    default:
      return <EntryView live={live} id={id} />;
  }
}

/** Whose chat it is, for the lines that open a page of theirs. */
const Whose = createContext("");

/** The live transcript store, so inline visuals know if a question card owns the input. */
const TranscriptLive = createContext<StoreApi<Live> | null>(null);

/** The working status's clock, for the running reply's line. */
const WorkingClock = createContext<Clock | null>(null);

/**
 * The chat's working status and its clock, from your send (the box's), the
 * queue and the replies; what it was a moment ago keeps its timer going.
 */
function useWorkingClock(live: StoreApi<Live>, personId: string) {
  const [clock, setClock] = useState<Clock | null>(null);
  useLayoutEffect(() => {
    const box = boxFor(personId).store;
    // A send the core took counts as starting until its row or its message
    // shows, so the timer doesn't start again meanwhile.
    const update = () => {
      const state = live.getState();
      const { sending, accepted } = box.getState();
      if (
        accepted !== null &&
        (accepted in state.entries ||
          state.queue.items.some((item) => item.id === accepted))
      ) {
        box.setState({ accepted: null });
        return;
      }
      const now = workingOf(state, sending || accepted !== null);
      const at = new Date().toISOString();
      setClock((before) => clockOf(before, now, at));
    };
    update();
    const unsubscribe = [live.subscribe(update), box.subscribe(update)];
    return () => {
      for (const stop of unsubscribe) stop();
    };
  }, [live, personId]);
  return clock;
}

/**
 * Calm single-line live status at the bottom of a running reply once at least
 * one visible block has rendered, so long replies never look stuck after the
 * top Activity line scrolls out of view. Uses a CSS opacity pulse with zero
 * timers and pauses automatically under reduced motion.
 */
function StreamingTailView({
  live,
  terminal,
  room = 0,
}: {
  live: StoreApi<Live>;
  terminal: boolean;
  room?: number;
}) {
  const flow = useSettings().data?.replyFlow ?? "paragraphs";
  const label = useStore(live, (state) => streamingTailLabel(state, flow));
  if (label === null) return null;
  return (
    <p
      data-streaming-tail=""
      data-terminal={terminal ? "" : undefined}
      style={terminal && room > 0 ? { bottom: room } : undefined}
      className="streaming-tail flex min-h-6 min-w-0 items-center text-muted"
    >
      <span className="streaming-tail-inner flex min-w-0 items-center gap-2">
        <span
          aria-hidden
          className="streaming-tail-dot h-[7px] w-[7px] shrink-0 rounded-full bg-accent"
        />
        <span className="min-w-0 truncate">{label}</span>
      </span>
    </p>
  );
}

/**
 * The working line before a reply's first step: Thinking, and how long
 * since it started when known.
 */
function ThinkingLine({
  since,
  className,
}: {
  since: string | null;
  className?: string;
}) {
  const elapsed = useElapsed(since);
  return (
    <p className={`flex min-h-8 items-center text-muted ${className ?? ""}`}>
      <span className="tabular-nums">
        {elapsed === undefined ? "Thinking" : `Thinking · ${elapsed}`}
      </span>
    </p>
  );
}

/** Now, for the day lines: one value for all of them. */
const Today = createContext(new Date(0));

/**
 * Now, read again at midnight and when the window gets focus (after the Mac
 * slept past midnight); it changes only when the day does.
 */
function useToday(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const next = new Date();
      setNow((was) =>
        dayOf(was.toISOString()) === dayOf(next.toISOString()) ? was : next,
      );
      const midnight = new Date(next);
      midnight.setHours(24, 0, 0, 0);
      clearTimeout(timer);
      timer = setTimeout(check, midnight.getTime() - next.getTime());
    };
    check();
    globalThis.addEventListener("focus", check);
    return () => {
      clearTimeout(timer);
      globalThis.removeEventListener("focus", check);
    };
  }, []);
  return now;
}

/** The day of the entry it comes before: "Today", "Yesterday", "Thu 8 Oct". */
function DayLine({ live, id }: { live: StoreApi<Live>; id: string }) {
  const at = useStore(live, (state) => state.entries[id]?.createdAt);
  const now = use(Today);
  if (at === undefined) return null;
  return (
    <h2 className="flex items-center gap-3 text-xs font-normal text-muted before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
      {dayLine(at, now)}
    </h2>
  );
}

/** Where the model or effort changed, or Codex compacts the chat history. */
function QuietLine({ children }: { children: ReactNode }) {
  return <p className="text-center text-xs text-muted italic">{children}</p>;
}

/** "GPT-6-Astra XHigh": a model and effort by their names; no effort, none. */
const ranOn = (model: string, effort: string | null) =>
  [modelOf(model)?.name ?? model, effort === null ? [] : effortName(effort)]
    .flat()
    .join(" ");

/**
 * Before a reply on another model or effort than the one before: both, as
 * "Model changed: GPT-6-Astra XHigh → Claude Opus 5.5 High".
 */
function ModelChanged({
  live,
  turnId,
}: {
  live: StoreApi<Live>;
  turnId: string;
}) {
  const turn = useStore(live, (state) => state.turns[turnId]);
  if (!turn?.before) return null;
  return <QuietLine>{modelLine(turn.before, turn)}</QuietLine>;
}

/** The words of a model change, from what ran before to what runs now. */
const modelLine = (
  from: { model: string; effort: string | null },
  to: { model: string; effort: string | null },
) =>
  `Model changed: ${ranOn(from.model, from.effort)} → ${ranOn(to.model, to.effort)}`;

/**
 * Your message in the chat, with what you added to it; an answer to a
 * question card starts with the card's quote, which goes back to it.
 */
function MessageView({
  id,
  text,
  refs,
}: {
  id: string;
  text: string;
  refs: readonly Chip[] | undefined;
}) {
  const personId = use(Whose);
  const quotes = refs?.filter(({ ref }) => ref.type === "question") ?? [];
  const added = refs?.filter(({ ref }) => ref.type !== "question") ?? [];
  return (
    <div
      data-entry={id}
      className="max-w-[85%] self-end rounded-2xl bg-accent-soft px-3.5 py-2"
    >
      {quotes.map(({ ref, label }) => (
        <button
          key={ref.id}
          type="button"
          title="Show the question"
          onClick={() => {
            if (ref.type === "question") {
              openQuestion(personId, ref.id, ref.answer);
            }
          }}
          className="mb-1.5 flex w-full max-w-full cursor-pointer items-center gap-1.5 border-b border-line pb-1.5 text-left text-xs text-muted hover:text-ink"
        >
          <span className="min-w-0 truncate">{label}</span>
        </button>
      ))}
      {added.length > 0 && (
        <ul
          aria-label="Added to this message"
          className="mb-1 flex flex-wrap gap-1.5"
        >
          {added.map(({ ref, label, detail, deleted }) => (
            <li key={`${ref.type}:${ref.id}`} className="max-w-full">
              {ref.type === "document" && !deleted && !ref.readAgain ? (
                <DocumentChip
                  personId={personId}
                  documentId={ref.id}
                  file={label}
                />
              ) : (
                <ChipView chip={{ pointer: ref, label, detail, deleted }} />
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="break-words whitespace-pre-wrap">{text}</p>
    </div>
  );
}

function EntryView({ live, id }: { live: StoreApi<Live>; id: string }) {
  const personId = use(Whose);
  const entry = useStore(live, (state) => state.entries[id]);
  const turn = useStore(live, (state) => state.turns[entry?.turnId ?? ""]);
  // A reply the AI gave whole is judged as finished, though its turn runs.
  const streaming =
    turn?.status === "running" &&
    !(entry?.kind === "reply" && entry.status === "done");
  if (!entry) return null;
  const card = cardOf(entry);
  return entry.kind === "message" || entry.kind === "steer" ? (
    <MessageView id={id} text={entry.text} refs={entry.refs} />
  ) : entry.kind === "home_proposal" && entry.proposal ? (
    <FocusPreview personId={personId} proposal={entry.proposal} />
  ) : entry.kind === "receipt" ? (
    <ReceiptEntry
      id={id}
      text={entry.text}
      {...(entry.receipt !== undefined && { receipt: entry.receipt })}
    />
  ) : entry.kind === "event" ? (
    // Rufi's own line about something that happened: never your words.
    <div
      data-entry={id}
      className="flex items-start gap-2 rounded-lg border border-line bg-side px-3 py-2"
    >
      <Bell size={14} className="mt-1 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1 break-words">
        <p className="text-xs text-muted">Rufi</p>
        <p className="whitespace-pre-wrap">{entry.text}</p>
      </div>
      {entry.link && (
        <span className="shrink-0 self-center">
          <EventLink link={entry.link} />
        </span>
      )}
    </div>
  ) : entry.kind === "brief" ? (
    <BriefLine id={id} text={entry.text} />
  ) : entry.kind === "agent" ? (
    <AgentMessage entry={entry} />
  ) : card ? null /* The open card is the question panel; a quote opens any. */ : entry.kind ===
      "activity" &&
    entry.activity === "picture" &&
    entry.status === "done" &&
    entry.detail !== null ? (
    // A picture the AI generated, shown even when its reply doesn't.
    <GeneratedPicture live={live} entry={entry} />
  ) : entry.kind === "activity" || entry.kind === "reasoning" ? (
    <Step live={live} id={id} />
  ) : (
    <Reply id={id} text={entry.text} streaming={streaming} />
  );
}

/** Native pictures stay until an actual reference in this turn shows them. */
function GeneratedPicture({
  live,
  entry,
}: {
  live: StoreApi<Live>;
  entry: Entry;
}) {
  const references = useStore(
    live,
    useShallow((state) => {
      const folded = foldedReplies(state);
      return [
        ...new Set(
          state.order.flatMap((id) => {
            const reply = state.entries[id];
            if (
              reply?.kind !== "reply" ||
              reply.turnId !== entry.turnId ||
              folded.has(id)
            ) {
              return [];
            }
            const running =
              state.turns[entry.turnId ?? ""]?.status === "running";
            return picturesIn(readableReply(reply.text, running));
          }),
        ),
      ];
    }),
  );
  return (
    <NativePicture
      path={entry.detail ?? ""}
      entryId={entry.id}
      alsoShown={references}
    />
  );
}

const steps = (n: number) => `${String(n)} ${n === 1 ? "step" : "steps"}`;

/**
 * A reply's Activity: a calm one-line summary by default while the AI works
 * and once the reply ended, expanding on click to show its lines in order
 * ("Always open" starts open). A click opens or folds it; that choice holds
 * until the reply ends, and is this page's own. While the reply runs it
 * shows its timer, and before its first step it is the Thinking line,
 * whatever the setting. Once it ended, no line when there is nothing to show.
 */
function ActivityView({
  live,
  activityKey,
}: {
  live: StoreApi<Live>;
  activityKey: string;
}) {
  const turnId = activityTurnId(activityKey);
  const ids = useStore(
    live,
    useShallow((state) => activityIds(state, activityKey)),
  );
  const [failed, stopped] = useStore(
    live,
    useShallow((state) => [
      ids.filter((id) => state.entries[id]?.status === "failed").length,
      ids.filter((id) => state.entries[id]?.status === "stopped").length,
    ]),
  );
  const newest = useStore(live, (state) => state.entries[ids.at(-1) ?? ""]);
  const turn = useStore(live, (state) => state.turns[turnId]);
  const running = useStore(live, (state) =>
    isActivitySegmentRunning(state, activityKey),
  );
  const segmented = useStore(live, (state) => isSegmentedTurn(state, turnId));
  const setting: ActivityShown = useSettings().data?.activity ?? "working";
  const [chosen, choose] = useState<{ open: boolean; running: boolean }>();
  const list = useId();
  const clock = use(WorkingClock);
  const since = clock?.key === turnId ? clock.since : (turn?.startedAt ?? null);
  const elapsed = useElapsed(running ? since : null);
  if (turn && running && ids.length === 0) {
    return <ThinkingLine since={since} />;
  }
  if (!turn || ids.length === 0) return null;
  const open = chosen?.running === running ? chosen.open : setting === "shown";
  // A crash's end is a restart's time, not when the reply stopped.
  const end =
    segmented || (turn.status === "interrupted" && turn.endReason === null)
      ? null
      : turn.endedAt;
  const label = running
    ? open
      ? ["Activity · working", steps(ids.length), elapsed]
          .filter(Boolean)
          .join(" · ")
      : ["Working", elapsed].filter(Boolean).join(" · ")
    : [
        `Activity · ${steps(ids.length)}`,
        failed > 0 && `${String(failed)} failed`,
        stopped > 0 && `${String(stopped)} stopped`,
        end !== null && took(Date.parse(end) - Date.parse(turn.startedAt)),
      ]
        .filter(Boolean)
        .join(" · ");
  const latestText =
    newest === undefined
      ? ""
      : (newest.kind === "reasoning"
          ? latestHeading(newest.text)
          : friendlyStep(newest)
        )
          .replace(/\s+/g, " ")
          .trim();
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-activity={activityKey}>
      <div className="flex min-w-0 items-center gap-4">
        {ids.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? list : undefined}
            onClick={() => {
              choose({ open: !open, running });
            }}
            className="flex min-h-8 w-fit max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md text-left text-muted hover:text-ink"
          >
            <ChevronRight
              size={ICON}
              className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
              aria-hidden
            />
            <span className="shrink-0 tabular-nums">{label}</span>
            {running && !open && latestText !== "" && (
              <>
                <span className="shrink-0">{" · "}</span>
                <span className="min-w-0 truncate">{latestText}</span>
              </>
            )}
          </button>
        )}
      </div>
      {open && (
        <ol
          id={list}
          aria-label="Activity"
          className="flex flex-col gap-1.5 pl-5.5"
        >
          {ids.map((id) => (
            <li key={id} className="min-w-0">
              <Step live={live} id={id} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** One line of a reply's Activity, as the chat keeps it. */
function Step({ live, id }: { live: StoreApi<Live>; id: string }) {
  const entry = useStore(live, (state) => state.entries[id]);
  const personId = use(Whose);
  if (!entry) return null;
  return (
    <StepView
      entry={entry}
      details={`${chatPath(personId)}/entries/${encodeURIComponent(id)}`}
    />
  );
}

/** What a line of Activity shows, in a reply or in a sub-agent's own. */
type Shown = Pick<
  Entry,
  | "id"
  | "kind"
  | "text"
  | "activity"
  | "detail"
  | "status"
  | "updatedAt"
  | "link"
  | "agent"
>;

/**
 * One line of Activity, as the agent reported it: a progress note in full;
 * a thinking heading, which opens to the whole summary, also when the
 * summary is only its heading, so a heading the view cuts can be read; a
 * step with its sign, its text cut in the middle and its detail, which
 * opens to everything the agent gave about it (from `details`); a step that
 * started a sub-agent, as that agent's line.
 */
function StepView({ entry, details: path }: { entry: Shown; details: string }) {
  const personId = use(Whose);
  const [open, setOpen] = useState(false);
  const details = useId();
  const id = entry.id;
  if (entry.agent !== undefined) {
    return <SubAgentLine id={entry.agent} reported={entry.text} />;
  }
  if (entry.activity === "note" || entry.kind === "reply") {
    return (
      // The AI's working words: in the steps' colour and at their text's
      // indent, so the answer stands out when it comes.
      <div data-entry={id} className="note pl-[19px] break-words text-muted">
        <Marked text={readableReply(entry.text, entry.status === "running")} />
      </div>
    );
  }
  if (entry.kind === "reasoning") {
    const heading = latestHeading(entry.text);
    const sign =
      entry.status === "running" ? (
        <LoaderCircle size={13} className="shrink-0 animate-spin" aria-hidden />
      ) : (
        <Brain size={13} className="shrink-0" aria-hidden />
      );
    return (
      <details data-entry={id} className="group text-muted">
        <summary className="flex w-fit max-w-full min-w-0 cursor-pointer list-none items-center gap-1.5 hover:text-ink [&::-webkit-details-marker]:hidden">
          {sign}
          <span className="truncate">{heading}</span>
          <ChevronRight
            size={13}
            className="shrink-0 transition-transform group-open:rotate-90"
            aria-hidden
          />
        </summary>
        <div className="thought mt-1 text-[0.8125rem] break-words text-ink">
          <Marked text={entry.text} />
        </div>
      </details>
    );
  }
  const label = friendlyStep(entry);
  return (
    <div data-entry={id} className="min-w-0 text-muted">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? details : undefined}
        title={label}
        onClick={() => {
          setOpen(!open);
        }}
        className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 text-left hover:text-ink"
      >
        <ActivityIcon status={entry.status} />
        <span className="min-w-0 truncate">{label}</span>
      </button>
      {open && (
        <div
          id={details}
          className="mt-1 mb-1 flex flex-col gap-1.5 pl-5 text-xs"
        >
          <StepDetails
            personId={personId}
            path={path}
            version={entry.updatedAt}
            reading={
              entry.activity === "reading" ? entry.link?.document : undefined
            }
          />
        </div>
      )}
    </div>
  );
}

/** Lines a sub-agent's Activity shows at first, and more each time. */
const LOG_LINES = 50;

/** Inside an agent's pop-up: its helpers' lines open below them. */
const InPopup = createContext(false);

/**
 * A sub-agent, in one line: the name its agent gave it, its status and the
 * start of its result. A click, or Enter, opens its pop-up from Rufi AI's
 * Activity, and its own Activity below it inside another agent's pop-up.
 * Until the chat's agents are read, the step shows as `reported`.
 */
function SubAgentLine({ id, reported }: { id: string; reported: string }) {
  const personId = use(Whose);
  const below = use(InPopup);
  const agents = useChatAgents(personId).data?.agents;
  const agent = agents?.find((one) => one.id === id);
  const [open, setOpen] = useState(false);
  const log = useId();
  const title = agent?.title ?? reported;
  return (
    <div data-agent={id} className="min-w-0 text-muted">
      <button
        type="button"
        {...(below && {
          "aria-expanded": open,
          ...(open && { "aria-controls": log }),
        })}
        onClick={() => {
          if (below) setOpen(!open);
          else openAgent(personId, id, title);
        }}
        className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 text-left hover:text-ink"
      >
        <StatusSign
          status={
            agent === undefined ||
            agent.status === "idle" ||
            agent.status === "running" ||
            agent.status === "continuing"
              ? "running"
              : agent.status
          }
        />
        <span className="shrink-0 font-medium text-ink">{title}</span>
        {agent && (
          // Its status stays in view; a long result is cut at the end.
          <span className="min-w-0 truncate">
            {` · ${[statusWords(agent, agents), agent.result ?? []].flat().join(" · ")}`}
          </span>
        )}
        {below ? (
          <ChevronRight
            size={13}
            className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
            aria-hidden
          />
        ) : (
          <ArrowUpRight size={13} className="shrink-0" aria-hidden />
        )}
      </button>
      {open && (
        <div
          id={log}
          className="mt-1 mb-1 flex flex-col gap-1.5 border-l border-line pl-3"
        >
          <AgentLogView id={id} title={title} />
        </div>
      )}
    </div>
  );
}

/**
 * An agent's own Activity in its pop-up (agents.tsx): its helpers' lines
 * open below them there.
 */
export function AgentActivity({
  personId,
  id,
  title,
}: {
  personId: string;
  id: string;
  title: string;
}) {
  return (
    <Whose value={personId}>
      <InPopup value>
        <AgentLogView id={id} title={title} />
      </InPopup>
    </Whose>
  );
}

/**
 * A message to Rufi AI from an agent it started, where Rufi AI took it: on
 * the right like the person's, under the agent's name, which opens its
 * pop-up. Its words as Markdown without links, as in its Activity; a long
 * one shows a few lines first.
 */
function AgentMessage({ entry }: { entry: Entry }) {
  const personId = use(Whose);
  const [all, setAll] = useState(false);
  const words = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const shown = words.current;
    if (shown && !all) setLong(shown.scrollHeight > shown.clientHeight + 1);
  }, [entry.text, all]);
  const title = entry.from?.title ?? "";
  const about = entry.from?.about;
  return (
    <div
      data-entry={entry.id}
      className="max-w-[85%] self-end rounded-2xl border border-line bg-surface px-3.5 py-2"
    >
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <Bot size={14} className="shrink-0" aria-hidden />
        <button
          type="button"
          onClick={() => {
            if (entry.agent !== undefined)
              openAgent(personId, entry.agent, title);
          }}
          className="cursor-pointer font-medium text-ink hover:underline"
        >
          {title}
        </button>
        {(about === "stopped" || about === "failed") && <span>· {about}</span>}
        {about === "signed_out" && <span>· signed out</span>}
      </p>
      {entry.text !== "" && (
        <>
          <div
            ref={words}
            // A few lines, before Show all; Markdown as in a reply.
            className={`agent-words mt-1 break-words ${all ? "" : "line-clamp-4"}`}
          >
            <Marked text={entry.text} links={false} />
          </div>
          {(long || all) && (
            <Button
              look="quiet"
              icon={ChevronDown}
              className={all ? "[&>svg]:rotate-180" : ""}
              onClick={() => {
                setAll(!all);
              }}
            >
              {all ? "Show less" : "Show all"}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/**
 * A sub-agent's own Activity, as it reported it: its latest lines, and
 * earlier ones on request. Its sub-agents show as lines that open the same
 * way, at any depth. While it works on a message it took, before its first
 * step, the Thinking line shows under it, as in the chat.
 */
function AgentLogView({ id, title }: { id: string; title: string }) {
  const personId = use(Whose);
  const at = useChatAgents(personId).data?.agents.find((one) => one.id === id);
  const [last, setLast] = useState(LOG_LINES);
  const agent = encodeURIComponent(id);
  const log = useQuery({
    queryKey: ["agents", personId, id, last],
    queryFn: () =>
      read(
        AgentLog,
        "GET",
        `${chatPath(personId)}/agents/log?agent=${agent}&last=${String(last)}`,
      ),
    // More lines on their way: the ones there stay meanwhile.
    placeholderData: keepPreviousData,
  });
  if (log.error) {
    return <Problem error={log.error} retry={() => void log.refetch()} />;
  }
  if (!log.data) return <p>Loading…</p>;
  return (
    <>
      {log.data.earlier && (
        <Button
          look="quiet"
          icon={ChevronsUp}
          busy={log.isPlaceholderData && "Loading…"}
          onClick={() => {
            setLast(last + LOG_LINES);
          }}
        >
          Show earlier
        </Button>
      )}
      <ol aria-label={`${title}'s Activity`} className="flex flex-col gap-1.5">
        {log.data.lines.map((line) => (
          <li key={line.id} data-line={line.id} className="min-w-0">
            <AgentLineView
              line={line}
              details={`${chatPath(personId)}/agents/step?agent=${agent}&step=${encodeURIComponent(line.id)}`}
            />
          </li>
        ))}
      </ol>
      {at !== undefined && working(at) && thinking(log.data.lines) && (
        <ThinkingLine since={at.since} />
      )}
    </>
  );
}

/**
 * Nothing shows yet since the agent's last message: no lines, or its last
 * line that shows is a message it took.
 */
const thinking = (lines: readonly AgentLine[]) =>
  (lines.findLast(
    (line) => line.kind !== "reasoning" || line.text.trim() !== "",
  )?.kind ?? "message") === "message";

/** One line of a sub-agent's Activity. */
function AgentLineView({
  line,
  details,
}: {
  line: AgentLine;
  details: string;
}) {
  switch (line.kind) {
    case "message":
      return (
        <div className="break-words text-muted">
          <p className="text-xs font-medium">From {line.from}</p>
          <div className="agent-words">
            <Marked text={line.text} links={false} />
          </div>
        </div>
      );
    case "reply":
      return (
        <div className="agent-words break-words text-ink">
          <Marked text={line.text} links={false} />
        </div>
      );
    case "question":
      return (
        <p className="break-words text-muted">
          Asks: {line.text}
          {line.detail && ` (${line.detail})`}
        </p>
      );
    case "end":
      return (
        <p className="flex min-w-0 items-center gap-1.5 text-muted">
          <ActivityIcon status={line.status} />
          <span className="break-words">
            {line.status}
            {line.text && ` · ${line.text}`}
          </span>
        </p>
      );
    case "activity":
    case "reasoning":
      return (
        <StepView entry={{ ...line, kind: line.kind }} details={details} />
      );
    case "model":
      return line.changed ? (
        <QuietLine>{modelLine(line.changed.from, line.changed.to)}</QuietLine>
      ) : null;
  }
}

/**
 * Receipt entry wired to the chat's active person and router: draws the
 * Concept B Crisp Record Card for structured receipts and falls back to
 * escaped Markdown for older or non-structured receipts.
 */
function ReceiptEntry({
  id,
  text,
  receipt,
}: {
  id: string;
  text: string;
  receipt?: ReceiptData;
}) {
  const personId = use(Whose);
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(false);
  return (
    <ReceiptEntryView
      id={id}
      text={text}
      {...(receipt !== undefined && { receipt })}
      personId={personId}
      expanded={expanded}
      onToggleExpand={() => {
        setExpanded((open) => !open);
      }}
      onOpenPage={(href) => {
        void navigate({ href });
      }}
      onOpenSettings={(group) => {
        void navigate({
          to: ".",
          search: (previous) => ({ ...previous, settings: group }),
        });
      }}
    />
  );
}

/** An event's way to its document: its chip, or Retry it. */
function EventLink({ link }: { link: NonNullable<Entry["link"]> }) {
  const personId = use(Whose);
  return link.action === "retry" ? (
    <RetryButton personId={personId} documentId={link.document} />
  ) : (
    <DocumentChip personId={personId} documentId={link.document} />
  );
}

/** Rufi's line for a visit brief the AI made, which opens it. */
function BriefLine({ id, text }: { id: string; text: string }) {
  const personId = use(Whose);
  return (
    <div
      data-entry={id}
      className="flex items-center gap-2.5 rounded-lg border border-line bg-side px-3 py-2"
    >
      <FileText size={16} className="shrink-0 text-accent-ink" aria-hidden />
      <div className="min-w-0 flex-1 break-words">
        <p className="text-xs text-muted">Rufi</p>
        <p>{text}</p>
      </div>
      <Link
        to="/people/$personId/briefs/$briefId"
        params={{ personId, briefId: id }}
        aria-label={`Open ${text}`}
        className={buttonLook()}
      >
        <ArrowUpRight size={ICON} aria-hidden />
        Open
      </Link>
    </div>
  );
}

const STATUS_WORDS = {
  running: "running",
  done: "done",
  failed: "failed",
  stopped: "stopped",
  waiting: "waiting",
} as const;

function ActivityIcon({
  status,
}: {
  status: keyof typeof STATUS_WORDS | null;
}) {
  return (
    <>
      <StatusSign status={status} />
      <span className="sr-only">{status && STATUS_WORDS[status]}:</span>
    </>
  );
}

/** A status's sign alone, where its word shows beside it. */
function StatusSign({ status }: { status: keyof typeof STATUS_WORDS | null }) {
  // The sign keeps its size beside a long detail.
  return status === "running" ? (
    <LoaderCircle size={13} className="shrink-0 animate-spin" aria-hidden />
  ) : status === "failed" ? (
    <X size={13} className="shrink-0" aria-hidden />
  ) : status === "stopped" ? (
    <Square size={11} className="shrink-0" aria-hidden />
  ) : status === "waiting" ? (
    <Hourglass size={12} className="shrink-0" aria-hidden />
  ) : (
    <Check size={13} className="shrink-0" aria-hidden />
  );
}

/**
 * How a reply ended, when it didn't finish, in the core's words: the
 * service's own, when it gave some, else Rufi's, with a usage limit's reset.
 */
function Ending({ live, turnId }: { live: StoreApi<Live>; turnId: string }) {
  const turn = useStore(live, (state) => state.turns[turnId]);
  if (!turn) return null;
  return (
    <p className="text-muted">
      {turn.endText ?? "This reply didn't finish."}
      {turn.endText === null &&
        turn.endReason === "usage_limit" &&
        turn.resetsAt !== null && <> It resets {printedTime(turn.resetsAt)}.</>}
    </p>
  );
}
