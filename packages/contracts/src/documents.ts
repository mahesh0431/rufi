// What the Documents page gets from Rufi's local API.
import { Schema } from "effect";

export const MediaType = Schema.Literals([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
  "image/heif",
]);
export type MediaType = typeof MediaType.Type;

export const DocumentKind = Schema.Literals([
  "lab_report",
  "prescription",
  "letter",
  "discharge_summary",
  "imaging",
  "referral",
  "bill",
  "other",
]);
export type DocumentKind = typeof DocumentKind.Type;

/** One original file of a document: a PDF, or one photo. */
export const DocumentFile = Schema.Struct({
  /** The sha256 of its bytes. */
  id: Schema.String,
  /** Its name as it was added. */
  name: Schema.String,
  mediaType: MediaType,
  /** A PDF's pages; a photo is one. */
  pages: Schema.Int,
});
export type DocumentFile = typeof DocumentFile.Type;

export const DocumentSummary = Schema.Struct({
  id: Schema.String,
  addedAt: Schema.String,
  title: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  packet: Schema.optionalKey(Schema.String),
  /** As Rufi AI sorted it; null until then. */
  kind: Schema.NullOr(DocumentKind),
  /** The document's date as Rufi AI sorted it, at its precision; null until then. */
  date: Schema.NullOr(Schema.String),
  /** A report's lab or clinic, as printed, as Rufi AI sorted it. */
  lab: Schema.NullOr(Schema.String),
  /** Its pages in what the person added, when it is part of it: split by Rufi AI. */
  place: Schema.NullOr(
    Schema.Struct({ pages: Schema.Array(Schema.Int), of: Schema.Int }),
  ),
  /**
   * Its pages wait for Rufi AI to sort them: in the chat, when the person
   * asks (Ask Rufi).
   */
  notSorted: Schema.Boolean,
  /**
   * not_read: no reading of it saved (none started, or its reader stopped
   * before it saved any of its pages); Retry puts it in the chat. reading:
   * a reader Rufi AI gave it to, or one that reader started, is at work and
   * its pages aren't all saved. done: its latest reading saved pages (any
   * it didn't weren't looked at).
   */
  status: Schema.Literals(["not_read", "reading", "done"]),
  /** The document's status in words for the list, e.g. "Not saved · 2 results". */
  statusLabel: Schema.String,
  /** Retry, through the chat, would read something: not read yet, or a reading that can. */
  canRetry: Schema.Boolean,
  /** The agent reading it, by its id, while one is; null otherwise. */
  reader: Schema.NullOr(Schema.String),
  /** The latest reading: pages saved of those it reads, and its drafts. */
  reading: Schema.NullOr(
    Schema.Struct({
      saved: Schema.Int,
      of: Schema.Int,
      /** Current values not saved or dismissed yet. */
      results: Schema.Int,
      /** Of those, the ones marked unsure. */
      toCheck: Schema.Int,
      /** Any draft item waits. */
      hasPending: Schema.Boolean,
      /** Draft items saved to the record, and set aside. */
      itemsSaved: Schema.Int,
      itemsSetAside: Schema.Int,
      /** Retry, through the chat, would read something: a failed reading, or failed pages. */
      canRetry: Schema.Boolean,
    }),
  ),
  /** In page order. */
  files: Schema.Array(DocumentFile),
});
export type DocumentSummary = typeof DocumentSummary.Type;

/** A person's documents, newest first. */
export const Documents = Schema.Struct({
  documents: Schema.Array(DocumentSummary),
});

/** A file of an add that was the same content as one already added. */
const AlreadyAdded = Schema.Struct({
  name: Schema.String,
  documentId: Schema.String,
});

/** What an add did: the new documents, and the files already there. */
export const Added = Schema.Struct({
  added: Schema.Array(Schema.String),
  already: Schema.Array(AlreadyAdded),
});
export type Added = typeof Added.Type;

const PrintedDate = Schema.Struct({
  label: Schema.String,
  date: Schema.String,
});

/** A document's reading as Open shows it: the reader's work, read only. */
export const ReadingView = Schema.Struct({
  name: Schema.String,
  status: Schema.Literals(["not_read", "reading", "done"]),
  saved: Schema.Int,
  of: Schema.Int,
  runAt: Schema.NullOr(Schema.String),
  pages: Schema.Array(
    Schema.Struct({
      position: Schema.Int,
      /** Once a reading that read it ended; null while it waits. */
      state: Schema.NullOr(
        Schema.Literals([
          "read",
          "nothing_here",
          "unreadable",
          "not_looked_at",
        ]),
      ),
      why: Schema.NullOr(Schema.String),
      /** The reader's copy of the page, as Markdown, as printed, with its marks. */
      copy: Schema.NullOr(Schema.String),
    }),
  ),
});
export type ReadingView = typeof ReadingView.Type;

/** A draft item's printed fields that a fix can change, and their limits. */
export const FIXABLE = {
  test_name: 200,
  value_text: 100,
  unit: 200,
  reference_range: 200,
  flag_text: 200,
  context_text: 200,
} as const;
export type Fixable = keyof typeof FIXABLE;

/** A lab result's fields on a draft item, as printed. */
const DraftFields = Schema.Struct({
  test_name: Schema.String,
  value_text: Schema.String,
  comparator: Schema.optionalKey(Schema.String),
  value_number: Schema.optionalKey(Schema.Number),
  unit: Schema.optionalKey(Schema.String),
  reference_range: Schema.optionalKey(Schema.String),
  flag_text: Schema.optionalKey(Schema.String),
  context_text: Schema.optionalKey(Schema.String),
  date: Schema.optionalKey(PrintedDate),
});

/** What Rufi AI drafted and the person hasn't saved yet: never the record. */
export const DraftItem = Schema.Struct({
  id: Schema.String,
  /** Rises with each fix; a fix names the version it was made on. */
  version: Schema.Int,
  page: Schema.Int,
  status: Schema.Literals(["pending", "saved", "dismissed"]),
  /** The fields now: as drafted, or the person's fix. */
  fields: DraftFields,
  /** The fields as drafted, never changed. */
  original: DraftFields,
  /** Why it is worth a look: Rufi AI's reason. */
  unsure: Schema.Array(Schema.String),
  /** The words it came from, as the reader copied them. */
  quote: Schema.NullOr(Schema.String),
  /** Where they are on the page: [x, y, width, height], each 0 to 1 from the top left. */
  bbox: Schema.optionalKey(Schema.Array(Schema.Number)),
  /** Its page was read again since it was drafted: it can't be saved. */
  outOfDate: Schema.Boolean,
});
export type DraftItem = typeof DraftItem.Type;

/** A document's pages and draft items, for the document page. */
export const DocumentItems = Schema.Struct({
  pages: Schema.Array(
    Schema.Struct({
      position: Schema.Int,
      /** Once a reading that read it ended; null while it waits. */
      state: Schema.NullOr(
        Schema.Literals([
          "read",
          "nothing_here",
          "unreadable",
          "not_looked_at",
        ]),
      ),
      why: Schema.NullOr(Schema.String),
    }),
  ),
  /** In page order, then as on the page. */
  items: Schema.Array(DraftItem),
  extracts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        kind: Schema.String,
        version: Schema.Int,
        page: Schema.Int,
        status: Schema.String,
        fields: Schema.Record(Schema.String, Schema.Unknown),
        original: Schema.Record(Schema.String, Schema.Unknown),
        unsure: Schema.Array(Schema.String),
        quote: Schema.NullOr(Schema.String),
        bbox: Schema.optionalKey(Schema.Array(Schema.Number)),
        outOfDate: Schema.Boolean,
      }),
    ),
  ),
  /** The visits that cite one of its pages now: Saved as. */
  savedAs: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String }),
  ),
});
export type DocumentItems = typeof DocumentItems.Type;

const fixed = (field: Fixable) =>
  Schema.optionalKey(Schema.String.check(Schema.isMaxLength(FIXABLE[field])));

/** A fix: the item's version it was made on, and the fields it changes. */
export const FixItem = Schema.Struct({
  version: Schema.Int,
  fields: Schema.Struct({
    test_name: fixed("test_name"),
    value_text: fixed("value_text"),
    unit: fixed("unit"),
    reference_range: fixed("reference_range"),
    flag_text: fixed("flag_text"),
    context_text: fixed("context_text"),
  }),
});
export type FixItem = typeof FixItem.Type;

/**
 * What deleting a document would do (docs/help/documents.md), for its
 * preview. A document with saved results that aren't removed can't be
 * deleted until they are removed, or the document taken off them, in the
 * chat. `version` names this preview: a delete made on another refuses.
 */
export const DeletePreview = Schema.Struct({
  name: Schema.String,
  /** Its files in page order, each with its pages. */
  files: Schema.Array(
    Schema.Struct({ name: Schema.String, pages: Schema.Int }),
  ),
  /** Its pages in what the person added ("pages 3–4 of 5"), when it is part of it. */
  place: Schema.NullOr(Schema.String),
  /** The other documents that use its files: the files stay while they do. */
  others: Schema.Int,
  /** Readings that wait or run: the delete stops them. */
  readings: Schema.Int,
  /** Draft items not saved yet. */
  unsaved: Schema.Int,
  /**
   * Saved records that come from it and aren't removed: the person chooses
   * whether they stay or go with it.
   */
  saved: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      id: Schema.String,
      /** "HbA1c 6.8 %". */
      label: Schema.String,
      /** Its date as shown, when it has one. */
      date: Schema.NullOr(Schema.String),
      /** An amended result replaced it; it comes back if that one is removed. */
      replaced: Schema.Boolean,
    }),
  ),
  version: Schema.String,
});
export type DeletePreview = typeof DeletePreview.Type;

/**
 * A delete, made on the preview `version`. With saved records from it, the
 * person's choice: they stay (`keep`), or the AI goes through them with the
 * person to remove them (`remove`).
 */
export const DeleteDocument = Schema.Struct({
  version: Schema.String,
  saved: Schema.optionalKey(Schema.Literals(["keep", "remove"])),
});
export type DeleteDocument = typeof DeleteDocument.Type;
