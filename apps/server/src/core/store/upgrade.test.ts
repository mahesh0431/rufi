// Migration runner mechanism tests: migrations build the exact schema.sql
// structure, failed migrations roll back atomically, and newer/unknown/empty
// records are refused unchanged with no backup created.
import { createHash } from "node:crypto";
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
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { databasePath, openReadOnly, openWritable } from "./database.ts";
import { markerPath, openRecord } from "./install.ts";
import { MIGRATIONS, migrate } from "./migrations.ts";

let root: string;
let home: string;

const sha = async (path: string) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rufi-upgrade-"));
  home = join(root, "home");
  await mkdir(home, { mode: 0o700 });
});

describe("migration runner", () => {
  it("opens a record the migrations made as this Rufi's own (schema.sql matches migrations)", () => {
    const path = databasePath(home);
    const db = new DatabaseSync(path);
    for (const migration of MIGRATIONS) db.exec(migration);
    db.exec(`PRAGMA user_version = ${String(MIGRATIONS.length)}`);
    db.close();

    expect(() => openReadOnly(path)?.close()).not.toThrow();
  });

  it("stays as it was when a migration fails", async () => {
    const path = databasePath(home);
    const db = new DatabaseSync(path);
    for (const migration of MIGRATIONS.slice(0, 1)) db.exec(migration);
    db.exec("PRAGMA user_version = 1; PRAGMA journal_mode = WAL");
    db.close();
    const before = await sha(path);

    expect(() => {
      migrate(path, [...MIGRATIONS, "UPDATE no_such_table SET x = 1;"]);
    }).toThrow("left it as it was");

    expect(await sha(path)).toBe(before);
  });

  it.each([
    ...[0, 1, 42].map((version) => ({
      record: `a pre-1.0 record at version ${String(version)}`,
      prepare: async () => {
        await writeFile(markerPath(home), "{}");
        const db = new DatabaseSync(databasePath(home));
        db.exec(
          `CREATE TABLE reports (id TEXT); PRAGMA user_version = ${String(version)}`,
        );
        db.close();
      },
      refusal: "before Rufi 1.0",
      empty: false,
    })),
    {
      record: "a newer Rufi's record",
      prepare: async () => {
        await writeFile(markerPath(home), "{}");
        const db = new DatabaseSync(databasePath(home));
        db.exec(
          `PRAGMA journal_mode = DELETE; PRAGMA user_version = ${String(MIGRATIONS.length + 1)}`,
        );
        db.close();
      },
      refusal: "made by a newer Rufi",
      empty: false,
    },
    {
      record: "an unknown record",
      prepare: async () => {
        await writeFile(markerPath(home), "{}");
        const db = new DatabaseSync(databasePath(home));
        db.exec("PRAGMA journal_mode = DELETE; CREATE TABLE unknown (id TEXT)");
        db.close();
      },
      refusal: "isn't a record this Rufi knows",
      empty: false,
    },
    ...[true, false].map((marked) => ({
      record: `an existing empty record ${marked ? "with" : "without"} installed.json`,
      prepare: async () => {
        await writeFile(databasePath(home), "");
        if (marked) await writeFile(markerPath(home), "{}");
        else await rm(markerPath(home), { force: true });
      },
      refusal: "restore",
      empty: true,
    })),
  ])(
    "refuses $record, unchanged and with no backup made",
    async ({ prepare, refusal, empty }) => {
      const path = databasePath(home);
      await prepare();
      const before = await sha(path);
      const names = (await readdir(home)).sort();

      await expect(
        openRecord(home).then((store) => {
          store.close();
        }),
      ).rejects.toThrow(refusal);
      if (empty) {
        expect(() => {
          openWritable(path).close();
        }).toThrow(refusal);
      }

      expect(await sha(path)).toBe(before);
      expect((await readdir(home)).sort()).toEqual(names);
    },
  );
});
