// Visit briefs (docs/help/visit-brief.md): a dated page the AI writes from
// the saved record, made with create_brief in Rufi's chat. A brief never
// changes. It keeps the record version the AI read it from, so a later save
// shows as "the record changed since", and each record it cites with that
// record's version, so its Sources show what it rested on. The AI cites in
// plain words; the Sources list is built here from the cited records, and
// the AI's Markdown is only laid out, on the page and in the PDF (pdf.ts).
import type {
  BriefChart,
  BriefChartPoint,
  BriefChartReference,
  BriefSummary,
} from "@rufi/contracts/briefs";
import { Schema } from "effect";
import { sql, type Kysely, type Transaction } from "kysely";
import { v7 as uuid } from "uuid";
import { dateProblem, localTime, shownDate } from "../record/dates.ts";
import {
  KINDS,
  dateColumn,
  kindNamed,
  visitWords,
  type Kind,
  type Row,
} from "../record/kinds.ts";
import { isCurrent, recordVersion, recordVersions } from "../record/read.ts";
import type { Tables } from "../store/tables.ts";

const kindNames = KINDS.map((kind) => kind.name) as [string, ...string[]];

const CHART_MAX = 4;
const CHART_POINTS_MIN = 2;
const CHART_POINTS_MAX = 60;

const ChartDateBound = (description: string) =>
  Schema.optionalKey(
    Schema.String.annotate({ description }).check(
      Schema.makeFilter((text: string) => dateProblem(text)),
    ),
  );

const BriefChartPointInput = Schema.Struct({
  date: Schema.String.annotate({
    description:
      "Date or period label (e.g. '2025-03-14', '2026-08', 'Sep 2026').",
  }).check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(32)),
  value: Schema.Finite.annotate({ description: "Numeric value." }),
  label: Schema.optionalKey(
    Schema.String.annotate({
      description: "Optional printed value label (max 24 chars).",
    }).check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(24)),
  ),
});

const BriefChartReferenceInput = Schema.Struct({
  low: Schema.optionalKey(Schema.Finite),
  high: Schema.optionalKey(Schema.Finite),
  label: Schema.optionalKey(
    Schema.String.check(
      Schema.isTrimmed(),
      Schema.isMinLength(1),
      Schema.isMaxLength(40),
    ),
  ),
});

const BriefChartInput = Schema.Struct({
  test_id: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Saved test id: server loads this person's saved numeric results & reference range deterministically (omit `points`).",
    }).check(
      Schema.isTrimmed(),
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
  ),
  title: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Chart title (optional with `test_id`; required with `points`, max 80 chars).",
    }).check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(80)),
  ),
  unit: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Optional unit label (e.g. '%', 'mg/dL', 'bpm'; max 24 chars).",
    }).check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(24)),
  ),
  since: ChartDateBound(
    "Optional earliest date filter for `test_id` (YYYY, YYYY-MM, or YYYY-MM-DD).",
  ),
  until: ChartDateBound(
    "Optional latest date filter for `test_id` (YYYY, YYYY-MM, or YYYY-MM-DD).",
  ),
  reference: Schema.optionalKey(BriefChartReferenceInput),
  points: Schema.optionalKey(
    Schema.Array(BriefChartPointInput)
      .annotate({
        description:
          "Declarative trend points (2–60 finite numeric points, e.g. device monthly averages; omit with `test_id`).",
      })
      .check(
        Schema.isMinLength(CHART_POINTS_MIN),
        Schema.isMaxLength(CHART_POINTS_MAX),
      ),
  ),
});
type BriefChartInput = typeof BriefChartInput.Type;

export const BriefInput = Schema.Struct({
  markdown: Schema.String.annotate({
    description: "Markdown brief (no links/images; label questions).",
  }).check(Schema.isMinLength(1)),
  record_version: Schema.Int.annotate({
    description: "`record_version` from get_overview.",
  }).check(Schema.isGreaterThanOrEqualTo(0)),
  cited: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(kindNames),
      id: Schema.String.check(
        Schema.isTrimmed(),
        Schema.isMinLength(1),
        Schema.isMaxLength(100),
      ),
    }),
  )
    .annotate({ description: "Saved records cited (at least one)." })
    .check(Schema.isMinLength(1)),
  charts: Schema.optionalKey(
    Schema.Array(BriefChartInput)
      .annotate({
        description:
          "Optional grounded trend charts (1–4). Pass `test_id` to load saved results deterministically, or `title` + `points` for device/derived trends.",
      })
      .check(Schema.isMinLength(1), Schema.isMaxLength(CHART_MAX)),
  ),
});
export type BriefInput = typeof BriefInput.Type;

/** A brief Rufi refused; nothing of it was written. */
export class BriefRefused extends Error {
  readonly problems: { path: string; got: string; fix: string }[];
  constructor(
    message: string,
    problems: { path: string; got: string; fix: string }[] = [],
  ) {
    super(message);
    this.problems = problems;
  }
}

export interface Made {
  /** The brief's id; its line in the chat has the same id. */
  id: string;
  /** Its line in the chat. */
  line: string;
  /** False when this call made it before: nothing new was written. */
  fresh: boolean;
}

interface Where {
  personId: string;
  chatId: string;
  /** The turn that made it, when it is still known. */
  turnId: string | null;
  /** The agent's id for the call. */
  callId: string;
  now: string;
}

interface Cited {
  kind: string;
  id: string;
  /** The save that last changed it when cited; null: none had. */
  version: string | null;
}

/**
 * Checks a brief and writes it in `trx`, or throws BriefRefused with every
 * problem. Run it in the transaction that adds its line.
 */
export async function createBrief(
  trx: Transaction<Tables>,
  where: Where,
  input: BriefInput,
): Promise<Made> {
  // The same record once, in the order the AI cited it.
  const wanted = [
    ...new Map(input.cited.map((c) => [`${c.kind}:${c.id}`, c])).values(),
  ];
  const earlier = await trx
    .selectFrom("briefs as b")
    .innerJoin("transcript_entries as e", (join) =>
      join.onRef("e.person_id", "=", "b.person_id").onRef("e.id", "=", "b.id"),
    )
    .select([
      "b.id",
      "b.markdown",
      "b.record_version",
      "b.cited",
      "b.charts",
      "e.text",
    ])
    .where("b.chat_id", "=", where.chatId)
    .where("b.call_id", "=", where.callId)
    .executeTakeFirst();

  const problems: BriefRefused["problems"] = [];

  if (earlier) {
    const earlierCharts = parseStoredCharts(earlier.charts);
    const sameCharts = chartsMatchRequest(earlierCharts, input.charts);
    const same =
      earlier.markdown === input.markdown &&
      earlier.record_version === input.record_version &&
      sameCharts &&
      JSON.stringify(
        (JSON.parse(earlier.cited) as Cited[]).map(({ kind, id }) => ({
          kind,
          id,
        })),
      ) === JSON.stringify(wanted.map(({ kind, id }) => ({ kind, id })));
    if (!same) {
      throw new BriefRefused(
        "This call was already used for another brief, so nothing was made. Make a new call.",
      );
    }
    return { id: earlier.id, line: earlier.text, fresh: false };
  }

  const now = await recordVersion(trx, where.personId);
  if (input.record_version > now) {
    problems.push({
      path: "record_version",
      got: String(input.record_version),
      fix: "Rufi gave no such record version. Read get_overview and give its record_version.",
    });
  } else if (
    input.record_version < now &&
    input.charts?.some((c) => c.test_id !== undefined)
  ) {
    problems.push({
      path: "record_version",
      got: String(input.record_version),
      fix: `The record changed since version ${String(input.record_version)} (now ${String(now)}), so test charts would not match that snapshot. Read get_overview or get_records and write the brief again from version ${String(now)}.`,
    });
  }

  const resolvedCharts = await resolveCharts(
    trx,
    where.personId,
    input.charts,
    problems,
  );
  const chartsJson =
    resolvedCharts.length > 0 ? JSON.stringify(resolvedCharts) : null;
  const versions = await recordVersions(
    trx,
    where.personId,
    wanted,
    input.record_version,
  );
  for (const [index, cited] of input.cited.entries()) {
    const kind = kindNamed(cited.kind) as Kind;
    const saved = await recordOf(trx, kind, where.personId, cited.id);
    const row =
      saved &&
      (await rowAt(trx, kind, where.personId, {
        ...cited,
        version: versions.get(`${cited.kind}:${cited.id}`) ?? null,
      }));
    const wrong = !saved
      ? `No ${kind.noun} with this id is saved in this person's record. Cite only saved records you read with get_overview or get_records.`
      : !row
        ? `No ${kind.noun} with this id was saved at this record version. Read get_overview and write the brief again from that version.`
        : row["removed"] === 1
          ? `This ${kind.noun} was removed from the record. Leave it out of the brief.`
          : undefined;
    if (wrong) {
      problems.push({
        path: `cited.${String(index)}.id`,
        got: JSON.stringify(cited.id),
        fix: wrong,
      });
    }
  }
  if (problems.length > 0) {
    throw new BriefRefused(
      "Nothing was made. Fix these and make the brief again.",
      problems,
    );
  }

  const cited: Cited[] = wanted.map(({ kind, id }) => ({
    kind,
    id,
    version: versions.get(`${kind}:${id}`) ?? null,
  }));
  const id = uuid();
  await trx
    .insertInto("briefs")
    .values({
      id,
      person_id: where.personId,
      chat_id: where.chatId,
      turn_id: where.turnId,
      call_id: where.callId,
      markdown: input.markdown,
      record_version: input.record_version,
      cited: JSON.stringify(cited),
      charts: chartsJson,
      created_at: where.now,
    })
    .execute();
  const count = cited.length;
  return {
    id,
    line: `Visit brief · Made ${madeOn(where.now)} · ${String(count)} ${count === 1 ? "record" : "records"} cited`,
    fresh: true,
  };
}

/** One record a brief cites, as its page shows it. */
interface Source {
  /** The record's kind in words: "Medicine use", "Result". */
  kind: string;
  /** The record as the brief cited it: "HbA1c 6.8 % · 12 Aug 2026". */
  what: string;
  /** Where that record came from, in words. */
  from: string;
  /** A save changed this record after the brief cited it. */
  changedSince: boolean;
  /** The record to open: this one, or the result that amends it now; null once removed. */
  record: { kind: string; id: string } | null;
}

export interface Brief {
  id: string;
  createdAt: string;
  /** Where the brief came from, in words, as its page and PDF say it. */
  origin: string;
  markdown: string;
  /** A save after the brief raised the record version. */
  changedSince: boolean;
  /** Optional grounded trend charts saved immutably with the brief. */
  charts?: BriefChart[];
  sources: Source[];
}

/** Extracts a short readable title from a brief's Markdown body. */
export function briefTitle(markdown: string): string {
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const heading = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1];
    const cleaned = cleanPlainText(
      (heading ?? line).replace(/^[-*+]\s+/, "").replace(/[*_`~]+/g, ""),
    );
    if (cleaned !== "") {
      return cleaned.length > 90
        ? `${cleaned.slice(0, 89).trimEnd()}…`
        : cleaned;
    }
  }
  return "Visit brief";
}

function briefOrigin(createdAt: string, name: string, upTo: string | null) {
  // The caveat's spaces don't break, so it stays whole on any line.
  return `Prepared by Rufi (AI) on ${madeOn(createdAt)} from ${name}'s records${upTo === null ? "" : ` up to ${madeOn(upTo)}`} ·\u00a0not\u00a0medically\u00a0validated`;
}

/** A person's saved visit briefs, newest first. */
export async function listBriefs(
  query: Kysely<Tables>,
  personId: string,
  includeBody = false,
): Promise<BriefSummary[]> {
  const [rows, currentVersion] = await Promise.all([
    query
      .selectFrom("briefs")
      .select([
        "id",
        "markdown",
        "record_version",
        "cited",
        "charts",
        "created_at",
      ])
      .where("person_id", "=", personId)
      .orderBy("created_at", "desc")
      .orderBy(sql`rowid`, "desc")
      .execute(),
    recordVersion(query, personId),
  ]);

  // A record version is the ordinal of a person's save, in seq order.
  const origin =
    includeBody && rows.length
      ? await Promise.all([
          query
            .selectFrom("people")
            .select("display_name")
            .where("id", "=", personId)
            .executeTakeFirstOrThrow(),
          query
            .selectFrom("operations")
            .select("created_at")
            .where("person_id", "=", personId)
            .orderBy("seq")
            .execute(),
        ])
      : undefined;
  return rows.map((row) => {
    const charts = parseStoredCharts(row.charts);
    let citedCount = 0;
    try {
      const parsed = JSON.parse(row.cited) as unknown;
      if (Array.isArray(parsed)) citedCount = parsed.length;
    } catch {
      citedCount = 0;
    }
    return {
      id: row.id,
      title: briefTitle(row.markdown),
      createdAt: row.created_at,
      recordVersion: row.record_version,
      changedSince: currentVersion > row.record_version,
      citedCount,
      chartCount: charts.length,
      ...(origin && {
        markdown: row.markdown,
        charts,
        origin: briefOrigin(
          row.created_at,
          origin[0].display_name,
          origin[1][row.record_version - 1]?.created_at ?? null,
        ),
      }),
    };
  });
}

/** A brief of the person's, with its Sources; undefined when there is none. */
export async function readBrief(
  query: Kysely<Tables>,
  personId: string,
  briefId: string,
  options: { includeMessageText?: boolean } = {},
): Promise<Brief | undefined> {
  const includeMessageText = options.includeMessageText ?? true;
  const brief = await query
    .selectFrom("briefs")
    .selectAll()
    .where("person_id", "=", personId)
    .where("id", "=", briefId)
    .executeTakeFirst();
  if (!brief) return undefined;
  const cited = JSON.parse(brief.cited) as Cited[];
  const now = await recordVersions(query, personId, cited);
  const sources: Source[] = [];
  for (const record of cited) {
    const kind = kindNamed(record.kind) as Kind;
    const row = await rowAt(query, kind, personId, record);
    if (!row) continue;
    sources.push({
      kind: capital(kind.noun),
      what: summary(kind, row),
      from: await sourceOf(
        query,
        personId,
        kind,
        row,
        record.version,
        includeMessageText,
      ),
      changedSince:
        now.get(`${record.kind}:${record.id}`) !== record.version ||
        (kind.name === "result" &&
          (await amendedSince(
            query,
            personId,
            record.id,
            brief.record_version,
          ))),
      record: await toOpen(query, kind, personId, record.id),
    });
  }
  const person = await query
    .selectFrom("people")
    .select("display_name")
    .where("id", "=", personId)
    .executeTakeFirstOrThrow();
  const upTo = await savedAt(query, personId, brief.record_version);
  const charts =
    brief.charts !== null ? (JSON.parse(brief.charts) as BriefChart[]) : [];
  return {
    id: brief.id,
    createdAt: brief.created_at,
    origin: briefOrigin(brief.created_at, person.display_name, upTo),
    markdown: brief.markdown,
    changedSince: (await recordVersion(query, personId)) > brief.record_version,
    ...(charts.length > 0 && { charts }),
    sources,
  };
}

const cleanPlainText = (text: string): string =>
  text
    // oxlint-disable-next-line no-control-regex -- strips control chars from chart text
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function formatChartValue(value: number): string {
  if (!Number.isFinite(value)) return "";
  const abs = Math.abs(value);
  if (abs === 0) return "0";
  if (abs >= 1e9 || abs < 1e-4) return value.toPrecision(3);
  if (abs >= 1000) return String(Math.round(value));
  if (abs < 1) return String(Number(value.toPrecision(3)));
  return String(Math.round(value * 100) / 100);
}

function parseStoredCharts(raw: string | null): BriefChart[] {
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as BriefChart[]) : [];
  } catch {
    return [];
  }
}

/**
 * Compares a retry's chart specs against the brief's stored chart snapshots
 * independently of later record writes so idempotent retries still succeed.
 */
function chartsMatchRequest(
  stored: readonly BriefChart[],
  requested: readonly BriefChartInput[] | undefined,
): boolean {
  const specs = requested ?? [];
  if (stored.length !== specs.length) return false;
  for (let i = 0; i < specs.length; i += 1) {
    const chart = stored[i];
    const spec = specs[i];
    if (!chart || !spec) return false;
    const reqRef =
      spec.reference !== undefined
        ? normalizeReference(spec.reference, "charts", [])
        : undefined;
    if (spec.test_id !== undefined) {
      if (chart.testId !== spec.test_id) return false;
      if (spec.title !== undefined) {
        const cleanTitle = cleanPlainText(spec.title);
        if (cleanTitle !== "" && chart.title !== cleanTitle) return false;
      }
      if (spec.unit !== undefined) {
        const cleanUnit = cleanPlainText(spec.unit);
        if (
          cleanUnit !== "" &&
          (chart.unit ?? "").toLowerCase() !== cleanUnit.toLowerCase()
        ) {
          return false;
        }
      }
      if (
        spec.reference !== undefined &&
        JSON.stringify(chart.reference ?? null) !==
          JSON.stringify(reqRef ?? null)
      ) {
        return false;
      }
      continue;
    }
    if (chart.testId !== undefined) return false;
    const title = spec.title !== undefined ? cleanPlainText(spec.title) : "";
    const unit =
      spec.unit !== undefined ? cleanPlainText(spec.unit) : undefined;
    const expectedPoints: BriefChartPoint[] = (spec.points ?? []).map((p) => {
      const date = cleanPlainText(p.date);
      const label = p.label !== undefined ? cleanPlainText(p.label) : undefined;
      return {
        date: date === "" ? p.date : date,
        value: p.value,
        ...(label !== undefined && label !== "" && { label }),
      };
    });
    const expected: BriefChart = {
      title,
      ...(unit !== undefined && unit !== "" && { unit }),
      ...(reqRef !== undefined && { reference: reqRef }),
      points: expectedPoints,
    };
    if (JSON.stringify(chart) !== JSON.stringify(expected)) return false;
  }
  return true;
}

const RANGE_BETWEEN =
  /^\s*(-?\d+(?:\.\d+)?)\s*(?:-|–|—|to)\s*(-?\d+(?:\.\d+)?)\s*$/i;
const RANGE_UPPER = /^\s*(?:<=?|≤)\s*(-?\d+(?:\.\d+)?)\s*$/;
const RANGE_LOWER = /^\s*(?:>=?|≥)\s*(-?\d+(?:\.\d+)?)\s*$/;

/** Parses simple numeric lab reference ranges while always keeping the printed label. */
function parseReferenceRange(
  raw: string | null,
): BriefChartReference | undefined {
  if (raw === null) return undefined;
  const label = cleanPlainText(raw);
  if (label === "") return undefined;
  const between = RANGE_BETWEEN.exec(label);
  if (between) {
    const low = Number(between[1]);
    const high = Number(between[2]);
    if (Number.isFinite(low) && Number.isFinite(high) && low <= high) {
      return { low, high, label };
    }
  }
  const upper = RANGE_UPPER.exec(label);
  if (upper) {
    const high = Number(upper[1]);
    if (Number.isFinite(high)) return { high, label };
  }
  const lower = RANGE_LOWER.exec(label);
  if (lower) {
    const low = Number(lower[1]);
    if (Number.isFinite(low)) return { low, label };
  }
  return { label };
}

function normalizeReference(
  ref: BriefChartInput["reference"],
  path: string,
  problems: BriefRefused["problems"],
): BriefChartReference | undefined {
  if (ref === undefined) return undefined;
  if (ref.low !== undefined && ref.high !== undefined && ref.low > ref.high) {
    problems.push({
      path: `${path}.reference`,
      got: `${String(ref.low)}..${String(ref.high)}`,
      fix: "Reference range low must be less than or equal to high.",
    });
    return undefined;
  }
  const label = ref.label !== undefined ? cleanPlainText(ref.label) : undefined;
  if (
    ref.low === undefined &&
    ref.high === undefined &&
    (label === undefined || label === "")
  ) {
    return undefined;
  }
  return {
    ...(ref.low !== undefined && { low: ref.low }),
    ...(ref.high !== undefined && { high: ref.high }),
    ...(label !== undefined && label !== "" && { label }),
  };
}

/**
 * Resolves optional brief charts into immutable snapshots. Charts with `test_id`
 * are deterministically loaded from this person's saved numeric results.
 */
async function resolveCharts(
  trx: Transaction<Tables>,
  personId: string,
  specs: readonly BriefChartInput[] | undefined,
  problems: BriefRefused["problems"],
): Promise<BriefChart[]> {
  if (specs === undefined || specs.length === 0) return [];
  const resultKind = kindNamed("result") as Kind;
  const resolved: BriefChart[] = [];

  for (const [index, spec] of specs.entries()) {
    const basePath = `charts.${String(index)}`;
    const hasTest = spec.test_id !== undefined;
    const hasPoints = spec.points !== undefined;
    if (hasTest === hasPoints) {
      problems.push({
        path: basePath,
        got: hasTest ? "both test_id and points" : "neither test_id nor points",
        fix: "Provide either `test_id` (to load saved results) or `points` (2–60 declarative points), not both.",
      });
      continue;
    }

    const explicitRef = normalizeReference(spec.reference, basePath, problems);

    if (spec.test_id !== undefined) {
      const test = await trx
        .selectFrom("tests")
        .select(["id", "name", "unit"])
        .where("person_id", "=", personId)
        .where("id", "=", spec.test_id)
        .executeTakeFirst();
      if (!test) {
        problems.push({
          path: `${basePath}.test_id`,
          got: JSON.stringify(spec.test_id),
          fix: "No test with this id is saved in this person's record. Read tests with get_overview or get_records.",
        });
        continue;
      }

      const dateCol = sql.ref("r.measured_at");
      const calendar = sql`${dateCol} GLOB '[0-9][0-9][0-9][0-9]*'`;
      const atBoth = (bound: string) =>
        sql`substr(${dateCol}, 1, min(length(${dateCol}), ${bound.length}))`;
      const { rows } = await sql<{
        measured_at: string;
        value_text: string;
        value_number: number | null;
        second_number: number | null;
        test_number: number | null;
        test_second_number: number | null;
        comparator: string | null;
        unit: string | null;
        reference_range: string | null;
        flag_text: string | null;
      }>`SELECT r.measured_at, r.value_text, r.value_number, r.second_number,
                r.test_number, r.test_second_number, r.comparator, r.unit,
                r.reference_range, r.flag_text
         FROM results r
         WHERE r.person_id = ${personId}
           AND r.test_id = ${test.id}
           AND ${isCurrent(resultKind, "r")}
           AND ${calendar}
           AND (r.test_number IS NOT NULL OR r.value_number IS NOT NULL)
           ${spec.since === undefined ? sql`` : sql`AND ${atBoth(spec.since)} >= substr(${spec.since}, 1, length(${dateCol}))`}
           ${spec.until === undefined ? sql`` : sql`AND ${atBoth(spec.until)} <= substr(${spec.until}, 1, length(${dateCol}))`}
         ORDER BY r.measured_at ASC, r.entered_at ASC, r.rowid ASC`.execute(
        trx,
      );

      const canonicalUnit = test.unit?.trim() || undefined;
      if (
        spec.unit !== undefined &&
        canonicalUnit !== undefined &&
        cleanPlainText(spec.unit).toLowerCase() !== canonicalUnit.toLowerCase()
      ) {
        problems.push({
          path: `${basePath}.unit`,
          got: JSON.stringify(spec.unit),
          fix: `Leave unit out for test_id charts so Rufi uses the test's own unit (${canonicalUnit}).`,
        });
        continue;
      }

      // When a test has no canonical unit of its own, only pool rows that share
      // the latest dated result's unit so mixed units are never plotted together.
      let targetUnit = canonicalUnit;
      if (targetUnit === undefined) {
        for (let i = rows.length - 1; i >= 0; i -= 1) {
          const u = rows[i]?.unit?.trim();
          if (u !== undefined && u !== "") {
            targetUnit = u;
            break;
          }
        }
      }

      const points: BriefChartPoint[] = [];
      let latestMatchingRange: string | null = null;
      for (const row of rows) {
        const rowUnit = row.unit?.trim() || undefined;
        const sameUnit =
          targetUnit === undefined
            ? rowUnit === undefined
            : rowUnit !== undefined &&
              rowUnit.toLowerCase() === targetUnit.toLowerCase();

        const numeric =
          canonicalUnit !== undefined
            ? row.test_number !== null
              ? row.test_number
              : sameUnit
                ? row.value_number
                : null
            : sameUnit
              ? (row.test_number ?? row.value_number)
              : null;
        if (numeric === null || !Number.isFinite(numeric)) continue;

        const second =
          canonicalUnit !== undefined
            ? row.test_second_number !== null
              ? row.test_second_number
              : sameUnit
                ? row.second_number
                : null
            : sameUnit
              ? (row.test_second_number ?? row.second_number)
              : null;

        const converted =
          !sameUnit ||
          (row.value_number !== null &&
            Math.abs(numeric - row.value_number) > 1e-9);
        const comp = row.comparator?.trim() ?? "";
        const formattedNumeric =
          second !== null && Number.isFinite(second)
            ? `${comp}${formatChartValue(numeric)}/${formatChartValue(second)}`
            : `${comp}${formatChartValue(numeric)}`;
        const printedText = cleanPlainText(row.value_text);
        const label = converted
          ? formattedNumeric
          : printedText !== ""
            ? printedText
            : formattedNumeric;
        const flag =
          row.flag_text !== null ? cleanPlainText(row.flag_text) : undefined;
        points.push({
          date: row.measured_at,
          value: numeric,
          ...(second !== null &&
            Number.isFinite(second) && { secondValue: second }),
          ...(label !== "" && { label }),
          ...(flag !== undefined && flag !== "" && { flag }),
        });
        if (
          sameUnit &&
          row.reference_range !== null &&
          row.reference_range.trim() !== ""
        ) {
          latestMatchingRange = row.reference_range;
        }
      }

      const bounded = points.slice(-CHART_POINTS_MAX);
      if (bounded.length < CHART_POINTS_MIN) {
        problems.push({
          path: `${basePath}.test_id`,
          got: JSON.stringify(spec.test_id),
          fix: `This test has ${String(bounded.length)} comparable dated numeric saved result(s) in range; a trend chart needs at least ${String(CHART_POINTS_MIN)}.`,
        });
        continue;
      }

      const title =
        spec.title !== undefined
          ? cleanPlainText(spec.title)
          : cleanPlainText(test.name);
      const unit = canonicalUnit ?? targetUnit;
      const reference = explicitRef ?? parseReferenceRange(latestMatchingRange);

      resolved.push({
        title: title === "" ? test.name : title,
        ...(unit !== undefined && unit !== "" && { unit }),
        testId: test.id,
        ...(reference !== undefined && { reference }),
        points: bounded,
      });
      continue;
    }

    // Declarative `points` chart.
    if (spec.since !== undefined || spec.until !== undefined) {
      problems.push({
        path: basePath,
        got: "since/until with points",
        fix: "Give `since` and `until` only with `test_id`.",
      });
      continue;
    }
    const title = spec.title !== undefined ? cleanPlainText(spec.title) : "";
    if (title === "") {
      problems.push({
        path: `${basePath}.title`,
        got: "missing",
        fix: "Give a non-empty `title` when providing declarative `points`.",
      });
      continue;
    }
    const unit =
      spec.unit !== undefined ? cleanPlainText(spec.unit) : undefined;
    const points: BriefChartPoint[] = (spec.points ?? []).map((p) => {
      const date = cleanPlainText(p.date);
      const label = p.label !== undefined ? cleanPlainText(p.label) : undefined;
      return {
        date: date === "" ? p.date : date,
        value: p.value,
        ...(label !== undefined && label !== "" && { label }),
      };
    });
    resolved.push({
      title,
      ...(unit !== undefined && unit !== "" && { unit }),
      ...(explicitRef !== undefined && { reference: explicitRef }),
      points,
    });
  }

  return resolved;
}

/** A time's day as "4 Oct 2026", in this Mac's time zone. */
export function madeOn(iso: string): string {
  return shownDate(localTime(iso).slice(0, 10));
}

/**
 * When the person's save at this record version was made: their nth save,
 * in the order of saves; null for version 0, before any save.
 */
async function savedAt(
  query: Kysely<Tables>,
  personId: string,
  version: number,
): Promise<string | null> {
  if (version === 0) return null;
  const save = await query
    .selectFrom("operations")
    .select("created_at")
    .where("person_id", "=", personId)
    .orderBy("seq")
    .limit(1)
    .offset(version - 1)
    .executeTakeFirst();
  return save?.created_at ?? null;
}

async function recordOf(
  query: Kysely<Tables>,
  kind: Kind,
  personId: string,
  id: string,
): Promise<Row | undefined> {
  const { rows } =
    await sql<Row>`SELECT * FROM ${sql.table(kind.table)} WHERE person_id = ${personId} AND id = ${id}`.execute(
      query,
    );
  return rows[0];
}

/**
 * The record a source opens: the cited one while it is in the record; for a
 * result amended since, the result that amends it now, following each
 * amendment; null when there is none (removed).
 */
async function toOpen(
  query: Kysely<Tables>,
  kind: Kind,
  personId: string,
  id: string,
): Promise<{ kind: string; id: string } | null> {
  const { rows } =
    await sql`SELECT 1 FROM ${sql.table(kind.table)} r WHERE r.person_id = ${personId} AND r.id = ${id} AND ${isCurrent(kind, "r")}`.execute(
      query,
    );
  if (rows.length > 0) return { kind: kind.name, id };
  if (kind.name !== "result") return null;
  const newer = await query
    .selectFrom("results")
    .select("id")
    .where("person_id", "=", personId)
    .where("replaces_id", "=", id)
    .where("removed", "=", 0)
    .executeTakeFirst();
  return newer ? toOpen(query, kind, personId, newer.id) : null;
}

/**
 * A save after the brief's record version changed a result that amends this
 * one, or one that amends that (added, changed or removed since).
 */
async function amendedSince(
  query: Kysely<Tables>,
  personId: string,
  id: string,
  recordVersion: number,
): Promise<boolean> {
  const { rows } = await sql<{ id: string }>`
    WITH RECURSIVE amending(id) AS (
      SELECT id FROM results WHERE person_id = ${personId} AND replaces_id = ${id}
      UNION
      SELECT r.id FROM results r JOIN amending a ON r.replaces_id = a.id
      WHERE r.person_id = ${personId}
    )
    SELECT id FROM amending`.execute(query);
  const amending = rows.map((row) => ({ kind: "result", id: row.id }));
  const then = await recordVersions(query, personId, amending, recordVersion);
  const now = await recordVersions(query, personId, amending);
  return amending.some(
    ({ kind, id }) => then.get(`${kind}:${id}`) !== now.get(`${kind}:${id}`),
  );
}

/**
 * A cited record as it was when cited: as its version's save left it; with
 * no version, as it was before its first save, or as it is when no save has
 * changed it. A later add has no before row: it did not exist then.
 */
async function rowAt(
  query: Kysely<Tables>,
  kind: Kind,
  personId: string,
  cited: Cited,
): Promise<Row | undefined> {
  const changes = query
    .selectFrom("record_changes as c")
    .innerJoin("operations as o", (join) =>
      join
        .onRef("o.person_id", "=", "c.person_id")
        .onRef("o.id", "=", "c.operation_id"),
    )
    .select(["c.before", "c.after"])
    .where("c.person_id", "=", personId)
    .where("c.kind", "=", cited.kind)
    .where("c.record_id", "=", cited.id);
  if (cited.version !== null) {
    const change = await changes
      .where("c.operation_id", "=", cited.version)
      .executeTakeFirst();
    return change && (JSON.parse(change.after) as Row);
  }
  const first = await changes.orderBy("o.seq").executeTakeFirst();
  if (first)
    return first.before ? (JSON.parse(first.before) as Row) : undefined;
  return recordOf(query, kind, personId, cited.id);
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A record in one line: its label, its date and its state. */
function summary(kind: Kind, row: Row): string {
  const column = dateColumn(kind);
  const date = column === undefined ? undefined : row[column];
  const state = row["status"];
  return [
    // A statement's label carries its date; here it shows once, after it.
    kind.label(kind.name === "none_known" ? { ...row, asserted: null } : row),
    typeof date === "string" && date !== "next_visit" && shownDate(date),
    typeof state === "string" && state !== "unknown" && state,
    kind.name === "result" && row["replaces_id"] !== null && "amended",
  ]
    .filter((part) => typeof part === "string" && part !== "")
    .join(" · ");
}

/** Where a form's save was entered, as a source says it. */
const ENTERED: Record<string, string> = {
  welcome: "in the welcome",
  profile: "on the profile page",
  settings: "in Settings",
};

/** The longest part of a message a source shows, in characters. */
const WORDS_MAX = 140;

/**
 * Where a record came from when it was cited (its version: the save that
 * last changed it then, null for none), in words: each of its sources then
 * (a document's page, with the report it was read from; the user's message
 * it rests on).
 */
async function sourceOf(
  query: Kysely<Tables>,
  personId: string,
  kind: Kind,
  row: Row,
  version: string | null,
  includeMessageText = true,
): Promise<string> {
  // Saves up to the cited version; none when no save had changed it.
  const upTo =
    version === null
      ? sql<number>`0`
      : sql<number>`(SELECT seq FROM operations WHERE id = ${version})`;
  const order = (operation: "s.operation_id" | "s.removed_by") =>
    sql<number>`(SELECT seq FROM operations WHERE id = ${sql.ref(operation)})`;
  const sources = await query
    .selectFrom("record_sources as s")
    .leftJoin("document_pages as p", (join) =>
      join
        .onRef("p.person_id", "=", "s.person_id")
        .onRef("p.document_id", "=", "s.document_id")
        .onRef("p.position", "=", "s.page"),
    )
    .leftJoin("documents as d", (join) =>
      join
        .onRef("d.person_id", "=", "s.person_id")
        .onRef("d.id", "=", "s.document_id"),
    )
    .leftJoin("transcript_entries as e", (join) =>
      join
        .onRef("e.person_id", "=", "s.person_id")
        .onRef("e.id", "=", "s.entry_id"),
    )
    .leftJoin("visits as v", (join) =>
      join
        .onRef("v.person_id", "=", "s.person_id")
        .onRef("v.id", "=", "s.visit_id"),
    )
    .leftJoin("operations as o", (join) =>
      join
        .onRef("o.person_id", "=", "s.person_id")
        .onRef("o.id", "=", "s.operation_id"),
    )
    .select([
      "s.type",
      "o.origin",
      "o.created_at as saved_at",
      "s.page",
      "p.file_name",
      "d.deleted_at",
      "e.seq",
      "e.text",
      "e.created_at",
      "v.id as visit_id",
      "v.doctor",
      "v.place",
      "v.reason",
      "v.as_written",
      "v.date",
    ])
    .where("s.person_id", "=", personId)
    .where("s.kind", "=", kind.name)
    .where("s.record_id", "=", String(row["id"]))
    .where(
      sql<boolean>`(s.operation_id IS NULL OR ${order("s.operation_id")} <= ${upTo})`,
    )
    .where(
      sql<boolean>`(s.removed_by IS NULL OR ${order("s.removed_by")} > ${upTo})`,
    )
    .orderBy(sql`${order("s.operation_id")} NULLS FIRST`)
    .orderBy(sql.ref("s.rowid"))
    .execute();
  const reportId = row["report_id"];
  const report =
    typeof reportId === "string"
      ? await query
          .selectFrom("reports")
          .select(["issuer", "collected"])
          .where("person_id", "=", personId)
          .where("id", "=", reportId)
          .executeTakeFirst()
      : undefined;
  const words = sources.map((source) => {
    if (source.type === "form" && source.saved_at !== null) {
      return `Entered ${ENTERED[source.origin ?? ""] ?? "in Rufi"}, ${shownDate(localTime(source.saved_at).slice(0, 10))}`;
    }
    if (source.text !== null && source.created_at !== null) {
      const day = shownDate(localTime(source.created_at).slice(0, 10));
      if (!includeMessageText) {
        const ref = source.seq !== null ? ` (chat #${String(source.seq)})` : "";
        return `Your message, ${day}${ref}`;
      }
      const said =
        source.text.length > WORDS_MAX
          ? `${source.text.slice(0, WORDS_MAX - 1)}…`
          : source.text;
      return `Your message, ${day}: “${said}”`;
    }
    if (source.visit_id !== null) return `Visit · ${visitWords(source)}`;
    const page = `${source.file_name ?? "A document"}, page ${String(source.page)}`;
    return source.deleted_at === null ? page : `Document deleted (${page})`;
  });
  if (report && sources.some((source) => source.file_name !== null)) {
    words.unshift(
      `${report.issuer ?? "A"} report${report.collected === null ? "" : `, collected ${shownDate(report.collected)}`}`,
    );
  }
  return words.length > 0
    ? words.join(" · ")
    : "Saved before Rufi kept sources";
}
