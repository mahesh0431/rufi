// The Documents page: everything added for the person, by what it is: first
// what needs them, then by month, newest first, with a kind filter. The
// papers of one file stand together. Files are added from the button or by dropping them on the
// page; with none yet, Rufi waits behind the empty card and leans toward a
// file dragged in. Two or more photos first show "3 photos → one document", with a
// switch to make them separate and their order to change; a PDF is always
// a document of its own. A row opens the document's page; its original
// opens from there in a popup: a PDF in the browser's own PDF viewer,
// photos one under the other (a HEIC through its JPEG copy). Ask Rufi on a
// row puts its chip in the chat box.
import { Dialog } from "@base-ui/react/dialog";
import type { Person } from "@rufi/contracts";
import {
  type DocumentKind,
  type DocumentSummary,
} from "@rufi/contracts/documents";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Camera,
  Check,
  ChevronDown,
  EyeOff,
  Files,
  FileText,
  Image as ImageIcon,
  LoaderCircle,
  Plus,
  ScanEye,
  X,
} from "lucide-react";
import {
  type DragEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { fetchFile } from "./api.ts";
import { ACCEPT } from "./attach-choice.tsx";
import { chooseFiles, showChat } from "./attach.tsx";
import { AskRufi, ASKS } from "./ask.tsx";
import type { BoxChip } from "./draft.ts";
import { PageHead } from "./panes.tsx";
import { askRufi, openPanel, usePanel } from "./panel.ts";
import { printedDate, printedDay } from "./dates.ts";
import { useDocuments } from "./reads.ts";
import { RetryButton } from "./reading.tsx";
import { PeekingRufi } from "./rufi-mark.tsx";
import { Button, EmptyState, type Icon, IconButton, Problem } from "./ui.tsx";

const KINDS: readonly { id: DocumentKind; name: string }[] = [
  { id: "lab_report", name: "Lab reports" },
  { id: "prescription", name: "Prescriptions" },
  { id: "letter", name: "Letters" },
  { id: "discharge_summary", name: "Discharge summaries" },
  { id: "imaging", name: "Imaging" },
  { id: "referral", name: "Referrals" },
  { id: "bill", name: "Bills" },
  { id: "other", name: "Other" },
];
export const KIND_NAMES: Record<DocumentKind, string> = {
  lab_report: "Lab report",
  prescription: "Prescription",
  letter: "Letter",
  discharge_summary: "Discharge summary",
  imaging: "Imaging",
  referral: "Referral",
  bill: "Bill",
  other: "Other",
};

const isHeic = (type: string) => type === "image/heic" || type === "image/heif";

export function DocumentsPage({ person }: { person: Person }) {
  const documents = useDocuments(person.id);
  const [kind, setKind] = useState<DocumentKind | "all">("all");
  /** Files are over the page, and on which side of its middle. */
  const [dragging, setDragging] = useState<"left" | "right" | null>(null);
  const navigate = useNavigate();
  const picker = useRef<HTMLInputElement | null>(null);
  const choose = (files: File[]) => {
    showChat(person.id, navigate);
    void chooseFiles(person.id, files);
  };
  const pick = () => {
    // Keep this input mounted until the picker answers, even in a small window.
    openPanel();
    picker.current?.click();
  };

  const list = documents.data ?? [];
  const shown = kind === "all" ? list : list.filter((d) => d.kind === kind);

  return (
    <div
      className="@container relative mx-auto min-h-full max-w-[1160px] px-gutter"
      onDragOver={(event: DragEvent) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        const page = event.currentTarget.getBoundingClientRect();
        setDragging(
          event.clientX < page.left + page.width / 2 ? "left" : "right",
        );
      }}
      onDragLeave={(event: DragEvent) => {
        if (event.currentTarget === event.target) setDragging(null);
      }}
      onDrop={(event: DragEvent) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(null);
        choose([...event.dataTransfer.files]);
      }}
    >
      <PageHead
        title="Documents"
        actions={
          <>
            <select
              aria-label="Kind"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as DocumentKind | "all");
              }}
              className="h-9 rounded-lg border border-line bg-surface px-2 font-medium"
            >
              <option value="all">All kinds</option>
              {KINDS.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
            <Button look="main" icon={Plus} onClick={pick}>
              Add…
            </Button>
            <input
              ref={picker}
              type="file"
              multiple
              accept={ACCEPT}
              aria-label="Choose documents"
              className="hidden"
              onChange={(event) => {
                choose([...(event.target.files ?? [])]);
                event.target.value = "";
              }}
            />
          </>
        }
      >
        {list.length > 0 &&
          `${String(list.length)} ${list.length === 1 ? "document" : "documents"}, newest first`}
      </PageHead>

      {documents.data === undefined && documents.error ? (
        <Problem
          error={documents.error}
          retry={() => void documents.refetch()}
        />
      ) : documents.data === undefined ? null : list.length === 0 ? (
        <Empty add={pick} dragging={dragging} />
      ) : shown.length === 0 ? (
        <p className="text-muted">
          No {KINDS.find((k) => k.id === kind)?.name.toLowerCase()} yet.
        </p>
      ) : (
        <List personId={person.id} documents={shown} />
      )}

      {/* With no documents yet, the empty card says it. */}
      {dragging && documents.data !== undefined && list.length > 0 && (
        <DropHere className="inset-2 bg-accent-soft/90" />
      )}
    </div>
  );
}

/** Files are over the page: where they go. */
function DropHere({ className }: { className: string }) {
  return (
    <div
      className={`pointer-events-none absolute flex items-center justify-center rounded-xl border-2 border-dashed border-accent text-[0.9375rem] font-semibold text-accent-ink ${className}`}
    >
      Drop to add documents
    </div>
  );
}

/** No documents yet: Rufi waits behind the card, not while the chat is over it. */
function Empty({
  add,
  dragging,
}: {
  add: () => void;
  dragging: "left" | "right" | null;
}) {
  const chat = usePanel((state) => state.open);
  const face =
    dragging === null
      ? "waiting"
      : dragging === "left"
        ? "reachingLeft"
        : "reaching";
  return (
    <div className="relative mt-[180px]">
      <PeekingRufi
        face={chat ? undefined : face}
        width={156}
        className="left-1/2 -translate-x-1/2"
      />
      <div className="relative">
        <EmptyCard add={add} />
        {dragging && <DropHere className="inset-0 bg-accent-soft" />}
      </div>
    </div>
  );
}

function EmptyCard({ add }: { add: () => void }) {
  return (
    <EmptyState
      peeked
      title="No documents yet"
      // The page's main Add is above; this one is plain.
      action={
        <Button icon={Plus} onClick={add}>
          Add…
        </Button>
      }
    >
      Add a lab report or another document as a PDF, or as photos (JPEG, PNG or
      HEIC). You can also drop files here. Rufi keeps each original exactly as
      it came.
    </EmptyState>
  );
}

/** Pages as "1–4, 6". */
function ranges(positions: readonly number[]): string {
  const parts: [number, number][] = [];
  for (const p of [...positions].sort((a, b) => a - b)) {
    const last = parts.at(-1);
    if (last && last[1] === p - 1) last[1] = p;
    else parts.push([p, p]);
  }
  return parts
    .map(([a, b]) => (a === b ? String(a) : `${String(a)}–${String(b)}`))
    .join(", ");
}

/** A document split from an add: "pages 1–2 of 5", "page 5 of 5". */
export function placeWords(
  place: NonNullable<DocumentSummary["place"]>,
): string {
  return `${place.pages.length === 1 ? "page" : "pages"} ${ranges(place.pages)} of ${String(place.of)}`;
}

/**
 * What a document is called: its title, or its first file's name until Rufi
 * AI gives one; and what else it holds.
 */
export function describe(document: DocumentSummary): {
  name: string;
  more: string;
} {
  const [first] = document.files;
  const photos = document.files.length;
  const more = document.place
    ? placeWords(document.place)
    : first?.mediaType === "application/pdf"
      ? first.pages === 1
        ? "1 page"
        : `${String(first.pages)} pages`
      : photos > 1
        ? `+ ${String(photos - 1)} more ${photos === 2 ? "photo" : "photos"}`
        : "";
  return { name: document.title ?? first?.name ?? "Document", more };
}

type Standing = "saved" | "review" | "unreadable" | "busy" | "other";

/** Where a document stands, in a word or two, and what kind of standing it is. */
function standingOf(document: DocumentSummary): {
  standing: Standing;
  words: string;
} {
  const { status, reading, notSorted } = document;
  if (status === "reading") return { standing: "busy", words: "Processing" };
  if (status === "not_read") return { standing: "other", words: "Not read" };
  if (reading !== null && reading.results > 0) {
    return { standing: "review", words: "Needs review" };
  }
  if (document.canRetry) return { standing: "unreadable", words: "Unreadable" };
  if (notSorted) return { standing: "other", words: "Not sorted" };
  if (reading !== null && reading.itemsSaved > 0) {
    return { standing: "saved", words: "Saved" };
  }
  return { standing: "other", words: document.statusLabel };
}

const STANDING_ICONS: Record<Exclude<Standing, "other">, Icon> = {
  saved: Check,
  review: ScanEye,
  unreadable: EyeOff,
  busy: LoaderCircle,
};
const STANDING_LOOKS: Record<Standing, string> = {
  saved: "text-muted",
  review: "rounded-full bg-accent-soft px-2.5 font-semibold text-accent-ink",
  unreadable: "rounded-full border border-mark-ink px-2.5 font-semibold",
  busy: "rounded-full bg-chosen px-2.5 font-semibold",
  other: "text-muted",
};

/** A document's standing: always a word with its icon, never a colour alone. */
export function StandingView({ document }: { document: DocumentSummary }) {
  const { standing, words } = standingOf(document);
  const Glyph = standing === "other" ? undefined : STANDING_ICONS[standing];
  return (
    <span
      title={document.statusLabel}
      className={`inline-flex h-6 shrink-0 items-center gap-1.5 text-xs whitespace-nowrap ${STANDING_LOOKS[standing]}`}
    >
      {Glyph && (
        <Glyph
          size={13}
          aria-hidden
          className={standing === "busy" ? "animate-spin" : ""}
        />
      )}
      {words}
    </span>
  );
}

/** Whether another photo is the way out: reading the same one gives the same. */
const isBadPhoto = (document: DocumentSummary) =>
  standingOf(document).standing === "unreadable" &&
  document.files.every((file) => file.mediaType !== "application/pdf");

/**
 * The one thing to do about a document that couldn't be read: another photo
 * in place of a bad one, with the words that say so in the chat box, or
 * Retry. Nothing for any other document.
 */
export function WayOut({
  personId,
  document,
}: {
  personId: string;
  document: DocumentSummary;
}) {
  const navigate = useNavigate();
  const picker = useRef<HTMLInputElement | null>(null);
  if (!document.canRetry) return null;
  if (!isBadPhoto(document)) {
    return <RetryButton personId={personId} documentId={document.id} />;
  }
  const { name } = describe(document);
  return (
    <>
      <Button
        icon={Camera}
        {...ASKS}
        onClick={() => {
          picker.current?.click();
        }}
      >
        Replace photo
      </Button>
      <input
        ref={picker}
        type="file"
        accept={PHOTOS}
        aria-label={`Choose a new photo of ${name}`}
        className="hidden"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = "";
          if (files.length === 0) return;
          showChat(personId, navigate);
          askRufi(
            personId,
            [documentChip(document)],
            "This photo replaces the one that couldn't be read.",
          );
          void chooseFiles(personId, files);
        }}
      />
    </>
  );
}

const PHOTOS = ACCEPT.split(",")
  .filter((type) => !type.includes("pdf"))
  .join(",");

/** A document as a chip in the chat box. */
export const documentChip = (document: DocumentSummary): BoxChip => ({
  pointer: { type: "document", id: document.id },
  label: describe(document).name,
  detail: "",
});

const dateOf = (document: DocumentSummary) =>
  document.date ?? localDay(document.addedAt);

/** An ISO time's day on this Mac: "2026-12-23". */
const localDay = (iso: string) => {
  const at = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(at.getFullYear())}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
};

/** A paper on its own, or the papers of one file together, in page order. */
interface Packet {
  id: string;
  parts: readonly DocumentSummary[];
}

/** The list's parts: what needs the person, then by month, newest first. */
function sectionsOf(
  documents: readonly DocumentSummary[],
): [string, Packet[]][] {
  const packets = [
    ...Map.groupBy(documents, (each) => each.packet ?? each.id),
  ].map(([id, parts]) => ({
    id,
    parts: parts.toSorted(
      (a, b) => (a.place?.pages[0] ?? 0) - (b.place?.pages[0] ?? 0),
    ),
  }));
  const newest = ({ parts }: Packet) =>
    parts.map(dateOf).toSorted().at(-1) ?? "";
  const waits = ({ parts }: Packet) =>
    parts.some(
      (each) =>
        each.status !== "done" ||
        each.canRetry ||
        each.notSorted ||
        (each.reading?.results ?? 0) > 0,
    );
  const ordered = packets.toSorted((a, b) =>
    newest(b).localeCompare(newest(a)),
  );
  const months = Map.groupBy(
    ordered.filter((packet) => !waits(packet)),
    (packet) => printedMonth(newest(packet)),
  );
  const waiting = ordered.filter(waits);
  return [
    ...(waiting.length > 0
      ? [["Needs you", waiting] as [string, Packet[]]]
      : []),
    ...months,
  ];
}

const LONG_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** "December 2026", or the year alone when that is all that is known. */
const printedMonth = (date: string) =>
  [LONG_MONTHS[Number(date.slice(5, 7)) - 1], date.slice(0, 4)]
    .filter(Boolean)
    .join(" ");

function List({
  personId,
  documents,
}: {
  personId: string;
  documents: readonly DocumentSummary[];
}) {
  return sectionsOf(documents).map(([title, packets]) => (
    <section key={title} aria-label={title} className="mt-4 first-of-type:mt-0">
      <h2 className="mb-1.5 text-sm font-semibold">{title}</h2>
      <ul className="overflow-hidden rounded-xl border border-line bg-surface">
        {packets.map(({ id, parts }) =>
          parts.length === 1 && parts[0] ? (
            <DocumentRow key={id} personId={personId} document={parts[0]} />
          ) : (
            <PacketRows key={id} personId={personId} parts={parts} />
          ),
        )}
      </ul>
    </section>
  ));
}

/** The papers Rufi AI found in one file, under what the person added. */
function PacketRows({
  personId,
  parts,
}: {
  personId: string;
  parts: readonly DocumentSummary[];
}) {
  const [first] = parts;
  const file = first?.files[0]?.name ?? "";
  const from = parts.map((part) => part.lab).find((lab) => lab !== null);
  return (
    <li className="border-t border-line/70 first:border-t-0">
      <details open className="group/packet">
        <summary className="flex min-h-[58px] cursor-pointer list-none items-center gap-3.5 px-4 py-2 hover:bg-hover [&::-webkit-details-marker]:hidden">
          <DocumentIcon icon={Files} />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">
              {from === undefined ? "One file" : `${from} packet`}
            </span>
            <span className="block truncate text-muted">
              1 file, {parts.length} parts · {file}
            </span>
          </span>
          <ChevronDown
            size={14}
            aria-hidden
            className="shrink-0 -rotate-90 text-mark-ink transition-transform group-open/packet:rotate-0 motion-reduce:transition-none"
          />
        </summary>
        <ul>
          {parts.map((part) => (
            <DocumentRow
              key={part.id}
              personId={personId}
              document={part}
              part
            />
          ))}
        </ul>
      </details>
    </li>
  );
}

function DocumentIcon({ icon: Glyph }: { icon: Icon }) {
  return (
    <span className="grid h-10 w-8 shrink-0 place-items-center rounded-[5px] border border-line bg-page text-muted">
      <Glyph size={16} aria-hidden />
    </span>
  );
}

/** One paper: what it is, what is in it, where it stands and its date. */
function DocumentRow({
  personId,
  document,
  part = false,
}: {
  personId: string;
  document: DocumentSummary;
  /** It is one of the papers of a file. */
  part?: boolean;
}) {
  const { name, more } = describe(document);
  const Glyph =
    document.files[0]?.mediaType === "application/pdf" ? FileText : ImageIcon;
  const sub = [
    part && document.place
      ? `${document.place.pages.length === 1 ? "Page" : "Pages"} ${ranges(document.place.pages)}`
      : document.lab,
    document.summary ??
      (document.kind ? KIND_NAMES[document.kind] : more || undefined),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li
      className={`relative flex min-h-[58px] flex-wrap items-center gap-x-3.5 gap-y-1 border-t border-line/70 py-2 pr-2 hover:bg-hover ${part ? "pl-[62px]" : "pl-4 first:border-t-0"}`}
    >
      <DocumentIcon icon={Glyph} />
      <span className="min-w-40 flex-1">
        <Link
          to="/people/$personId/documents/$documentId"
          params={{ personId, documentId: document.id }}
          className="text-sm font-semibold wrap-anywhere after:absolute after:inset-0"
        >
          {name}
        </Link>
        <span className="block text-muted">{sub}</span>
      </span>
      <span className="relative">
        <WayOut personId={personId} document={document} />
      </span>
      <StandingView document={document} />
      <span className="ml-auto w-[92px] text-right whitespace-nowrap text-muted tabular-nums">
        {document.date
          ? printedDate(document.date)
          : printedDay(document.addedAt)}
      </span>
      <span className="w-8">
        {document.status !== "reading" && (
          <AskRufi
            className="size-7"
            onClick={() => {
              askRufi(personId, [documentChip(document)]);
            }}
          />
        )}
      </span>
    </li>
  );
}

const PANEL =
  "fixed top-1/2 left-1/2 z-40 -translate-x-1/2 -translate-y-1/2 rounded-[14px] bg-surface shadow-menu outline-none";
const BACKDROP = "fixed inset-0 z-40 bg-ink/25";

/** The original in a popup: the PDF viewer, or the photos one under the other. */
export function Viewer({
  person,
  document,
  close,
}: {
  person: string;
  document: DocumentSummary;
  close: () => void;
}) {
  const { name } = describe(document);
  const first = document.files[0];
  const what =
    first?.mediaType === "application/pdf"
      ? `PDF · ${describe(document).more}`
      : document.files.length === 1
        ? "Photo"
        : `${String(document.files.length)} photos`;
  return (
    <FilePopup
      title={
        <>
          <b className="text-[0.875rem]">{name}</b>{" "}
          <span className="text-muted">
            · {what} · added {printedDay(document.addedAt)}
          </span>
        </>
      }
      close={close}
    >
      {document.files.map((file, index) => (
        <FileShown
          key={file.id}
          path={`/api/people/${encodeURIComponent(person)}/documents/${encodeURIComponent(document.id)}/files/${file.id}`}
          mediaType={file.mediaType}
          name={file.name}
          caption={
            document.files.length > 1
              ? `Photo ${String(index + 1)} of ${String(document.files.length)}`
              : undefined
          }
        />
      ))}
    </FilePopup>
  );
}

/** A popup for a file: its title and Close, and its pages under them. */
export function FilePopup({
  title,
  close,
  children,
}: {
  title: ReactNode;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={BACKDROP} />
        <Dialog.Popup
          className={`${PANEL} flex h-[88vh] w-[86vw] flex-col overflow-hidden`}
        >
          <div className="flex items-center gap-2.5 border-b border-line px-3.5 py-2.5">
            <Dialog.Title className="min-w-0 flex-1 truncate">
              {title}
            </Dialog.Title>
            <Dialog.Close render={<IconButton label="Close" icon={X} />} />
          </div>
          {/* Focusable, so the keyboard can scroll it too. */}
          <div
            tabIndex={0}
            role="group"
            aria-label="Pages"
            className="flex flex-1 flex-col items-center gap-3.5 overflow-auto bg-side p-4"
          >
            {children}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** One file, fetched with the tab's proof and shown from a blob of this page. */
export function FileShown({
  path,
  mediaType,
  name,
  caption,
}: {
  path: string;
  mediaType: string;
  name: string;
  caption?: string | undefined;
}) {
  const heic = isHeic(mediaType);
  const [shown, setShown] = useState<{ url?: string; error?: Error }>({});
  useEffect(() => {
    let url: string | undefined;
    let gone = false;
    fetchFile(heic ? `${path}/display` : path).then(
      (blob) => {
        // The type as Rufi keeps it, so the viewer knows what it shows.
        url = URL.createObjectURL(
          new Blob([blob], { type: heic ? "image/jpeg" : mediaType }),
        );
        if (gone) URL.revokeObjectURL(url);
        else setShown({ url });
      },
      (error: unknown) => {
        if (!gone) setShown({ error: error as Error });
      },
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, heic, mediaType]);

  if (shown.error) return <Problem error={shown.error} />;
  if (!shown.url) {
    return (
      <p role="status" className="m-auto text-muted">
        {heic ? "Preparing the photo…" : "Opening…"}
      </p>
    );
  }
  if (mediaType === "application/pdf") {
    if (!navigator.pdfViewerEnabled) {
      return (
        <p className="m-auto text-muted">
          This window can't show PDFs.{" "}
          <a
            href={shown.url}
            download={name}
            className="text-accent-ink underline"
          >
            Save a copy
          </a>{" "}
          to open it on your Mac.
        </p>
      );
    }
    return (
      <iframe
        src={shown.url}
        title={name}
        className="size-full flex-1 rounded-md border-0"
      />
    );
  }
  return (
    <>
      <img
        src={shown.url}
        alt={caption ?? name}
        className="max-w-[min(100%,900px)] rounded-md"
      />
      {caption && <p className="-mt-2 text-xs text-muted">{caption}</p>}
    </>
  );
}
