// The document a reply cites, open beside the chat on the page cited. The
// conversation and the message being written stay as they are; Close or
// Escape puts the sidebar back (./frame.tsx).
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { printedDate } from "./dates.ts";
import { Original } from "./original.tsx";
import { useDocumentItems, useDocuments } from "./reads.ts";
import { closeSource, type OpenSource, useSource } from "./source.ts";
import { buttonLook, ICON, IconButton, Problem } from "./ui.tsx";

export function SourcePane({ personId }: { personId: string }) {
  const source = useSource((state) => state.source);
  // Leaving the chat's page closes it.
  useEffect(
    () => () => {
      useSource.setState({ source: null, from: null });
    },
    [],
  );
  useEffect(() => {
    if (source === null) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("[role=dialog], [role=menu], [role=listbox]")
      ) {
        return;
      }
      event.preventDefault();
      closeSource();
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
    };
  }, [source]);
  if (source?.personId !== personId) return null;
  return (
    <aside
      aria-label="Source"
      className="relative w-[min(560px,50%)] shrink-0 overflow-hidden border-l border-line bg-desk transition-[width] duration-300 ease-out motion-reduce:transition-none @max-[760px]/pane:absolute @max-[760px]/pane:inset-0 @max-[760px]/pane:z-20 @max-[760px]/pane:w-full @max-[760px]/pane:border-l-0 starting:w-0"
    >
      <Shown key={source.documentId} source={source} />
    </aside>
  );
}

function Shown({ source }: { source: OpenSource }) {
  const { personId, documentId } = source;
  const documents = useDocuments(personId);
  const items = useDocumentItems(personId, documentId);
  const [position, show] = useState(source.page);
  // Each press on a citation goes to its page, the same one's again too.
  const [pressed, setPressed] = useState(source);
  if (pressed !== source) {
    setPressed(source);
    show(source.page);
  }
  const close = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, [source]);
  const found = documents.data?.find((each) => each.id === documentId);
  const title = found?.title ?? found?.files[0]?.name ?? "Document";
  return (
    <div className="flex h-full flex-col">
      <header
        data-page-head=""
        className="flex min-h-[72px] shrink-0 items-center gap-2 border-b border-line bg-surface py-2 pr-14 pl-5"
      >
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[0.9375rem] font-semibold">{title}</h2>
          <p className="truncate text-muted">
            {[found?.lab, found?.date && printedDate(found.date)]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <Link
          to="/people/$personId/documents/$documentId"
          params={{ personId, documentId }}
          search={position === undefined ? {} : { page: position }}
          className={buttonLook()}
        >
          <ArrowUpRight size={ICON} aria-hidden />
          Open
        </Link>
        <IconButton ref={close} label="Close" icon={X} onClick={closeSource} />
      </header>
      {items.error ? (
        <div className="p-6">
          <Problem error={items.error} retry={() => void items.refetch()} />
        </div>
      ) : (
        items.data && (
          <Original
            personId={personId}
            documentId={documentId}
            pages={items.data.pages}
            position={position}
            place={found?.place}
            show={show}
          />
        )
      )}
    </div>
  );
}
