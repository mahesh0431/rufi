// save_changes: the one way the AI changes the record, after the user said
// yes in Rufi's chat (docs/adr/0005). Only Rufi's own chat can save, and
// only in a turn the user started. dismiss_items: draft items the user
// doesn't want saved, never saved later.
import {
  DismissInput,
  DismissRefused,
  type Dismissed,
} from "../record/items.ts";
import { KINDS, type Field } from "../record/kinds.ts";
import { SaveInput, SaveRefused, type Saved } from "../record/save.ts";
import { defineTool, Refusal } from "./registry.ts";

/** Receipt lines the AI gets back at most; the rest are in Rufi's receipt. */
const RECEIPT_LINES = 20;

/** Non-obvious field format hints (enums and types are in the JSON schema). */
function hintOf(field: Field): string {
  if (field.takes !== undefined) return field.takes;
  return field.type === "times" ? ' (["HH:MM"])' : "";
}

const named = (fields: Record<string, Field>, names: readonly string[]) =>
  names.map((name) => `${name}${hintOf(fields[name] as Field)}`).join(", ");

const FIELDS = [
  'Date format: {"date":"YYYY|YYYY-MM|YYYY-MM-DD|YYYY-MM-DDTHH:MM","words":"..."} (local time, user precision; anchor relative dates like "yesterday" to the original message\'s read_chat.at, not the approval turn).',
  ...KINDS.map(
    (kind) => `${kind.name}: ${named(kind.fields, Object.keys(kind.fields))}`,
  ),
].join("\n");

export const saveChanges = defineTool({
  name: "save_changes",
  description: `Saves to the active person's record (all or nothing, no count limit, idempotent) only after explicit user yes to these exact changes in this chat. Never claim saved without this answer.
- changes: add, change (given fields only; null clears, status/certainty take "unknown"), remove (kept in history), restore, link, or remove_source. id from get_overview/get_records (omit on add). ref ("v1") lets later changes in this save cite {visit:{ref:"v1"}} or in_test:{ref:"t1"} (add target first). from cites [{document,page}] or [{visit:id|{ref}}]. source is the read_chat position of an earlier user message with the facts (omit if in this turn or solely from \`from\` — a bare yes is not a source). Results need category (lab|measurement), in_test (test id or {ref}), and test_number/test_second_number in the test's unit (omit if unsure); amended results (replaces) inherit category and in_test unless given; re-give test_number (or null) if changing in_test or printed number. Document-sourced results change only category/in_test/test numbers in place; values/date change only by amendment. Tests are never removed.
- items: draft items ({item,version} from get_documents) as new (needs category, in_test), another_source (record:{id,version} or {item} of a new item in this save; no category/in_test/fix), or correction (record:{id,version}; inherits category/in_test). Stored values/date apply automatically; pass value_number/comparator only if user edited value_text on the page; fix ({source?,fields}) only for chat corrections or a missing date. Already-saved current items return earlier save; dismissed/stale versions refuse all.
- Duplicate guard: matching existing result (test, day, value+unit, and time if both have one) refuses with a warning; only after Rufi warns on this save, pass save_anyway:true for a distinct reading or user-agreed correction back to a prior value.
${FIELDS}`,
  input: SaveInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [
    {
      changes: [
        {
          kind: "medicine_use",
          action: "add",
          fields: {
            name: "Magnesium",
            strength: "200 mg",
            directions: "at night",
            status: "current",
            started: { date: "2026-09-28", words: "last Monday" },
          },
        },
      ],
    },
    {
      changes: [
        {
          kind: "medicine_use",
          action: "change",
          id: "0199a0f2-7c1e-7d3a-9b1e-3f5c2a1d4e6f",
          fields: { status: "stopped" },
        },
        {
          kind: "symptom",
          action: "add",
          fields: { name: "Stomach upset" },
        },
      ],
    },
    {
      changes: [
        {
          kind: "result",
          action: "add",
          fields: {
            test: "HbA1c",
            value: "6.8",
            category: "lab",
            number: 6.8,
            measured: { date: "2026-10-03", words: "3 Oct" },
            in_test: "0199a0f2-0000-7000-8000-00000000000c",
            test_number: 6.8,
          },
        },
      ],
    },
    {
      changes: [
        {
          kind: "result",
          action: "change",
          id: "0199a0f2-0000-7000-8000-00000000000b",
          source: 41,
          fields: { category: "measurement" },
        },
      ],
    },
    {
      changes: [
        {
          kind: "result",
          action: "remove_source",
          id: "0199a0f2-0000-7000-8000-00000000000a",
          from: [{ document: "0199a0f2-0000-7000-8000-0000000000d1", page: 2 }],
        },
      ],
    },
    {
      changes: [
        {
          kind: "visit",
          action: "add",
          ref: "v1",
          from: [{ document: "0199a0f2-0000-7000-8000-0000000000d2", page: 1 }],
          fields: {
            setting: "Clinic",
            date: { date: "2026-08-20", words: "20/08/2026" },
            doctor: "Dr A. Fictional",
            place: "Lakeview Family Clinic",
            reason: "Iron deficiency anaemia",
            as_written:
              "**Diagnosis:** Iron deficiency anaemia\n\n**Rx**\n1. Ferrous sulfate 200 mg once daily\n\n**Review** in 6 weeks",
          },
        },
        {
          kind: "medicine_use",
          action: "link",
          id: "0199a0f2-7c1e-7d3a-9b1e-3f5c2a1d4e6f",
          from: [{ visit: { ref: "v1" } }],
        },
      ],
    },
    {
      changes: [
        {
          kind: "test",
          action: "add",
          ref: "t1",
          fields: { name: "Creatinine", section: "Kidney", unit: "mg/dL" },
        },
      ],
      items: [
        {
          item: "0199a0f2-0000-7000-8000-000000000001",
          version: 1,
          as: "new",
          category: "lab",
          in_test: { ref: "t1" },
          test_number: 1.1,
        },
        {
          item: "0199a0f2-0000-7000-8000-000000000002",
          version: 1,
          as: "another_source",
          record: { id: "0199a0f2-0000-7000-8000-00000000000a", version: null },
        },
        {
          item: "0199a0f2-0000-7000-8000-000000000003",
          version: 2,
          as: "new",
          category: "lab",
          in_test: "0199a0f2-0000-7000-8000-00000000000c",
          test_number: 132,
          fix: { fields: { value: "132", number: 132 } },
        },
      ],
    },
  ],
  run: async (input, { save, callId }) => {
    if (!save || callId === undefined) {
      throw new Refusal("Changes can be saved only in Rufi's own chat.");
    }
    try {
      return savedResult(await save(input, callId));
    } catch (error) {
      if (error instanceof SaveRefused) {
        throw new Refusal(error.message, error.problems);
      }
      throw error;
    }
  },
});

/** What save_changes answers for a save. */
export function savedResult(saved: Saved) {
  const lines = saved.receipt.split("\n");
  const receipt =
    lines.length > RECEIPT_LINES
      ? `${lines.slice(0, RECEIPT_LINES).join("\n")}\n(${String(lines.length - RECEIPT_LINES)} more lines in Rufi's receipt in the chat)`
      : saved.receipt;
  return {
    ...(saved.receipt !== "" && { receipt }),
    changes: saved.changes,
    ...(saved.earlier.length > 0 && { already_saved: saved.earlier }),
    ...(saved.fresh
      ? saved.earlier.length > 0 && {
          note: "The items in already_saved weren't saved again: each is in the record already, as its earlier save put it.",
        }
      : saved.receipt === ""
        ? {
            note: "Nothing was saved, and Rufi added no receipt: every item is in the record already, as its earlier save in already_saved put it. If the user asked for something else, read the result with get_records and tell them.",
          }
        : { note: "This call was already saved." }),
  };
}

/** What dismiss_items answers for a dismissal. */
export const dismissedResult = (done: Dismissed) => ({
  dismissed: done.dismissed,
  ...(done.already.length > 0 && { already_dismissed: done.already }),
  ...(done.fresh && { receipt: done.receipt }),
});

export const dismissItems = defineTool({
  name: "dismiss_items",
  description:
    "Permanently dismisses draft items after you named them and the user clearly said yes in this chat ('it isn't mine' alone is not yes). Requires each item's version from get_documents (stale versions refuse all); saved items can't be dismissed (remove via save_changes).",
  input: DismissInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [
    { items: [{ item: "0199a0f2-0000-7000-8000-000000000004", version: 1 }] },
  ],
  run: async (input, { dismiss, callId }) => {
    if (!dismiss || callId === undefined) {
      throw new Refusal("Items can be dismissed only in Rufi's own chat.");
    }
    try {
      return dismissedResult(await dismiss(input, callId));
    } catch (error) {
      if (error instanceof DismissRefused) {
        throw new Refusal(error.message, error.problems);
      }
      throw error;
    }
  },
});
