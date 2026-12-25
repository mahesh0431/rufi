// The chat's box, the same in every size: what you type is the chat's
// draft, kept by the core, saved quietly; the box says only when it couldn't
// be. Enter sends. From the send until the reply ends, the one round button
// is Stop while the box is empty, and sends once you type: Enter or a click
// does what Settings chose (Steer puts the message into the reply, Queue
// keeps it for after it), ⌘Enter or a ⌘-click the other. Chips (references
// to documents, draft items and records) sit above the text and go with it.
// The bar is a pill that opens the panel: a small button while the box is
// empty and nothing runs, else what is in the box.
import {
  isSignedOutMessage,
  MAX_MESSAGE_CHARS,
  MAX_REFS,
  type Person,
  type WhileReplying,
} from "@rufi/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUp,
  ListPlus,
  LoaderCircle,
  LogIn,
  type LucideProps,
  Merge,
  RotateCw,
  Square,
} from "lucide-react";
import { type RefObject, useEffect, useState } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import { ApiError, request } from "./api.ts";
import { AttachButton, AttachStatus } from "./attach.tsx";
import { boxFor } from "./boxes.ts";
import { ChipView } from "./chips.tsx";
import { ContextMeter } from "./context-meter.tsx";
import {
  type BoxChip,
  type BoxState,
  chipKey,
  tooLong,
  tooMany,
} from "./draft.ts";
import { chatPath, type Live, messageOf } from "./live.ts";
import { ModelMenu } from "./model-menu.tsx";
import { usePanel } from "./panel.ts";
import { useSettings } from "./reads.ts";
import { RufiBadge } from "./rufi-mark.tsx";
import { workingOf } from "./transcript-state.ts";
import { Button, IconButton } from "./ui.tsx";

/** The send button's two ways while a reply runs, as Settings names them. */
const WAYS = {
  steer: { label: "Steer", icon: Merge },
  queue: { label: "Queue", icon: ListPlus },
} as const;

/**
 * Whether ⌘ (or Ctrl) is held: from its key down to its key up, or until
 * the window loses the focus, which can swallow the key up.
 */
function useCommandHeld() {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      setHeld(
        event.key === "Meta" || event.key === "Control"
          ? event.type === "keydown"
          : event.metaKey || event.ctrlKey,
      );
    };
    const letGo = () => {
      setHeld(false);
    };
    addEventListener("keydown", onKey, true);
    addEventListener("keyup", onKey, true);
    addEventListener("blur", letGo);
    return () => {
      removeEventListener("keydown", onKey, true);
      removeEventListener("keyup", onKey, true);
      removeEventListener("blur", letGo);
    };
  }, []);
  return held;
}

/**
 * What the box says under it: a draft that couldn't be saved. Saves are
 * quiet: the box says nothing then; a send shows in the chat.
 */
function saveState(state: BoxState): string | null {
  return state.failed ? "Not saved" : null;
}

/**
 * The box's state and what it does: its text and chips, what Send does now,
 * why it can't keep or send, and its acts.
 */
function useBoxLogic(person: Person, live: StoreApi<Live>) {
  const box = boxFor(person.id);
  const text = useStore(box.store, (state) => state.text);
  const loaded = useStore(box.store, (state) => state.loaded);
  const locked = useStore(box.store, (state) => state.sending);
  const saved = useStore(box.store, saveState);
  const notice = useStore(box.store, (state) => state.notice);
  const chips = useStore(box.store, (state) => state.refs);
  const refused = usePanel((state) => state.refused);
  const working = useStore(live, (state) => workingOf(state, locked) !== null);
  const enter = useSettings().data?.whileReplying ?? "steer";
  const other: WhileReplying = enter === "steer" ? "queue" : "steer";
  const [problem, setProblem] = useState<string | null>(null);
  const long = tooLong(text);
  const many = tooMany(chips);
  const hasText = (text.trim() !== "" || chips.length > 0) && !long && !many;

  useEffect(() => () => void box.saveNow(), [box]);

  const submit = (kind: WhileReplying = enter) => {
    setProblem(null);
    void box.submit(kind);
  };

  async function act(action: () => Promise<unknown>) {
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(messageOf(error));
    }
  }

  const stop = () => act(() => request("POST", `${chatPath(person.id)}/stop`));

  /** Takes a chip out; a document added for this message only goes too. */
  const remove = (chip: BoxChip) =>
    act(async () => {
      if (chip.pointer.type === "document") {
        try {
          await request(
            "DELETE",
            `/api/people/${encodeURIComponent(person.id)}/documents/${encodeURIComponent(chip.pointer.id)}/unsent`,
          );
        } catch (error) {
          // Sent files stay in Rufi; only their chip leaves the box.
          if (!(error instanceof ApiError && error.status === 409)) throw error;
        }
      }
      box.remove(chip);
    });

  const why = long
    ? `Too long to keep or send: at most ${MAX_MESSAGE_CHARS.toLocaleString("en")} characters, and this is ${text.length.toLocaleString("en")}.`
    : many
      ? `Too many added to keep or send: at most ${String(MAX_REFS)}, and this has ${String(chips.length)}. Take some out.`
      : (refused ?? notice ?? problem);
  return {
    box,
    text,
    loaded,
    locked,
    saved,
    chips,
    refused,
    working,
    enter,
    other,
    hasText,
    why,
    submit,
    act,
    stop,
    remove,
  };
}

export function Box({
  person,
  live,
  size,
  onOpen,
  inputRef,
}: {
  person: Person;
  live: StoreApi<Live>;
  size: "bar" | "panel" | "page";
  /** The bar: a click opens the chat. */
  onOpen?: () => void;
  /** The box's text field, for focus; in the bar, the pill. */
  inputRef: RefObject<HTMLElement | null>;
}) {
  const {
    box,
    text,
    loaded,
    locked,
    saved,
    chips,
    refused,
    working,
    enter,
    other,
    hasText,
    why,
    submit,
    act,
    stop,
    remove,
  } = useBoxLogic(person, live);
  const shown = useCommandHeld() ? other : enter;
  const navigate = useNavigate();
  const placeholder = "Ask Rufi…";
  const reason = why ?? saved;

  const field = (
    <div
      className="grow-box max-h-40 min-w-0 flex-1 self-center overflow-auto"
      data-text={text}
    >
      <textarea
        ref={(element) => {
          inputRef.current = element;
        }}
        rows={1}
        aria-label="Message to Rufi"
        placeholder={placeholder}
        value={text}
        readOnly={!loaded || locked}
        onChange={(event) => {
          box.type(event.target.value);
          if (refused !== null) usePanel.setState({ refused: null });
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            if (event.repeat) return;
            if (hasText) {
              submit(
                working && (event.metaKey || event.ctrlKey) ? other : enter,
              );
            }
          }
        }}
        className="resize-none overflow-hidden bg-transparent outline-none placeholder:text-muted"
      />
    </div>
  );
  const choice = <ModelMenu live={live} personId={person.id} act={act} />;
  const sendButton = (
    <IconButton
      type="submit"
      look="main"
      label="Send"
      icon={ArrowUp}
      disabled={!hasText || locked}
      className="rounded-full disabled:bg-muted/40 disabled:opacity-100"
    />
  );
  const stopButton = (
    <IconButton
      look="main"
      label="Stop"
      icon={Stop}
      onClick={() => void stop()}
      className="rounded-full bg-ink text-surface not-disabled:hover:bg-ink"
    />
  );
  const whileWorking =
    hasText && !locked ? (
      <IconButton
        look="main"
        label={WAYS[shown].label}
        tip={`Click to ${enter}, ⌘-click or ⌘Enter to ${other}`}
        icon={WAYS[shown].icon}
        disabled={locked}
        onClick={(event) => {
          submit(event.metaKey || event.ctrlKey ? other : enter);
        }}
        className="rounded-full"
      />
    ) : (
      stopButton
    );

  // With nothing in the box and no reply running, the bar is a small button.
  const idle =
    size === "bar" &&
    text.trim() === "" &&
    chips.length === 0 &&
    !working &&
    reason === null;

  return (
    <form
      data-idle={idle ? "" : undefined}
      className={size === "page" ? "flex flex-col gap-2" : "flex flex-col"}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {size !== "bar" && <AttachStatus personId={person.id} />}
      {size === "bar" ? (
        <div
          className={`flex items-center gap-1.5 ${idle ? "h-10" : "h-11 pr-1.5"}`}
        >
          <button
            type="button"
            ref={(element) => {
              inputRef.current = element;
            }}
            onClick={onOpen}
            className={`flex h-full min-w-0 flex-1 items-center text-left ${idle ? "gap-2 rounded-full pr-4 pl-1.5 font-semibold" : "rounded-l-full pl-3"}`}
          >
            <span className="sr-only">Open the chat: </span>
            {idle && <RufiBadge size={28} still />}
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              {working && (
                <LoaderCircle
                  size={14}
                  className="shrink-0 animate-spin text-muted"
                  aria-hidden
                />
              )}
              <Added chips={chips} />{" "}
              {reason !== null ? (
                <span className="truncate text-muted">{reason}</span>
              ) : (
                <span
                  className={`truncate ${text.trim() === "" && !idle ? "text-muted" : ""}`}
                >
                  {text.trim() === ""
                    ? idle
                      ? "Ask Rufi"
                      : placeholder
                    : text}
                </span>
              )}
            </span>
          </button>
          {!idle && choice}
          {working ? whileWorking : !idle && sendButton}
        </div>
      ) : (
        <div
          className={`rounded-[20px] border border-line bg-surface px-3.5 pt-2.5 pb-2 transition-colors focus-within:border-accent/50 ${
            size === "page" ? "shadow-sm" : ""
          }`}
        >
          {chips.length > 0 && (
            <ul
              aria-label="Added to this message"
              className="mb-1.5 flex max-h-24 flex-wrap gap-1.5 overflow-auto pointer-coarse:-mx-2.5 pointer-coarse:-mt-2.5 pointer-coarse:mb-[-4px] pointer-coarse:max-h-[116px] pointer-coarse:p-2.5"
            >
              {chips.map((chip) => (
                <li key={chipKey(chip)} className="max-w-full">
                  <ChipView
                    chip={chip}
                    {...(!locked && {
                      onRemove: () => {
                        void remove(chip);
                      },
                    })}
                  />
                </li>
              ))}
            </ul>
          )}
          <div className="flex">{field}</div>
          <div className="mt-1.5 flex items-center gap-1.5">
            <AttachButton personId={person.id} />
            <span className="flex-1" />
            {choice}
            <ContextMeter live={live} />
            {working ? whileWorking : sendButton}
          </div>
        </div>
      )}
      {size === "bar"
        ? why !== null && (
            <p role="alert" className="sr-only">
              {why}
            </p>
          )
        : saved !== null && (
            <p
              role="status"
              className="flex items-center gap-1.5 px-3.5 pb-1 text-xs text-muted"
            >
              {saved}
              {saved === "Not saved" && (
                <Button
                  look="quiet"
                  icon={RotateCw}
                  onClick={() => void box.saveNow()}
                >
                  Retry
                </Button>
              )}
            </p>
          )}
      {size !== "bar" && why !== null && (
        <p
          role="alert"
          className="flex items-center gap-1.5 px-3.5 pb-2 text-muted"
        >
          {why}
          {isSignedOutMessage(why) && (
            <Button
              look="quiet"
              icon={LogIn}
              onClick={() => void navigate({ to: "/sign-in" })}
            >
              Sign in
            </Button>
          )}
        </p>
      )}
    </form>
  );
}

/** In the bar: what is added to the message, as its first chip and how many more. */
function Added({ chips }: { chips: readonly BoxChip[] }) {
  const first = chips[0];
  if (first === undefined) return null;
  return (
    <span
      title={chips.map((chip) => chip.label).join("\n")}
      className="inline-flex max-w-[180px] min-w-0 items-center gap-1 rounded-lg border border-line bg-side px-1.5 text-xs"
    >
      <span className="truncate">
        {first.label === "" ? "Adding…" : first.label}
      </span>
      {chips.length > 1 && (
        <span className="font-semibold text-accent-ink">
          {" "}
          +{chips.length - 1}
        </span>
      )}
    </span>
  );
}

/** Stop: a filled square, the one filled icon. */
function Stop(props: LucideProps) {
  return <Square {...props} size={12} fill="currentColor" />;
}
