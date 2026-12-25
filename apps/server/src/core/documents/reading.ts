// Reading state belongs to the document and its pages. Every change settles
// the document in the transaction that made it.
import type { Chip } from "@rufi/contracts";
import type { Transaction } from "kysely";
import type { Store } from "../store/database.ts";
import type { Tables } from "../store/tables.ts";
import type { EndedWhy } from "./jobs.ts";
import { documentName, ranges } from "./naming.ts";
/** A document's reading, as the Documents page and get_documents show it. */
export interface ReadingStatus {
  status: "reading" | "done" | "not_read";
  /** Why its latest reading ended, when it did and none is working: also when an earlier reading is the one shown. */
  ended: EndedWhy | null;
  /** The agent reading it, while one is. */
  agent: string | null;
  saved: number;
  of: number;
  results: number;
  hasPending: boolean;
  toCheck: number;
  itemsSaved: number;
  itemsSetAside: number;
  canRetry: boolean;
}

type Trx = Transaction<Tables>;

/** A deleted document keeps its identity, never its descriptive fields. */
export const clearedDocumentFields = {
  title: null,
  summary: null,
  reading_ended: null,
  kind: null,
  date: null,
  issuer: null,
  report_number: null,
};

export async function settle(trx: Trx, personId: string, documentId: string) {
  const pages = await trx
    .selectFrom("document_pages")
    .select(["state", "reading_by", "copied_at", "sorted_at"])
    .where("person_id", "=", personId)
    .where("document_id", "=", documentId)
    .execute();
  const extraction_state = pages.some((p) => p.reading_by !== null)
    ? "reading"
    : pages.some(
          (p) =>
            p.copied_at !== null &&
            p.sorted_at === null &&
            p.state !== "unreadable",
        )
      ? "read"
      : pages.length > 0 && pages.every((p) => p.state === "unreadable")
        ? "failed"
        : !pages.some((p) => p.copied_at !== null)
          ? "pending"
          : "sorted";
  await trx
    .updateTable("documents")
    .set({ extraction_state })
    .where("person_id", "=", personId)
    .where("id", "=", documentId)
    .execute();
}

function statusOf(state: string): ReadingStatus["status"] {
  return state === "reading"
    ? "reading"
    : state === "pending"
      ? "not_read"
      : "done";
}
type Plan = { targets: number[] } | undefined;

/** Why a reading Rufi stopped in the middle failed, for the person. */
export const CLOSED_WHILE_READING = "Rufi closed while reading";

export function readings(store: Store) {
  const db = store.query;
  const listeners = new Map<string, Set<() => void>>();

  /** Tells the person's screens that their readings changed. */
  const changed = (personId: string) => {
    for (const listener of listeners.get(personId) ?? []) listener();
  };

  /** What the document's reading needs when a message sends it. */
  const planOf = async (
    trx: Trx | Store["query"],
    personId: string,
    documentId: string,
    again: boolean,
  ): Promise<Plan> => {
    const live = await trx
      .selectFrom("documents")
      .select(["id", "extraction_state", "reading_ended"])
      .where("person_id", "=", personId)
      .where("id", "=", documentId)
      .where("deleted_at", "is", null)
      .executeTakeFirst();
    if (!live) return undefined;
    if (
      live.extraction_state === "reading" ||
      (!again &&
        live.extraction_state !== "pending" &&
        live.reading_ended === null)
    )
      return undefined;
    const failed = (
      await trx
        .selectFrom("document_pages")
        .select("position")
        .where("person_id", "=", personId)
        .where("document_id", "=", documentId)
        // A page no reading finished has no state.
        .where((eb) =>
          eb.or([
            eb("state", "in", ["unreadable", "not_looked_at"]),
            eb("state", "is", null),
          ]),
        )
        .orderBy("position")
        .execute()
    ).map((p) => p.position);
    return failed.length === 0 ? undefined : { targets: failed };
  };

  return {
    changed,

    /** Listens to one person's readings; returns the way to stop. */
    subscribe: (personId: string, listener: () => void) => {
      let set = listeners.get(personId);
      if (!set) listeners.set(personId, (set = new Set()));
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },

    /**
     * Rufi's note for the AI on the documents among a message's chips that
     * aren't read: each one's pages to read (every page of one never read,
     * and, after a reading that ended or with Retry, the pages that couldn't
     * be read or weren't looked at). Undefined when all are read or a
     * reading of it is working. Writes nothing.
     */
    toRead: async (
      personId: string,
      chips: readonly Chip[],
    ): Promise<string | undefined> => {
      const lines: string[] = [];
      for (const { ref } of chips) {
        if (ref.type !== "document") continue;
        const again = ref.readAgain === true;
        const plan = await planOf(db, personId, ref.id, again);
        if (plan === undefined) continue;
        const pages = await db
          .selectFrom("document_pages")
          .select(["position", "file_name"])
          .where("person_id", "=", personId)
          .where("document_id", "=", ref.id)
          .orderBy("position")
          .execute();
        const name = documentName(pages.map((p) => p.file_name));
        const of = `of ${String(pages.length)}`;
        if (plan.targets.length === pages.length) {
          lines.push(
            `- ${name} (document ${ref.id}): ${pages.length === 1 ? "its page" : `all ${String(pages.length)} pages`}`,
          );
        } else {
          lines.push(
            `- ${name} (document ${ref.id}): pages ${ranges(plan.targets)} ${of} again, which couldn't be read or weren't looked at`,
          );
        }
      }
      if (lines.length === 0) return undefined;
      return [
        "Files the user sent that aren't read yet: these pages are read before they are sorted (the sorting-documents skill).",
        ...lines,
      ].join("\n");
    },

    statuses: async (personId: string) => {
      const documents = await db
        .selectFrom("documents")
        .select(["id", "extraction_state", "reading_ended"])
        .where("person_id", "=", personId)
        .where("deleted_at", "is", null)
        .execute();
      const pages = Map.groupBy(
        await db
          .selectFrom("document_pages")
          .select(["document_id", "state", "reading_by", "copied_at"])
          .where("person_id", "=", personId)
          .execute(),
        (p) => p.document_id,
      );
      const extracts = Map.groupBy(
        await db
          .selectFrom("document_extracts")
          .select(["document_id", "kind", "status", "unsure"])
          .where("person_id", "=", personId)
          .execute(),
        (e) => e.document_id,
      );
      const statuses = new Map<string, ReadingStatus>();
      for (const d of documents) {
        const mine = pages.get(d.id) ?? [];
        if (
          d.extraction_state === "pending" &&
          !d.reading_ended &&
          mine.every((p) => !p.state)
        )
          continue;
        const drafts = extracts.get(d.id) ?? [];
        const pending = drafts.filter((e) => e.status === "pending");
        const labs = pending.filter((e) => e.kind === "result");
        statuses.set(d.id, {
          status: statusOf(d.extraction_state),
          ended: d.reading_ended as EndedWhy | null,
          agent: mine.find((p) => p.reading_by)?.reading_by ?? null,
          saved: mine.filter((p) => p.copied_at).length,
          of: mine.length,
          results: labs.length,
          toCheck: labs.filter((e) => e.unsure !== "[]").length,
          hasPending: pending.length > 0,
          itemsSaved: drafts.filter((e) => e.status === "saved").length,
          itemsSetAside: drafts.filter((e) => e.status === "dismissed").length,
          canRetry:
            d.extraction_state !== "reading" &&
            mine.some((p) => !p.copied_at || p.state === "unreadable"),
        });
      }
      return statuses;
    },
    view: async (personId: string, documentId: string) => {
      const document = await db
        .selectFrom("documents")
        .select("extraction_state")
        .where("person_id", "=", personId)
        .where("id", "=", documentId)
        .where("deleted_at", "is", null)
        .executeTakeFirst();
      if (!document) return undefined;
      const pages = await db
        .selectFrom("document_pages")
        .select([
          "position",
          "file_name",
          "state",
          "state_why",
          "copy_markdown",
          "reading_since",
        ])
        .where("person_id", "=", personId)
        .where("document_id", "=", documentId)
        .orderBy("position")
        .execute();
      return {
        name: documentName(pages.map((p) => p.file_name)),
        status: statusOf(document.extraction_state),
        saved: pages.filter((p) => p.copy_markdown !== null).length,
        of: pages.length,
        runAt: pages.find((p) => p.reading_since)?.reading_since ?? null,
        pages: pages.map((p) => ({
          position: p.position,
          state: p.state,
          why: p.state_why,
          copy: p.copy_markdown,
        })),
      };
    },
  };
}
export type Readings = ReturnType<typeof readings>;
