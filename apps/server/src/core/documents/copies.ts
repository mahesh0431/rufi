// A fresh copy replaces the previous text and invalidates its extracts.
import { Schema } from "effect";
import type { Transaction } from "kysely";
import type { Tables } from "../store/tables.ts";
import { Refusal } from "../tools/registry.ts";

/** What the reader saves for a page: how the copy went, and the copy. */
export const PageCopy = {
  outcome: Schema.Literals(["read", "nothing_here", "unreadable"]),
  copy: Schema.String.check(Schema.isMaxLength(100_000)).annotate({
    description:
      "Markdown copy as printed (HTML tables allowed for merged cells) with unclear marks.",
  }),
  why: Schema.optionalKey(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(300),
    ).annotate({ description: "Reason when unreadable." }),
  ),
};

export interface SavedCopy {
  outcome: "read" | "nothing_here" | "unreadable";
  copy: string;
  why?: string;
}

export async function writeCopy(
  trx: Transaction<Tables>,
  personId: string,
  documentId: string,
  position: number,
  saved: SavedCopy,
  at: string,
) {
  const page = await trx
    .updateTable("document_pages")
    .set((eb) => ({
      state: saved.outcome,
      state_why: saved.why ?? null,
      copy_markdown: saved.copy,
      copy_version: eb("copy_version", "+", 1),
      copied_at: at,
      sorted_at: null,
      reading_by: null,
      reading_since: null,
    }))
    .where("person_id", "=", personId)
    .where("document_id", "=", documentId)
    .where("position", "=", position)
    .where("file_id", "is not", null)
    .returning("copy_version")
    .executeTakeFirst();
  if (!page)
    throw new Refusal(`This document has no page ${String(position)}.`);
  return page.copy_version;
}
