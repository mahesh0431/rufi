// Visit briefs as the AI makes them in Rufi's chat: atomic creation +
// idempotency, person-scope refusals, changedSince tracking, and PDF export.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  transcripts as openTranscripts,
  type ChatRow,
  type Transcripts,
} from "../chat/transcript.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../store/database.ts";
import { recordViews } from "../record/views.ts";
import { rufiCaller } from "../tools/tools.ts";
import { turnScope } from "../../../tests/scope.ts";
import { listBriefs, readBrief } from "./briefs.ts";
import { renderBriefChartSvg } from "./chart-svg.ts";
import { briefPdf } from "./pdf.ts";

const TZ = process.env["TZ"];
process.env["TZ"] = "Asia/Kolkata";
afterAll(() => {
  if (TZ === undefined) delete process.env["TZ"];
  else process.env["TZ"] = TZ;
});

const family = await readFile(
  new URL("../../../tests/fixtures/fictional-family.sql", import.meta.url),
  "utf8",
);

let store: Store;
let reader: Store;
let transcripts: Transcripts;
let chat: ChatRow;
let said = 0;

beforeEach(async () => {
  const path = databasePath(await mkdtemp(join(tmpdir(), "rufi-brief-")));
  store = openWritable(path);
  store.db.exec(family);
  reader = openReadOnly(path) as Store;
  transcripts = openTranscripts(store, () => "2026-10-04T04:30:00.000Z");
  chat = (await transcripts.chat("asha")) as ChatRow;
  said = 0;
  await transcripts.startTurn(chat, "t-1", {
    id: "thread-1",
    model: "gpt-6.1-sol",
  });
});

async function use(tool: string, input: unknown, callId: string) {
  const answer = await rufiCaller(
    reader,
    transcripts,
    () => undefined,
  )(turnScope(chat, "t-1"))(tool, input, callId);
  return {
    ok: answer.ok,
    body: JSON.parse(answer.text) as Record<string, unknown> & {
      result: Record<string, unknown>;
    },
  };
}

async function saveSaid(text: string, change: Record<string, unknown>) {
  await transcripts.addMessage(chat, {
    id: `msg-${String(++said)}`,
    kind: "message",
    text,
    agentTurnId: "t-1",
  });
  const saved = await use(
    "save_changes",
    { changes: [change] },
    `save-${String(said)}`,
  );
  expect(saved.ok).toBe(true);
}

const version = async () =>
  (
    (await use("get_overview", {}, `overview-${String(++said)}`)).body
      .result as { record_version: number }
  ).record_version;

const MARKDOWN =
  "## For the visit\n\n### Current medicines\n- Metformin 500 mg, twice a day\n\n### Recent results\n- HbA1c 6.8 %, 12 Aug 2026";

const CITED = [
  { kind: "medicine_use", id: "med-a1" },
  { kind: "medicine_use", id: "med-a2" },
  { kind: "result", id: "res-a1" },
];

/** Every word of a brief's PDF. */
async function pdfText(id: string): Promise<string> {
  const made = await briefPdf(store.query, "asha", id);
  const task = getDocument({
    data: (made?.bytes ?? new Uint8Array()).slice(),
    verbosity: 0,
  });
  const pdf = await task.promise;
  const words: string[] = [];
  for (let page = 1; page <= pdf.numPages; page++) {
    const { items } = await (await pdf.getPage(page)).getTextContent();
    words.push(...items.map((item) => ("str" in item ? item.str : "")));
  }
  await task.destroy();
  return words.join(" ");
}

const rows = (sql: string) => store.db.prepare(sql).all();
const written = () => ({
  briefs: rows("SELECT * FROM briefs"),
  lines: rows("SELECT * FROM transcript_entries WHERE kind = 'brief'"),
  revision: rows(`SELECT revision FROM chats WHERE id = '${chat.id}'`),
});

describe("visit briefs", () => {
  it("creates brief and transcript line atomically, replays idempotently, and refuses reused callId for another brief", async () => {
    const input = { markdown: MARKDOWN, record_version: 0, cited: CITED };
    const first = await use("create_brief", input, "brief-1");
    expect(first.ok).toBe(true);

    const again = await use("create_brief", input, "brief-1");
    expect(again.ok).toBe(true);
    expect(again.body.result["brief"]).toBe(first.body.result["brief"]);
    const before = written();
    expect(before.briefs).toHaveLength(1);
    expect(before.lines).toHaveLength(1);

    const conflict = await use(
      "create_brief",
      { ...input, markdown: `${MARKDOWN}\n- Extra question` },
      "brief-1",
    );
    expect(conflict.ok).toBe(false);
    expect(written()).toEqual(before);
  });

  it("enforces person scope on create_brief, readBrief, and briefPdf, writing nothing on refusal", async () => {
    const before = written();
    const refused = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: [{ kind: "result", id: "res-r1" }],
      },
      "brief-cross",
    );
    expect(refused.ok).toBe(false);
    expect(written()).toEqual(before);

    await use(
      "create_brief",
      { markdown: MARKDOWN, record_version: 0, cited: CITED },
      "brief-1",
    );
    const id = (rows("SELECT id FROM briefs")[0] as { id: string }).id;
    expect(await readBrief(store.query, "ravi", id)).toBeUndefined();
    expect(await briefPdf(store.query, "ravi", id)).toBeUndefined();
  });

  it("tracks changedSince across amendments and removals while keeping the cited snapshot", async () => {
    await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: await version(),
        cited: [...CITED, { kind: "result", id: "res-a4" }],
      },
      "brief-1",
    );
    const id = (rows("SELECT id FROM briefs")[0] as { id: string }).id;
    expect((await readBrief(store.query, "asha", id))?.changedSince).toBe(
      false,
    );

    await saveSaid("I never took creatine", {
      kind: "medicine_use",
      action: "remove",
      id: "med-a2",
    });
    await saveSaid("The HbA1c was 6.6", {
      kind: "result",
      action: "add",
      fields: { test: "HbA1c", value: "6.6", unit: "%", replaces: "res-a1" },
    });
    await saveSaid("The September TSH was 4.4", {
      kind: "result",
      action: "add",
      fields: { test: "TSH", value: "4.4", unit: "mIU/L", replaces: "res-a5" },
    });

    const brief = await readBrief(store.query, "asha", id);
    expect(brief?.changedSince).toBe(true);
    expect(await pdfText(id)).toContain(
      "The record changed since this brief was made.",
    );
    expect(brief?.markdown).toBe(MARKDOWN);
    expect(
      brief?.sources.map(({ what, changedSince, record }) => ({
        what,
        changedSince,
        hasRecord: record !== null,
      })),
    ).toEqual([
      {
        what: "Metformin 500 mg · Mar 2024 · current",
        changedSince: false,
        hasRecord: true,
      },
      {
        what: "Creatine 5 g · Jun 2026 · current",
        changedSince: true,
        hasRecord: false,
      },
      {
        what: "HbA1c 6.8 % · 12 Aug 2026",
        changedSince: true,
        hasRecord: true,
      },
      {
        what: "TSH 2.1 mIU/L · 12 Aug 2026",
        changedSince: true,
        hasRecord: true,
      },
    ]);
  });

  it("renders a valid brief PDF containing the markdown and cited sources", async () => {
    await use(
      "create_brief",
      { markdown: MARKDOWN, record_version: 0, cited: CITED },
      "brief-1",
    );
    const id = (rows("SELECT id FROM briefs")[0] as { id: string }).id;
    const made = await briefPdf(store.query, "asha", id);
    expect(made?.name).toBe("Visit brief – Asha Fictional – 4 Oct 2026.pdf");

    const task = getDocument({
      data: (made?.bytes ?? new Uint8Array()).slice(),
      verbosity: 0,
    });
    const pdf = await task.promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const text = items.map((item) => ("str" in item ? item.str : "")).join(" ");
    await task.destroy();
    expect(text).toContain("Metformin 500 mg");
    expect(text).toContain("HbA1c 6.8 %");
  });

  it("keeps chat excerpts in-app but omits raw chat text from what is copied or exported as a PDF", async () => {
    const privateRemark =
      "Started Vitamin D 2000 IU after arguing with my manager and feeling overwhelmed";
    await saveSaid(privateRemark, {
      quote: "arguing with my manager",
      kind: "medicine_use",
      action: "add",
      fields: {
        name: "Vitamin D3",
        strength: "2000 IU",
        status: "current",
      },
    });
    const med = (
      rows("SELECT id FROM medicine_uses WHERE name = 'Vitamin D3'") as {
        id: string;
      }[]
    )[0];
    expect(med).toBeDefined();
    const created = await use(
      "create_brief",
      {
        markdown:
          "## For the visit\n\n### Current medicines\n- Vitamin D3 2000 IU",
        record_version: await version(),
        cited: [{ kind: "medicine_use", id: med?.id ?? "" }],
      },
      "brief-privacy",
    );
    expect(created.ok).toBe(true);
    const id = (rows("SELECT id FROM briefs")[0] as { id: string }).id;

    // In-app Visit Brief keeps the user's chat excerpt.
    const inApp = await readBrief(store.query, "asha", id);
    expect(inApp?.sources[0]?.from).toContain("arguing with my manager");
    expect(inApp?.sources[0]?.from).not.toContain("overwhelmed");
    expect(inApp?.sources[0]?.whatToShare).not.toContain(
      "arguing with my manager",
    );

    // What leaves Rufi, copied or as a PDF, says only the day and the message.
    expect(inApp?.sources[0]?.fromToShare).toBe(
      "Your message, 4 Oct 2026 (chat #1)",
    );
    const text = await pdfText(id);
    expect(text).toContain("Your message, 4 Oct 2026 (chat #1)");
    expect(text).not.toContain("arguing with my manager");
    expect(text).not.toContain("overwhelmed");
  });

  it("never copies or exports the words of a visit told in the chat", async () => {
    await saveSaid("I hid this appointment from my family", {
      kind: "visit",
      action: "add",
      fields: {
        date: { date: "2026-10-02", words: "on Friday" },
        as_written: "I hid this appointment from my family",
      },
    });
    const visit = (
      rows("SELECT id FROM visits WHERE date = '2026-10-02'") as {
        id: string;
      }[]
    )[0];
    await saveSaid("And they gave me Vitamin D3", {
      kind: "medicine_use",
      action: "add",
      fields: { name: "Vitamin D3", strength: "2000 IU", status: "current" },
      from: [{ visit: visit?.id }],
    });
    const med = (
      rows("SELECT id FROM medicine_uses WHERE name = 'Vitamin D3'") as {
        id: string;
      }[]
    )[0];
    const created = await use(
      "create_brief",
      {
        markdown: "Routine review",
        record_version: await version(),
        cited: [
          { kind: "visit", id: visit?.id },
          { kind: "medicine_use", id: med?.id },
        ],
      },
      "brief-visit-privacy",
    );
    expect(created.ok).toBe(true);
    const { id } = rows("SELECT id FROM briefs")[0] as { id: string };
    const brief = await readBrief(store.query, "asha", id);

    // The person's own screen still names the visit by their words.
    expect(brief?.sources[0]?.what).toContain("I hid this appointment");
    expect(brief?.sources[1]?.from).toContain("I hid this appointment");

    expect(brief?.sources[0]?.whatToShare).toBe("2 Oct 2026");
    expect(brief?.sources[1]?.fromToShare).toBe("Visit · 2 Oct 2026");
    const text = await pdfText(id);
    expect(text).toContain("Visit · 2 Oct 2026");
    expect(text).not.toContain("hid this appointment");
  });

  it("loads grounded test_id trend charts + declarative charts immutably and embeds razor-sharp SVGs into PDFs", async () => {
    store.db.exec(`
      INSERT INTO results (id, person_id, document_id, lab, test_name, value_text, value_number,
                           unit, reference_range, flag_text, measured_at, entered_at, test_id, test_number)
      VALUES
        ('res-a1-old1', 'asha', 'doc-asha-aug', 'Sunrise Labs', 'HbA1c', '7.1', 7.1, '%', '4.0 - 5.6', 'High', '2025-11-10', '2025-11-11T09:00:00Z', 'tst-hba1c', 7.1),
        ('res-a1-old2', 'asha', 'doc-asha-aug', 'Sunrise Labs', 'HbA1c', '6.4', 6.4, '%', '4.0 - 5.6', 'High', '2026-03-18', '2026-03-19T09:00:00Z', 'tst-hba1c', 6.4);
    `);

    const created = await use(
      "create_brief",
      {
        markdown:
          "## For the visit\n\n### Glycemic control\n- HbA1c trend over the last year",
        record_version: await version(),
        cited: CITED,
        charts: [
          { test_id: "tst-hba1c" },
          {
            title: "Monthly resting heart rate",
            unit: "bpm",
            reference: { low: 50, high: 70 },
            points: [
              { date: "2026-06", value: 64 },
              { date: "2026-07", value: 62 },
              { date: "2026-08", value: 59, label: "59 bpm" },
            ],
          },
        ],
      },
      "brief-charts-1",
    );
    expect(created.ok).toBe(true);

    // Mutate HbA1c later — the saved brief chart snapshot must remain immutable.
    await saveSaid("New HbA1c was 6.1", {
      kind: "result",
      action: "add",
      fields: {
        test: "HbA1c",
        value: "6.1",
        unit: "%",
        replaces: "res-a1",
      },
    });

    const id = (rows("SELECT id FROM briefs")[0] as { id: string }).id;
    const brief = await readBrief(store.query, "asha", id);
    const bodies = await listBriefs(store.query, "asha", true);
    expect(bodies.find((b) => b.id === id)).toMatchObject({
      charts: brief?.charts,
      markdown: brief?.markdown,
      origin: brief?.origin,
      changedSince: true,
    });
    expect(brief?.charts).toEqual([
      {
        title: "HbA1c",
        unit: "%",
        testId: "tst-hba1c",
        reference: { low: 4, high: 5.6, label: "4.0 - 5.6" },
        points: [
          { date: "2025-11-10", value: 7.1, label: "7.1", flag: "High" },
          { date: "2026-03-18", value: 6.4, label: "6.4", flag: "High" },
          { date: "2026-08-12", value: 6.8, label: "6.8", flag: "High" },
        ],
      },
      {
        title: "Monthly resting heart rate",
        unit: "bpm",
        reference: { low: 50, high: 70 },
        points: [
          { date: "2026-06", value: 64 },
          { date: "2026-07", value: 62 },
          { date: "2026-08", value: 59, label: "59 bpm" },
        ],
      },
    ]);

    // Real pdfjs-dist extraction proves pdfmake embeds both SVGs cleanly with titles, ranges, and printed values.
    const made = await briefPdf(store.query, "asha", id);
    expect(made).toBeDefined();
    const task = getDocument({
      data: (made?.bytes ?? new Uint8Array()).slice(),
      verbosity: 0,
    });
    const pdf = await task.promise;
    let allPdfText = "";
    for (let p = 1; p <= pdf.numPages; p++) {
      const { items } = await (await pdf.getPage(p)).getTextContent();
      allPdfText +=
        "\n" +
        items
          .map((item) =>
            "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
          )
          .join("");
    }
    await task.destroy();

    expect(allPdfText).toContain("Trends");
    expect(allPdfText).toContain("HbA1c (%)");
    expect(allPdfText).toContain("Ref 4.0 - 5.6");
    expect(allPdfText).toContain("7.1");
    expect(allPdfText).toContain("6.4");
    expect(allPdfText).toContain("6.8");
    expect(allPdfText).toContain("Monthly resting heart rate (bpm)");
    expect(allPdfText).toContain("59 bpm");
  });

  it("refuses cross-person test_id, malformed chart specs, and <2 point series without writing anything", async () => {
    const before = written();

    // Cross-person test_id (Ravi's LDL) must be refused.
    const crossPerson = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [{ test_id: "tst-ldl" }],
      },
      "brief-bad-1",
    );
    expect(crossPerson.ok).toBe(false);

    // Single-point test_id (Asha has only 1 HbA1c in base fixture) must be refused.
    const tooFew = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [{ test_id: "tst-hba1c" }],
      },
      "brief-bad-2",
    );
    expect(tooFew.ok).toBe(false);

    // Providing both test_id and points must be refused.
    const both = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [
          {
            test_id: "tst-weight",
            title: "Weight",
            points: [
              { date: "2026-08", value: 62 },
              { date: "2026-09", value: 61.5 },
            ],
          },
        ],
      },
      "brief-bad-3",
    );
    expect(both.ok).toBe(false);

    // Inverted reference range (low > high) must be refused.
    const badRange = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [
          {
            title: "Sleep",
            reference: { low: 9, high: 6 },
            points: [
              { date: "2026-08", value: 7.2 },
              { date: "2026-09", value: 7.5 },
            ],
          },
        ],
      },
      "brief-bad-4",
    );
    expect(badRange.ok).toBe(false);
    expect(written()).toEqual(before);

    // Valid test_id with 2 saved results (Asha's Weight) + since/until filter succeeds.
    const valid = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [{ test_id: "tst-weight", since: "2026-01", until: "2026-12" }],
      },
      "brief-weight-ok",
    );
    expect(valid.ok).toBe(true);
    const id = (rows("SELECT id FROM briefs")[0] as { id: string }).id;
    const brief = await readBrief(store.query, "asha", id);
    expect(brief?.charts?.[0]?.points.map((p) => p.value)).toEqual([62, 61.5]);
  });

  it("strictly XML-escapes special characters in renderBriefChartSvg", () => {
    const svg = renderBriefChartSvg({
      title: 'CRP <script> & "test"',
      unit: "mg/L",
      reference: { high: 10, label: "<10" },
      points: [
        { date: "2026-08-12", value: 5, label: "<5" },
        { date: "2026-09-12", value: 3.2, label: "3.2" },
      ],
    });
    expect(svg).toContain("CRP &lt;script&gt; &amp; &quot;test&quot; (mg/L)");
    expect(svg).toContain("Ref &lt;10");
    expect(svg).toContain("&lt;5");
    expect(svg).not.toContain("<script>");
  });

  it("uses converted canonical values for test_id charts, and never a range in another unit or from another point", async () => {
    // Seed a creatinine test in mg/dL, one native mg/dL result, and one converted µmol/L result (97 µmol/L -> 1.1 mg/dL).
    store.db.exec(`
      INSERT INTO tests (id, person_id, category, name, unit)
      VALUES ('tst-cr', 'asha', 'lab', 'Creatinine', 'mg/dL');
      INSERT INTO results (id, person_id, test_id, test_name, measured_at, value_text, value_number, test_number, comparator, unit, reference_range, entered_at)
      VALUES
        ('res-cr-1', 'asha', 'tst-cr', 'Creatinine', '2026-01-10', '<0.9', 0.9, 0.9, '<', 'mg/dL', '0.7 - 1.3', '2026-01-10T10:00:00Z'),
        ('res-cr-2', 'asha', 'tst-cr', 'Creatinine', '2026-06-10', '97', 97, 1.1, '<', 'µmol/L', '62 - 115', '2026-06-10T10:00:00Z');
    `);
    const v = await version();

    // Overriding unit on a test_id chart with a mismatched unit is refused.
    const badUnit = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: v,
        cited: CITED,
        charts: [{ test_id: "tst-cr", unit: "µmol/L" }],
      },
      "brief-cr-bad-unit",
    );
    expect(badUnit.ok).toBe(false);

    // Nor does the AI give such a chart a range: only its newest result does.
    const givenRange = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: v,
        cited: CITED,
        charts: [{ test_id: "tst-cr", reference: { low: 50, high: 70 } }],
      },
      "brief-cr-given-range",
    );
    expect(givenRange.ok).toBe(false);
    expect(givenRange.body["issues"]).toMatchObject([
      { path: "charts.0.reference" },
    ]);

    // Default test_id chart plots converted canonical value (1.1), preserves comparator (<1.1),
    // and never prints raw 97 under mg/dL. The newest point's range is in µmol/L, so none is drawn.
    const ok = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: v,
        cited: CITED,
        charts: [{ test_id: "tst-cr" }],
      },
      "brief-cr-ok",
    );
    expect(ok.ok).toBe(true);
    const briefRow = rows(
      "SELECT id FROM briefs WHERE call_id = 'brief-cr-ok'",
    )[0] as { id: string };
    const brief = await readBrief(store.query, "asha", briefRow.id);
    const chart = brief?.charts?.[0];
    expect(chart?.unit).toBe("mg/dL");
    expect(chart?.reference).toBeUndefined();
    expect(chart?.points.map((p) => p.value)).toEqual([0.9, 1.1]);
    expect(chart?.points.map((p) => p.label)).toEqual(["<0.9", "<1.1"]);
  });

  /** One test's rows, then the chart a new brief draws of it. */
  async function chartOf(
    results: readonly {
      date: string | null;
      value: number;
      number: number | null;
      range?: string;
      printed?: string | null;
    }[],
    unit: string | null = "pg/mL",
  ) {
    store.db
      .prepare(
        "INSERT INTO tests (id, person_id, category, name, unit) VALUES ('tst-b12', 'asha', 'lab', 'Vitamin B12', ?)",
      )
      .run(unit);
    const insert = store.db.prepare(
      `INSERT INTO results (id, person_id, test_id, test_name, measured_at, value_text, value_number, test_number, unit, reference_range, entered_at)
       VALUES (?, 'asha', 'tst-b12', 'Vitamin B12', ?, ?, ?, ?, ?, ?, '2026-10-01T10:00:00Z')`,
    );
    for (const [
      at,
      { date, value, number, range, printed },
    ] of results.entries()) {
      insert.run(
        `b12-${String(at)}`,
        date,
        String(value),
        value,
        number,
        printed === undefined ? unit : printed,
        range ?? null,
      );
    }
    const made = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: await version(),
        cited: CITED,
        charts: [{ test_id: "tst-b12" }],
      },
      "brief-b12",
    );
    if (!made.ok) return undefined;
    const { id } = rows("SELECT id FROM briefs")[0] as { id: string };
    return (await readBrief(store.query, "asha", id))?.charts?.[0];
  }

  it("leaves out of a new chart what the test's own line leaves out", async () => {
    const chart = await chartOf([
      { date: "2026-01-10", value: 310, number: 310 },
      // Saved without a comparable number, in the very same unit, with a range.
      { date: "2026-02-10", value: 7, number: null, range: "1 - 9" },
      { date: "2026-03-10", value: 340, number: 340 },
      { date: "2026 (date unclear)", value: 999, number: 999 },
      { date: null, value: 888, number: 888 },
      { date: "2026-09-10", value: 5, number: null, range: "1 - 9" },
    ]);
    const page = await recordViews(store).test("asha", "tst-b12");
    expect(page?.line.map((point) => point.number)).toEqual([310, 340]);
    expect(chart?.points.map((point) => point.value)).toEqual([310, 340]);
    expect(chart?.reference).toBeUndefined();
  });

  it("draws every comparable value of a test without a unit, however its unit is printed", async () => {
    const chart = await chartOf(
      [
        { date: "2026-01-10", value: 1, number: 1, printed: null },
        { date: "2026-03-10", value: 2, number: 2, printed: "ratio" },
        {
          date: "2026-09-10",
          value: 3,
          number: 3,
          printed: "ratio",
          range: "0 - 5",
        },
      ],
      null,
    );
    const page = await recordViews(store).test("asha", "tst-b12");
    expect(page?.line.map((point) => point.number)).toEqual([1, 2, 3]);
    expect(chart?.points.map((point) => point.value)).toEqual([1, 2, 3]);
    expect(chart?.unit).toBeUndefined();
    expect(chart?.reference).toBeUndefined();
  });

  it("makes no chart when only one value can be compared", async () => {
    expect(
      await chartOf([
        { date: "2026-01-10", value: 310, number: 310 },
        { date: "2026-02-10", value: 320, number: null },
      ]),
    ).toBeUndefined();
    expect(written().briefs).toHaveLength(0);
  });

  it.each([
    ["none when the newest has none", undefined, undefined],
    ["its own", "250 - 900", { low: 250, high: 900, label: "250 - 900" }],
  ])(
    "draws the newest shown point's range, not one from before the 60 shown: %s",
    async (_, range, reference) => {
      const day = (at: number) =>
        new Date(Date.UTC(2026, 0, 1 + at)).toISOString().slice(0, 10);
      const chart = await chartOf(
        Array.from({ length: 62 }, (_each, at) => ({
          date: day(at),
          value: 300 + at,
          number: 300 + at,
          // An older lab's, in and before the shown points; then the newest's.
          ...(at < 40 && { range: "100 - 200" }),
          ...(at === 61 && range !== undefined && { range }),
        })),
      );
      expect(chart?.points).toHaveLength(60);
      expect(chart?.points[0]?.date).toBe(day(2));
      expect(chart?.reference).toEqual(reference);
    },
  );

  it("refuses stale record_version for test_id charts, keeps idempotent retries valid after later writes, and hides multi-result foreign tests", async () => {
    // Seed a second LDL result on Ravi so foreign test_id has >=2 rows.
    store.db.exec(`
      INSERT INTO results (id, person_id, test_id, test_name, measured_at, value_text, value_number, test_number, unit, entered_at)
      VALUES ('res-ravi-ldl-2', 'ravi', 'tst-ldl', 'LDL cholesterol', '2026-09-15', '128', 128, 128, 'mg/dL', '2026-09-15T10:00:00Z');
    `);

    const foreign = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [{ test_id: "tst-ldl" }],
      },
      "brief-foreign-2rows",
    );
    const absent = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [{ test_id: "tst-does-not-exist" }],
      },
      "brief-absent-test",
    );
    expect(foreign.ok).toBe(false);
    expect(absent.ok).toBe(false);
    const foreignProblems = foreign.body["problems"] as
      | { fix?: string }[]
      | undefined;
    const absentProblems = absent.body["problems"] as
      | { fix?: string }[]
      | undefined;
    expect(foreignProblems?.[0]?.fix).toBe(absentProblems?.[0]?.fix);

    // Create brief at version 0 with Asha's Weight test_id chart.
    const created = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [{ test_id: "tst-weight" }],
      },
      "brief-retry-weight",
    );
    expect(created.ok).toBe(true);

    // Amend a Weight result (advances Asha's record_version to 1 and changes tst-weight live rows).
    await saveSaid("Actually my September weight was 61.0 kg", {
      kind: "result",
      action: "add",
      fields: {
        test: "Weight",
        value: "61.0",
        unit: "kg",
        replaces: "res-a10",
      },
    });

    // Replaying the exact same call_id succeeds despite the later write.
    const replay = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [{ test_id: "tst-weight" }],
      },
      "brief-retry-weight",
    );
    expect(replay.ok).toBe(true);

    // A brand-new brief at stale version 0 requesting a test_id chart is refused.
    const stale = await use(
      "create_brief",
      {
        markdown: MARKDOWN,
        record_version: 0,
        cited: CITED,
        charts: [{ test_id: "tst-weight" }],
      },
      "brief-stale-weight",
    );
    expect(stale.ok).toBe(false);
  });

  it("preserves small decimal precision, finite geometry on extreme ranges, and non-overlapping labels in SVG", () => {
    const smallSvg = renderBriefChartSvg({
      title: "Micro marker",
      unit: "ng/mL",
      points: [
        { date: "2026-01-01", value: 0.001 },
        { date: "2026-01-02", value: 0.002 },
        { date: "2026-12-31", value: 0.004 },
      ],
    });
    expect(smallSvg).toContain('font-weight="600" fill="#2e2e32">0.001<');
    expect(smallSvg).toContain('font-weight="600" fill="#2e2e32">0.004<');
    // Clustered Jan 1 + Jan 2 suppress the colliding middle point label while Y-axis keeps precision.
    expect(smallSvg).not.toContain('font-weight="600" fill="#2e2e32">0.002<');

    const extremeSvg = renderBriefChartSvg({
      title: "Wide range",
      points: [
        { date: "2026-01-01", value: -1e308 },
        { date: "2026-12-31", value: 1e308 },
      ],
    });
    expect(extremeSvg).not.toContain("NaN");
    expect(extremeSvg).not.toContain("Infinity");
  });

  it("lists a person's saved briefs newest first with title, freshness, and counts", async () => {
    store.db.exec(`
      INSERT INTO transcript_entries (id, person_id, chat_id, seq, kind, text, revision, created_at, updated_at) VALUES
        ('br-older', 'asha', 'c-asha', 10, 'brief', 'Visit brief', 1, '2026-10-01T08:00:00Z', '2026-10-01T08:00:00Z'),
        ('br-newer', 'asha', 'c-asha', 11, 'brief', 'Visit brief', 2, '2026-10-05T09:00:00Z', '2026-10-05T09:00:00Z'),
        ('br-ravi', 'ravi', 'c-ravi', 1, 'brief', 'Visit brief', 1, '2026-10-06T10:00:00Z', '2026-10-06T10:00:00Z');
      INSERT INTO briefs (id, person_id, chat_id, call_id, markdown, record_version, cited, charts, created_at) VALUES
        ('br-older', 'asha', 'c-asha', 'call-old', '## Endocrinology follow-up\n\nHbA1c overview.', 0, '[{"kind":"result","id":"res-a1","version":null}]', NULL, '2026-10-01T08:00:00Z'),
        ('br-newer', 'asha', 'c-asha', 'call-new', '# Cardiology visit\n\nBlood pressure trend.', 1, '[{"kind":"result","id":"res-a1","version":null},{"kind":"condition","id":"cond-a1","version":null}]', '[{"title":"Weight","points":[{"date":"2026-01-01","value":62},{"date":"2026-06-01","value":61.5}]}]', '2026-10-05T09:00:00Z'),
        ('br-ravi', 'ravi', 'c-ravi', 'call-ravi', '## Ravi checkup', 0, '[]', NULL, '2026-10-06T10:00:00Z');
    `);
    // Advance Asha's record_version to 1 via a real save so br-older is stale and br-newer is fresh.
    await saveSaid("I stopped taking creatine", {
      kind: "medicine_use",
      action: "remove",
      id: "med-a2",
    });

    const ashaBriefs = await listBriefs(store.query, "asha");
    expect(ashaBriefs).toEqual([
      {
        id: "br-newer",
        title: "Cardiology visit",
        createdAt: "2026-10-05T09:00:00Z",
        recordVersion: 1,
        changedSince: false,
        citedCount: 2,
        chartCount: 1,
      },
      {
        id: "br-older",
        title: "Endocrinology follow-up",
        createdAt: "2026-10-01T08:00:00Z",
        recordVersion: 0,
        changedSince: true,
        citedCount: 1,
        chartCount: 0,
      },
    ]);

    const raviBriefs = await listBriefs(store.query, "ravi");
    expect(raviBriefs.map((b) => b.id)).toEqual(["br-ravi"]);
  });
});
