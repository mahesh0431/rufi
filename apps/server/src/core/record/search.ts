// Strictly person-scoped substring search across a person's active health
// records and live documents (`GET /api/people/:personId/search?q=...`).
import type { SearchItem, SearchResults } from "@rufi/contracts/record";
import { sql, type Kysely } from "kysely";
import { briefTitle } from "../briefs/briefs.ts";
import { documentName } from "../documents/naming.ts";
import type { Tables } from "../store/tables.ts";
import { kindNamed, type Kind } from "./kinds.ts";
import { isCurrent } from "./read.ts";

type Db = Kysely<Tables>;

const MAX_RESULTS = 25;
const MAX_QUERY_CHARS = 200;

const kindOf = (name: string) => kindNamed(name) as Kind;

/** Escapes SQLite LIKE wildcards (`\`, `%`, `_`) so input is matched literally. */
function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

const joinParts = (parts: readonly (string | null | undefined)[]): string =>
  parts
    .map((part) => (part ?? "").trim())
    .filter((part) => part.length > 0)
    .join(" · ");

function withSubtitle(
  item: Omit<SearchItem, "subtitle">,
  subtitle: string,
): SearchItem {
  return subtitle.length > 0 ? { ...item, subtitle } : item;
}

/**
 * Searches one person's active/saved health records and live documents for
 * `rawQuery` (case-insensitive substring). Always returns at most 25 items
 * with valid person-scoped paths, and `[]` for an empty query.
 */
export async function searchRecord(
  db: Db,
  personId: string,
  rawQuery: string | undefined,
): Promise<SearchResults> {
  const trimmed = (rawQuery ?? "").trim().slice(0, MAX_QUERY_CHARS);
  if (trimmed.length === 0) return { items: [] };

  const pattern = `%${escapeLike(trimmed.toLowerCase())}%`;
  const like = (column: string) =>
    sql<boolean>`lower(coalesce(${sql.ref(column)}, '')) LIKE ${pattern} ESCAPE '\\'`;
  const base = `/people/${encodeURIComponent(personId)}`;
  const items: SearchItem[] = [];
  const remaining = () => MAX_RESULTS - items.length;

  // 1. Medicines
  if (remaining() > 0) {
    const meds = await db
      .selectFrom("medicine_uses as r")
      .select([
        "r.id",
        "r.name",
        "r.display_name",
        "r.strength",
        "r.amount",
        "r.directions",
        "r.status",
      ])
      .where("r.person_id", "=", personId)
      .where(isCurrent(kindOf("medicine_use"), "r"))
      .where((eb) =>
        eb.or([
          like("r.name"),
          like("r.display_name"),
          like("r.strength"),
          like("r.purpose"),
          like("r.directions"),
        ]),
      )
      .orderBy(sql`CASE WHEN r.status = 'current' THEN 0 ELSE 1 END`)
      .orderBy("r.name")
      .limit(remaining())
      .execute();
    for (const m of meds) {
      const title =
        m.display_name ?? [m.name, m.strength].filter(Boolean).join(" ");
      const subtitle = joinParts([
        m.directions ?? m.amount,
        m.status !== "unknown" ? m.status : null,
      ]);
      items.push(
        withSubtitle(
          {
            id: m.id,
            kind: "medicine_use",
            title,
            path: `${base}/record/medicine_use?open=${encodeURIComponent(m.id)}`,
          },
          subtitle,
        ),
      );
    }
  }

  // 2. Lab tests (only tests with at least one current lab result for this person)
  const matchedTestIds = new Set<string>();
  const resultKind = kindOf("result");
  if (remaining() > 0) {
    const tests = await db
      .selectFrom("tests as t")
      .select(["t.id", "t.name", "t.section", "t.unit"])
      .where("t.person_id", "=", personId)
      .where("t.removed", "=", 0)
      .where(
        sql<boolean>`EXISTS (SELECT 1 FROM results r WHERE r.person_id = t.person_id AND r.test_id = t.id AND t.category = 'lab' AND ${isCurrent(resultKind, "r")})`,
      )
      .where((eb) => eb.or([like("t.name"), like("t.section")]))
      .orderBy("t.name")
      .limit(remaining())
      .execute();
    for (const t of tests) {
      matchedTestIds.add(t.id);
      items.push(
        withSubtitle(
          {
            id: t.id,
            kind: "test",
            title: t.name,
            path: `${base}/tests/${encodeURIComponent(t.id)}`,
          },
          joinParts([t.section, t.unit]),
        ),
      );
    }
  }

  // 3. Individual current lab results whose printed name / value / context matched
  if (remaining() > 0) {
    let labQuery = db
      .selectFrom("results as r")
      .innerJoin("tests as t", (join) =>
        join
          .onRef("t.id", "=", "r.test_id")
          .onRef("t.person_id", "=", "r.person_id"),
      )
      .select([
        "r.id",
        "r.test_id",
        "r.test_name",
        "r.value_text",
        "r.unit",
        "r.measured_at",
      ])
      .where("r.person_id", "=", personId)
      .where("t.category", "=", "lab")
      .where(isCurrent(resultKind, "r"))
      .where((eb) =>
        eb.or([
          like("r.test_name"),
          like("r.value_text"),
          like("r.context_text"),
        ]),
      );
    if (matchedTestIds.size > 0) {
      labQuery = labQuery.where("r.test_id", "not in", [...matchedTestIds]);
    }
    const labs = await labQuery
      .orderBy("r.measured_at", "desc")
      .limit(remaining())
      .execute();
    for (const r of labs) {
      const value = [r.value_text, r.unit].filter(Boolean).join(" ");
      items.push(
        withSubtitle(
          {
            id: r.id,
            kind: "lab_result",
            title: r.test_name,
            path: `${base}/tests/${encodeURIComponent(r.test_id)}?open=${encodeURIComponent(r.id)}`,
          },
          joinParts([value, r.measured_at?.slice(0, 10)]),
        ),
      );
    }
  }

  // 4. Vitals / Measurements
  if (remaining() > 0) {
    const measurements = await db
      .selectFrom("results as r")
      .innerJoin("tests as t", (join) =>
        join
          .onRef("t.id", "=", "r.test_id")
          .onRef("t.person_id", "=", "r.person_id"),
      )
      .select([
        "r.id",
        "r.test_name",
        "r.value_text",
        "r.unit",
        "r.measured_at",
      ])
      .where("r.person_id", "=", personId)
      .where("t.category", "=", "measurement")
      .where(isCurrent(resultKind, "r"))
      .where((eb) =>
        eb.or([
          like("r.test_name"),
          like("r.value_text"),
          like("r.context_text"),
        ]),
      )
      .orderBy("r.measured_at", "desc")
      .limit(remaining())
      .execute();
    for (const m of measurements) {
      const value = [m.value_text, m.unit].filter(Boolean).join(" ");
      items.push(
        withSubtitle(
          {
            id: m.id,
            kind: "measurement",
            title: m.test_name,
            path: `${base}/record/measurement?open=${encodeURIComponent(m.id)}`,
          },
          joinParts([value, m.measured_at?.slice(0, 10)]),
        ),
      );
    }
  }

  // 5. Conditions
  if (remaining() > 0) {
    const conditions = await db
      .selectFrom("conditions as r")
      .select(["r.id", "r.name", "r.status", "r.details"])
      .where("r.person_id", "=", personId)
      .where(isCurrent(kindOf("condition"), "r"))
      .where((eb) => eb.or([like("r.name"), like("r.details")]))
      .orderBy("r.name")
      .limit(remaining())
      .execute();
    for (const c of conditions) {
      items.push(
        withSubtitle(
          {
            id: c.id,
            kind: "condition",
            title: c.name,
            path: `${base}/record/condition?open=${encodeURIComponent(c.id)}`,
          },
          joinParts([c.status !== "unknown" ? c.status : null, c.details]),
        ),
      );
    }
  }

  // 6. Allergies
  if (remaining() > 0) {
    const allergies = await db
      .selectFrom("allergies as r")
      .select(["r.id", "r.substance", "r.reaction", "r.status"])
      .where("r.person_id", "=", personId)
      .where(isCurrent(kindOf("allergy"), "r"))
      .where((eb) => eb.or([like("r.substance"), like("r.reaction")]))
      .orderBy("r.substance")
      .limit(remaining())
      .execute();
    for (const a of allergies) {
      items.push(
        withSubtitle(
          {
            id: a.id,
            kind: "allergy",
            title: a.substance,
            path: `${base}/record/allergy?open=${encodeURIComponent(a.id)}`,
          },
          joinParts([a.reaction, a.status !== "unknown" ? a.status : null]),
        ),
      );
    }
  }

  // 7. Visits
  if (remaining() > 0) {
    const visits = await db
      .selectFrom("visits as r")
      .select([
        "r.id",
        "r.reason",
        "r.doctor",
        "r.place",
        "r.setting",
        "r.date",
      ])
      .where("r.person_id", "=", personId)
      .where(isCurrent(kindOf("visit"), "r"))
      .where((eb) =>
        eb.or([
          like("r.reason"),
          like("r.doctor"),
          like("r.place"),
          like("r.setting"),
        ]),
      )
      .orderBy("r.date", "desc")
      .limit(remaining())
      .execute();
    for (const v of visits) {
      const title =
        v.reason ??
        v.doctor ??
        v.place ??
        (v.setting !== "unknown" ? v.setting : "Visit");
      items.push(
        withSubtitle(
          {
            id: v.id,
            kind: "visit",
            title,
            path: `${base}/visits/${encodeURIComponent(v.id)}`,
          },
          joinParts([v.date?.slice(0, 10), v.doctor, v.place]),
        ),
      );
    }
  }

  // 8. Symptoms
  if (remaining() > 0) {
    const symptoms = await db
      .selectFrom("symptoms as r")
      .select(["r.id", "r.name", "r.status", "r.location", "r.severity"])
      .where("r.person_id", "=", personId)
      .where(isCurrent(kindOf("symptom"), "r"))
      .where((eb) =>
        eb.or([like("r.name"), like("r.location"), like("r.details")]),
      )
      .orderBy("r.name")
      .limit(remaining())
      .execute();
    for (const s of symptoms) {
      items.push(
        withSubtitle(
          {
            id: s.id,
            kind: "symptom",
            title: s.name,
            path: `${base}/record/symptom?open=${encodeURIComponent(s.id)}`,
          },
          joinParts([
            s.status !== "unknown" ? s.status : null,
            s.location,
            s.severity,
          ]),
        ),
      );
    }
  }

  // 9. Care events
  if (remaining() > 0) {
    const careEvents = await db
      .selectFrom("care_events as r")
      .select(["r.id", "r.name", "r.date", "r.provider"])
      .where("r.person_id", "=", personId)
      .where(isCurrent(kindOf("care_event"), "r"))
      .where((eb) =>
        eb.or([like("r.name"), like("r.provider"), like("r.details")]),
      )
      .orderBy("r.date", "desc")
      .limit(remaining())
      .execute();
    for (const e of careEvents) {
      items.push(
        withSubtitle(
          {
            id: e.id,
            kind: "care_event",
            title: e.name,
            path: `${base}/record/care_event?open=${encodeURIComponent(e.id)}`,
          },
          joinParts([e.date?.slice(0, 10), e.provider]),
        ),
      );
    }
  }

  // 10. Follow-ups
  if (remaining() > 0) {
    const followUps = await db
      .selectFrom("follow_ups as r")
      .select(["r.id", "r.title", "r.due_date as due", "r.status"])
      .where("r.person_id", "=", personId)
      .where(isCurrent(kindOf("follow_up"), "r"))
      .where((eb) => eb.or([like("r.title"), like("r.outcome")]))
      .orderBy(sql`CASE WHEN r.status = 'open' THEN 0 ELSE 1 END`)
      .orderBy("r.due_date")
      .limit(remaining())
      .execute();
    for (const f of followUps) {
      items.push(
        withSubtitle(
          {
            id: f.id,
            kind: "follow_up",
            title: f.title,
            path: `${base}/follow-ups?open=${encodeURIComponent(f.id)}`,
          },
          joinParts([f.due, f.status]),
        ),
      );
    }
  }

  // 11. Live sent documents (matched on issuer, report number, kind, or any page filename)
  if (remaining() > 0) {
    const docs = await db
      .selectFrom("documents as d")
      .select(["d.id", "d.issuer", "d.date", "d.kind"])
      .where("d.person_id", "=", personId)
      .where("d.deleted_at", "is", null)
      .where("d.sent_at", "is not", null)
      .where((eb) =>
        eb.or([
          like("d.issuer"),
          like("d.report_number"),
          like("d.kind"),
          sql<boolean>`EXISTS (SELECT 1 FROM document_pages p WHERE p.person_id = d.person_id AND p.document_id = d.id AND lower(p.file_name) LIKE ${pattern} ESCAPE '\\')`,
        ]),
      )
      .orderBy("d.added_at", "desc")
      .limit(remaining())
      .execute();

    if (docs.length > 0) {
      const docIds = docs.map((d) => d.id);
      const pages = await db
        .selectFrom("document_pages")
        .select(["document_id", "file_name"])
        .where("person_id", "=", personId)
        .where("document_id", "in", docIds)
        .orderBy("position")
        .execute();
      const filesByDoc = new Map<string, string[]>();
      for (const page of pages) {
        const list = filesByDoc.get(page.document_id) ?? [];
        list.push(page.file_name);
        filesByDoc.set(page.document_id, list);
      }
      for (const d of docs) {
        const files = filesByDoc.get(d.id) ?? [];
        const title =
          files.length > 0 ? documentName(files) : (d.issuer ?? "A document");
        items.push(
          withSubtitle(
            {
              id: d.id,
              kind: "document",
              title,
              path: `${base}/documents/${encodeURIComponent(d.id)}`,
            },
            joinParts([d.issuer, d.date]),
          ),
        );
      }
    }
  }

  // 12. Visit briefs (matched on extracted title)
  if (remaining() > 0) {
    const needle = trimmed.toLowerCase();
    const briefs = await db
      .selectFrom("briefs as b")
      .select(["b.id", "b.markdown", "b.created_at"])
      .where("b.person_id", "=", personId)
      .orderBy("b.created_at", "desc")
      .execute();
    for (const b of briefs) {
      if (remaining() <= 0) break;
      const title = briefTitle(b.markdown);
      if (!title.toLowerCase().includes(needle)) continue;
      items.push(
        withSubtitle(
          {
            id: b.id,
            kind: "brief",
            title,
            path: `${base}/briefs/${encodeURIComponent(b.id)}`,
          },
          b.created_at.slice(0, 10),
        ),
      );
    }
  }

  return { items };
}
