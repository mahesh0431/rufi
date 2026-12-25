// Adding files in the chat: the box's paperclip, and dropping files on the
// chat. Each file is added as a document when it is chosen or dropped (its
// reading waits for Send), and its chip goes in
// the box. Two or more photos first ask whether they are one document, as
// on the Documents page. A file already added gives the chip of the document
// the person has, and a line saying so.
import type { useNavigate } from "@tanstack/react-router";
import { Added } from "@rufi/contracts/documents";
import { Plus } from "lucide-react";
import {
  type DragEvent,
  type ReactNode,
  useContext,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { upload } from "./api.ts";
import { boxFor } from "./boxes.ts";
import type { BoxChip } from "./draft.ts";
import {
  ACCEPT,
  AddDialog,
  type Chosen,
  isPhoto,
  look,
} from "./attach-choice.tsx";
import { messageOf } from "./live.ts";
import { Menus } from "./model-menu.tsx";
import { chatPage, isSmall, openPanel, whyClosed } from "./panel.ts";
import { queries } from "./reads.ts";
import { IconButton } from "./ui.tsx";

interface Attaching {
  /** Files on their way, by name. */
  adding: string[];
  /** Two or more photos, waiting for the person to say how they go. */
  picked: Chosen[] | undefined;
  /** What the person should know about the last add. */
  notice: string | null;
}

const stores = new Map<string, StoreApi<Attaching>>();

function attaching(personId: string): StoreApi<Attaching> {
  let store = stores.get(personId);
  if (!store) {
    store = createStore<Attaching>(() => ({
      adding: [],
      picked: undefined,
      notice: null,
    }));
    stores.set(personId, store);
  }
  return store;
}

/** Waits until the box takes chips: a message being sent holds it. */
async function whenOpen({ store }: ReturnType<typeof boxFor>) {
  while (whyClosed(store.getState()) !== null) {
    await new Promise<void>((resolve) => {
      const stop = store.subscribe(() => {
        stop();
        resolve();
      });
    });
  }
}

/**
 * Puts the chips of documents just added in the person's box, once it takes
 * them. `instead`: the document a new photo replaces; its chip and the words
 * that say so go in with the photo's, never before it.
 */
async function place(personId: string, added: Added, instead?: BoxChip) {
  // The core names each chip when the box saves.
  const chips: BoxChip[] = [
    ...added.added,
    ...added.already.map((a) => a.documentId),
  ].map((id) => ({
    pointer: { type: "document", id },
    label: "",
    detail: "",
  }));
  const box = boxFor(personId);
  await whenOpen(box);
  // The same photo again replaces nothing.
  if (instead && chips.some(({ pointer }) => pointer.id !== instead.pointer.id))
    box.append("This photo replaces the one that couldn't be read.", [
      instead,
      ...chips,
    ]);
  else box.append("", chips);
  if (added.already.length > 0) {
    attaching(personId).setState({
      notice: `${added.already.map((a) => a.name).join(", ")} ${added.already.length === 1 ? "was" : "were"} already added: the chip is the document you have.`,
    });
  }
}

/** Adds the files as documents, from the chat, and puts their chips in the box. */
async function add(
  personId: string,
  files: File[],
  together: boolean,
  instead?: BoxChip,
) {
  const state = attaching(personId);
  const names = files.map((file) => file.name);
  state.setState({
    adding: [...state.getState().adding, ...names],
    notice: null,
  });
  try {
    const form = new FormData();
    for (const file of files) form.append("file", file);
    form.append("together", together ? "yes" : "no");
    form.append("from", "chat");
    await place(
      personId,
      await upload(
        Added,
        `/api/people/${encodeURIComponent(personId)}/documents`,
        form,
      ),
      instead,
    );
  } catch (error) {
    state.setState({ notice: messageOf(error) });
  } finally {
    const left = [...state.getState().adding];
    for (const name of names) left.splice(left.indexOf(name), 1);
    state.setState({ adding: left });
    void queries.invalidateQueries({ queryKey: ["documents", personId] });
  }
}

/**
 * Files chosen or dropped in the chat: added now, or first grouped when 2+
 * are photos. `instead`: the document one new photo replaces.
 */
export async function chooseFiles(
  personId: string,
  files: File[],
  instead?: BoxChip,
) {
  if (files.length === 0) return;
  const why = whyClosed(boxFor(personId).store.getState());
  if (why !== null) {
    attaching(personId).setState({ notice: why });
    return;
  }
  try {
    const chosen = await Promise.all(files.map(look));
    if (chosen.filter(isPhoto).length >= 2) {
      attaching(personId).setState({ picked: chosen, notice: null });
    } else void add(personId, files, true, instead);
  } catch (error) {
    attaching(personId).setState({ notice: messageOf(error) });
  }
}

/** Opens the chat after an attachment or Retry, keeping the current page when it fits. */
export function showChat(
  personId: string,
  navigate: ReturnType<typeof useNavigate>,
) {
  if (isSmall()) void navigate(chatPage(personId));
  else openPanel();
}

/** The box's subtle + button: choose files to add as documents. */
export function AttachButton({ personId }: { personId: string }) {
  const picker = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <IconButton
        label="Add documents…"
        icon={Plus}
        onClick={() => picker.current?.click()}
      />
      <input
        ref={picker}
        type="file"
        multiple
        accept={ACCEPT}
        aria-label="Choose documents to add"
        className="hidden"
        onChange={(event) => {
          void chooseFiles(personId, [...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
    </>
  );
}

/** Under the box: files on their way, an add's outcome, and the photos' question. */
export function AttachStatus({ personId }: { personId: string }) {
  const state = attaching(personId);
  const { adding, picked, notice } = useStore(state);
  const menus = useContext(Menus);
  return (
    <>
      {adding.length > 0 && (
        <p role="status" className="px-3.5 pb-1 text-xs text-muted">
          Adding {adding.join(", ")}…
        </p>
      )}
      {notice !== null && (
        <p role="alert" className="px-3.5 pb-1 text-muted">
          {notice}
        </p>
      )}
      {picked && (
        <AddDialog
          chosen={picked}
          container={menus}
          close={() => {
            state.setState({ picked: undefined });
          }}
          add={(files, together) => {
            state.setState({ picked: undefined });
            void add(personId, files, together);
          }}
        />
      )}
    </>
  );
}

/** The chat as a place to drop files: they are added as documents, with their chips in the box. */
export function FileDrop({
  personId,
  off = false,
  className,
  children,
}: {
  personId: string;
  /** Takes no files now (the chat is only its bar). */
  off?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={`relative ${className ?? ""}`}
      onDragOver={(event: DragEvent) => {
        if (off || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event: DragEvent) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setDragging(false);
        }
      }}
      onDrop={(event: DragEvent) => {
        if (off || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(false);
        void chooseFiles(personId, [...event.dataTransfer.files]);
      }}
    >
      {children}
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-10 flex flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-accent bg-accent-soft/90 text-[0.9375rem] font-semibold text-accent-ink">
          Drop to add to the chat
          <span className="text-[0.78125rem] font-normal">
            PDF, JPG, PNG or HEIC · each becomes a document
          </span>
        </div>
      )}
    </div>
  );
}
