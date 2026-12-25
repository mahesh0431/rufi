import { linkColumns, linksIn } from "./read.ts";
import { parseReferenceRange } from "./ranges.ts";
// A save to the record (docs/adr/0005): the AI's save_changes call, after
// the user said yes in the chat, or what the person entered in a form (the
// welcome, the profile page, Settings), which says where it came from in
// place of a message. It holds typed changes the AI made from the
// user's words, a document's draft items (items.ts), or both. Every one is
// checked first; then the save, each record's before and after, its sources,
// the items' outcome and nothing else are written in the caller's
// transaction, with the receipt built from what was written. There is no
// count limit: a big save is one transaction too. The same call again gives
// the same save; any problem saves nothing. A change rests on a message of
// the user's, found by where it is in the chat, never by its words.
import type { ReceiptData, ReceiptItem, Ref } from "@rufi/contracts";
import { Schema } from "effect";
import { sql, type Transaction } from "kysely";
import { v7 as uuid } from "uuid";
import type { Tables } from "../store/tables.ts";
import { daysProblem } from "../timing/doses.ts";
import { localTime, shownDate } from "./dates.ts";
import {
  ItemSave,
  planItems,
  testProblem,
  type Earlier,
  type TestGiven,
} from "./items.ts";
import { recordVersions } from "./read.ts";
import {
  columnsOf,
  KINDS,
  kindNamed,
  literal,
  Position,
  unitColumn,
  wordsColumn,
  visitWords,
  type Field,
  type Kind,
  type Row,
} from "./kinds.ts";

/** What the AI can do to a record with a typed change. */
const ACTIONS = [
  "add",
  "change",
  "remove",
  "restore",
  "link",
  "remove_source",
] as const;
type Asked = (typeof ACTIONS)[number];
/** What a save did to a record, as its history keeps it. */
type Action = "add" | "change" | "remove" | "restore" | "link" | "unlink";

const Id = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
);

/** What an action is doing, in a refusal's words. */
const DOING: Record<Asked, string> = {
  add: "adding",
  change: "changing",
  remove: "removing",
  restore: "restoring",
  link: "adding a source",
  remove_source: "taking off a source",
};

/** What an action did, in a refusal's words. */
const DONE = { add: "added", remove: "removed", restore: "restored" } as const;

/** A document page or a Visit a record rests on, as the AI names it. */
const From = Schema.Union([
  Schema.Struct({
    document: Id,
    extract: Schema.optionalKey(Schema.Struct({ id: Id, version: Schema.Int })),
    quote: Schema.optionalKey(Schema.String),
    bbox: Schema.optionalKey(
      Schema.Tuple([
        Schema.Number,
        Schema.Number,
        Schema.Number,
        Schema.Number,
      ]),
    ),
    page: Schema.Int.check(Schema.isGreaterThan(0)),
  }),
  Schema.Struct({
    visit: Schema.Union([Id, Schema.Struct({ ref: Id })]),
  }),
]).annotate({ identifier: "From" });
type FromGiven = typeof From.Type;

/** One change of one kind, as the AI gives it. */
function changeOf(kind: Kind) {
  const fields = Object.fromEntries(
    Object.entries(kind.fields).map(([name, field]) => [
      name,
      Schema.optionalKey(
        field.required || field.notNull
          ? field.input
          : Schema.NullOr(field.input),
      ),
    ]),
  );
  return Schema.Struct({
    kind: Schema.Literal(kind.name),
    action: Schema.Literals(ACTIONS),
    id: Schema.optionalKey(Id),
    ref: Schema.optionalKey(Id),
    source: Schema.optionalKey(Position),
    quote: Schema.optionalKey(Schema.String),
    from: Schema.optionalKey(Schema.Array(From).check(Schema.isMinLength(1))),
    fields: Schema.optionalKey(Schema.Struct(fields)),
  }).check(
    Schema.makeFilter(
      (change: {
        action: Asked;
        id?: string;
        ref?: string;
        fields?: object;
        from?: object;
      }) => {
        const issues: Schema.FilterIssue[] = [];
        const given = change.fields ?? {};
        const sourcing =
          change.action === "link" || change.action === "remove_source";
        if (sourcing && change.from === undefined) {
          issues.push({
            path: ["from"],
            issue:
              change.action === "link"
                ? "Give from: the document pages or visits to add as sources."
                : "Give from: the sources to take off.",
          });
        }
        if (
          (change.action === "remove" || change.action === "restore") &&
          change.from !== undefined
        ) {
          issues.push({
            path: ["from"],
            issue: `Leave from out: ${change.action === "remove" ? "removing" : "restoring"} takes no source.`,
          });
        }
        if (
          kind.single &&
          (change.action === "add" ||
            change.action === "remove" ||
            change.action === "restore")
        ) {
          issues.push({
            path: ["action"],
            issue: `The ${kind.noun} is never ${DONE[change.action]}: change its fields, and null clears one.`,
          });
          return issues;
        }
        if (
          kind.kept &&
          (change.action === "remove" || change.action === "restore")
        ) {
          issues.push({
            path: ["action"],
            issue: `A ${kind.noun} is never ${DONE[change.action]}: one with no current results isn't shown. Move a result to another ${kind.noun} by changing the result.`,
          });
          return issues;
        }
        if (change.ref !== undefined && change.action !== "add") {
          issues.push({
            path: ["ref"],
            issue: "Leave ref out: it names a record this save adds.",
          });
        }
        if (change.action === "add") {
          if (change.id !== undefined) {
            issues.push({
              path: ["id"],
              issue:
                "Leave id out when adding: Rufi gives the new record its id.",
            });
          }
          for (const [name, field] of Object.entries(kind.fields)) {
            const inherited =
              field.inheritsVia !== undefined && field.inheritsVia in given;
            if (field.required && !(name in given) && !inherited) {
              issues.push({
                path: ["fields", name],
                issue: `Give ${name} when adding a ${kind.noun}.`,
              });
            }
          }
          return issues;
        }
        if (change.id === undefined) {
          issues.push({
            path: ["id"],
            issue: `Give the id of the ${kind.noun} to ${change.action}.`,
          });
        }
        if (change.action === "change" && Object.keys(given).length === 0) {
          issues.push({
            path: ["fields"],
            issue: "Give the fields to change.",
          });
        }
        if (change.action !== "change" && change.fields !== undefined) {
          issues.push({
            path: ["fields"],
            issue: `Leave fields out: ${DOING[change.action]} changes no field.`,
          });
        }
        return issues;
      },
    ),
  );
}

/** save_changes' input: typed changes, draft items, or both; no count limit. */
export const SaveInput = Schema.Struct({
  changes: Schema.optionalKey(
    Schema.Array(Schema.Union(KINDS.map(changeOf))).check(
      Schema.isMinLength(1),
    ),
  ),
  items: Schema.optionalKey(
    Schema.Array(ItemSave).check(Schema.isMinLength(1)).annotate({
      description: "Draft items from get_documents to save.",
    }),
  ),
  save_anyway: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true only after Rufi warns on this save (distinct reading or user-agreed correction).",
    }),
  ),
}).check(
  Schema.makeFilter((input: { changes?: unknown; items?: unknown }) =>
    input.changes === undefined && input.items === undefined
      ? "Give changes, items, or both."
      : undefined,
  ),
);
export type SaveRequest = typeof SaveInput.Type;

/** A problem with one part of the input, in words the AI can act on. */
export interface Problem {
  path: string;
  got: string;
  fix: string;
}

/** A save Rufi refused; nothing of it was written. */
export class SaveRefused extends Error {
  readonly problems: Problem[];
  constructor(message: string, problems: Problem[] = []) {
    super(message);
    this.problems = problems;
  }
}

export interface Saved {
  /** The save's id; its receipt is the transcript entry with the same id. */
  id: string;
  /** The receipt as Markdown, from what was written. */
  receipt: string;
  /** Structured receipt payload for crisp card rendering; omitted on replays. */
  receiptData?: ReceiptData;
  /** False when nothing new was written: the call was saved before, or every item was. */
  fresh: boolean;
  changes: { kind: string; action: Action; id: string }[];
  /** Items saved before at the version named, with their earlier save. */
  earlier: Earlier[];
}

/** Where the person entered a form's save. */
export type FormOrigin = "welcome" | "profile" | "settings";

/** Where a save is made: in a chat, by the AI's call, or in a form. */
type Where = {
  by?: string;
  personId: string;
  /** The agent's id for the call, or the form's id for one sending. */
  callId: string;
  now: string;
  /** The references of the user's messages in this turn: still as they were. */
  refs?: readonly Ref[];
} & (
  | {
      chatId: string;
      /** Rufi's id for the turn the call is in, when it has one. */
      turnId?: string | undefined;
      form?: undefined;
    }
  | { form: FormOrigin; chatId?: undefined; turnId?: undefined }
);

/** A message of the user's a change rests on. */
export interface Source {
  quote?: string;
  id: string;
  /** When it was sent, in the Mac's local time. */
  local: string;
}

/** The user's message at a position, or this turn's: a Source, or why there is none. */
export type MessageAt = (
  position: number | undefined,
) => Promise<Source | string>;

/** A page of a document a record rests on. */
interface Page {
  extract?: { id: string; version: number };
  quote?: string | null;
  bbox?: readonly number[];
  document: string;
  page: number;
  /** Its file's name. */
  name: string;
}

/**
 * A document page or a Visit a typed change names in from: a Visit by its
 * id, or by the ref of the change in this save that adds it until that is
 * written.
 */
type Cite =
  | ({ type: "document_page" } & Page)
  | { type: "visit"; id?: string | undefined; ref?: string };

const describe = (value: unknown) => {
  if (value === undefined) return "nothing";
  const text = JSON.stringify(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

/**
 * Checks `changes` and writes them in `trx`, or throws SaveRefused with
 * every problem. Run it in the transaction that adds the receipt.
 */
export async function saveChanges(
  trx: Transaction<Tables>,
  where: Where,
  input: SaveRequest,
): Promise<Saved> {
  const changes = input.changes ?? [];
  const request = JSON.stringify(input);
  const earlier = await trx
    .selectFrom("operations")
    .select(["id", "request"])
    .where("person_id", "=", where.personId)
    .where("call_id", "=", where.callId)
    .executeTakeFirst();
  if (earlier) {
    if (earlier.request !== request) {
      throw new SaveRefused(
        "This call was already used for another save, so nothing was saved. Make a new call.",
      );
    }
    return replay(trx, where.personId, earlier);
  }

  const messageAt: MessageAt =
    where.form === undefined
      ? messagesOf(trx, where.personId, where.chatId, where.turnId)
      : () => Promise.resolve("A form's save rests on what was entered.");

  const problems: Problem[] = [];
  const problem = (path: string, got: unknown, fix: string) =>
    problems.push({ path, got: describe(got), fix });
  const planned: Planned[] = [];
  const usedExtracts = new Set<string>();
  /** Records the save changes, "kind:id", and the change that does. */
  const touched = new Map<string, string>();
  const pointed = (where.refs ?? []).filter((ref) => ref.type === "record");

  /** The refs of the records this save adds, so far: a later change may cite one. */
  const named = new Map<string, Kind>();

  /** The pages and Visits a change names in from, checked as this person's; undefined when one is wrong. */
  const citesOf = async (
    at: string,
    from: readonly FromGiven[],
  ): Promise<Cite[] | undefined> => {
    const cites: Cite[] = [];
    let wrong = false;
    for (const [n, given] of from.entries()) {
      const path = `${at}.from.${String(n)}`;
      if ("document" in given) {
        const page = await trx
          .selectFrom("document_pages as p")
          .innerJoin("documents as d", (join) =>
            join
              .onRef("d.person_id", "=", "p.person_id")
              .onRef("d.id", "=", "p.document_id"),
          )
          .select(["p.file_name", "d.deleted_at"])
          .where("p.person_id", "=", where.personId)
          .where("p.document_id", "=", given.document)
          .where("p.position", "=", given.page)
          .executeTakeFirst();
        const fix = !page
          ? "No page of this person's documents is at this document and page: read them with get_documents."
          : page.deleted_at !== null
            ? "This document was deleted, so its page can't be a source."
            : undefined;
        if (fix || !page) {
          problem(path, given, fix ?? "");
          wrong = true;
          continue;
        }
        cites.push({ type: "document_page", ...given, name: page.file_name });
        continue;
      }
      if (typeof given.visit !== "string") {
        const kind = named.get(given.visit.ref);
        if (kind?.name !== "visit") {
          problem(
            path,
            given,
            kind
              ? `${given.visit.ref} is a ${kind.noun} this save adds, not a visit.`
              : `No earlier change of this save adds a record with ref ${given.visit.ref}: add the visit first, with that ref.`,
          );
          wrong = true;
          continue;
        }
        cites.push({ type: "visit", ref: given.visit.ref });
        continue;
      }
      const visit = await recordOf(
        trx,
        kindNamed("visit") as Kind,
        where.personId,
        given.visit,
      );
      if (!visit || visit["removed"] === 1) {
        problem(
          path,
          given,
          visit
            ? "This visit is removed: restore it first."
            : "No visit with this id is in this person's record.",
        );
        wrong = true;
        continue;
      }
      cites.push({ type: "visit", id: given.visit });
    }
    return wrong ? undefined : cites;
  };

  for (const [index, change] of changes.entries()) {
    const at = `changes.${String(index)}`;
    const kind = kindNamed(change.kind) as Kind;
    const given = (change.fields ?? {}) as Record<string, unknown>;
    if (change.ref !== undefined) {
      if (named.has(change.ref)) {
        problem(
          `${at}.ref`,
          change.ref,
          "Another change of this save has this ref: give each added record its own.",
        );
      }
    }
    // A fact only from a page or a visit rests on no message: the user's
    // yes isn't a source. A form's rests on what was entered in it.
    const fromAlone =
      change.from !== undefined &&
      change.source === undefined &&
      change.action !== "remove_source";
    const message =
      fromAlone || where.form !== undefined
        ? undefined
        : await messageAt(change.source);
    if (typeof message === "string") {
      problem(`${at}.source`, change.source, message);
      continue;
    }

    const source =
      message && change.quote !== undefined
        ? { ...message, quote: change.quote }
        : message;
    let before: Row | undefined;
    if (change.action !== "add") {
      const id = change.id ?? "";
      const key = `${kind.name}:${id}`;
      const other = touched.get(key);
      if (other !== undefined) {
        problem(
          `${at}.id`,
          id,
          `${other} already changes this ${kind.noun}: make it one change.`,
        );
        continue;
      }
      touched.set(key, at);
      before = await recordOf(trx, kind, where.personId, id);
      const wrong = before
        ? stateProblem(kind, change.action, before, given)
        : `No ${kind.noun} with this id is in this person's record.`;
      if (wrong) {
        problem(`${at}.id`, id, wrong);
        continue;
      }
      const asked = pointed.filter((r) => r.kind === kind.name && r.id === id);
      if (asked.length > 0) {
        const version = (
          await recordVersions(trx, where.personId, [{ kind: kind.name, id }])
        ).get(key);
        if (asked.some((r) => r.version !== version)) {
          problem(
            `${at}.id`,
            id,
            `This ${kind.noun} changed since the user pointed at it: read it again, tell the user what changed and ask again.`,
          );
          continue;
        }
      }
    }

    if (change.action === "remove_source") {
      for (const [n, from] of (change.from ?? []).entries()) {
        const path = `${at}.from.${String(n)}`;
        const linked = await currentSource(
          trx,
          where.personId,
          kind,
          change.id ?? "",
          from,
        );
        if (!linked) {
          problem(
            path,
            from,
            `This isn't one of the ${kind.noun}'s sources: read its sources with get_records.`,
          );
          continue;
        }
        planned.push({
          kind,
          action: "unlink",
          id: change.id,
          source,
          cites: [linked],
          columns: {},
          before,
        });
      }
      continue;
    }

    const cites =
      change.from === undefined ? [] : await citesOf(at, change.from);
    // Named only after its own sources: a ref names an earlier change.
    if (change.ref !== undefined) named.set(change.ref, kind);
    if (!cites) continue;

    for (const cite of cites) {
      if (cite.type !== "document_page" || !cite.extract) continue;
      const extract = await trx
        .selectFrom("document_extracts as e")
        .innerJoin("document_pages as p", (join) =>
          join
            .onRef("p.person_id", "=", "e.person_id")
            .onRef("p.document_id", "=", "e.document_id")
            .onRef("p.position", "=", "e.page")
            .onRef("p.copy_version", "=", "e.copy_version"),
        )
        .select(["e.quote", "e.bbox"])
        .where("e.person_id", "=", where.personId)
        .where("e.document_id", "=", cite.document)
        .where("e.page", "=", cite.page)
        .where("e.kind", "=", kind.name)
        .where("e.id", "=", cite.extract.id)
        .where("e.version", "=", cite.extract.version)
        .where("e.status", "=", "pending")
        .executeTakeFirst();
      if (
        !extract ||
        kind.name === "result" ||
        usedExtracts.has(cite.extract.id)
      ) {
        problem(
          at,
          cite.extract,
          "Use a current extract of this kind and page once. Save results through items.",
        );
        continue;
      }
      usedExtracts.add(cite.extract.id);
      cite.quote = extract.quote;
      if (extract.bbox) cite.bbox = JSON.parse(extract.bbox) as number[];
    }
    if (change.action === "link") {
      for (const cite of cites) {
        planned.push({
          kind,
          action: "link",
          id: change.id,
          source,
          cites: [cite],
          columns: {},
          before,
        });
      }
      continue;
    }

    const columns: Row =
      change.action === "remove" || change.action === "restore"
        ? { removed: change.action === "remove" ? 1 : 0 }
        : {};
    for (const [name, value] of Object.entries(given)) {
      const field = kind.fields[name] as Field;
      const path = `${at}.fields.${name}`;
      if (field.type === "links") {
        const links = linksIn({ links: value });
        const seen = new Set<string>();
        for (const link of links) {
          const target = kindNamed(link.kind) as Kind;
          const key = linkKey(link.kind, link.id);
          if (
            seen.has(key) ||
            (kind.name === link.kind && change.id === link.id)
          )
            problem(path, link, "Give each other record once.");
          else if (kind.name === "thread" && link.kind === "result")
            problem(path, link, "Link the test so future values join it.");
          else if (!(await recordOf(trx, target, where.personId, link.id)))
            problem(
              path,
              link,
              `No ${target.noun} with this id is in this person's record.`,
            );
          seen.add(key);
        }
      }
      if (field.type === "test" && value !== null) {
        const wrong = await testProblem(
          trx,
          where.personId,
          value as TestGiven,
          named,
        );
        if (wrong) problem(path, value, wrong);
      }
      if (kind.name === "result" && name === "replaces") {
        const wrong =
          change.action === "add"
            ? await replacedProblem(trx, where.personId, String(value))
            : "replaces is only for adding an amended result.";
        if (wrong) problem(path, value, wrong);
      }
      if (
        kind.name === "medicine_use" &&
        name === "days" &&
        typeof value === "string"
      ) {
        const wrong = daysProblem(value);
        if (wrong) problem(path, value, wrong);
      }
      Object.assign(columns, columnsOf(field, value));
    }

    if (change.action === "add") {
      // An amended result keeps the test of the one it replaces,
      // unless the change gives one.
      for (const [name, field] of Object.entries(kind.fields)) {
        if (field.inheritsVia === undefined || name in given) continue;
        const from = given[field.inheritsVia];
        const earlier =
          typeof from === "string"
            ? await recordOf(trx, kind, where.personId, from)
            : undefined;
        if (earlier) columns[field.column] = earlier[field.column];
      }
      for (const [name, field] of Object.entries(kind.fields)) {
        const value = columns[field.column];
        if (field.required && (value === undefined || value === null)) {
          problem(
            `${at}.fields.${name}`,
            undefined,
            `Give ${name} when adding a ${kind.noun}.`,
          );
        }
      }
    }
    if (
      kind.name === "visit" &&
      { ...before, ...columns }.status === "planned" &&
      !{ ...before, ...columns }.date
    )
      problem(at, given, "Give a date for a planned visit.");
    if (kind.name === "test") {
      const key = { ...before, ...columns }.canonical_key;
      if (typeof key === "string") {
        const unit = key === "blood_pressure" ? "mmHg" : "kg";
        if (
          before &&
          change.id &&
          (typeof before.unit !== "string" ||
            before.unit.replace(/\s/g, "").toLowerCase() !== unit.toLowerCase())
        ) {
          // Removed and amended results can come back through undo.
          const numbered = await trx
            .selectFrom("results")
            .select("id")
            .where("person_id", "=", where.personId)
            .where("test_id", "=", change.id)
            .where((eb) =>
              eb.or([
                eb("test_number", "is not", null),
                eb("test_second_number", "is not", null),
              ]),
            )
            .executeTakeFirst();
          if (numbered)
            problem(
              `${at}.fields.canonical_key`,
              key,
              `This test already has numbers in ${typeof before.unit === "string" ? before.unit : "an unspecified unit"}. Use a test in ${unit} for ${key}.`,
            );
        }
        columns.unit = unit;
      }
    }
    if (change.action === "add" && kind.asserted) {
      columns.asserted = (source?.local ?? localTime(where.now)).slice(0, 10);
    }
    planned.push({
      kind,
      action: change.action,
      id: change.id,
      at,
      source,
      cites,
      ...(change.ref !== undefined && { ref: change.ref }),
      columns,
      before,
    });
  }
  const items =
    input.items === undefined
      ? { planned: [], earlier: [] }
      : await planItems(
          trx,
          {
            personId: where.personId,
            messageAt,
            refs: where.refs ?? [],
            problem,
            touched,
            named,
          },
          input.items,
        );
  planned.push(...items.planned);
  if (input.save_anyway !== true) {
    for (const repeat of await repeatsOf(trx, where.personId, planned)) {
      const index =
        repeat.at ??
        `items.${String((input.items ?? []).findIndex((i) => i.item === repeat.item))}`;
      problem(index, repeat.adding, repeat.fix);
    }
  }
  if (problems.length > 0) {
    throw new SaveRefused(
      "Nothing was saved. Fix these and save again.",
      problems,
    );
  }
  // Every item was saved before: nothing new to write.
  if (planned.length === 0) {
    return {
      id: "",
      receipt: "",
      fresh: false,
      changes: [],
      earlier: items.earlier,
    };
  }

  const id = uuid();
  await trx
    .insertInto("operations")
    .values({
      id,
      // Next in the order of saves; the save's transaction holds the write lock.
      seq: sql<number>`(SELECT COALESCE(MAX(seq), 0) + 1 FROM operations)`,
      person_id: where.personId,
      origin: where.form ?? "chat",
      chat_id: where.chatId ?? null,
      call_id: where.callId,
      request,
      created_at: where.now,
    })
    .execute();
  const written: Written[] = [];
  /** The ids of the records this save added, by their ref. */
  const added = new Map<string, string>();
  let seq = 0;
  for (const planning of planned) {
    // A link to a record added earlier in this save: its id, and the
    // record as added.
    const of = planning.of === undefined ? undefined : added.get(planning.of);
    const change: Planned = {
      ...planning,
      ...(of !== undefined && {
        id: of,
        before: await recordOf(trx, planning.kind, where.personId, of),
      }),
      cites: planning.cites?.map((cite) =>
        cite.type === "visit" && cite.ref !== undefined
          ? { ...cite, id: added.get(cite.ref) }
          : cite,
      ),
      // A test this save added, named by its ref, is in its column by id.
      columns: Object.fromEntries(
        Object.entries(planning.columns).map(([column, value]) => [
          column,
          typeof value === "object" && value !== null && "ref" in value
            ? added.get(String(value.ref))
            : value,
        ]),
      ),
    };
    // Check in write order so two tests added together cannot claim the same key.
    const key = change.columns.canonical_key;
    if (change.kind.name === "test" && typeof key === "string") {
      const owner = await trx
        .selectFrom("tests")
        .select(["id", "name"])
        .where("person_id", "=", where.personId)
        .where("canonical_key", "=", key)
        .executeTakeFirst();
      if (owner && owner.id !== change.id) {
        throw new SaveRefused("Nothing was saved. Fix these and save again.", [
          {
            path: `${change.at ?? "changes"}.fields.canonical_key`,
            got: key,
            fix: `${owner.name} (${owner.id}) already uses ${key}. Use that test or leave the key off this one.`,
          },
        ]);
      }
    }
    const done = await write(trx, where, id, change);
    if (change.ref !== undefined) {
      added.set(change.ref, String(done.after["id"]));
    }
    written.push(done);
    for (const cite of done.cites) {
      if (cite.type !== "document_page" || !cite.extract) continue;
      await trx
        .updateTable("document_extracts")
        .set({
          status: "saved",
          saved_as:
            change.action === "add"
              ? "new"
              : change.action === "link"
                ? "another_source"
                : "update",
          record_id: String(done.after.id),
          operation_id: id,
        })
        .where("person_id", "=", where.personId)
        .where("id", "=", cite.extract.id)
        .execute();
    }
    if (done.item) {
      await trx
        .updateTable("document_extracts")
        .set({
          status: "saved",
          saved_as: done.item.as,
          record_id: String(done.after["id"]),
          operation_id: id,
        })
        .where("person_id", "=", where.personId)
        .where("id", "=", done.item.id)
        .execute();
    }
    // A link that was there already changed nothing: no history.
    if (done.already) continue;
    await trx
      .insertInto("record_changes")
      .values({
        operation_id: id,
        seq: ++seq,
        person_id: where.personId,
        kind: change.kind.name,
        record_id: String(done.after["id"]),
        action: change.action,
        before: change.before ? JSON.stringify(change.before) : null,
        after: JSON.stringify(done.after),
        source_entry_id: change.source?.id ?? null,
      })
      .execute();
  }
  await checkAmendments(trx, where.personId, written);
  checkReminders(written);
  if (
    planned.some(
      (c) => c.kind.name === "allergy" || c.kind.name === "none_known",
    )
  ) {
    await checkAllergies(trx, where.personId);
  }
  const links = await linksOf(trx, where.personId, written);
  const receipt = receiptText(written, links);
  const receiptData = {
    ...receiptDataOf(written, links),
    ...(where.by !== undefined && { by: where.by }),
  };
  await trx
    .updateTable("operations")
    .set({
      receipt_data: JSON.stringify(receiptData),
      ...(where.form !== undefined && { receipt }),
    })
    .where("person_id", "=", where.personId)
    .where("id", "=", id)
    .execute();
  return {
    id,
    receipt,
    receiptData,
    fresh: true,
    changes: written.map((w) => ({
      kind: w.kind.name,
      action: w.action,
      id: String(w.after["id"]),
    })),
    earlier: items.earlier,
  };
}

/**
 * The user's messages a save can rest on, by position in this chat or, with
 * none, the newest of theirs in this turn, as stored now. Only a message or
 * a steer of this person's chat: a position never reaches another chat.
 */
function messagesOf(
  trx: Transaction<Tables>,
  personId: string,
  chatId: string,
  turnId: string | undefined,
): MessageAt {
  const found = new Map<number | undefined, Promise<Source | string>>();
  const entries = trx
    .selectFrom("transcript_entries")
    .select(["id", "kind", "created_at"])
    .where("person_id", "=", personId)
    .where("chat_id", "=", chatId);
  const look = async (position: number | undefined) => {
    if (position === undefined) {
      const newest =
        turnId === undefined
          ? undefined
          : await entries
              .where("turn_id", "=", turnId)
              .where("kind", "in", ["message", "steer"])
              .orderBy("seq", "desc")
              .executeTakeFirst();
      return newest
        ? { id: newest.id, local: localTime(newest.created_at) }
        : "This turn has no message of the user's. Give source: the position of the user's message this rests on, as read_chat shows it.";
    }
    const entry = await entries.where("seq", "=", position).executeTakeFirst();
    if (!entry) {
      return `Nothing in this chat is at position ${String(position)}. Give the position of the user's message as read_chat shows it, or leave source out for their message in this turn.`;
    }
    if (entry.kind !== "message" && entry.kind !== "steer") {
      return `Position ${String(position)} is ${ENTRY_KINDS[entry.kind] ?? `a ${entry.kind}`}, not a message of the user's. Give the position of their message as read_chat shows it, or leave source out for their message in this turn.`;
    }
    return { id: entry.id, local: localTime(entry.created_at) };
  };
  return (position) => {
    let answer = found.get(position);
    if (!answer) {
      answer = look(position);
      found.set(position, answer);
    }
    return answer;
  };
}

/** What an entry that isn't the user's message is, for the AI. */
const ENTRY_KINDS: Record<string, string> = {
  reply: "your reply",
  activity: "one of your activities",
  reasoning: "your reasoning",
  receipt: "Rufi's receipt for a save",
  event: "a Rufi event",
  brief: "Rufi's line for a visit brief",
};

/** One change to write, checked. */
export interface Planned {
  kind: Kind;
  action: Action;
  id: string | undefined;
  /** Where a typed change is in the input ("changes.2"). */
  at?: string;
  /** The user's message it rests on, when there is one. */
  source: Source | undefined;
  /** The document page it rests on, when there is one: a draft item's. */
  page?: Page;
  /** The pages and Visits the change named in from. */
  cites?: Cite[] | undefined;
  /** The name an added record has in this save. */
  ref?: string;
  /** The ref of a record this save adds, that a link with no id is for. */
  of?: string;
  columns: Row;
  before: Row | undefined;
  /** The draft item it saves. */
  item?: { id: string; as: "new" | "another_source" | "correction" };
  /** The report a result from a document belongs to. */
  report?: {
    document: string;
    issuer: string | null;
  };
}

interface Written {
  kind: Kind;
  action: Action;
  before: Row | null;
  after: Row;
  source: Source | undefined;
  page: Page | undefined;
  cites: Cite[];
  item: Planned["item"];
  /** A link that was there already. */
  already?: true;
}

/** A record of the person's, removed or not. */
async function recordOf(
  trx: Transaction<Tables>,
  kind: Kind,
  personId: string,
  id: string,
): Promise<Row | undefined> {
  const { rows } =
    await sql<Row>`SELECT r.*${linkColumns(kind)} ${kind.name === "result" ? sql`, (SELECT category FROM tests t WHERE t.person_id=r.person_id AND t.id=r.test_id) AS category` : sql``} FROM ${sql.table(kind.table)} r WHERE r.person_id = ${personId} AND r.id = ${id}`.execute(
      trx,
    );
  const row = rows[0];
  if (row && "links" in row) row.links = linksIn(row);
  return row;
}

/** A result a save adds that is already in the record, and what the AI can do. */
interface Repeat {
  /** The typed change's place in the input; none for a draft item. */
  at: string | undefined;
  /** The draft item it saves, when it is one. */
  item: string | undefined;
  adding: string;
  fix: string;
}

/**
 * The results this save adds whose test, day and value (with its unit, as
 * stored) are already in the record, removed ones aside. Times are
 * compared only when both have one; a result with no date, or in a test
 * this save adds, has no match. The AI decides whether it is the same result read again or
 * another reading: code only warns.
 */
async function repeatsOf(
  trx: Transaction<Tables>,
  personId: string,
  planned: readonly Planned[],
): Promise<Repeat[]> {
  const repeats: Repeat[] = [];
  for (const change of planned) {
    if (change.kind.name !== "result" || change.action !== "add") continue;
    const columns = change.columns;
    const test = columns["test_id"];
    const measured = columns["measured_at"];
    const value = columns["value_text"];
    if (
      typeof test !== "string" ||
      typeof measured !== "string" ||
      typeof value !== "string"
    ) {
      continue;
    }
    const unit = columns["unit"];
    const replaces = columns["replaces_id"];
    const saved = await trx
      .selectFrom("results")
      .selectAll()
      .where("person_id", "=", personId)
      .where("removed", "=", 0)
      .where("test_id", "=", test)
      .where(
        sql<string>`substr(measured_at, 1, 10)`,
        "=",
        measured.slice(0, 10),
      )
      .where("value_text", "=", value)
      .where("unit", "is", typeof unit === "string" ? unit : null)
      // When both have a time, the times must match too.
      .$if(measured.length > 10, (query) =>
        query.where((eb) =>
          eb.or([
            eb(sql<number>`length(measured_at)`, "<=", 10),
            eb("measured_at", "=", measured),
          ]),
        ),
      )
      .$if(typeof replaces === "string", (query) =>
        query.where("id", "!=", String(replaces)),
      )
      .orderBy("measured_at")
      .orderBy("id")
      .execute();
    if (saved.length === 0) continue;
    const named: string[] = [];
    for (const result of saved) {
      const from = await sourcesNamed(trx, personId, result.id);
      named.push(
        `${change.kind.label(result)} on ${shownDate(String(result.measured_at))}${from.length > 0 ? `, from ${from.join(", ")}` : ""} (result ${result.id})`,
      );
    }
    repeats.push({
      at: change.at,
      item: change.item?.id,
      adding: `${change.kind.label(columns)} on ${shownDate(measured)}`,
      fix: `Already saved: ${named.join("; ")}. If this is the same result read again, leave it out${change.item ? ", or save the item as another_source of that result" : ""}. If it is another reading, or a correction the user agreed to that goes back to a value saved before, save again with save_anyway: true. Ask the user only when you can't tell.`,
    });
  }
  return repeats;
}

/** A record's current sources, in a few words each. */
async function sourcesNamed(
  trx: Transaction<Tables>,
  personId: string,
  id: string,
): Promise<string[]> {
  const sources = await trx
    .selectFrom("record_sources as s")
    .leftJoin("document_pages as p", (join) =>
      join
        .onRef("p.person_id", "=", "s.person_id")
        .onRef("p.document_id", "=", "s.document_id")
        .onRef("p.position", "=", "s.page"),
    )
    .select(["s.type", "s.page", "p.file_name"])
    .where("s.person_id", "=", personId)
    .where("s.kind", "=", "result")
    .where("s.record_id", "=", id)
    .where("s.removed_by", "is", null)
    .orderBy(sql`s.rowid`)
    .execute();
  return sources.map((source) => {
    switch (source.type) {
      case "document_page":
        return `${source.file_name ?? "a document"} page ${String(source.page)}`;
      case "message":
        return "the user's message";
      case "visit":
        return "a visit";
      default:
        return "a form the user filled in";
    }
  });
}

/**
 * What a change may set on a result read from a report:
 * its test with its numbers in the test's unit. What it prints and its date
 * change only by amendment.
 */
const UNPRINTED: readonly string[] = [
  "in_test",
  "test_number",
  "test_second_number",
];

/** Why the record can't take this action now. */
function stateProblem(
  kind: Kind,
  action: Asked,
  row: Row,
  given: Record<string, unknown>,
): string | undefined {
  if (
    kind.name === "result" &&
    row["document_id"] !== null &&
    action === "change" &&
    Object.keys(given).some((name) => !UNPRINTED.includes(name))
  ) {
    return "This result was read from a document, so what it prints and its date change only by amendment: add a new result with replaces set to this id. Only its test and its numbers in the test's unit change in place, in a change of their own.";
  }
  const removed = row["removed"] === 1;
  if (action === "change" && removed) {
    return `This ${kind.noun} is removed: restore it first.`;
  }
  if (action === "remove" && removed)
    return `This ${kind.noun} is already removed.`;
  if (action === "restore" && !removed)
    return `This ${kind.noun} isn't removed.`;
  if (action === "remove_source" && removed) {
    return `This ${kind.noun} is removed: restore it first.`;
  }
  return undefined;
}

/** Checks the final state, so removing and replacing can be in either order. */
async function checkAmendments(
  trx: Transaction<Tables>,
  personId: string,
  written: readonly Written[],
): Promise<void> {
  const parents = [
    ...new Set(
      written.flatMap(({ kind, after }) =>
        kind.name === "result" && typeof after["replaces_id"] === "string"
          ? [after["replaces_id"]]
          : [],
      ),
    ),
  ];
  if (parents.length === 0) return;
  const conflicts = await trx
    .selectFrom("results")
    .select("replaces_id")
    .where("person_id", "=", personId)
    .where("replaces_id", "in", parents)
    .where("removed", "=", 0)
    .groupBy("replaces_id")
    .having((eb) => eb.fn.countAll(), ">", 1)
    .orderBy("replaces_id")
    .execute();
  if (conflicts.length > 0) {
    throw new SaveRefused(
      "Nothing was saved.",
      conflicts.map(({ replaces_id }) => ({
        path: "changes",
        got: String(replaces_id),
        fix: "This save would leave more than one current amendment of this result. Ask the user which value is right, then save only that amendment; remove any other current amendment in the same save.",
      })),
    );
  }
}

/**
 * Checks each medicine as written, after its change is merged with what was
 * stored: reminders need times and a valid calendar rule when days is set.
 */
function checkReminders(written: readonly Written[]): void {
  const issues: Problem[] = [];
  for (const { kind, action, before, after } of written) {
    if (
      kind.name !== "medicine_use" ||
      after["remind"] !== 1 ||
      after["removed"] === 1 ||
      action === "remove" ||
      action === "link" ||
      action === "unlink"
    ) {
      continue;
    }
    if (after["times"] === null) {
      issues.push({
        path: "changes",
        got: kind.label(after),
        fix: "Reminders need times: turn reminders off too, or keep the times.",
      });
    }
    const checkingDays =
      action === "add" ||
      action === "restore" ||
      before === null ||
      before["remind"] !== 1 ||
      before["days"] !== after["days"];
    if (checkingDays && typeof after["days"] === "string") {
      const wrong = daysProblem(after["days"]);
      if (wrong) {
        issues.push({
          path: "changes",
          got: after["days"],
          fix: wrong,
        });
      }
    }
  }
  if (issues.length === 0) return;
  throw new SaveRefused("Nothing was saved.", issues);
}

/** Why a result can't be amended by a new one. */
async function replacedProblem(
  trx: Transaction<Tables>,
  personId: string,
  id: string,
): Promise<string | undefined> {
  const kind = kindNamed("result") as Kind;
  const row = await recordOf(trx, kind, personId, id);
  if (!row) return "No result with this id is in this person's record.";
  if (row["removed"] === 1) return "That result is removed.";
  return undefined;
}

/**
 * Writes one planned change with its sources, by save `operation`;
 * returns what was written.
 */
async function write(
  trx: Transaction<Tables>,
  where: Where,
  operation: string,
  change: Planned,
): Promise<Written> {
  const table = sql.table(change.kind.table);
  const columns: Row = { ...change.columns };
  const previous = linksIn(change.before ?? {});
  const requested = "links" in columns ? linksIn(columns) : previous;
  const main = { ...change.before, ...columns }.main_test_id;
  const next = requested.filter(
    (link) => link.kind !== "test" || link.id !== main,
  );
  delete columns.links;
  if (change.kind.name === "result" && "reference_range" in columns) {
    const range = parseReferenceRange(columns.reference_range as string | null);
    columns.ref_low = range?.low ?? null;
    columns.ref_high = range?.high ?? null;
  }
  let id = change.id ?? "";
  // A draft item's page, then the pages and Visits the change named.
  const cites: Cite[] = [
    ...(change.page
      ? [{ type: "document_page" as const, ...change.page }]
      : []),
    ...(change.cites ?? []),
  ];
  // The user's message, or what was entered in a form: this save's own.
  const message =
    where.form === undefined
      ? change.source && {
          type: "message" as const,
          entry_id: change.source.id,
          quote: change.source.quote ?? null,
          document_id: null,
          page: null,
          visit_id: null,
        }
      : {
          type: "form" as const,
          entry_id: null,
          document_id: null,
          page: null,
          visit_id: null,
        };
  /** Adds a source the record doesn't have now; false when it has it. */
  const addSource = async (
    source: NonNullable<typeof message> | Cite,
  ): Promise<boolean> => {
    const values =
      source.type === "message" || source.type === "form"
        ? source
        : {
            type: source.type,
            quote:
              source.type === "document_page" ? (source.quote ?? null) : null,
            bbox:
              source.type === "document_page" && source.bbox
                ? JSON.stringify(source.bbox)
                : null,
            entry_id: null,
            document_id:
              source.type === "document_page" ? source.document : null,
            page: source.type === "document_page" ? source.page : null,
            visit_id: source.type === "visit" ? (source.id ?? "") : null,
          };
    // Each form's save is a source of its own.
    if (
      values.type !== "form" &&
      (await currentRow(trx, where.personId, change.kind, id, values))
    ) {
      return false;
    }
    await trx
      .insertInto("record_sources")
      .values({
        person_id: where.personId,
        kind: change.kind.name,
        record_id: id,
        ...values,
        operation_id: operation,
        removed_by: null,
      })
      .execute();
    return true;
  };
  let already = false;
  switch (change.action) {
    case "add": {
      id = uuid();
      Object.assign(columns, { id, person_id: where.personId });
      if (change.kind.name === "result") columns["entered_at"] = where.now;
      if (change.report) {
        columns.document_id = change.report.document;
        columns.lab = change.report.issuer;
      }
      const names = Object.keys(columns);
      await sql`INSERT INTO ${table} (${sql.join(names.map((name) => sql.ref(name)))}) VALUES (${sql.join(names.map((name) => columns[name]))})`.execute(
        trx,
      );
      break;
    }
    case "link":
      already = !(await addSource(cites[0] as Cite));
      break;
    case "unlink": {
      const cite = cites[0] as Cite;
      let off = trx
        .updateTable("record_sources")
        .set({ removed_by: operation })
        .where("person_id", "=", where.personId)
        .where("kind", "=", change.kind.name)
        .where("record_id", "=", id)
        .where("removed_by", "is", null);
      off =
        cite.type === "visit"
          ? off.where("visit_id", "=", cite.id ?? "")
          : off
              .where("document_id", "=", cite.document)
              .where("page", "=", cite.page);
      await off.execute();
      break;
    }
    case "change":
    case "remove":
    case "restore": {
      const sets = Object.entries(columns).map(
        ([name, value]) => sql`${sql.ref(name)} = ${value}`,
      );
      if (sets.length)
        await sql`UPDATE ${table} SET ${sql.join(sets)} WHERE person_id = ${where.personId} AND id = ${id}`.execute(
          trx,
        );
    }
  }
  if (JSON.stringify(previous) !== JSON.stringify(next)) {
    // Insertion order determines the first link. Keep the unchanged prefix.
    let keep = 0;
    while (
      keep < previous.length &&
      previous[keep]?.kind === next[keep]?.kind &&
      previous[keep]?.id === next[keep]?.id
    )
      keep++;
    for (const link of previous.slice(keep)) {
      await trx
        .updateTable("record_links")
        .set({ removed_by: operation })
        .where("person_id", "=", where.personId)
        .where("from_kind", "=", change.kind.name)
        .where("from_id", "=", id)
        .where("to_kind", "=", link.kind)
        .where("to_id", "=", link.id)
        .where("removed_by", "is", null)
        .execute();
    }
    for (const link of next.slice(keep)) {
      await trx
        .insertInto("record_links")
        .values({
          person_id: where.personId,
          from_kind: change.kind.name,
          from_id: id,
          to_kind: link.kind,
          to_id: link.id,
          operation_id: operation,
        })
        .execute();
    }
  }
  // What the values now rest on: the user's message, the pages and Visits.
  if (change.action === "add" || change.action === "change") {
    if (message) await addSource(message);
    for (const cite of cites) await addSource(cite);
  }
  return {
    kind: change.kind,
    action: change.action,
    before: change.before ?? null,
    after: (await recordOf(trx, change.kind, where.personId, id)) as Row,
    source: change.source,
    page: change.page,
    cites: change.cites ?? [],
    item: change.item,
    ...(already && { already: true as const }),
  };
}

/** A source row of the record's that isn't taken off, matching `source`. */
function currentRow(
  trx: Transaction<Tables>,
  personId: string,
  kind: Kind,
  id: string,
  source: {
    type: "message" | "document_page" | "visit";
    entry_id: string | null;
    document_id: string | null;
    page: number | null;
    visit_id: string | null;
  },
) {
  let query = trx
    .selectFrom("record_sources")
    .select("record_id")
    .where("person_id", "=", personId)
    .where("kind", "=", kind.name)
    .where("record_id", "=", id)
    .where("type", "=", source.type)
    .where("removed_by", "is", null);
  query =
    source.type === "message"
      ? query.where("entry_id", "=", source.entry_id)
      : source.type === "visit"
        ? query.where("visit_id", "=", source.visit_id)
        : query
            .where("document_id", "=", source.document_id)
            .where("page", "=", source.page);
  return query.executeTakeFirst();
}

/**
 * The page or Visit `from` names, when it is one of the record's sources
 * now: what remove_source takes off.
 */
async function currentSource(
  trx: Transaction<Tables>,
  personId: string,
  kind: Kind,
  id: string,
  from: FromGiven,
): Promise<Cite | undefined> {
  if ("document" in from) {
    const linked = await trx
      .selectFrom("record_sources as s")
      .innerJoin("document_pages as p", (join) =>
        join
          .onRef("p.person_id", "=", "s.person_id")
          .onRef("p.document_id", "=", "s.document_id")
          .onRef("p.position", "=", "s.page"),
      )
      .select("p.file_name")
      .where("s.person_id", "=", personId)
      .where("s.kind", "=", kind.name)
      .where("s.record_id", "=", id)
      .where("s.document_id", "=", from.document)
      .where("s.page", "=", from.page)
      .where("s.removed_by", "is", null)
      .executeTakeFirst();
    return (
      linked && {
        type: "document_page",
        document: from.document,
        page: from.page,
        name: linked.file_name,
      }
    );
  }
  if (typeof from.visit !== "string") return undefined;
  const linked = await currentRow(trx, personId, kind, id, {
    type: "visit",
    entry_id: null,
    document_id: null,
    page: null,
    visit_id: from.visit,
  });
  return linked && { type: "visit", id: from.visit };
}

/**
 * "No known allergies" is never current beside an allergy that may be
 * active, whichever of them the save changed. A save of other kinds isn't
 * held up by them.
 */
async function checkAllergies(trx: Transaction<Tables>, personId: string) {
  const statements = await trx
    .selectFrom("none_known")
    .select("id")
    .where("person_id", "=", personId)
    .where("category", "=", "allergies")
    .where("removed", "=", 0)
    .execute();
  if (statements.length === 0) return;
  const allergies = await trx
    .selectFrom("allergies")
    .select(["id", "substance"])
    .where("person_id", "=", personId)
    .where("removed", "=", 0)
    .where("status", "!=", "inactive")
    .execute();
  if (allergies.length === 0) return;
  throw new SaveRefused("Nothing was saved.", [
    {
      path: "changes",
      got: describe({
        none_known: statements.map((s) => s.id),
        allergies: allergies.map((a) => `${a.id} ${a.substance}`),
      }),
      fix: "'No known allergies' can't be current beside an allergy that isn't inactive. In the same save, remove the statement, or remove the allergy or make it inactive, as the user said.",
    },
  ]);
}

/** The same save again, from what it wrote then. */
async function replay(
  trx: Transaction<Tables>,
  personId: string,
  operation: { id: string },
): Promise<Saved> {
  const { id } = operation;
  const rows = await trx
    .selectFrom("record_changes")
    .select(["kind", "record_id", "action"])
    .where("person_id", "=", personId)
    .where("operation_id", "=", id)
    .orderBy("seq")
    .execute();
  const { receipt } = await trx
    .selectFrom("operations as o")
    .leftJoin("transcript_entries as e", (join) =>
      join.onRef("e.person_id", "=", "o.person_id").onRef("e.id", "=", "o.id"),
    )
    .select(sql<string>`coalesce(o.receipt, e.text)`.as("receipt"))
    .where("o.person_id", "=", personId)
    .where("o.id", "=", id)
    .executeTakeFirstOrThrow();
  return {
    id,
    receipt,
    fresh: false,
    changes: rows.map((row) => ({
      kind: row.kind,
      action: row.action as Action,
      id: row.record_id,
    })),
    earlier: [],
  };
}

/** Longest value a receipt shows, in characters. */
const VALUE_MAX = 80;

/** The records links point at, as a receipt names them: "symptom Headache". */
type Links = Map<string, string>;

const linkKey = (kind: unknown, id: unknown) => `${String(kind)}:${String(id)}`;

/** The labels of every record the rows link to. */
async function linksOf(
  trx: Transaction<Tables>,
  personId: string,
  written: readonly Written[],
): Promise<Links> {
  const links: Links = new Map();
  const visit = kindNamed("visit") as Kind;
  for (const { cites, after, kind } of written) {
    const ids = cites.flatMap((cite) =>
      cite.type === "visit" && cite.id !== undefined ? [cite.id] : [],
    );
    if (kind.name === "visit") ids.push(String(after["id"]));
    for (const id of ids) {
      const row = await recordOf(trx, visit, personId, id);
      if (row) links.set(linkKey("visit", id), visitWords(row));
    }
  }
  const test = kindNamed("test") as Kind;
  for (const { before, after, kind } of written) {
    // A result names its test by the test's name; a test added, by its own.
    const ids =
      kind.name === "test"
        ? [after["id"]]
        : [
            before?.["test_id"],
            after["test_id"],
            before?.main_test_id,
            after.main_test_id,
          ];
    for (const id of ids) {
      if (typeof id !== "string" || links.has(linkKey("test", id))) continue;
      const row = await recordOf(trx, test, personId, id);
      if (row) links.set(linkKey("test", id), test.label(row));
    }
  }
  for (const { before, after } of written) {
    // An amended result names the one it replaces by its label.
    const replaced = after["replaces_id"];
    if (typeof replaced === "string") {
      const result = kindNamed("result") as Kind;
      const old = await recordOf(trx, result, personId, replaced);
      if (old) links.set(linkKey("replaces", replaced), result.label(old));
    }
    for (const row of [before, after]) {
      if (!row) continue;
      for (const link of linksIn(row)) {
        const kind = kindNamed(link.kind) as Kind;
        const linked = await recordOf(trx, kind, personId, link.id);
        if (linked)
          links
            .set(
              linkKey("member:" + link.kind, link.id),
              `${kind.noun} ${kind.label(linked)}`,
            )
            .set(linkKey("card:" + link.kind, link.id), kind.label(linked));
      }
    }
  }
  return links;
}

/** A field's stored columns, to tell whether a change changed it. */
const storedOf = (field: Field, row: Row) =>
  JSON.stringify(
    field.type === "date" || field.type === "due"
      ? [row[field.column], row[wordsColumn(field)], row["due_kind"]]
      : field.type === "amount"
        ? [row[field.column], row[unitColumn(field)]]
        : [row[field.column]],
  );

/** A field of a stored record, in full, as a receipt says it; undefined when unknown. */
function shownField(field: Field, row: Row, links: Links): string | undefined {
  const value =
    field.type === "due" && row["due_kind"] === "next_visit"
      ? "next_visit"
      : row[field.column];
  if (value === null || value === undefined) return undefined;
  if (field.said) return field.said(value);
  switch (field.type) {
    case "times":
      return typeof value === "string"
        ? (JSON.parse(value) as string[]).join(", ")
        : undefined;
    case "boolean":
      return value === 1 ? "yes" : "no";
    case "due":
    case "date": {
      if (value === "next_visit") return "at the next visit";
      const words = row[wordsColumn(field)];
      return `${shownDate(value as string)}${typeof words === "string" ? ` ("${words}")` : ""}`;
    }
    case "links":
      return (
        linksIn(row)
          .map(
            (link) =>
              links.get(linkKey("member:" + link.kind, link.id)) ?? link.id,
          )
          .join(", ") || undefined
      );
    case "amount":
      return `${String(Number(value))} ${String(row[unitColumn(field)])}`;
    case "test":
      return links.get(linkKey("test", value)) ?? (value as string);
    case "value":
      if (field.column === "replaces_id") {
        return links.get(linkKey("replaces", value)) ?? (value as string);
      }
      return typeof value === "number" ? String(value) : (value as string);
  }
}

/**
 * The same on a receipt's card: a date without the words it was said in, and
 * a linked record by its name.
 */
const cardField = (field: Field, row: Row, links: Links) => {
  if (field.type === "links") {
    return (
      linksIn(row)
        .map((link) => links.get(linkKey("card:" + link.kind, link.id)))
        .filter((name) => name !== undefined)
        .join(", ") || undefined
    );
  }
  const value = row[field.column];
  return (field.type === "date" || field.type === "due") &&
    typeof value === "string"
    ? shownDate(value)
    : shownField(field, row, links);
};

/** An added record's field on its card: "since 21 Dec 2026", "comes and goes". */
const cardWords = (field: Field, now: string) => {
  const word = field.card ?? field.shown;
  if (field.type === "boolean" && !field.said) {
    return now === "yes" ? word : `${word}: ${now}`;
  }
  return word === "" || word === "status" ? now : `${word} ${now}`;
};

const cut = (text: string) =>
  text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX - 1)}…` : text;

/**
 * An old and a new value, short enough for a receipt and still different:
 * long ones start shortly before where they differ.
 */
function apart(then: string, now: string): [string, string] {
  if (then.length <= VALUE_MAX && now.length <= VALUE_MAX) return [then, now];
  let same = 0;
  while (same < then.length && then[same] === now[same]) same++;
  // Up to 30 characters before the first difference, from a word's start
  // when one begins there; never past the difference.
  let from = Math.max(0, same - 30);
  const space = then.indexOf(" ", from);
  if (from > 0 && space !== -1 && space < same) from = space + 1;
  const tail = (text: string) =>
    from > 0 ? `…${cut(text.slice(from))}` : cut(text);
  return [tail(then), tail(now)];
}

/**
 * The receipt for a save, from the records as written: a "Saved" heading,
 * then one line per change in Markdown, with the record's name in bold and
 * each value in italics. Every value is literal text. A save of draft items
 * says where it came from ("Saved from Sunrise Labs August.pdf"), with no
 * counts: the AI's reply says what it did. Each line says the page it came
 * from; the screens fold a long list under the heading.
 */
function receiptText(written: readonly Written[], links: Links): string {
  const value = (text: string) =>
    text === "Not set" ? text : `*${literal(text)}*`;
  const documents = [
    ...new Map(
      written.flatMap((w) => (w.page ? [[w.page.document, w.page.name]] : [])),
    ).values(),
  ];
  /** A page or a Visit, as a receipt names it. */
  const cited = (cite: Cite) =>
    cite.type === "visit"
      ? `visit ${links.get(linkKey("visit", cite.id)) ?? String(cite.id)}`
      : `${cite.name}, page ${String(cite.page)}`;
  /** Where a line's record came from: the page, and the user's message. */
  const from = ({ page, source, item, cites }: Written) => {
    if (cites.length > 0) {
      return ` · from ${cites.map((cite) => literal(cited(cite))).join(", ")}${source ? ", and your message" : ""}`;
    }
    if (!page || !item) return "";
    const where =
      documents.length === 1
        ? `page ${String(page.page)}`
        : `${page.name}, page ${String(page.page)}`;
    return ` · ${literal(where)}${source ? ", and your message" : ""}`;
  };
  const lines = written.map((w) => {
    const { kind, action, before, after } = w;
    // A statement's or the profile's label says what it is: "no known
    // allergies (as of …)", "your profile".
    const name =
      kind.name === "none_known" || kind.single
        ? `**${literal(kind.label(after))}**`
        : `${kind.noun} **${literal(kind.label(after))}**`;
    if (action === "link" || action === "unlink") {
      const cite = w.cites[0];
      const page = value(
        cite
          ? cited(cite)
          : `${w.page?.name ?? "a document"}, page ${String(w.page?.page ?? "")}`,
      );
      if (w.already) return `- The ${name} already had ${page} as a source`;
      return action === "link"
        ? `- Added a source to ${name}: ${page} (its values stay as they are)`
        : `- Took a source off ${name}: ${page} (its values stay as they are)`;
    }
    const verb = {
      add: "Added",
      change: "Changed",
      remove: "Removed",
      restore: "Put back",
    }[action];
    if (action === "remove" || action === "restore") return `- ${verb} ${name}`;
    const details: string[] = [];
    for (const [key, field] of Object.entries(kind.fields)) {
      if (action === "add") {
        const now = shownField(field, after, links);
        if (now === undefined || now === "unknown") continue;
        // A yes or no that is always known says only a yes when added.
        if (
          field.type === "boolean" &&
          field.notNull &&
          after[field.column] === 0
        )
          continue;
        if (kind.inLabel.includes(key)) continue;
        // A number in the test's unit shows where it isn't the printed one.
        const printedAs = {
          test_number: "value_number",
          test_second_number: "second_number",
        }[key];
        if (printedAs !== undefined && after[key] === after[printedAs])
          continue;
        details.push(
          field.shown === "status"
            ? literal(cut(now))
            : `${field.shown} ${value(cut(now))}`,
        );
        continue;
      }
      if (before && storedOf(field, before) === storedOf(field, after)) {
        continue;
      }
      let then = (before && shownField(field, before, links)) ?? "Not set";
      let now = shownField(field, after, links) ?? "Not set";
      // Two linked records or tests of the same name are told apart by
      // their ids: a join of two Creatinine tests says which.
      if (then === now && field.type === "test") {
        const id = field.column;
        then = `${then} (${String(before?.[id])})`;
        now = `${now} (${String(after[id])})`;
      }
      [then, now] = apart(then, now);
      details.push(`${field.shown} ${value(then)} → ${value(now)}`);
    }
    // An added record's fields are a list; a change's are separate changes.
    const said =
      details.length > 0
        ? `: ${details.join(action === "add" ? ", " : "; ")}`
        : "";
    return `- ${verb} ${name}${said}${from(w)}`;
  });
  if (!written.some((w) => w.item)) return `**Saved**\n\n${lines.join("\n")}`;
  const what =
    documents.length === 1
      ? literal(documents[0] ?? "")
      : `${String(documents.length)} documents`;
  return `**Saved** from ${what}\n\n${lines.join("\n")}`;
}

/** Single-line plain text for structured receipt fields (no Markdown escaping). */
const plain = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();

/** Short generic category noun for a record kind. */
function receiptCategory(kind: Kind, row: Row): string {
  switch (kind.name) {
    case "medicine_use":
      return "Medicine";
    case "symptom":
      return "Symptom";
    case "condition":
      return "Condition";
    case "allergy":
      return "Allergy";
    case "result":
      return row["category"] === "measurement" ? "Measurement" : "Lab result";
    case "visit":
      return "Visit";
    case "care_event":
      return row["type"] === "immunisation"
        ? "Immunisation"
        : row["type"] === "procedure"
          ? "Procedure"
          : "Care event";
    case "none_known":
      return "Allergies";
    case "profile":
      return "Profile";
    case "test":
      return "Test";
    case "follow_up":
      return "Follow-up";
    default:
      return kind.noun.slice(0, 1).toUpperCase() + kind.noun.slice(1);
  }
}

/** In-app Rufi path for opening a saved record, or undefined when removed. */
function receiptPath(w: Written): string | undefined {
  if (w.action === "remove" || w.after["removed"] === 1) return undefined;
  const rawId = w.after["id"];
  if (typeof rawId !== "string" || rawId === "") return undefined;
  const id = encodeURIComponent(rawId);
  switch (w.kind.name) {
    case "thread":
      return undefined;
    case "result": {
      if (w.after["category"] === "measurement") {
        return `/record/measurement?open=${id}`;
      }
      const testId = w.after["test_id"];
      if (typeof testId === "string" && testId !== "") {
        return `/tests/${encodeURIComponent(testId)}?open=${id}`;
      }
      return `/record/lab_result?open=${id}`;
    }
    case "test":
      return `/tests/${id}`;
    case "visit":
      return `/visits/${id}`;
    case "follow_up":
      return `/follow-ups?open=${id}`;
    case "none_known":
      return "/record/allergy";
    case "profile":
      return "/settings/profile";
    default:
      return `/record/${w.kind.name}?open=${id}`;
  }
}

/** Structured receipt payload for crisp card rendering across Web and iPhone. */
function receiptDataOf(written: readonly Written[], links: Links): ReceiptData {
  const documents = [
    ...new Map(
      written.flatMap((w) => (w.page ? [[w.page.document, w.page.name]] : [])),
    ).values(),
  ];
  const cited = (cite: Cite) =>
    cite.type === "visit"
      ? `Visit ${links.get(linkKey("visit", cite.id)) ?? String(cite.id)}`
      : `${cite.name}, p. ${String(cite.page)}`;

  const rank = (w: Written) =>
    w.kind.name === "result"
      ? 0
      : w.kind.name === "medicine_use"
        ? 1
        : w.kind.name === "test" && w.action === "add"
          ? 3
          : 2;
  const items: ReceiptItem[] = written
    .toSorted((a, b) => rank(a) - rank(b))
    .map((w) => {
      const { kind, action, before, after } = w;
      const result = kind.name === "result" && action === "add";
      const rawLabel = plain(
        result
          ? [
              kind.label({
                ...after,
                test_name:
                  links.get(linkKey("test", after.test_id)) ?? after.test_name,
              }),
              after.flag_text,
            ]
              .filter(Boolean)
              .join(" · ")
          : kind.label(after),
      );
      const label =
        kind.name === "none_known" || kind.single
          ? rawLabel.slice(0, 1).toUpperCase() + rawLabel.slice(1)
          : rawLabel;
      const category = receiptCategory(kind, after);
      const path = receiptPath(w);

      let detail: string | undefined;
      let source: string | undefined;

      if (action === "link" || action === "unlink") {
        const cite = w.cites[0];
        const target = plain(
          cite
            ? cited(cite)
            : `${w.page?.name ?? "a document"}, p. ${String(w.page?.page ?? "")}`,
        );
        if (w.already) {
          detail = `Already linked to ${target}`;
        } else {
          detail =
            action === "link"
              ? `Source: ${target}`
              : `Removed source: ${target}`;
        }
      } else if (action === "add" || action === "change") {
        const parts: string[] = [];
        for (const [key, field] of Object.entries(kind.fields)) {
          if (action === "add") {
            const now = cardField(field, after, links);
            if (now === undefined || now === "unknown") continue;
            if (
              field.type === "boolean" &&
              field.notNull &&
              after[field.column] === 0
            ) {
              continue;
            }
            if (kind.inLabel.includes(key)) continue;
            if (result && key === "flag") continue;
            // The item is named by its test; what the lab called it, if
            // that differs.
            if (kind.name === "result" && key === "in_test") {
              const printed = plain(String(after["test_name"]));
              if (now !== printed) parts.push(`printed as ${printed}`);
              continue;
            }
            if (
              kind.name === "care_event" &&
              key === "type" &&
              (now === "immunisation" || now === "procedure")
            ) {
              continue;
            }
            const printedAs = {
              test_number: "value_number",
              test_second_number: "second_number",
            }[key];
            if (printedAs !== undefined && after[key] === after[printedAs]) {
              continue;
            }
            parts.push(cardWords(field, plain(cut(now))));
            continue;
          }
          if (before && storedOf(field, before) === storedOf(field, after)) {
            continue;
          }
          let then = (before && cardField(field, before, links)) ?? "Not set";
          let now = cardField(field, after, links) ?? "Not set";
          if (then === now && field.type === "test") {
            const col = field.column;
            then = `${then} (${String(before?.[col])})`;
            now = `${now} (${String(after[col])})`;
          }
          [then, now] = apart(then, now);
          parts.push(`${field.shown} ${plain(then)} → ${plain(now)}`);
        }
        if (parts.length > 0) detail = parts.join(" · ");

        if (w.cites.length > 0) {
          const sources = w.cites.map((cite) => plain(cited(cite)));
          if (w.source) sources.push("Your message");
          source = sources.join(" · ");
        } else if (w.page && w.item) {
          const where =
            documents.length === 1
              ? `p. ${String(w.page.page)}`
              : `${plain(w.page.name)}, p. ${String(w.page.page)}`;
          source = w.source ? `${where} · Your message` : where;
        } else if (w.source) {
          source = "Your message";
        }
      }

      return {
        action,
        category,
        label,
        ...(kind.name === "result" && {
          name: plain(
            links.get(linkKey("test", after["test_id"])) ??
              String(after["test_name"]),
          ),
          value: [after.value_text, after.unit].filter(Boolean).join(" "),
          ...(typeof after.flag_text === "string" && { flag: after.flag_text }),
          ...(typeof after.measured_at === "string" && {
            date: after.measured_at,
          }),
        }),
        ...(detail !== undefined && detail !== "" && { detail }),
        ...(source !== undefined && source !== "" && { source }),
        ...(path !== undefined && { path }),
      };
    });

  const title = !written.some((w) => w.item)
    ? "Saved"
    : documents.length === 1
      ? `Saved from ${plain(documents[0] ?? "")}`
      : `Saved from ${String(documents.length)} documents`;

  return { title, items };
}
