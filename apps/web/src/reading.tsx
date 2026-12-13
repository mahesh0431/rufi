// Reading documents on the screens: Retry through the chat, and View reading:
// a reading's work as the reader saved it (each page's copy), read
// only. Rufi's live stream says when readings change; the Documents page
// also looks again while one reads.
import { Dialog } from "@base-ui/react/dialog";
import {
  type DocumentItems,
  type DraftItem,
  type Fixable,
  ReadingView,
} from "@rufi/contracts/documents";
import { useQuery } from "@tanstack/react-query";
import { RotateCw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { create } from "zustand/react";
import { read } from "./api.ts";
import { useNavigate } from "@tanstack/react-router";
import { showChat } from "./attach.tsx";
import { askRufi } from "./panel.ts";
import { useDocuments, useDocumentItems } from "./reads.ts";
import { Button, IconButton, Problem } from "./ui.tsx";

const documentsPath = (personId: string) =>
  `/api/people/${encodeURIComponent(personId)}/documents`;

/**
 * What a document's page and its reading say once nothing waits, from its
 * items' states: whether any was saved, or every one set aside. Null while
 * an item waits, or before the reading found any. In the past tense, so an
 * undo later keeps it true.
 */
export function settledLine(items: DocumentItems): string | null {
  const states = items.items.map((i) => i.status);
  if (states.length === 0 || states.includes("pending")) return null;
  return states.includes("saved")
    ? "These results were saved to your health record."
    : "Nothing from this document was saved to your health record.";
}

/** The fields a fix can change, in the form's order. */
export const FIELDS: readonly { id: Fixable; name: string; wide?: boolean }[] =
  [
    { id: "test_name", name: "Test", wide: true },
    { id: "value_text", name: "Value" },
    { id: "unit", name: "Unit" },
    { id: "reference_range", name: "Range", wide: true },
    { id: "flag_text", name: "Flag" },
    { id: "context_text", name: "Context" },
  ];

/** The item's fields the person changed: each with the reader's value. */
export const fixesOf = (item: DraftItem) =>
  FIELDS.filter(({ id }) => item.fields[id] !== item.original[id]);

/** Under a fixed item's name: what the reader read in each field fixed. */
export function ReaderRead({ item }: { item: DraftItem }) {
  const fixes = fixesOf(item);
  if (fixes.length === 0) return null;
  return (
    <span className="block text-xs text-muted">
      {item.quote === null ? "The reader read" : "Drafted"}:{" "}
      {fixes
        .map(
          ({ id, name }) =>
            `${name.toLowerCase()} ${item.original[id] ?? "(empty)"}`,
        )
        .join(" · ")}
    </span>
  );
}

/** Which reading View reading shows, over any screen. */
const useOpen = create<{ personId: string; documentId: string } | null>(
  () => null,
);

export const openReading = (personId: string, documentId: string) => {
  useOpen.setState({ personId, documentId }, true);
};

/** "1 min", counting up from `since`. */
function useElapsed(since: string | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 15_000);
    return () => {
      clearInterval(timer);
    };
  }, [since]);
  if (since === null) return "";
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  return minutes < 1 ? "under a minute" : `${String(minutes)} min`;
}

const PANEL =
  "fixed top-1/2 left-1/2 z-40 -translate-x-1/2 -translate-y-1/2 rounded-[14px] bg-surface shadow-menu outline-none";
const BACKDROP = "fixed inset-0 z-40 bg-ink/25";

/** Retry for a document whose reading failed, or has pages that did. */
export function RetryButton({
  personId,
  documentId,
}: {
  personId: string;
  documentId: string;
}) {
  const navigate = useNavigate();
  return (
    <>
      <Button
        look="quiet"
        icon={RotateCw}
        onClick={() => {
          if (
            askRufi(personId, [
              {
                pointer: { type: "document", id: documentId, readAgain: true },
                label: "",
                detail: "",
              },
            ])
          ) {
            useOpen.setState(null, true);
            showChat(personId, navigate);
          }
        }}
      >
        Retry
      </Button>
    </>
  );
}

const OUTCOME = {
  read: "read",
  nothing_here: "nothing here",
  unreadable: "couldn't be read",
  not_looked_at: "not looked at",
} as const;

/** View reading: one reading's work, read only, as it goes and after it ended. */
export function ReadingSheet() {
  const open = useOpen();
  if (!open) return null;
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) useOpen.setState(null, true);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={BACKDROP} />
        <Dialog.Popup
          className={`${PANEL} flex h-[80vh] w-[560px] max-w-[94vw] flex-col overflow-hidden`}
        >
          <Sheet personId={open.personId} documentId={open.documentId} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Sheet({
  personId,
  documentId,
}: {
  personId: string;
  documentId: string;
}) {
  const view = useQuery({
    queryKey: ["reading", personId, documentId],
    queryFn: () =>
      read(
        ReadingView,
        "GET",
        `${documentsPath(personId)}/${encodeURIComponent(documentId)}/reading`,
      ),
    // Closed, its work is let go: opened again, it never shows an earlier run.
    gcTime: 0,
  });
  const reading = view.data;
  const items = useDocumentItems(personId, documentId);
  const document = useDocuments(personId).data?.find(
    (d) => d.id === documentId,
  );
  const elapsed = useElapsed(reading?.runAt ?? null);
  const status =
    // Its reader at work: it saves its pages at once.
    document?.status === "reading" && document.reader !== null
      ? "reading"
      : reading === undefined
        ? document?.status === "reading" &&
          document.reading &&
          `reading · read ${String(document.reading.saved)} of ${String(document.reading.of)}`
        : reading.status === "reading"
          ? [
              "reading",
              `read ${String(reading.saved)} of ${String(reading.of)}`,
              ...(elapsed ? [elapsed] : []),
            ].join(" · ")
          : reading.status === "done"
            ? "read"
            : "not read yet";
  const canRetry =
    reading !== undefined &&
    document?.status !== "reading" &&
    reading.status === "done" &&
    reading.pages.some(
      (p) => p.state === "unreadable" || p.state === "not_looked_at",
    );
  return (
    <>
      <div className="flex items-center gap-2.5 border-b border-line px-4 py-2.5">
        <Dialog.Title className="min-w-0 flex-1 truncate">
          <b className="text-[0.875rem]">
            {reading?.name ?? document?.files[0]?.name ?? "Reading"}
          </b>
          {status && <span className="text-muted"> · {status}</span>}
        </Dialog.Title>
        {canRetry && (
          <RetryButton personId={personId} documentId={documentId} />
        )}
        <Dialog.Close render={<IconButton label="Close" icon={X} />} />
      </div>
      <div
        tabIndex={0}
        role="group"
        aria-label="The reader's work"
        className="flex flex-1 flex-col gap-4 overflow-auto px-4 py-3"
      >
        {view.error && (
          <p role="alert" className="text-muted">
            {view.error.message}
          </p>
        )}
        {items.error && (
          <Problem error={items.error} retry={() => void items.refetch()} />
        )}
        {reading && (
          <>
            {items.data && !items.error && (
              <p className="text-xs text-muted">
                {settledLine(items.data) ??
                  "What the reader read, not saved: these become part of your health record only when you save them in the chat."}
              </p>
            )}
            <div>
              <h3 className="mb-1 text-xs font-semibold text-muted">Pages</h3>
              <div className="flex flex-col gap-2">
                {reading.pages.map((page) => (
                  <PageWork
                    key={page.position}
                    page={page}
                    personId={personId}
                    documentId={documentId}
                    reading={document?.status === "reading"}
                  />
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}

function PageWork({
  personId,
  documentId,
  page,
  reading,
}: {
  personId: string;
  documentId: string;
  page: ReadingView["pages"][number];
  /** A reader is at work on the document: no Retry meanwhile. */
  reading: boolean;
}) {
  const outcome = page.state ? OUTCOME[page.state] : "not read yet";
  return (
    <section className="rounded-[10px] border border-line">
      <h4 className="flex items-center gap-2 px-2.5 py-1.5 font-normal">
        <b>Page {page.position}</b>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">
          {outcome}
        </span>
        {!reading &&
          (page.state === "unreadable" || page.state === "not_looked_at") && (
            <RetryButton personId={personId} documentId={documentId} />
          )}
      </h4>
      {page.copy !== null && (
        <pre className="border-t border-line px-2.5 py-1.5 font-sans text-[0.78125rem] wrap-anywhere whitespace-pre-wrap">
          {page.copy}
        </pre>
      )}
      {page.why && (
        <p className="border-t border-line px-2.5 py-1 text-xs text-muted">
          {page.why}
        </p>
      )}
    </section>
  );
}

export function Tag({
  children,
  strong,
}: {
  children: string;
  strong?: boolean;
}) {
  return (
    <span
      className={`ml-1 rounded-full border px-1.5 text-[0.6875rem] whitespace-nowrap ${strong ? "border-transparent bg-accent-soft text-accent-ink" : "border-line text-muted"}`}
    >
      {children}
    </span>
  );
}
