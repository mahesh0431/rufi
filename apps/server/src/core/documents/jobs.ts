// An agent holds a page until it saves a copy or its whole branch stops.
import { Schema } from "effect";
import type { Kysely, Transaction } from "kysely";
import { sql } from "kysely";
import type { Tables } from "../store/tables.ts";
import { Refusal, type Issue } from "../tools/registry.ts";
import { DELETED_DOCUMENT, ranges } from "./naming.ts";
import { settle } from "./reading.ts";

type Db = Kysely<Tables> | Transaction<Tables>;

/** Why a job ended without every page it asked for saved. */
export type EndedWhy =
  | "not_started"
  | "no_save"
  | "stopped"
  | "failed"
  | "agent_lost";

interface Holding {
  personId: string;
  documentId: string;
  agent: string;
}

/** The documents an agent is given to read, as start_agent and send_agent take them. */
export const HandOffInput = Schema.Array(
  Schema.Struct({
    id: Schema.String.check(
      Schema.isTrimmed(),
      Schema.isMinLength(1),
      Schema.isMaxLength(200),
    ),
    pages: Schema.optionalKey(
      Schema.Array(Schema.Int.check(Schema.isGreaterThan(0))).check(
        Schema.isMinLength(1),
      ),
    ),
  }),
)
  .check(Schema.isMinLength(1), Schema.isMaxLength(100))
  .annotate({
    description:
      "Documents (and optional page numbers; omit pages for all) handed off for reading.",
  });
export type HandOffInput = typeof HandOffInput.Type;

/** A document and the pages a hand-off gives. */
export interface HandOff {
  documentId: string;
  pages: number[];
}

/**
 * The hand-offs of these documents of the person's, each sent, not
 * deleted, with pages it has; refused with every problem otherwise. Writes
 * nothing.
 */
export async function handOffsOf(
  db: Db,
  personId: string,
  documents: HandOffInput,
): Promise<HandOff[]> {
  const ids = [...new Set(documents.map((d) => d.id))];
  const found = await db
    .selectFrom("documents")
    .select(["id", "deleted_at", "sent_at"])
    .where("person_id", "=", personId)
    .where("id", "in", ids)
    .execute();
  const pages = await db
    .selectFrom("document_pages")
    .select(["document_id", "position"])
    .where("person_id", "=", personId)
    .where("document_id", "in", ids)
    .where("file_id", "is not", null)
    .orderBy("position")
    .execute();
  const problems: Issue[] = [];
  const handOffs: HandOff[] = [];
  for (const [index, given] of documents.entries()) {
    const path = `documents.${String(index)}`;
    const document = found.find((d) => d.id === given.id);
    if (document?.deleted_at != null) {
      problems.push({
        path,
        got: JSON.stringify(given.id),
        fix: DELETED_DOCUMENT,
      });
      continue;
    }
    // Unsent, it waits in the chat box: not the AI's yet.
    if (!document || document.sent_at === null) {
      problems.push({
        path,
        got: JSON.stringify(given.id),
        fix: "There is no such document for this person: check its id with get_documents.",
      });
      continue;
    }
    const has = pages
      .filter((p) => p.document_id === given.id)
      .map((p) => p.position);
    const wrong = (given.pages ?? []).filter((page) => !has.includes(page));
    if (wrong.length > 0) {
      problems.push({
        path: `${path}.pages`,
        got: JSON.stringify(wrong),
        fix: `This document has no page ${ranges(wrong)}; its pages are ${ranges(has)}.`,
      });
      continue;
    }
    handOffs.push({
      documentId: given.id,
      pages: [...new Set(given.pages ?? has)].sort((a, b) => a - b),
    });
  }
  if (problems.length > 0) {
    throw new Refusal("Nothing was sent. Fix these and try again.", problems);
  }
  return handOffs;
}

export async function working(
  db: Db,
  agents?: readonly string[],
): Promise<Holding[]> {
  if (agents?.length === 0) return [];
  let q = db
    .selectFrom("document_pages")
    .select([
      "person_id as personId",
      "document_id as documentId",
      "reading_by as agent",
    ])
    .where("reading_by", "is not", null)
    .distinct();
  if (agents) q = q.where("reading_by", "in", agents);
  return q.$narrowType<{ agent: string }>().execute();
}

export async function assignPages(
  trx: Transaction<Tables>,
  personId: string,
  hand: { agent: string; caller: readonly string[]; handOffs: HandOff[] },
  at: string,
) {
  for (const { documentId, pages } of hand.handOffs) {
    // A helper can save its parent's pages. Keep their original owner.
    const changed = await trx
      .updateTable("document_pages")
      .set({ reading_by: hand.agent, reading_since: at })
      .where("person_id", "=", personId)
      .where("document_id", "=", documentId)
      .where("position", "in", pages)
      .where("reading_by", "is", null)
      .where("file_id", "is not", null)
      .executeTakeFirst();
    if (!changed.numUpdatedRows) continue;
    await trx
      .updateTable("documents")
      .set({ reading_ended: null })
      .where("id", "=", documentId)
      .where("person_id", "=", personId)
      .execute();
    await settle(trx, personId, documentId);
  }
}

export async function releasePages(
  trx: Transaction<Tables>,
  { personId, documentId, agent }: Holding,
  why: EndedWhy,
) {
  const result = await trx
    .updateTable("document_pages")
    .set({
      reading_by: null,
      reading_since: null,
      state: sql`CASE WHEN copied_at IS NULL THEN 'not_looked_at' ELSE state END`,
    })
    .where("person_id", "=", personId)
    .where("document_id", "=", documentId)
    .where("reading_by", "=", agent)
    .executeTakeFirst();
  if (!result.numUpdatedRows) return;
  await trx
    .updateTable("documents")
    .set((eb) => ({ reading_ended: why, version: eb("version", "+", 1) }))
    .where("person_id", "=", personId)
    .where("id", "=", documentId)
    .execute();
  await settle(trx, personId, documentId);
}

export async function releaseAll(
  trx: Transaction<Tables>,
  why: EndedWhy,
  agents?: readonly string[],
) {
  const held = await working(trx, agents);
  for (const pages of held) await releasePages(trx, pages, why);
  return held.map((p) => p.personId);
}
