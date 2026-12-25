// A document's page: what Rufi read from it beside the original. A lab
// report has its results, the ones to check first: each with the words why,
// that part of the page enlarged and a field to fix it in. A prescription,
// letter or other paper has its words, and what was saved from it (the
// visit, its medicines and conditions). A click on a result marks it on the
// page. A fix changes an item's printed fields and keeps the drafted ones;
// it names the item's version, so a fix made on an older one (another tab
// fixed it first) is refused with the value as it is now. A draft whose
// page was read again since is out of date: shown so, and never saved.
// Nothing here saves to the record: "Save in chat" puts the words in the
// chat box, and the person sends them. An item goes into the chat as a chip
// too: Ask Rufi on its row. The page stays, to read beside what you write.
import {
  DocumentItems,
  DraftItem,
  type DocumentSummary,
  type Fixable,
} from "@rufi/contracts/documents";
import type { Person } from "@rufi/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Schema } from "effect";
import {
  Check,
  ChevronLeft,
  EyeOff,
  FileText,
  MessageCircle,
  Pencil,
  ScanText,
  X,
} from "lucide-react";
import { type SyntheticEvent, useEffect, useId, useState } from "react";
import { useStore } from "zustand";
import { ApiError, read } from "./api.ts";
import { AskRufi, ASKS } from "./ask.tsx";
import { boxFor } from "./boxes.ts";
import { printedDate, printedDay } from "./dates.ts";
import { DeleteDocument } from "./delete-document.tsx";
import {
  describe,
  documentChip,
  KIND_NAMES,
  placeWords,
  StandingView,
  Viewer,
  WayOut,
} from "./documents.tsx";
import type { BoxChip } from "./draft.ts";
import { messageOf, retain } from "./live.ts";
import { Original } from "./original.tsx";
import { askRufi } from "./panel.ts";
import { LinkedRow, Part } from "./panes.tsx";
import { PageImage } from "./page-image.tsx";
import { documentPath, pagePath } from "./pages.ts";
import {
  queries,
  useDocumentItems,
  useDocuments,
  useReading,
  useRecordDetail,
} from "./reads.ts";
import {
  FIELDS,
  fixesOf,
  openReading,
  ReaderRead,
  settledLine,
} from "./reading.tsx";
import {
  cellsOf,
  isBad,
  linkOf,
  linkTo,
  nounNamed,
  nounOf,
} from "./record-words.ts";
import { Marked } from "./transcript.tsx";
import { Button, buttonLook, IconButton, Problem, Tag } from "./ui.tsx";

type Item = DraftItem;
type Extract = NonNullable<DocumentItems["extracts"]>[number];

const plural = (count: number, one: string, many = `${one}s`) =>
  `${String(count)} ${count === 1 ? one : many}`;

export function DocumentPage({
  person,
  documentId,
  cited,
}: {
  person: Person;
  documentId: string;
  /** The page a record cites, by its position: the one shown first. */
  cited: number | undefined;
}) {
  // The chat's stream: a fix in another tab shows here at once.
  useEffect(() => retain(person.id), [person.id]);
  const documents = useDocuments(person.id);
  const items = useDocumentItems(person.id, documentId);
  const document = documents.data?.find((d) => d.id === documentId);
  // The list says it isn't there: its items' refusal is no problem to try
  // again.
  if (documents.data !== undefined && !document) {
    return <Gone personId={person.id} documentId={documentId} />;
  }
  if (documents.error ?? items.error) {
    return (
      <div className="px-6 py-8">
        <Problem
          error={(documents.error ?? items.error) as Error}
          retry={() => {
            void documents.refetch();
            void items.refetch();
          }}
        />
      </div>
    );
  }
  if (!document || items.data === undefined) return null;
  return (
    <Checking
      person={person}
      document={document}
      items={items.data}
      cited={cited}
    />
  );
}

/** A document not in the list: deleted, or never added. */
function Gone({
  personId,
  documentId,
}: {
  personId: string;
  documentId: string;
}) {
  // Asked again here: a page open when the delete came has its items.
  const asked = useQuery({
    queryKey: ["gone", personId, documentId],
    queryFn: () =>
      read(DocumentItems, "GET", `${documentPath(personId, documentId)}/items`),
    gcTime: 0,
  });
  if (asked.isPending) return null;
  const deleted =
    asked.error instanceof ApiError &&
    (asked.error.body as { deleted?: unknown } | undefined)?.deleted === true;
  return (
    <div className="px-6 py-8 text-muted">
      {deleted
        ? "This document was deleted."
        : "There is no such document. It may have been deleted."}
    </div>
  );
}

function Checking({
  person,
  document,
  items,
  cited,
}: {
  person: Person;
  document: DocumentSummary;
  items: DocumentItems;
  cited: number | undefined;
}) {
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [shown, setShown] = useState(cited ?? items.items[0]?.page);
  const [original, setOriginal] = useState(false);
  const { name } = describe(document);
  const results = items.items;
  const extracts = items.extracts ?? [];
  // A draft whose page was read again since can't be saved: it isn't counted.
  const pending = results.filter((i) => i.status === "pending" && !i.outOfDate);
  const about = [
    document.lab,
    document.date && printedDate(document.date),
    document.kind && KIND_NAMES[document.kind],
    document.place
      ? placeWords(document.place)
      : plural(items.pages.length, "page"),
    `added ${printedDay(document.addedAt)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  const select = (item: Item | Extract) => {
    setSelected(item.id);
    setShown(item.page);
  };
  const chosen = results.find(
    (item) =>
      item.id ===
      (selected ?? pending.find((each) => each.unsure.length > 0)?.id),
  );
  const mark = chosen?.page === shown ? chosen?.bbox : undefined;

  return (
    // Side by side, the two parts fill the room and scroll inside it; in a
    // page narrower than 640 px (a phone) they scroll as one, the original
    // first.
    <div className="@container absolute inset-0 flex flex-col @max-[640px]/pane:overflow-y-auto">
      <header
        data-page-head=""
        className="flex min-h-[80px] shrink-0 flex-wrap items-start gap-x-2.5 gap-y-2 border-b border-line py-[18px] pr-14 pl-3"
      >
        <Link
          to="/people/$personId/documents"
          params={{ personId: person.id }}
          aria-label="Documents"
          className={buttonLook({ look: "quiet", shape: "icon" })}
        >
          <ChevronLeft size={18} aria-hidden />
        </Link>
        {/* The name and its lines keep room to read; in a small window the
            actions go below them. */}
        <div className="min-w-0 flex-1 basis-80">
          <h1 className="text-xl leading-7 font-bold tracking-tight wrap-anywhere">
            {name}
          </h1>
          <p className="text-muted">{about}</p>
        </div>
        <span className="flex h-9 items-center">
          <StandingView document={document} />
        </span>
        <WayOut personId={person.id} document={document} />
        <IconButton
          label="View original"
          icon={FileText}
          onClick={() => {
            setOriginal(true);
          }}
        />
        {document.reading !== null && (
          <IconButton
            label="View reading"
            icon={ScanText}
            onClick={() => {
              openReading(person.id, document.id);
            }}
          />
        )}
        <DeleteDocument
          personId={person.id}
          documentId={document.id}
          name={name}
        />
        <AskRufi
          className="opacity-100"
          onClick={() => {
            askRufi(person.id, [documentChip(document)]);
          }}
        />
      </header>

      <div className="flex min-h-0 flex-1 @max-[640px]/pane:flex-none @max-[640px]/pane:flex-col">
        <section
          aria-label="What it says"
          className="@container flex min-w-0 flex-1 flex-col bg-surface"
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-8 pt-1 pb-24 @max-[520px]:px-4 @max-[640px]/pane:overflow-visible">
            <Unread document={document} items={items} />
            {results.length > 0 && (
              <Results
                personId={person.id}
                documentId={document.id}
                items={results}
                selected={chosen?.id}
                select={select}
              />
            )}
            {/* A lab report's words are its results; any other paper's stay,
                also when a result was read from it. */}
            {(document.kind !== "lab_report" || results.length === 0) && (
              <Words personId={person.id} document={document} />
            )}
            <Extracts extracts={extracts} saved={items.savedAs.length > 0} />
            <InTheRecord personId={person.id} visits={items.savedAs} />
          </div>
          {results.length > 0 && (
            <div className="flex min-h-14 shrink-0 items-center gap-2.5 border-t border-line px-8 py-2.5 @max-[520px]:px-4">
              <span className="flex-1 text-muted">
                {pending.length === 0
                  ? (settledLine(items) ?? "Nothing here waits to be saved.")
                  : `${plural(pending.length, "result")}, not saved yet`}
              </span>
              {pending.length > 0 && (
                <SaveInChat
                  personId={person.id}
                  document={document}
                  count={pending.length}
                />
              )}
            </div>
          )}
        </section>
        <div className="flex min-w-0 flex-[1.15] border-l border-line @max-[640px]/pane:order-first @max-[640px]/pane:h-[60vh] @max-[640px]/pane:flex-none @max-[640px]/pane:border-b @max-[640px]/pane:border-l-0">
          <Original
            personId={person.id}
            documentId={document.id}
            position={shown}
            pages={items.pages}
            place={document.place}
            show={setShown}
            mark={mark}
          />
        </div>
      </div>

      {original && (
        <Viewer
          person={person.id}
          document={document}
          close={() => {
            setOriginal(false);
          }}
        />
      )}
    </div>
  );
}

/** Pages Rufi has no words from, and why; what to do is in the heading. */
function Unread({
  document,
  items,
}: {
  document: DocumentSummary;
  items: DocumentItems;
}) {
  if (document.status === "reading") {
    return <p className="mt-5 text-muted">Reading this document…</p>;
  }
  if (document.status === "not_read") {
    return <p className="mt-5 text-muted">This document isn't read yet.</p>;
  }
  return items.pages
    .filter(({ state }) => state === "unreadable" || state === "not_looked_at")
    .map(({ position, state, why }) => (
      <p
        key={position}
        className="mt-5 flex items-start gap-2.5 rounded-lg bg-hover px-3.5 py-2.5 text-sm"
      >
        <EyeOff size={16} aria-hidden className="mt-0.5 shrink-0 text-muted" />
        <span>
          <b className="font-semibold">Page {position}</b> ·{" "}
          {state === "unreadable" ? (why ?? "Couldn't be read") : "Not read"}
        </span>
      </p>
    ));
}

/** The reader's copy of each page: the words on the paper. */
function Words({
  personId,
  document,
}: {
  personId: string;
  document: DocumentSummary;
}) {
  const reading = useReading(personId, document.id);
  if (reading.error) {
    return (
      <div className="mt-5">
        <Problem error={reading.error} retry={() => void reading.refetch()} />
      </div>
    );
  }
  const pages = (reading.data?.pages ?? []).filter(
    (page) => page.state === "read" && page.copy !== null,
  );
  return (
    <>
      {document.summary && pages.length > 0 && (
        <p className="mt-5 text-base leading-6 font-medium">
          {document.summary}
        </p>
      )}
      {pages.map((page) => (
        <Part key={page.position} title={`Page ${String(page.position)}`}>
          <div className="reply text-sm leading-relaxed whitespace-pre-line">
            <Marked text={page.copy ?? ""} links={false} />
          </div>
        </Part>
      ))}
    </>
  );
}

/** What an extract says, from the fields the reader gave it. */
function extractWords({ fields }: Extract): { title: string; detail: string } {
  const text = (name: string) =>
    typeof fields[name] === "string" ? fields[name] : undefined;
  return {
    title:
      text("display_name") ??
      text("name") ??
      text("substance") ??
      text("title") ??
      text("reason") ??
      text("doctor") ??
      "",
    detail: [
      text("strength"),
      text("directions"),
      text("reaction"),
      text("severity"),
    ]
      .filter(Boolean)
      .join(" · "),
  };
}

const STATES: Record<string, string> = {
  pending: "Not saved",
  saved: "Saved",
  dismissed: "Set aside",
};

/** What Rufi found in a paper that isn't a result; saved ones are below. */
function Extracts({
  extracts,
  saved,
}: {
  extracts: readonly Extract[];
  /** What was saved is listed as it is in the record. */
  saved: boolean;
}) {
  const shown = extracts.filter((each) => !saved || each.status !== "saved");
  if (shown.length === 0) return null;
  return (
    <Part title="Found in it">
      <ul className="border-b border-line/70">
        {shown.map((extract) => {
          const { title, detail } = extractWords(extract);
          return (
            <li
              key={extract.id}
              className="flex min-h-10 items-center gap-3 border-t border-line/70 py-1.5"
            >
              <span className="w-20 shrink-0 text-muted">
                {nounNamed(extract.kind)}
              </span>
              <span className="min-w-0 flex-1">
                <b className="text-sm font-semibold">{title}</b>
                {detail !== "" && (
                  <span className="block text-muted">{detail}</span>
                )}
                {extract.unsure.map((why) => (
                  <span key={why} className="block text-muted">
                    {why}
                  </span>
                ))}
              </span>
              <span className="text-muted">
                {extract.outOfDate
                  ? "Out of date"
                  : (STATES[extract.status] ?? "")}
              </span>
            </li>
          );
        })}
      </ul>
    </Part>
  );
}

/** The visits saved from the document, and what was saved from each. */
function InTheRecord({
  personId,
  visits,
}: {
  personId: string;
  visits: DocumentItems["savedAs"];
}) {
  if (visits.length === 0) return null;
  return (
    <Part title="In the record">
      <ul className="border-b border-line/70">
        {visits.map((visit) => (
          <VisitSaved key={visit.id} personId={personId} visit={visit} />
        ))}
      </ul>
    </Part>
  );
}

function VisitSaved({
  personId,
  visit,
}: {
  personId: string;
  visit: DocumentItems["savedAs"][number];
}) {
  const saved = useRecordDetail(personId, "visit", visit.id).data?.fromVisit;
  return (
    <>
      <LinkedRow
        to={linkTo(personId, "visit", visit.id)}
        kind="Visit"
        title={visit.label}
      />
      {saved?.map((row) =>
        isBad(row) ? null : (
          <LinkedRow
            key={row.id}
            to={linkOf(personId, row)}
            kind={nounOf(row)}
            title={cellsOf(row).title}
            fact={cellsOf(row).status}
          />
        ),
      )}
    </>
  );
}

/** A draft item as a chip: what its row shows. */
const chipOf = (item: Item): BoxChip => ({
  pointer: { type: "draft_item", id: item.id },
  label: [item.fields.test_name, item.fields.value_text, item.fields.unit]
    .filter(Boolean)
    .join(" "),
  detail: "",
});

/** A lab report's results: to check, read clearly, then what was decided. */
function Results({
  personId,
  documentId,
  items,
  selected,
  select,
}: {
  personId: string;
  documentId: string;
  items: readonly Item[];
  selected: string | undefined;
  select: (item: Item) => void;
}) {
  const waits = (item: Item) => item.status === "pending" && !item.outOfDate;
  const check = items.filter((item) => waits(item) && item.unsure.length > 0);
  const clear = items.filter((item) => waits(item) && item.unsure.length === 0);
  const rest = (title: string, some: readonly Item[]) =>
    some.length > 0 && (
      <Part title={title}>
        <ul className="border-b border-line/70">
          {some.map((item) => (
            <ResultRow
              key={item.id}
              personId={personId}
              documentId={documentId}
              item={item}
              selected={item.id === selected}
              select={() => {
                select(item);
              }}
            />
          ))}
        </ul>
      </Part>
    );
  return (
    <>
      {check.length > 0 && (
        <Part title={`${String(check.length)} to check`}>
          <ul className="flex flex-col gap-3">
            {check.map((item) => (
              <CheckCard
                key={item.id}
                personId={personId}
                documentId={documentId}
                item={item}
                select={() => {
                  select(item);
                }}
              />
            ))}
          </ul>
        </Part>
      )}
      {rest(check.length > 0 ? "Read clearly" : "Results", clear)}
      {rest(
        "Saved",
        items.filter((item) => item.status === "saved"),
      )}
      {rest(
        "Set aside",
        items.filter((item) => item.status === "dismissed"),
      )}
      {rest(
        "Out of date",
        items.filter((item) => item.status === "pending" && item.outOfDate),
      )}
    </>
  );
}

/**
 * A result the reader wasn't sure of: why, that part of the page enlarged,
 * the words as it copied them, and its value to fix.
 */
function CheckCard({
  personId,
  documentId,
  item,
  select,
}: {
  personId: string;
  documentId: string;
  item: Item;
  select: () => void;
}) {
  const { fields, bbox, quote } = item;
  const fixed = fixesOf(item).length > 0;
  return (
    <li
      aria-label={fields.test_name}
      className="rounded-xl border border-accent px-5 pt-4 pb-5"
    >
      <div className="flex items-baseline gap-2">
        <button
          type="button"
          onClick={select}
          className="text-[1.0625rem] font-semibold"
        >
          {fields.test_name}
        </button>
        <span className="text-muted">{fields.context_text}</span>
        {fixed && <Tag>fixed by you</Tag>}
        <span className="ml-auto text-muted">Page {item.page}</span>
        <span className="self-center">
          <AskRufi
            className="size-7"
            onClick={() => {
              askRufi(personId, [chipOf(item)]);
            }}
          />
        </span>
      </div>
      {item.unsure.map((why) => (
        <p key={why} className="mt-0.5 text-sm">
          {why}
        </p>
      ))}
      {bbox?.length === 4 ? (
        <Closer
          personId={personId}
          documentId={documentId}
          page={item.page}
          bbox={bbox}
          alt={`${fields.test_name} on the page, enlarged`}
        />
      ) : null}
      {quote !== null && (
        <p className="mt-2.5 mb-3 text-muted">
          Read as <Unclear quote={quote} />
        </p>
      )}
      <FixForm personId={personId} documentId={documentId} item={item} />
      <ReaderRead item={item} />
    </li>
  );
}

/** The reader's words, with what it marked unclear ("[8?]") standing out. */
function Unclear({ quote }: { quote: string }) {
  return (
    <span className="text-ink">
      {quote.split(/(\[[^\]]*\?\])/).map((part, index) =>
        index % 2 === 1 ? (
          <mark
            key={index}
            className="rounded bg-accent-soft px-0.5 font-semibold text-accent-ink"
          >
            {part}
          </mark>
        ) : (
          part.replaceAll(/\s*\|\s*/g, " · ")
        ),
      )}
    </span>
  );
}

/** A part of a page, enlarged to the width there is. */
function Closer({
  personId,
  documentId,
  page,
  bbox,
  alt,
}: {
  personId: string;
  documentId: string;
  page: number;
  bbox: readonly number[];
  alt: string;
}) {
  const [x = 0, y = 0, width = 1, height = 1] = bbox;
  // The start of the row, with its value: at least twice the page's size.
  const seen = Math.min(width, 0.5);
  return (
    <div className="relative mt-3 h-24 overflow-hidden rounded-lg border border-line bg-side">
      <div
        className="absolute inset-x-0 top-1/2 [&>p]:hidden"
        style={{
          width: `${String(100 / seen)}%`,
          transform: `translate(${String(-x * 100)}%, ${String(-(y + height / 2) * 100)}%)`,
        }}
      >
        <PageImage
          personId={personId}
          path={pagePath(personId, documentId, page, true)}
          alt={alt}
          className="block w-full max-w-none"
        />
      </div>
    </div>
  );
}

/** A result read clearly, or decided: its name, range and value as printed. */
function ResultRow({
  personId,
  documentId,
  item,
  selected,
  select,
}: {
  personId: string;
  documentId: string;
  item: Item;
  selected: boolean;
  select: () => void;
}) {
  const [fixing, setFixing] = useState(false);
  const { fields } = item;
  const waits = item.status === "pending" && !item.outOfDate;
  return (
    <li
      aria-label={fields.test_name}
      className={`relative border-t border-line/70 ${selected ? "-mx-2 rounded-md bg-accent-soft px-2" : ""}`}
    >
      <div className="flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
        <span className="min-w-28 flex-1">
          <button
            type="button"
            aria-pressed={selected}
            onClick={select}
            className="text-left text-sm font-semibold"
          >
            {fields.test_name}
          </button>
          {fields.context_text && (
            <span className="block text-muted">{fields.context_text}</span>
          )}
          {item.outOfDate && (
            <span className="block text-muted">This page was read again</span>
          )}
          <ReaderRead item={item} />
        </span>
        {fixesOf(item).length > 0 && <Tag>fixed by you</Tag>}
        {fields.reference_range && (
          <span className="text-muted">Lab range {fields.reference_range}</span>
        )}
        {fields.flag_text && <Tag>{fields.flag_text}</Tag>}
        <span className="min-w-20 text-right text-base font-semibold tabular-nums">
          {fields.value_text}{" "}
          <small className="text-xs font-normal text-muted">
            {fields.unit}
          </small>
        </span>
        {waits && (
          <>
            <IconButton
              label={`Fix ${fields.test_name}`}
              icon={Pencil}
              aria-expanded={fixing}
              onClick={() => {
                select();
                setFixing(!fixing);
              }}
            />
            <AskRufi
              className="size-7"
              onClick={() => {
                askRufi(personId, [chipOf(item)]);
              }}
            />
          </>
        )}
      </div>
      {fixing && waits && (
        <FixForm
          personId={personId}
          documentId={documentId}
          item={item}
          close={() => {
            setFixing(false);
          }}
        />
      )}
    </li>
  );
}

/** An item's printed fields, as text to fix. */
const valuesOf = (item: Item) =>
  Object.fromEntries(
    FIELDS.map(({ id }) => [id, item.fields[id] ?? ""]),
  ) as Record<Fixable, string>;

/**
 * The fix of one item, made on the version it opened with. Refused because
 * another tab fixed it first: the form says so with the value now, keeps
 * the person's edits, and takes untouched fields from the new version.
 * A second Save sends only those edits on that version. With nothing typed,
 * the form follows the item as it changes.
 */
function FixForm({
  personId,
  documentId,
  item,
  close,
}: {
  personId: string;
  documentId: string;
  item: Item;
  /** None: only its value is asked, where it stands (a value to check). */
  close?: () => void;
}) {
  /** The item as this fix was made on: as opened, or as a refusal showed it. */
  const [base, setBase] = useState(item);
  const [values, setValues] = useState(() => valuesOf(item));
  const [refused, setRefused] = useState<Item | undefined>(undefined);
  const changed = FIELDS.filter(
    ({ id }) => values[id].trim() !== (base.fields[id] ?? ""),
  );
  if (item.version > base.version && changed.length === 0) {
    setBase(item);
    setValues(valuesOf(item));
    setRefused(undefined);
  }
  const save = useMutation({
    mutationFn: () =>
      read(
        DraftItem,
        "POST",
        `${documentPath(personId, documentId)}/items/${encodeURIComponent(item.id)}/fix`,
        {
          version: base.version,
          fields: Object.fromEntries(changed.map(({ id }) => [id, values[id]])),
        },
      ),
    onSuccess: (fixed) => {
      setBase(fixed);
      setRefused(undefined);
      close?.();
    },
    onError: (error) => {
      const current =
        error instanceof ApiError && error.status === 409
          ? Schema.decodeUnknownOption(Schema.Struct({ current: DraftItem }))(
              error.body,
            )
          : undefined;
      if (current?._tag === "Some") {
        const latest = current.value.current;
        setValues((previous) => {
          const next = { ...previous };
          for (const { id } of FIELDS) {
            if (previous[id].trim() === (base.fields[id] ?? "")) {
              next[id] = latest.fields[id] ?? "";
            }
          }
          return next;
        });
        setRefused(latest);
        setBase(latest);
      } else {
        setRefused(undefined);
      }
    },
    onSettled: () =>
      queries.invalidateQueries({ queryKey: ["items", personId, documentId] }),
  });
  const problem = save.error && !refused ? messageOf(save.error) : undefined;
  const saveButton = (
    <Button
      type="submit"
      icon={Check}
      disabled={changed.length === 0}
      busy={save.isPending && "Saving…"}
    >
      {refused ? "Replace fix" : "Save fix"}
    </Button>
  );
  const said = (
    <>
      {refused && (
        <p
          role="alert"
          className="col-span-full rounded-lg bg-side px-2.5 py-1.5 text-ink"
        >
          <b>This result changed in another tab.</b> Its value is now{" "}
          <b>
            {refused.fields.value_text}
            {refused.fields.unit ? ` ${refused.fields.unit}` : ""}
          </b>
          . Your fix wasn't saved. Look at the page, then save it again
          {close && " or cancel"}.
        </p>
      )}
      {problem && (
        <p role="alert" className="col-span-full text-muted">
          {problem}
        </p>
      )}
    </>
  );
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (changed.length > 0) save.mutate();
  };
  if (!close) {
    return (
      <form
        aria-label={`Fix ${item.fields.test_name}`}
        className="flex flex-wrap items-center gap-3"
        onSubmit={submit}
      >
        <input
          aria-label={`${item.fields.test_name} value`}
          value={values.value_text}
          onChange={(event) => {
            setValues({ ...values, value_text: event.target.value });
          }}
          className="h-11 w-28 rounded-[9px] border-[1.5px] border-accent bg-surface px-3 text-[1.375rem] font-semibold tabular-nums"
        />
        <span className="text-[0.9375rem]">{item.fields.unit}</span>
        {item.fields.reference_range && (
          <span className="text-muted">
            Lab range {item.fields.reference_range}
          </span>
        )}
        <span className="ml-auto">{saveButton}</span>
        {said}
      </form>
    );
  }
  return (
    <form
      aria-label={`Fix ${item.fields.test_name}`}
      className="my-1.5 grid grid-cols-2 gap-x-2.5 gap-y-1.5 rounded-[10px] border border-line bg-page p-3 @min-[520px]:grid-cols-4"
      onSubmit={submit}
    >
      {FIELDS.map(({ id, name, wide }) => (
        <label
          key={id}
          className={`flex flex-col gap-0.5 text-xs text-muted ${wide ? "col-span-2" : ""}`}
        >
          {name}
          <input
            value={values[id]}
            onChange={(event) => {
              setValues({ ...values, [id]: event.target.value });
            }}
            className={`rounded-md border bg-surface px-1.5 py-1 text-[0.8125rem] text-ink ${changed.some((c) => c.id === id) ? "border-accent" : "border-line"}`}
          />
        </label>
      ))}
      {said}
      <div className="col-span-full flex items-center gap-2">
        <span className="flex-1 text-xs text-muted">
          {item.quote === null ? "The reader read" : "Drafted as"}{" "}
          <b>{item.original.value_text}</b>
          {item.original.unit ? ` ${item.original.unit}` : ""}. Rufi keeps it
          beside your fix.
        </span>
        <Button icon={X} onClick={close}>
          Cancel
        </Button>
        {saveButton}
      </div>
    </form>
  );
}

/**
 * Puts the words to save this document's results in the chat bar, after
 * what is there, with the document's chip; the page stays, and the person
 * sends them.
 */
function SaveInChat({
  personId,
  document,
  count,
}: {
  personId: string;
  document: DocumentSummary;
  count: number;
}) {
  const box = boxFor(personId);
  const loaded = useStore(box.store, (state) => state.loaded);
  const sending = useStore(box.store, (state) => state.sending);
  const unresolved = useStore(box.store, (state) => state.unresolved);
  const reason = useId();
  const why = sending
    ? "Wait: a message is being sent."
    : unresolved
      ? "Retry the message in the chat first."
      : null;
  return (
    <>
      {why !== null && (
        <span id={reason} className="text-muted">
          {why}
        </span>
      )}
      <Button
        look="main"
        icon={MessageCircle}
        {...ASKS}
        {...(why !== null && { "aria-describedby": reason })}
        disabled={count === 0 || !loaded || sending || unresolved}
        onClick={() => {
          // The document's chip: the core names it and stamps its version
          // when the message is sent.
          askRufi(
            personId,
            [documentChip(document)],
            `${count === 1 ? "Save this result" : `Save these ${String(count)} results`}.`,
          );
        }}
      >
        Save in chat
      </Button>
    </>
  );
}
