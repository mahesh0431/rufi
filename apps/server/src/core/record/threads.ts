import type { ShownRow, LabTest } from "@rufi/contracts/record";
import { type Kysely } from "kysely";
import type { Tables } from "../store/tables.ts";
import { dateColumn, kindNamed, type Kind, type Row } from "./kinds.ts";
import { linksIn } from "./read.ts";
import { shown, stored, testPages } from "./views.ts";

type Db = Kysely<Tables>;
function when(row: ShownRow) {
  if ("problem" in row) return "";
  const kind = kindNamed(row.kind) as Kind;
  const date = (row as Row)[kind.dated ?? dateColumn(kind) ?? ""];
  return typeof date === "string"
    ? date
    : date && typeof date === "object" && "date" in date
      ? String(date.date)
      : "";
}
const newest = (a: ShownRow, b: ShownRow) => when(b).localeCompare(when(a));

async function threadPages(db: Db, person: string, id?: string) {
  const kind = kindNamed("thread") as Kind;
  let query = db
    .selectFrom("threads")
    .select("id")
    .where("person_id", "=", person)
    .where("removed", "=", 0);
  if (id !== undefined) query = query.where("id", "=", id);
  const pages = [];
  for (const item of await query.execute()) {
    const raw = await stored(db, person, kind, item.id);
    if (!raw) continue;
    const thread = shown(kind, raw);
    const members = linksIn(raw);
    if (typeof raw.main_test_id === "string")
      members.unshift({ kind: "test", id: raw.main_test_id });
    const records: ShownRow[] = [];
    const tests: LabTest[] = [];
    const names: ShownRow[] = [];
    for (const member of members) {
      const target = kindNamed(member.kind) as Kind;
      const value = await stored(db, person, target, member.id);
      if (value && !value.removed)
        (member.kind === "test" ? names : records).push(shown(target, value));
    }
    const values = await testPages(db, person, names);
    const main = values.find((p) => p.test.id === raw.main_test_id);
    for (const page of values) {
      const latest = page.values[0]?.row;
      if (latest)
        tests.push({ test: page.test, latest, count: page.values.length });
    }
    tests.sort((a, b) => newest(a.latest, b.latest));
    records.sort(newest);
    const next = records.findLast(
      (row) =>
        !("problem" in row) &&
        ((row.kind === "visit" && row.status === "planned") ||
          (row.kind === "follow_up" &&
            row.status === "open" &&
            typeof row.due === "object")),
    );
    const summary = {
      thread,
      ...(main && {
        main: {
          test: main.test,
          latest: main.values[0]?.row ?? null,
          line: main.line,
        },
      }),
      conditions: records.filter((row) => row.kind === "condition"),
      medicines: records.filter(
        (row) =>
          !("problem" in row) &&
          row.kind === "medicine_use" &&
          row.status === "current",
      ),
      ...(next && { next }),
    };
    const latest = [...records, ...tests.map((t) => t.latest)].sort(newest)[0];
    pages.push({ summary, tests, records, at: latest ? when(latest) : "" });
  }
  return pages.sort((a, b) => b.at.localeCompare(a.at));
}

export function threadViews(store: import("../store/database.ts").Store) {
  const read = <A>(work: (db: Db) => Promise<A>) =>
    store.query.transaction().execute(work);
  return {
    threads: (personId: string) =>
      read(async (db) => ({
        threads: (await threadPages(db, personId)).map((p) => p.summary),
      })),
    thread: (personId: string, id: string) =>
      read(async (db) => {
        const page = (await threadPages(db, personId, id))[0];
        return (
          page && { ...page.summary, tests: page.tests, records: page.records }
        );
      }),
  };
}
