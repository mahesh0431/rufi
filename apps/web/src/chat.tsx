// The chat: the person's one live chat with Rufi in two calm views — full
// centered canvas (`ChatPage`, max-w-[700px]) and toggleable right split pane
// (`ChatSplitPane`, ⌘J) beside any reading page. Clicking any "Ask Rufi"
// button appends the reference chip and opens the right split pane cleanly.
import type { Person } from "@rufi/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Maximize2, X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { AgentsAtWork } from "./agents.tsx";
import { FileDrop } from "./attach.tsx";
import { Box } from "./box.tsx";
import { liveStore, loadOlder, retain } from "./live.ts";
import { Menus } from "./model-menu.tsx";
import { chatPage, closePanel, isSmall, openPanel, usePanel } from "./panel.ts";
import { QuestionPanel, useOpenCard } from "./question.tsx";
import { useCardSends } from "./question-card.ts";
import { TranscriptView } from "./transcript.tsx";
import { IconButton } from "./ui.tsx";
import { FloatingWaiting } from "./waiting.tsx";

/** The chat's name on screen. */
export const CHAT_TITLE = "Chat";

/** The live store of the person's chat, open while this view shows it. */
function useLive(personId: string) {
  useEffect(() => retain(personId), [personId]);
  return liveStore(personId);
}

/**
 * Toggleable right-hand Chat Split pane (`⌘J`) beside reading pages.
 * Renders nothing when closed so reading pages get the full calm canvas.
 */
export function ChatSplitPane({ person }: { person: Person }) {
  const open = usePanel((state) => state.open);
  const asked = usePanel((state) => state.asked);
  const [room, setRoom] = useState(0);
  const seen = useRef(asked);
  const live = useLive(person.id);
  const navigate = useNavigate();
  const field = useRef<HTMLElement | null>(null);
  const menus = useRef<HTMLDivElement | null>(null);

  const openChat = () => {
    if (usePanel.getState().open) return;
    if (isSmall()) {
      void navigate(chatPage(person.id));
      return;
    }
    openPanel();
  };

  // ⌘J toggles the right Chat Split pane on reading pages.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "j"
      ) {
        return;
      }
      event.preventDefault();
      if (usePanel.getState().open) closePanel();
      else openChat();
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
    };
  });

  // Opening the split pane focuses its composer ready for typing.
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);

  // "Ask Rufi" on a reading page focuses the composer once open.
  useEffect(() => {
    if (asked === seen.current) return;
    seen.current = asked;
    if (usePanel.getState().open) field.current?.focus();
  }, [asked]);

  if (!open) return null;

  return (
    <section
      aria-label="Chat"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          closePanel();
        }
      }}
      className="flex w-[380px] max-w-[44vw] shrink-0 flex-col border-l border-line bg-page"
    >
      <Menus value={menus}>
        <div className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-b border-line px-3">
          <h2 className="truncate text-[0.8125rem] font-semibold">Rufi Chat</h2>
          <div className="flex items-center gap-0.5">
            <IconButton
              label="Open full chat"
              icon={Maximize2}
              onClick={() => {
                usePanel.setState({ open: false, focusBefore: null });
                void navigate(chatPage(person.id));
              }}
            />
            <IconButton
              label="Close chat split"
              icon={X}
              onClick={closePanel}
            />
          </div>
        </div>
        <FileDrop personId={person.id} className="flex min-h-0 flex-1 flex-col">
          <TranscriptView
            live={live}
            personId={person.id}
            onOlder={() => void loadOlder(person.id)}
            className="flex-1 overflow-auto px-4 py-4"
            room={room}
          />
          <div className="relative px-3 pt-1">
            <FloatingWaiting
              live={live}
              personId={person.id}
              onHeight={setRoom}
              className="inset-x-3 bottom-[calc(100%-0.25rem)]"
            />
            <AgentsAtWork personId={person.id} />
            <BoxPlace
              person={person}
              live={live}
              size="panel"
              inputRef={field}
            />
          </div>
        </FileDrop>
        <AiCanMakeMistakes />
      </Menus>
      <div ref={menus} />
    </section>
  );
}

/** The chat at its own address: airy centered reading column. */
export function ChatPage({ person }: { person: Person }) {
  const live = useLive(person.id);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const menus = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState(0);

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

  return (
    <FileDrop personId={person.id} className="flex h-full flex-col">
      <h1 className="sr-only">Chat</h1>
      <div ref={menus} />
      <Menus value={menus}>
        <TranscriptView
          live={live}
          personId={person.id}
          onOlder={() => void loadOlder(person.id)}
          className="flex-1 overflow-auto"
          inner="mx-auto max-w-[700px] px-gutter py-6"
          room={room}
        />
        <div className="mx-auto w-full max-w-[700px] px-gutter pb-2">
          <div className="relative">
            <FloatingWaiting
              live={live}
              personId={person.id}
              onHeight={setRoom}
              className="inset-x-0 bottom-full"
            />
            <AgentsAtWork personId={person.id} />
            <BoxPlace
              person={person}
              live={live}
              size="page"
              inputRef={field}
            />
            <AiCanMakeMistakes />
          </div>
        </div>
      </Menus>
    </FileDrop>
  );
}

/** The box, or Rufi AI's open question in its place. */
function BoxPlace({
  person,
  live,
  size,
  inputRef,
}: {
  person: Person;
  live: ReturnType<typeof liveStore>;
  size: "panel" | "page";
  inputRef: RefObject<HTMLElement | null>;
}) {
  const card = useOpenCard(live);
  useCardSends(live, person.id);
  return card === undefined ? (
    <Box person={person} live={live} size={size} inputRef={inputRef} />
  ) : (
    <QuestionPanel
      key={card}
      live={live}
      personId={person.id}
      card={card}
      inputRef={inputRef}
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
