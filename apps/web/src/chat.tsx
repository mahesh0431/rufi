// The chat: the person's one chat with Rufi in three sizes, drawn with the
// same transcript and box. The bar, a pill, sits bottom right on the pages
// where you read your health, small until there is something in the box; Ask
// Rufi on them adds to its box, and the bar lights up a moment. Click it or press ⌘J and the panel opens over the
// page, always the same size; –, Esc or a click outside it steps back to
// the bar. "Open as page" shows the chat at its own address, Chat in the
// sidebar. A small window opens the page instead of the panel.
import type { Person } from "@rufi/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Maximize2, Minus } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { AgentsAtWork } from "./agents.tsx";
import { FileDrop } from "./attach.tsx";
import { Box } from "./box.tsx";
import { CHAT_WIDTH_CLASSES, useChatWidth } from "./chat-width.ts";
import { liveStore, loadOlder, retain } from "./live.ts";
import { BehindBox, useChatPeek } from "./chat-peek.tsx";
import { Menus } from "./model-menu.tsx";
import { chatPage, isSmall, openPanel, usePanel } from "./panel.ts";
import { BesideChat } from "./proof.tsx";
import { QuestionPanel, useOpenCard } from "./question.tsx";
import { useCardSends } from "./question-card.ts";
import { SourcePane } from "./source-pane.tsx";
import { useSource } from "./source.ts";
import { TranscriptView } from "./transcript.tsx";
import { IconButton } from "./ui.tsx";
import { FloatingWaiting } from "./waiting.tsx";

/** The chat's name on screen. */
export const CHAT_TITLE = "Rufi";

/** How long the bar stays lit after a page added to it. */
const LIT_MS = 900;

/** The live store of the person's chat, open while this view shows it. */
function useLive(personId: string) {
  useEffect(() => retain(personId), [personId]);
  return liveStore(personId);
}

/** The bar and the panel, over the pages where you read your health. */
export function ChatDock({ person }: { person: Person }) {
  const open = usePanel((state) => state.open);
  const asked = usePanel((state) => state.asked);
  const [lit, setLit] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [following, setFollowing] = useState(true);
  const seen = useRef(asked);
  const refocus = useRef(false);
  const live = useLive(person.id);
  const peek = useChatPeek(live, person.id);
  const navigate = useNavigate();
  const field = useRef<HTMLElement | null>(null);
  const menus = useRef<HTMLDivElement | null>(null);
  const dock = useRef<HTMLElement | null>(null);

  const openChat = () => {
    if (usePanel.getState().open) return;
    if (isSmall()) {
      void navigate(chatPage(person.id));
      return;
    }
    openPanel();
  };
  const close = () => {
    const back = usePanel.getState().focusBefore;
    usePanel.setState({ open: false, focusBefore: null });
    if (
      back instanceof HTMLElement &&
      back.isConnected &&
      back !== document.body
    ) {
      back.focus();
    } else refocus.current = true;
  };

  // ⌘J opens the chat, and closes it again.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "j"
      ) {
        return;
      }
      event.preventDefault();
      if (usePanel.getState().open) close();
      else openChat();
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
    };
  });

  useEffect(() => {
    if (open || refocus.current) field.current?.focus();
    refocus.current = false;
  }, [open]);

  useEffect(() => {
    if (asked === seen.current) return;
    seen.current = asked;
    if (usePanel.getState().open) field.current?.focus();
    setLit(true);
    const off = setTimeout(() => {
      setLit(false);
    }, LIT_MS);
    return () => {
      clearTimeout(off);
    };
  }, [asked]);

  // A click outside the panel and its menus steps back to the bar.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && dock.current?.contains(event.target))
        return;
      if (
        event.target instanceof Element &&
        event.target.closest("[data-ask], [data-over-chat]")
      )
        return;
      usePanel.setState({ open: false, focusBefore: null });
    };
    addEventListener("pointerdown", onDown);
    return () => {
      removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  return (
    <section ref={dock} aria-label="Chat">
      <Menus value={menus}>
        <div
          onKeyDown={(event) => {
            if (event.key === "Escape" && open && !event.defaultPrevented) {
              event.preventDefault();
              close();
            }
          }}
          className={
            open
              ? "fixed right-5 bottom-5 z-20 flex h-[min(660px,calc(100vh-40px))] w-[500px] max-w-[calc(100vw-40px)] flex-col overflow-hidden rounded-[20px] bg-surface/95 shadow-float backdrop-blur-xl"
              : "fixed right-5 bottom-5 z-20 flex w-[480px] max-w-[calc(100vw-280px)] flex-col has-data-idle:w-auto"
          }
        >
          {open && (
            <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line px-2">
              <IconButton label="Minimise" icon={Minus} onClick={close} />
              <h2 className="flex-1 truncate px-1 font-semibold">Rufi Chat</h2>
              <IconButton
                label="Open as page"
                icon={Maximize2}
                onClick={() => {
                  usePanel.setState({ open: false });
                  void navigate(chatPage(person.id));
                }}
              />
            </div>
          )}
          <FileDrop
            personId={person.id}
            off={!open}
            className={open ? "flex min-h-0 flex-1 flex-col" : ""}
          >
            {open && (
              <TranscriptView
                live={live}
                personId={person.id}
                onOlder={() => void loadOlder(person.id)}
                className="flex-1 overflow-auto px-[18px] py-4"
                room={Math.max(waiting, peek?.room ?? 0)}
                onFollowing={setFollowing}
              />
            )}
            <div
              className={
                open
                  ? "relative px-3 pt-1"
                  : `rounded-full bg-surface/95 shadow-float backdrop-blur-xl transition-shadow ${lit ? "ring-2 ring-accent" : ""}`
              }
            >
              {open && (
                <FloatingWaiting
                  live={live}
                  personId={person.id}
                  onHeight={setWaiting}
                  className="inset-x-3 bottom-[calc(100%-0.25rem)]"
                />
              )}
              {open ? (
                <>
                  <AgentsAtWork personId={person.id} />
                  <BehindBox
                    personId={person.id}
                    peek={peek}
                    ducked={!following || waiting > 0}
                  >
                    <BoxPlace
                      person={person}
                      live={live}
                      size="panel"
                      inputRef={field}
                    />
                  </BehindBox>
                </>
              ) : (
                <BoxPlace
                  person={person}
                  live={live}
                  size="bar"
                  inputRef={field}
                  onOpen={openChat}
                />
              )}
            </div>
          </FileDrop>
          {open && <AiCanMakeMistakes />}
        </div>
      </Menus>
      <div ref={menus} />
    </section>
  );
}

/**
 * The chat at its own address: airy centered reading column, and the
 * document a reply cites beside it when one is open.
 */
export function ChatPage({
  person,
  at,
}: {
  person: Person;
  /** The message to show, which a record's source opened. */
  at?: string | undefined;
}) {
  const live = useLive(person.id);
  const widthClass = CHAT_WIDTH_CLASSES[useChatWidth()];
  const field = useRef<HTMLTextAreaElement | null>(null);
  const menus = useRef<HTMLDivElement | null>(null);
  const [waiting, setWaiting] = useState(0);
  const [following, setFollowing] = useState(true);
  const peek = useChatPeek(live, person.id);

  useEffect(() => {
    field.current?.focus();
  }, [person.id]);

  const asked = usePanel((state) => state.asked);
  const seenAsk = useRef(asked);
  useEffect(() => {
    if (asked === seenAsk.current) return;
    seenAsk.current = asked;
    field.current?.focus();
  }, [asked]);

  // ⌘J focuses the composer on the full Chat page.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j") {
        event.preventDefault();
        field.current?.focus();
      }
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
    };
  }, []);

  const beside = useSource((state) => state.source !== null);

  return (
    <div className="flex h-full">
      <FileDrop
        personId={person.id}
        className="@container/chat flex h-full min-w-0 flex-1 flex-col"
      >
        {beside && <div className="window-strip" />}
        <h1 className="sr-only">{CHAT_TITLE}</h1>
        <div ref={menus} />
        <Menus value={menus}>
          <BesideChat value>
            <TranscriptView
              live={live}
              personId={person.id}
              onOlder={() => void loadOlder(person.id)}
              className="flex-1 scroll-pt-6 overflow-auto"
              inner={`mx-auto w-full ${widthClass} px-gutter pt-6 pb-6`}
              room={Math.max(waiting, peek?.room ?? 0)}
              onFollowing={setFollowing}
              at={at}
            />
          </BesideChat>
          <div className={`mx-auto w-full ${widthClass} px-gutter pb-2`}>
            <div className="relative">
              <FloatingWaiting
                live={live}
                personId={person.id}
                onHeight={setWaiting}
                className="inset-x-0 bottom-full"
              />
              <AgentsAtWork personId={person.id} />
              <BehindBox
                personId={person.id}
                peek={peek}
                ducked={!following || waiting > 0}
              >
                <BoxPlace
                  person={person}
                  live={live}
                  size="page"
                  inputRef={field}
                />
              </BehindBox>
              <AiCanMakeMistakes />
            </div>
          </div>
        </Menus>
      </FileDrop>
      <SourcePane personId={person.id} />
    </div>
  );
}

/** The box, or Rufi AI's open question in its place. */
function BoxPlace({
  person,
  live,
  size,
  inputRef,
  onOpen,
}: {
  person: Person;
  live: ReturnType<typeof liveStore>;
  size: "bar" | "panel" | "page";
  inputRef: RefObject<HTMLElement | null>;
  onOpen?: () => void;
}) {
  const card = useOpenCard(live);
  useCardSends(live, person.id);
  return card === undefined ? (
    <Box
      person={person}
      live={live}
      size={size}
      inputRef={inputRef}
      {...(onOpen && { onOpen })}
    />
  ) : (
    <QuestionPanel
      key={card}
      live={live}
      personId={person.id}
      card={card}
      inputRef={inputRef}
      {...(size === "bar" && onOpen && { onOpen })}
    />
  );
}

/** Under the box: a reminder to check what the AI says. */
function AiCanMakeMistakes() {
  return (
    <p className="pt-1 pb-2 text-center text-[0.71875rem] text-muted">
      AI can make mistakes. Check important health decisions with your doctor.
    </p>
  );
}
