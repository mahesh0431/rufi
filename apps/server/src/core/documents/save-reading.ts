// A save replaces each page's copy in one transaction. Keep text out of
// the call log, and replay the kept answer on a retry.
import { Schema } from "effect";
import type { Transaction } from "kysely";

import type { Store } from "../store/database.ts";
import type { Tables } from "../store/tables.ts";
import { Refusal, type Issue } from "../tools/registry.ts";
import { PageCopy, writeCopy } from "./copies.ts";
import { DELETED_DOCUMENT, ranges } from "./naming.ts";

import { settle } from "./reading.ts";

type Trx = Transaction<Tables>;

const Page = Schema.Int.check(Schema.isGreaterThan(0));

export const SaveReadingInput = Schema.Struct({
  document: Schema.String.check(
    Schema.isTrimmed(),
    Schema.isMinLength(1),
    Schema.isMaxLength(100),
  ).annotate({ description: "Document id." }),
  pages: Schema.Array(
    Schema.Struct({
      page: Page,
      outcome: PageCopy.outcome,
      copy: PageCopy.copy,
      why: PageCopy.why,
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(1_000)),
});
export type SaveReadingInput = typeof SaveReadingInput.Type;

/** Whose reading, in which chat, by which call of the AI's. */
export interface SaveReadingScope {
  personId: string;
  chatId: string;
  callId: string;
  /** The saving agent, then the agent that started it, up to Rufi AI. */
  line: readonly string[];
}

export interface SaveReadingAnswer {
  saved: true;
  /** A common copy version when every saved page has the same one. */
  reading?: number;
  readings: Record<number, number>;
  pages: string;
  unreadable?: string;
  /** The document's pages no reading has copied yet. */
  not_read?: string;
  /** Pages this reading asked for that no save of it has copied yet. */
  waiting?: string;
  note: string;
}

/** A value Rufi keeps by its length only, never its words. */
function sized(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return `(${String(text.length)} characters)`;
}

const fields = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

const OUTCOMES: readonly unknown[] = PageCopy.outcome.literals;

/** The names in save_reading's input: a kept path keeps only these. */
const NAMES = new Set(["document", "pages", "page", "outcome", "copy", "why"]);

/**
 * What Rufi keeps of a save_reading call's input, also a refused one's of
 * any shape: the document when it is one of the person's (`known`), and
 * each page's number and outcome; everything else by its length, never its
 * words.
 */
export function keptReading(input: unknown, known: boolean): unknown {
  const { document, pages } = fields(input);
  return {
    document: known ? document : sized(document),
    pages: Array.isArray(pages)
      ? pages.map((entry: unknown) => {
          const { page, outcome, copy, why } = fields(entry);
          return {
            page: typeof page === "number" ? page : sized(page),
            outcome: OUTCOMES.includes(outcome) ? outcome : sized(outcome),
            copy: sized(copy),
            why: sized(why),
          };
        })
      : sized(pages),
  };
}

/**
 * What Rufi keeps of a save_reading call it didn't save, and of its answer:
 * the input as keptReading keeps it, and each problem the answer names with
 * its path in the input's own names and numbers, any other part (an unknown
 * field's name) and what it got by their length. The AI gets the answer
 * whole.
 */
export async function keptUnsaved(
  store: Store | undefined,
  personId: string,
  input: unknown,
  answer: { ok: boolean; text: string },
) {
  const { document } = fields(input);
  const known =
    typeof document === "string" &&
    (await store?.query
      .selectFrom("documents")
      .select("id")
      .where("person_id", "=", personId)
      .where("id", "=", document)
      .executeTakeFirst()) !== undefined;
  const said = JSON.parse(answer.text) as { issues?: Issue[] };
  const path = (at: string) =>
    at
      .split(".")
      .map((part) =>
        // A name of its own, a number, or nothing (the input itself).
        NAMES.has(part) || /^\d*$/.test(part) ? part : sized(part),
      )
      .join(".");
  return {
    input: keptReading(input, known),
    answer: {
      ok: answer.ok,
      text: said.issues
        ? JSON.stringify({
            ...said,
            issues: said.issues.map((issue) => ({
              ...issue,
              path: path(issue.path),
              got: sized(issue.got),
            })),
          })
        : answer.text,
    },
  };
}

/**
 * Saves a whole reading in `trx`, as the call says; refused with every
 * problem, and nothing written, when a must-keep fails. The same call again
 * gets the first answer.
 */
export function saveReading(
  now: () => string = () => new Date().toISOString(),
) {
  return async (
    scope: SaveReadingScope,
    input: SaveReadingInput,
    trx: Trx,
  ): Promise<SaveReadingAnswer> => {
    const { personId } = scope;
    const earlier = await trx
      .selectFrom("tool_calls")
      .select("answer")
      .where("person_id", "=", personId)
      .where("chat_id", "=", scope.chatId)
      .where("call_id", "=", scope.callId)
      .where("tool", "=", "save_reading")
      .where("ok", "=", 1)
      .executeTakeFirst();
    if (earlier) {
      return (JSON.parse(earlier.answer) as { result: SaveReadingAnswer })
        .result;
    }

    const document = await trx
      .selectFrom("documents")
      .select(["id", "deleted_at"])
      .where("person_id", "=", personId)
      .where("id", "=", input.document)
      // Unsent, it waits in the chat box: not the AI's yet.
      .where("sent_at", "is not", null)
      .executeTakeFirst();
    if (document?.deleted_at != null) {
      throw new Refusal(
        `The user deleted this document from Rufi, so its reading isn't saved. ${DELETED_DOCUMENT}`,
      );
    }
    if (!document) {
      throw new Refusal(
        "There is no such document for this person: check its id with get_documents.",
      );
    }
    const rows = await trx
      .selectFrom("document_pages as p")
      .select(["p.position", "p.reading_by", "p.copied_at"])
      .where("p.person_id", "=", personId)
      .where("p.document_id", "=", document.id)
      .where("p.file_id", "is not", null)
      .orderBy("p.position")
      .execute();
    const pages = rows.map((p) => p.position);
    const problems: Issue[] = [];
    const seen = new Map<number, number>();
    for (const [index, { page }] of input.pages.entries()) {
      const at = `pages.${String(index)}.page`;
      if (!pages.includes(page)) {
        problems.push({
          path: at,
          got: JSON.stringify(page),
          fix: `This document has no page ${String(page)}; its pages are ${ranges(pages)}.`,
        });
      } else if (seen.has(page)) {
        problems.push({
          path: at,
          got: JSON.stringify(page),
          fix: `pages.${String(seen.get(page))} already holds page ${String(page)}: give each page once.`,
        });
      } else seen.set(page, index);
    }
    if (problems.length > 0) {
      throw new Refusal(
        "Nothing was saved. Fix these and try again.",
        problems,
      );
    }

    const at = now();
    const saved = input.pages.map((p) => p.page);
    const waiting = rows
      .filter(
        (p) =>
          p.reading_by !== null &&
          scope.line.includes(p.reading_by) &&
          !seen.has(p.position),
      )
      .map((p) => p.position);
    const missing = rows
      .filter((p) => !p.reading_by && !p.copied_at && !seen.has(p.position))
      .map((p) => p.position);
    const readings: Record<number, number> = {};
    for (const { page, ...copy } of input.pages) {
      const owner = rows.find((p) => p.position === page)?.reading_by;
      if (owner && !scope.line.includes(owner))
        throw new Refusal("Another agent is reading this page.");
      readings[page] = await writeCopy(
        trx,
        personId,
        document.id,
        page,
        copy,
        at,
      );
    }
    if (missing.length)
      await trx
        .updateTable("document_pages")
        .set({ state: "not_looked_at" })
        .where("person_id", "=", personId)
        .where("document_id", "=", document.id)
        .where("position", "in", missing)
        .execute();
    await trx
      .updateTable("documents")
      .set((eb) => ({ version: eb("version", "+", 1), reading_ended: null }))
      .where("person_id", "=", personId)
      .where("id", "=", document.id)
      .execute();
    await settle(trx, personId, document.id);
    const versions = [...new Set(Object.values(readings))];
    const unreadable = input.pages
      .filter((p) => p.outcome === "unreadable")
      .map((p) => p.page);
    const allUnreadable =
      saved.length > 0 && unreadable.length === saved.length;
    const direct = scope.line.length <= 1;
    return {
      saved: true,
      readings,
      ...(versions.length === 1 && { reading: versions[0] as number }),
      pages: ranges(saved),
      ...(unreadable.length > 0 && { unreadable: ranges(unreadable) }),
      ...(missing.length > 0 && { not_read: ranges(missing) }),
      ...(waiting.length > 0 && { waiting: ranges(waiting) }),
      note:
        waiting.length > 0
          ? `Saved. This reading also asked for pages ${ranges(waiting)}: it is done once they are saved too, by you or an agent you started.`
          : missing.length > 0
            ? direct
              ? allUnreadable
                ? `Saved. Every saved page was marked unreadable, and no reading has copied pages ${ranges(missing)} yet: they show as not looked at until saved.`
                : `Saved. No reading has copied pages ${ranges(missing)} yet: they show as not looked at until saved. You can sort what you saved now with sort_documents.`
              : `Saved. No reading has copied pages ${ranges(missing)} yet: they show as not looked at until one saves them. Rufi AI sorts what you saved; a short line on what you read is a good way to end.`
            : direct
              ? allUnreadable
                ? "Saved. Every page was marked unreadable, so nothing needs sorting."
                : "Saved. You can sort this document now with sort_documents."
              : "Saved. Rufi AI sorts it from here; a short line on what you read is a good way to end.",
    };
  };
}
