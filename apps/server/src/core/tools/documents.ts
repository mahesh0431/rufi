// get_documents: the active person's documents, read only. No document: the
// list, newest first. A document: its pages, its add and its drafts. A
// document and a page: that page as the AI sees it (the image first, then
// the reader's copy and the PDF's own text when it has some), from the same
// page service the reader uses. A document and copies: the reader's copies
// of its add's pages, for sorting (sort_documents). Lists come in parts with
// a continuation, so a read can always be finished. The person is Rufi's
// choice; the AI names only a document of theirs and a page.
import type { DraftItem } from "@rufi/contracts/documents";
import { Schema } from "effect";
import { DELETED_DOCUMENT, ranges } from "../documents/naming.ts";
import { readerValues } from "../documents/items.ts";
import { readings, type ReadingStatus } from "../documents/reading.ts";
import { SaveReadingInput } from "../documents/save-reading.ts";
import {
  addOf,
  documentsOf,
  notSorted,
  pagesOf,
  placesOf,
  SortInput,
  unsorted,
} from "../documents/sorting.ts";
import { defineTool, Refusal, WithImage } from "./registry.ts";

type Fields = DraftItem["fields"];

/** A document's reading as the AI sees it: its status, its agent while one reads it, and why its latest reading ended. */
const shownStatus = (status: ReadingStatus | undefined) => ({
  ...(status?.agent != null && { agent: status.agent }),
  status: status?.status ?? "not_read",
  ...(status?.ended != null && { ended: status.ended }),
});

/** Documents, pages or draft items in one answer at most; the description says the same. */
const PART = { documents: 50, pages: 100, items: 100, copies: 20 };

const Input = Schema.Struct({
  document: Schema.optionalKey(
    Schema.String.annotate({ description: "Document id; omit for list." }),
  ),
  page: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      description: "Page number (returns image, copy, and PDF text).",
    }),
  ),
  full_size: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true with document+page for full-resolution image (high cost; only if unreadable at normal size).",
    }),
  ),
  copies: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "true with document for reader copies of its add's pages.",
    }),
  ),
  after: Schema.optionalKey(
    Schema.String.annotate({ description: "`next` cursor to continue." }),
  ),
});

export const getDocuments = defineTool({
  name: "get_documents",
  description: `Reads the active person's documents (read only; Rufi chooses the person).
- No args: newest-first list with status (not_read|reading|done), ended reason (not_started|no_save|stopped|failed|agent_lost), sorting state, files/pages.
- document: metadata, version, add siblings/unsorted pages, pages, and draft items (unsaved — never treat as saved record; fixed_by_user/drafted show user edits; out_of_date marks stale copies).
- document + page: page image first (authoritative over PDF text), reader copy, and PDF text if any; add full_size:true only when print is too small.
- document + copies:true: reader Markdown copies with unclear marks (2[3?], [unclear:...], ~~struck~~, [handwritten:...]) and reading versions.
Caps: ${String(PART.documents)} docs, ${String(PART.pages)} pages, ${String(PART.items)} items, ${String(PART.copies)} copies; pass \`next\` as \`after\`.`,
  input: Input,
  callers: "model",
  readOnly: true,
  destructive: false,
  activitySummary: true,
  examples: [
    {},
    { document: "01a12345-0000-7000-8000-000000000000" },
    {
      document: "01a12345-0000-7000-8000-000000000000",
      page: 1,
    },
    {
      document: "01a12345-0000-7000-8000-000000000000",
      page: 1,
      full_size: true,
    },
    { document: "01a12345-0000-7000-8000-000000000000", copies: true },
  ],
  run: async (input, { store, personId, pages }) => {
    if (!store) return { note: "Rufi has no documents yet." };
    if (personId === undefined) {
      throw new Refusal(
        "No person is chosen in Rufi, so documents can't be read. Ask the user which person they mean.",
      );
    }
    const db = store.query;
    if (input.document === undefined) {
      if (input.page !== undefined) {
        throw new Refusal("A page needs its document: give document too.");
      }
      let query = db
        .selectFrom("documents")
        .select(["id", "added_at", "kind", "date"])
        .where("person_id", "=", personId)
        .where("deleted_at", "is", null)
        .where("sent_at", "is not", null);
      if (input.after !== undefined) {
        const last = await db
          .selectFrom("documents")
          .select(["added_at", "id"])
          .where("person_id", "=", personId)
          .where("id", "=", input.after)
          .executeTakeFirst();
        if (!last) throw new Refusal("That `after` isn't from this list.");
        query = query.where((eb) =>
          eb.or([
            eb("added_at", "<", last.added_at),
            eb.and([
              eb("added_at", "=", last.added_at),
              eb("id", "<", last.id),
            ]),
          ]),
        );
      }
      const rows = await query
        .orderBy("added_at", "desc")
        .orderBy("id", "desc")
        .limit(PART.documents + 1)
        .execute();
      const part = rows.slice(0, PART.documents);
      const files = await db
        .selectFrom("document_pages")
        .select(["document_id", "file_name"])
        .select((eb) => eb.fn.countAll<number>().as("pages"))
        .where("person_id", "=", personId)
        .where(
          "document_id",
          "in",
          part.length > 0 ? part.map((d) => d.id) : [""],
        )
        .groupBy(["document_id", "file_id", "file_name"])
        .orderBy("document_id")
        .orderBy((eb) => eb.fn.min("position"))
        .execute();
      const statuses = await readings(store).statuses(personId);
      const waiting = await unsorted(db, personId);
      const places = await placesOf(db, personId);
      return {
        documents: part.map((d) => ({
          id: d.id,
          added_at: d.added_at,
          kind: d.kind,
          date: d.date,
          ...shownStatus(statuses.get(d.id)),
          ...(waiting.has(d.id) && { sorting: "not sorted yet" }),
          ...(places.get(d.id)?.words && { pages: places.get(d.id)?.words }),
          files: files
            .filter((f) => f.document_id === d.id)
            .map((f) => ({ name: f.file_name, pages: f.pages })),
        })),
        ...(rows.length > PART.documents && { next: part.at(-1)?.id }),
      };
    }

    const document = await db
      .selectFrom("documents")
      .select([
        "id",
        "added_at",
        "kind",
        "date",
        "issuer",
        "report_number",
        "version",
        "deleted_at",
      ])
      .where("person_id", "=", personId)
      .where("id", "=", input.document)
      // Unsent, it waits in the chat box: not the AI's yet.
      .where("sent_at", "is not", null)
      .executeTakeFirst();
    if (document?.deleted_at != null) {
      throw new Refusal(
        `The user deleted this document from Rufi: its pages and draft items are gone. ${DELETED_DOCUMENT}`,
      );
    }
    if (!document) {
      throw new Refusal(
        "There is no such document for this person: read the list for its id.",
      );
    }

    if (input.page !== undefined) {
      if (!pages) throw new Refusal("Rufi can't show pages here.");
      const full = input.full_size === true;
      const view = await pages.page(personId, document.id, input.page, full);
      if (!view) {
        const count = await pages.count(personId, document.id);
        throw new Refusal(
          `This document has no page ${String(input.page)}; its pages are 1–${String(count)}.`,
        );
      }
      const copy = (await pagesOf(db, personId, [document.id])).find(
        (p) => p.position === input.page,
      )?.copy;
      const about = {
        document: document.id,
        page: view.position,
        of: view.pages,
        file: view.fileName,
        ...(copy && {
          copy: copy.text,
          reading: copy.version,
          ...(copy.outcome !== "read" && { copied_as: copy.outcome }),
        }),
      };
      if (!view.ok) {
        return {
          ...about,
          image: "This page couldn't be prepared, so there is no image.",
        };
      }
      return new WithImage(
        { ...about, ...(view.text !== undefined && { text: view.text }) },
        { ...view.image, full },
      );
    }

    // The reader's copies of the add's pages, in parts: "copies:N".
    const add = await addOf(db, personId, document.id);
    const siblings = add ? await documentsOf(db, personId, add.id) : [];
    const addPages = await pagesOf(
      db,
      personId,
      siblings.map((d) => d.id),
      input.copies === true,
    );
    if (input.copies === true) {
      if (input.after !== undefined && !/^copies:\d{1,9}$/.test(input.after)) {
        throw new Refusal("That `after` isn't from these copies.");
      }
      const from = input.after === undefined ? 0 : Number(input.after.slice(7));
      const shown = addPages
        .filter((p) => p.position > from)
        .slice(0, PART.copies);
      const more = addPages.some(
        (p) => p.position > (shown.at(-1)?.position ?? from),
      );
      return {
        add: add?.id,
        copies: shown.map((p) => ({
          page: p.position,
          document: p.documentId,
          file: p.fileName,
          page_in_file: p.pageInFile,
          ...(p.copy
            ? {
                outcome: p.copy.outcome,
                sorted: p.copy.sorted,
                reading: p.copy.version,
                copy: p.copy.text,
              }
            : { copy: null, note: "The reader has no copy of this page." }),
        })),
        ...(more && {
          next: `copies:${String(shown.at(-1)?.position ?? from)}`,
        }),
      };
    }

    // Pages first, then draft items, each in parts: "pages:N", "items:N".
    const parsed =
      input.after === undefined
        ? ["first", "0"]
        : /^(pages|items):(\d{1,9})$/.exec(input.after)?.slice(1);
    if (!parsed) throw new Refusal("That `after` isn't from this document.");
    const [part, at] = parsed;
    const from = Number(at);
    const status = (await readings(store).statuses(personId)).get(document.id);
    const counted = await db
      .selectFrom("document_extracts")
      .select((eb) => eb.fn.countAll<number>().as("items"))
      .where("person_id", "=", personId)
      .where("document_id", "=", document.id)
      .executeTakeFirstOrThrow();
    const pagesPart = async () => {
      const rows = await db
        .selectFrom("document_pages")
        .select(["position", "file_name", "page_in_file", "state", "state_why"])
        .where("person_id", "=", personId)
        .where("document_id", "=", document.id)
        .where("position", ">", part === "pages" ? from : 0)
        .orderBy("position")
        .limit(PART.pages + 1)
        .execute();
      const shown = rows.slice(0, PART.pages);
      return {
        pages: shown.map((p) => {
          const copy = addPages.find((a) => a.position === p.position)?.copy;
          return {
            page: p.position,
            file: p.file_name,
            page_in_file: p.page_in_file,
            ...(p.state !== null && { state: p.state }),
            ...(p.state_why !== null && { why: p.state_why }),
            ...(copy && { sorted: copy.sorted }),
          };
        }),
        more: rows.length > PART.pages ? shown.at(-1)?.position : undefined,
      };
    };
    const itemsPart = async (offset: number) => {
      const rows = await db
        .selectFrom("document_extracts")
        .select([
          "id",
          "version",
          "page",
          "status",
          "fields",
          "original",
          "unsure",
          "quote",
          "copy_version",
          "kind",
          "saved_as",
          "record_id",
        ])
        .where("person_id", "=", personId)
        .where("document_id", "=", document.id)
        .orderBy("page")
        .orderBy("seq")
        .orderBy("created_at")
        .limit(PART.items + 1)
        .offset(offset)
        .execute();
      const shown = rows.slice(0, PART.items);
      return {
        items: shown
          .filter((d) => d.kind === "result")
          .map((d) => {
            const unsure = JSON.parse(d.unsure) as string[];
            const fields = JSON.parse(d.fields) as Fields;
            const drafted = readerValues(
              fields,
              JSON.parse(d.original) as Fields,
            );
            const copy = addPages.find((p) => p.position === d.page)?.copy;
            return {
              id: d.id,
              kind: d.kind,
              version: d.version,
              page: d.page,
              status: d.status === "pending" ? "not saved" : d.status,
              ...(d.status === "saved" && {
                saved_as: d.saved_as,
                record: d.record_id,
              }),
              ...fields,
              ...(d.quote !== null && { quote: d.quote }),
              ...(Object.keys(drafted).length > 0 && {
                fixed_by_user: true,
                drafted,
              }),
              ...(unsure.length > 0 && { worth_a_look: unsure }),
              ...(d.quote !== null &&
                copy !== undefined &&
                copy.version !== d.copy_version && { out_of_date: true }),
            };
          }),
        extracts: shown
          .filter((d) => d.kind !== "result")
          .map((d) => ({
            id: d.id,
            kind: d.kind,
            version: d.version,
            page: d.page,
            status: d.status,
            fields: JSON.parse(d.fields) as Record<string, unknown>,
            quote: d.quote,
            worth_a_look: JSON.parse(d.unsure) as string[],
            saved_as: d.saved_as,
            record: d.record_id,
            out_of_date:
              addPages.find((p) => p.position === d.page)?.copy?.version !==
              d.copy_version,
          })),
        more: rows.length > PART.items ? offset + PART.items : undefined,
      };
    };
    const waiting = notSorted(addPages);
    const about = {
      id: document.id,
      added_at: document.added_at,
      kind: document.kind,
      date: document.date,
      ...(document.issuer !== null && { lab: document.issuer }),
      ...(document.report_number !== null && {
        report_number: document.report_number,
      }),
      version: document.version,
      ...shownStatus(status),
      ...(status?.status === "reading" && {
        reading: `copied ${String(status.saved)} of ${String(status.of)} pages so far; sort it once the reading has ended`,
      }),
      ...(add &&
        (siblings.length > 1 || waiting.length > 0) && {
          add: {
            id: add.id,
            pages: addPages.length,
            documents: siblings.map((d) => ({
              id: d.id,
              kind: d.kind,
              date: d.date,
              pages: ranges(
                addPages
                  .filter((p) => p.documentId === d.id)
                  .map((p) => p.position),
              ),
            })),
            ...(waiting.length > 0 && {
              not_sorted: ranges(waiting.map((p) => p.position)),
            }),
          },
        }),
      draft_items: counted.items,
    };
    if (part === "items") {
      const items = await itemsPart(from);
      return {
        document: about,
        items: items.items,
        ...(items.extracts.length > 0 && { extracts: items.extracts }),
        ...(items.more !== undefined && {
          next: `items:${String(items.more)}`,
        }),
      };
    }
    const listed = await pagesPart();
    if (part === "pages") {
      return {
        document: about,
        pages: listed.pages,
        next:
          listed.more !== undefined
            ? `pages:${String(listed.more)}`
            : counted.items > PART.items
              ? `items:${String(PART.items)}`
              : undefined,
      };
    }
    const items = await itemsPart(0);
    const next =
      listed.more !== undefined
        ? `pages:${String(listed.more)}`
        : items.more !== undefined
          ? `items:${String(items.more)}`
          : undefined;
    return {
      document: about,
      pages: listed.pages,
      items: items.items,
      ...(items.extracts.length > 0 && { extracts: items.extracts }),
      ...(items.items.length > 0 && {
        note: "These draft items are not saved: they are not the user's record yet.",
      }),
      ...(next !== undefined && { next }),
    };
  },
});

export const sortDocuments = defineTool({
  name: "sort_documents",
  description: `Sorts an add's pages into documents and writes draft lab/measurement items and optional extracts from page copies (see sorting-documents skill). First sort uses the add's id for its first document; omit id to split a new document; omitted pages stay put; pages cited by saved results stay in their document. Replaces untouched drafts on named pages; writes nothing to the health record. For unclear digits ("1[0?]4"), give your reading ("104") and note why in worth_a_look. All or nothing, idempotent.`,
  input: SortInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [
    {
      document: "01a12345-0000-7000-8000-000000000000",
      documents: [
        {
          id: "01a12345-0000-7000-8000-000000000000",
          pages: [1, 2],
          kind: "lab_report",
          date: "2026-05-04",
          lab: "Example Clinic Lab",
          report_number: "EX-100",
        },
        { pages: [3], kind: "prescription", date: "2026-05-10" },
      ],
      drafts: [
        {
          page: 1,
          reading: 1,
          test_name: "Sodium",
          value_text: "139",
          value_number: 139,
          unit: "mmol/L",
          reference_range: "135 – 145",
          date: { label: "Collected", date: "04/05/2026", iso: "2026-05-04" },
          quote: "Sodium | 139 | mmol/L | 135 – 145",
        },
        {
          page: 1,
          reading: 1,
          test_name: "Potassium",
          value_text: "4.2",
          value_number: 4.2,
          unit: "mmol/L",
          date: { label: "Collected", date: "04/05/2026", iso: "2026-05-04" },
          quote: "Potassium | 4.[2?] | mmol/L",
          worth_a_look: "a digit is unclear",
        },
      ],
    },
  ],
  run: async (input, { sort, callId }) => {
    if (!sort || callId === undefined) {
      throw new Refusal("Documents can be sorted only in Rufi's own chat.");
    }
    return sort(input, callId);
  },
});

export const saveReading = defineTool({
  name: "save_reading",
  description: `Saves page copies for a document reading (see reading-documents skill): Markdown as printed with unclear marks, each page once with outcome read, nothing_here (blank), or unreadable (with why + partial copy). Each page gets a new reading version; writes nothing to the health record. All or nothing, idempotent.`,
  input: SaveReadingInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [
    {
      document: "01a12345-0000-7000-8000-000000000000",
      pages: [
        {
          page: 1,
          outcome: "read",
          copy: "# Example Clinic Lab\n\n| Test | Result | Unit |\n| --- | --- | --- |\n| Sodium | 139 | mmol/L |",
        },
        {
          page: 2,
          outcome: "unreadable",
          copy: "| Potassium | 4.[2?] | mmol/L |",
          why: "The lower half is out of focus.",
        },
      ],
    },
  ],
  run: async (input, { saveReading, callId }) => {
    if (!saveReading || callId === undefined) {
      throw new Refusal("A reading can be saved only in Rufi's own chat.");
    }
    return saveReading(input, callId);
  },
});
