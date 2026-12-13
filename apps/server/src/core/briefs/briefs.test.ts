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
import { rufiCaller } from "../tools/tools.ts";
import { turnScope } from "../../../tests/scope.ts";
import { readBrief } from "./briefs.ts";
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

  it("keeps chat excerpts in-app but omits raw chat text from exported Visit Brief PDFs", async () => {
    const privateRemark =
      "Started Vitamin D 2000 IU after arguing with my manager and feeling overwhelmed";
    await saveSaid(privateRemark, {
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

    // Exported PDF prints only date + message reference, never raw user chat text.
    const made = await briefPdf(store.query, "asha", id);
    expect(made).toBeDefined();
    const task = getDocument({
      data: (made?.bytes ?? new Uint8Array()).slice(),
      verbosity: 0,
    });
    const pdf = await task.promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    const pdfText = items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ");
    await task.destroy();

    expect(pdfText).toContain("Your message, 4 Oct 2026 (chat #1)");
    expect(pdfText).not.toContain("arguing with my manager");
    expect(pdfText).not.toContain("overwhelmed");
  });

  it("loads grounded test_id trend charts + declarative charts immutably and embeds razor-sharp SVGs into PDFs", async () => {
    store.db.exec(`
      INSERT INTO results (id, person_id, report_id, category, test_name, value_text, value_number,
                           unit, reference_range, flag_text, measured_at, entered_at, test_id, test_number)
      VALUES
        ('res-a1-old1', 'asha', 'rep-asha-aug', 'lab', 'HbA1c', '7.1', 7.1, '%', '4.0 - 5.6', 'High', '2025-11-10', '2025-11-11T09:00:00Z', 'tst-hba1c', 7.1),
        ('res-a1-old2', 'asha', 'rep-asha-aug', 'lab', 'HbA1c', '6.4', 6.4, '%', '4.0 - 5.6', 'High', '2026-03-18', '2026-03-19T09:00:00Z', 'tst-hba1c', 6.4);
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
});
