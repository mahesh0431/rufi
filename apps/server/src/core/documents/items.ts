// A document's draft items as the document page shows them, and the person's
// fixes. A fix changes the item's fields only: the reader's fields stay as
// they came (original), the item's version rises, and so does the
// document's. A fixed value is kept as typed, without a number: Rufi AI
// gives its number when it saves the item (record/items.ts). A fix names
// the version it was made on, so a fix from a tab that holds an older
// version is refused with the item as it is now. Saved and dismissed items
// can't be fixed. Nothing here writes the record.
import {
  FIXABLE,
  type DocumentItems,
  type DraftItem,
  type Fixable,
  type FixItem,
} from "@rufi/contracts/documents";
import type { Store } from "../store/database.ts";
import { visitWords } from "../record/kinds.ts";
import { Refusal } from "../tools/registry.ts";
import { pagesOf } from "./sorting.ts";

/** A fix made on an older version: the item as it is now. */
export class StaleFix extends Error {
  readonly current: DraftItem;
  constructor(current: DraftItem) {
    super("This result changed in another tab. Your fix wasn't saved.");
    this.current = current;
  }
}

type Fields = DraftItem["fields"];

/**
 * What the reader read in each field the person fixed (null where it read
 * nothing); empty when the item is as the reader read it.
 */
export function readerValues(
  fields: Fields,
  original: Fields,
): Partial<Record<Fixable, string | null>> {
  return Object.fromEntries(
    (Object.keys(FIXABLE) as Fixable[])
      .filter((field) => fields[field] !== original[field])
      .map((field) => [field, original[field] ?? null]),
  );
}

/** The fields every lab result has: a fix can't empty them. */
const REQUIRED: readonly Fixable[] = ["test_name", "value_text"];

const itemOf = (
  row: {
    id: string;
    version: number;
    page: number;
    status: string;
    fields: string;
    original: string;
    unsure: string;
    quote: string | null;
    bbox: string | null;
    copy_version: number;
  },
  /** Each page's current copy's reading: a draft from another is out of date. */
  copied: ReadonlyMap<number, number>,
): DraftItem => {
  const { unsure: _reader, ...original } = JSON.parse(
    row.original,
  ) as Fields & {
    unsure?: string;
  };
  return {
    id: row.id,
    version: row.version,
    page: row.page,
    status: row.status as DraftItem["status"],
    fields: JSON.parse(row.fields) as Fields,
    original,
    unsure: JSON.parse(row.unsure) as string[],
    quote: row.quote,
    ...(row.bbox !== null && { bbox: JSON.parse(row.bbox) as number[] }),
    outOfDate:
      copied.has(row.page) && copied.get(row.page) !== row.copy_version,
  };
};

/** Each of the document's pages' current copy's reading, by position. */
const copiesOf = async (
  db: Parameters<typeof pagesOf>[0],
  personId: string,
  documentId: string,
) =>
  new Map(
    (await pagesOf(db, personId, [documentId], false)).flatMap((p) =>
      p.copy ? [[p.position, p.copy.version] as const] : [],
    ),
  );

export function draftItems(
  store: Store,
  /** Tells the person's screens that their documents changed. */
  changed: (personId: string) => void,
) {
  const db = store.query;
  const columns = [
    "id",
    "version",
    "page",
    "status",
    "fields",
    "original",
    "unsure",
    "quote",
    "bbox",
    "copy_version",
    "kind",
  ] as const;

  return {
    /** The person's document's pages and draft items; undefined when it isn't theirs. */
    view: async (
      personId: string,
      documentId: string,
    ): Promise<DocumentItems | undefined> => {
      const pages = await db
        .selectFrom("document_pages as p")
        .innerJoin("documents as d", (join) =>
          join
            .onRef("d.person_id", "=", "p.person_id")
            .onRef("d.id", "=", "p.document_id"),
        )
        .select(["p.position", "p.state", "p.state_why"])
        .where("p.person_id", "=", personId)
        .where("p.document_id", "=", documentId)
        .where("d.deleted_at", "is", null)
        .orderBy("p.position")
        .execute();
      if (pages.length === 0) return undefined;
      const copied = await copiesOf(db, personId, documentId);
      const items = await db
        .selectFrom("document_extracts")
        .select(columns)
        .where("person_id", "=", personId)
        .where("document_id", "=", documentId)
        .orderBy("page")
        .orderBy("seq")
        .orderBy("created_at")
        .execute();
      return {
        pages: pages.map((p) => ({
          position: p.position,
          state: p.state as DocumentItems["pages"][number]["state"],
          why: p.state_why,
        })),
        items: items
          .filter((item) => item.kind === "result")
          .map((item) => itemOf(item, copied)),
        extracts: items
          .filter((item) => item.kind !== "result")
          .map((item) => ({
            ...itemOf(item, copied),
            kind: item.kind,
            fields: JSON.parse(item.fields) as Record<string, unknown>,
            original: JSON.parse(item.original) as Record<string, unknown>,
          })),
        // Saved as: each visit that cites one of its pages now. A list of
        // links, not a sign the paper is done.
        savedAs: (
          await db
            .selectFrom("record_sources as s")
            .innerJoin("visits as v", (join) =>
              join
                .onRef("v.person_id", "=", "s.person_id")
                .onRef("v.id", "=", "s.record_id"),
            )
            .selectAll("v")
            .distinct()
            .where("s.person_id", "=", personId)
            .where("s.kind", "=", "visit")
            .where("s.document_id", "=", documentId)
            .where("s.removed_by", "is", null)
            .where("v.removed", "=", 0)
            .orderBy("v.date", "desc")
            .execute()
        ).map((visit) => ({ id: visit.id, label: visitWords(visit) })),
      };
    },

    /**
     * The person's fix of one item, made on `version`: the changed fields,
     * an empty optional field left out. Refused when the item isn't pending
     * (Refusal) or its version is newer (StaleFix); undefined when there is
     * no such item of theirs.
     */
    fix: async (
      personId: string,
      documentId: string,
      itemId: string,
      fix: FixItem,
    ): Promise<DraftItem | undefined> => {
      const done = await db.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom("document_extracts")
          .select(columns)
          .where("person_id", "=", personId)
          .where("document_id", "=", documentId)
          .where("id", "=", itemId)
          .where("kind", "=", "result")
          .executeTakeFirst();
        if (!row) return undefined;
        const item = itemOf(row, await copiesOf(trx, personId, documentId));
        if (item.status !== "pending") {
          throw new Refusal(
            `This result is already ${item.status === "saved" ? "saved" : "dismissed"}, so it can't be fixed here.`,
          );
        }
        if (item.version !== fix.version) throw new StaleFix(item);
        const given = new Map(
          Object.entries(fix.fields).map(([field, value]) => [
            field as Fixable,
            value.trim(),
          ]),
        );
        if (REQUIRED.some((field) => given.get(field) === "")) {
          throw new Refusal("A result needs its test name and value.");
        }
        if (
          [...given].every(
            ([field, value]) => (item.fields[field] ?? "") === value,
          )
        ) {
          return { item, changed: false };
        }
        // The number goes with the value it was drafted for: a fixed value
        // has none until Rufi AI saves it, and the value set back to the
        // drafted one gets the drafted number back.
        const value = given.get("value_text");
        const renumber =
          value !== undefined && value !== item.fields.value_text;
        const drafted =
          renumber && value === item.original.value_text
            ? {
                ...(item.original.comparator !== undefined && {
                  comparator: item.original.comparator,
                }),
                ...(item.original.value_number !== undefined && {
                  value_number: item.original.value_number,
                }),
              }
            : {};
        const fields = {
          ...Object.fromEntries(
            Object.entries(item.fields).filter(
              ([field]) =>
                !given.has(field as Fixable) &&
                !(
                  renumber &&
                  (field === "comparator" || field === "value_number")
                ),
            ),
          ),
          ...Object.fromEntries([...given].filter(([, text]) => text !== "")),
          ...drafted,
        } as Fields;
        await trx
          .updateTable("document_extracts")
          .set({ fields: JSON.stringify(fields), version: item.version + 1 })
          .where("person_id", "=", personId)
          .where("id", "=", itemId)
          .where("kind", "=", "result")
          .where("version", "=", item.version)
          .execute();
        await trx
          .updateTable("documents")
          .set((eb) => ({ version: eb("version", "+", 1) }))
          .where("person_id", "=", personId)
          .where("id", "=", documentId)
          .execute();
        return {
          item: {
            ...item,
            fields,
            version: item.version + 1,
          },
          changed: true,
        };
      });
      if (done?.changed) changed(personId);
      return done?.item;
    },
  };
}

export type DraftItems = ReturnType<typeof draftItems>;
