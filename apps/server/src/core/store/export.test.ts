// The open export on a real data folder: completeness and privacy exclusion,
// verbatim originals with tamper refusal, raw JSON/CSV/gzip fidelity, and zip
// integrity check.
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { devices } from "../devices/devices.ts";
import { documents } from "../documents/documents.ts";
import { filesPath } from "../documents/originals.ts";
import { databasePath, openWritable } from "./database.ts";
import { exportZip } from "./export.ts";
import { addSent } from "../../../tests/sent.ts";

let home: string;
const NOW = new Date(2026, 9, 8, 9, 14);
const FOLDER = "rufi-export-2026-10-08";
const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/documents");

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-export-"));
  openWritable(databasePath(home)).close();
});

const unzipped = async () => {
  const made = await exportZip(home, NOW);
  expect(made.name).toBe(`${FOLDER}.zip`);
  const files = unzipSync(new Uint8Array(await readFile(made.path)));
  await made.remove();
  return files;
};

async function withDocuments(): Promise<string[]> {
  const store = openWritable(databasePath(home));
  try {
    store.db.exec(
      "INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional')",
    );
    const docs = documents(store, home);
    for (const name of ["sunrise-labs-august.pdf", "sideways.heic"]) {
      const bytes = new Uint8Array(await readFile(join(FIXTURES, name)));
      await addSent(docs, store, "asha", [{ name, bytes }]);
    }
    return (await docs.list("asha")).flatMap((d) => d.files.map((f) => f.id));
  } finally {
    store.close();
  }
}

async function flipOneByte(path: string) {
  const bytes = await readFile(path);
  const at = Math.floor(bytes.length / 2);
  bytes[at] = (bytes[at] ?? 0) ^ 1;
  await writeFile(path, bytes);
}

describe("open export", () => {
  it("exports every table, README, and export.json, excluding sign-ins, AI files, agent database, and logs", async () => {
    const sentinel = "NOT FOR THE EXPORT";
    await writeFile(join(home, "models.json"), `{"models":["${sentinel}"]}`);
    await mkdir(join(home, "codex"));
    await writeFile(join(home, "codex", "config.toml"), sentinel);
    await writeFile(join(home, "codex", "auth.json"), sentinel);
    await mkdir(join(home, "claude"));
    await writeFile(join(home, "claude", ".claude.json"), sentinel);
    await writeFile(join(home, "agents.sqlite"), sentinel);
    await mkdir(join(home, "logs"));
    await writeFile(join(home, "logs", "rufi.log"), sentinel);

    const store = openWritable(databasePath(home));
    const expectedTables = [
      ...store.db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all()
        .map((row) => String(row["name"])),
      "device_types",
    ].toSorted();
    store.close();

    const files = await unzipped();

    const names = Object.keys(files);
    expect(names.filter((n) => !/\/(json|csv)\//.test(n)).sort()).toEqual([
      `${FOLDER}/README.md`,
      `${FOLDER}/export.json`,
    ]);
    expect(
      names
        .filter((n) => n.includes("/json/"))
        .map((n) => n.replace(`${FOLDER}/json/`, "").replace(/\.json$/, ""))
        .toSorted(),
    ).toEqual(expectedTables);
    expect(
      names
        .filter((n) => n.includes("/csv/"))
        .map((n) => n.replace(`${FOLDER}/csv/`, "").replace(/\.csv$/, ""))
        .toSorted(),
    ).toEqual(expectedTables);
    const manifest = JSON.parse(
      strFromU8(files[`${FOLDER}/export.json`] ?? new Uint8Array()),
    ) as { tables: Record<string, number> };
    expect(Object.keys(manifest.tables).toSorted()).toEqual(expectedTables);
    for (const bytes of Object.values(files)) {
      expect(strFromU8(bytes)).not.toContain(sentinel);
    }
    expect(
      (await readdir(home)).filter((n) => n.startsWith(".export-")),
    ).toEqual([]);
  });

  it("exports every original verbatim, named by hash and type", async () => {
    const [heic = "", pdf = ""] = await withDocuments();

    const files = await unzipped();

    expect(Buffer.from(files[`${FOLDER}/files/${pdf}.pdf`] ?? [])).toEqual(
      await readFile(join(FIXTURES, "sunrise-labs-august.pdf")),
    );
    expect(Buffer.from(files[`${FOLDER}/files/${heic}.heic`] ?? [])).toEqual(
      await readFile(join(FIXTURES, "sideways.heic")),
    );
    expect(
      Object.keys(files).filter((name) => name.includes("/files/")),
    ).toHaveLength(2);
  });

  it.each([
    ["missing", (path: string) => rm(path), "is missing"],
    ["changed", (path: string) => flipOneByte(path), "has changed"],
  ])(
    "fails when an original is %s, rather than leave it out",
    async (_how, spoil, says) => {
      const [id = ""] = await withDocuments();
      await spoil(join(filesPath(home), id));

      await expect(exportZip(home, NOW)).rejects.toThrow(
        `The document file ${id} ${says}.`,
      );
      expect(
        (await readdir(home)).filter((n) => n.startsWith(".export-")),
      ).toEqual([]);
    },
  );

  it("preserves raw values in JSON, CSV, and v2 device tables with metric dictionary", async () => {
    const store = openWritable(databasePath(home));
    const dayStart = Date.parse("2026-10-07T18:30:00.000Z");
    const dayEnd = Date.parse("2026-10-08T18:30:00.000Z");
    try {
      store.db.exec(`
        INSERT INTO people (id, display_name) VALUES ('asha', 'Asha "Ammu", Fictional');
        INSERT INTO follow_ups (id, person_id, title, due_date, due_words)
          VALUES ('f1', 'asha', 'रक्त जाँच
second line', NULL, '');
        INSERT INTO operations(id,seq,person_id,origin,call_id,request,created_at) VALUES('op',1,'asha','profile','form','{}','2026-10-04');
        INSERT INTO threads(id,person_id,name) VALUES('th','asha','Thyroid');
        INSERT INTO record_links(person_id,from_kind,from_id,to_kind,to_id,operation_id)
          VALUES ('asha','thread','th','follow_up','f1','op');
      `);
      const data = devices(store, () => "2026-10-08T09:00:00.000Z");
      const made = await data.addSource({
        name: "Asha's iPhone",
        system: "apple_health",
      });
      if (!("source" in made)) throw new Error("no source");
      const synced = await data.syncSource(made.source.id, {
        syncId: "sync-export-1",
        reportingZone: "Asia/Kolkata",
        policyVersion: 1,
        summaries: [
          {
            metric: "steps",
            grain: "day",
            rangeStartMs: dayStart,
            rangeEndMs: dayEnd,
            rows: [
              {
                startMs: dayStart,
                endMs: dayEnd,
                localDate: "2026-10-08",
                utcOffset: 330,
                sum: 8420,
              },
            ],
          },
        ],
        readings: [
          {
            metric: "blood_pressure",
            upsert: [
              {
                externalId: "bp-1",
                startMs: dayStart + 3_600_000,
                endMs: dayStart + 3_600_000,
                value: 122,
                value2: 78,
                producerId: "com.omron.app",
                producerName: "Omron",
              },
            ],
            delete: [],
          },
        ],
      });
      expect(synced.status).toBe("ok");
    } finally {
      store.close();
    }

    const files = await unzipped();

    const links = strFromU8(
      files[`${FOLDER}/csv/record_links.csv`] ?? new Uint8Array(),
    )
      .trim()
      .split("\r\n");
    expect(links.map((line) => line.split(",").length)).toEqual([7, 7]);
    const followUps = JSON.parse(
      strFromU8(files[`${FOLDER}/json/follow_ups.json`] ?? new Uint8Array()),
    ) as { rows: Record<string, unknown>[] };
    expect(followUps.rows).toEqual([
      expect.objectContaining({
        id: "f1",
        person_id: "asha",
        title: "रक्त जाँच\nsecond line",
        due_kind: "none",
        due_date: null,
        due_words: "",
      }),
    ]);
    expect(
      strFromU8(files[`${FOLDER}/csv/people.csv`] ?? new Uint8Array()),
    ).toBe('"id","display_name"\r\n"asha","Asha ""Ammu"", Fictional"\r\n');
    expect(
      strFromU8(files[`${FOLDER}/csv/follow_ups.csv`] ?? new Uint8Array()),
    ).toContain('"f1","asha","रक्त जाँच\nsecond line","none",,"","open"');

    const summaries = JSON.parse(
      strFromU8(
        files[`${FOLDER}/json/device_summaries.json`] ?? new Uint8Array(),
      ),
    ) as { rows: Record<string, unknown>[] };
    expect(summaries.rows).toContainEqual(
      expect.objectContaining({
        metric: "steps",
        grain: "day",
        local_date: "2026-10-08",
        sum: 8420,
      }),
    );
    const readings = JSON.parse(
      strFromU8(
        files[`${FOLDER}/json/device_readings.json`] ?? new Uint8Array(),
      ),
    ) as { rows: Record<string, unknown>[] };
    expect(readings.rows).toContainEqual(
      expect.objectContaining({
        metric: "blood_pressure",
        external_id: "bp-1",
        value: 122,
        value2: 78,
      }),
    );
    const deviceTypes = JSON.parse(
      strFromU8(files[`${FOLDER}/json/device_types.json`] ?? new Uint8Array()),
    ) as { rows: Record<string, unknown>[] };
    expect(deviceTypes.rows).toContainEqual(
      expect.objectContaining({
        key: "resting_heart_rate",
        storage: "summary",
        unit: "/min",
        loinc: "40443-4",
      }),
    );
  });
});
