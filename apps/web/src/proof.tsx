// Where a record came from, one short line each: a chip that opens the
// page of the document, or the message in the chat. In the chat, a
// document's chip opens the page beside it (./source.tsx).
import type { RecordSource } from "@rufi/contracts/record";
import { Link } from "@tanstack/react-router";
import { FileText, Image, MessageCircle, Stethoscope } from "lucide-react";
import { createContext, type ReactNode, use } from "react";
import { Part } from "./panes.tsx";
import { printedTime } from "./dates.ts";
import { useDocuments } from "./reads.ts";
import { type OpenSource, openSource, useSource } from "./source.ts";
import type { Icon } from "./ui.tsx";

/** On the chat's page a document opens beside the conversation. */
export const BesideChat = createContext(false);

const CHIP =
  "inline-flex h-[26px] max-w-full shrink-0 items-center gap-1.5 rounded-[7px] border border-line bg-surface pr-2.5 pl-2 align-middle text-xs font-medium text-ink no-underline hover:bg-hover pointer-coarse:min-h-[44px]";

function Words({ icon: Glyph, children }: { icon: Icon; children: ReactNode }) {
  return (
    <>
      <Glyph size={13} aria-hidden className="shrink-0 text-muted" />
      <span className="truncate">{children}</span>
    </>
  );
}

/** What a document is called: its title, else its file's name. */
function useDocumentName(personId: string, documentId: string, file: string) {
  const found = useDocuments(personId).data?.find(
    (each) => each.id === documentId,
  );
  return {
    name: found?.title ?? file,
    photo: found?.files[0]?.mediaType.startsWith("image/") ?? false,
    /** How many pages it has; 0 until known. */
    pages:
      found?.place?.pages.length ??
      found?.files.reduce((sum, each) => sum + each.pages, 0) ??
      0,
  };
}

/** A document's page: "Amended thyroid report · p1". */
export function DocumentChip({
  personId,
  documentId,
  page,
  file = "Document",
}: {
  personId: string;
  documentId: string;
  /** None: the document, with no page cited. */
  page?: number | undefined;
  /** Its name until its title is known. */
  file?: string;
}) {
  const beside = use(BesideChat);
  const open = useSource((state) => state.source);
  const { name, photo, pages } = useDocumentName(personId, documentId, file);
  const shown = page ?? (pages === 1 ? 1 : undefined);
  const words = (
    <Words icon={photo ? Image : FileText}>
      {name}
      {shown !== undefined && ` · p${String(shown)}`}
    </Words>
  );
  if (!beside) {
    return (
      <Link
        to="/people/$personId/documents/$documentId"
        params={{ personId, documentId }}
        search={page === undefined ? {} : { page }}
        className={CHIP}
      >
        {words}
      </Link>
    );
  }
  const source: OpenSource = {
    personId,
    documentId,
    ...(page !== undefined && { page }),
  };
  const isOpen =
    open?.documentId === documentId && (open.page ?? 1) === (page ?? 1);
  return (
    <button
      type="button"
      data-source-chip=""
      aria-pressed={isOpen}
      onClick={(event) => {
        openSource(source, event.currentTarget);
      }}
      className={`${CHIP} aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent-ink`}
    >
      {words}
    </button>
  );
}

/** The message a record came from, in the chat. */
function MessageChip({ personId, entry }: { personId: string; entry: string }) {
  return (
    <Link
      to="/people/$personId/chat"
      params={{ personId }}
      search={{ entry }}
      className={CHIP}
    >
      <Words icon={MessageCircle}>Open in chat</Words>
    </Link>
  );
}

/** One source as its chip. */
export function SourceChip({
  personId,
  source,
}: {
  personId: string;
  source: RecordSource;
}) {
  if (source.type === "message") {
    return <MessageChip personId={personId} entry={source.entry} />;
  }
  if (source.type === "visit") {
    return source.removed ? (
      <span className="text-muted">Visit removed ({source.label})</span>
    ) : (
      <Link
        to="/people/$personId/visits/$visitId"
        params={{ personId, visitId: source.visit }}
        className={CHIP}
      >
        <Words icon={Stethoscope}>{source.label}</Words>
      </Link>
    );
  }
  return source.deleted ? (
    <span className="text-muted">
      Document deleted ({source.file}, page {source.page})
    </span>
  ) : (
    <DocumentChip
      personId={personId}
      documentId={source.document}
      page={source.page}
      file={source.file}
    />
  );
}

const keyOf = (source: RecordSource) =>
  source.type === "document"
    ? `${source.document}:${String(source.page)}`
    : source.type === "visit"
      ? source.visit
      : source.entry;

/** The words a source rests on, on one line: a table's cells with dots. */
const quoted = (source: RecordSource) =>
  source.type === "visit"
    ? undefined
    : (source.quote ?? (source.type === "message" ? source.text : undefined))
        ?.replaceAll(/\s*\|\s*/g, " · ")
        .replaceAll(/\s+/g, " ")
        .replaceAll(/^ · | · $/g, "")
        .trim();

/** An item's sources: each its chip, and the words it rests on, on one line. */
export function Proof({
  personId,
  sources,
}: {
  personId: string;
  sources: readonly RecordSource[];
}) {
  return (
    <Part title="Proof">
      {sources.length === 0 ? (
        <p className="text-muted">None kept: saved before Rufi kept sources.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {sources.map((source) => (
            <li
              key={keyOf(source)}
              className="flex min-w-0 items-center gap-2.5"
            >
              <SourceChip personId={personId} source={source} />
              {quoted(source) !== undefined && (
                <q
                  className="min-w-0 truncate text-muted"
                  title={
                    source.type === "message" ? printedTime(source.at) : ""
                  }
                >
                  {quoted(source)}
                </q>
              )}
            </li>
          ))}
        </ul>
      )}
    </Part>
  );
}
