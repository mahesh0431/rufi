// Backups on real database files: record-only privacy boundary, verbatim
// originals, tamper/missing original refusal, and damaged-backup detection.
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
import { backup, DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { documents } from "../documents/documents.ts";
import { filesPath } from "../documents/originals.ts";
import { backupJob, backupsPath, listBackups, makeBackup } from "./backup.ts";
import { databasePath, openWritable } from "./database.ts";
import { addSent } from "../../../tests/sent.ts";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-backup-"));
  openWritable(databasePath(home)).close();
});

const people = (path: string) =>
  new DatabaseSync(path, { readOnly: true })
    .prepare("SELECT id, display_name FROM people ORDER BY id")
    .all()
    .map((row) => ({ ...row }));

const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/documents");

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

const until = async (ready: () => boolean) => {
  for (let i = 0; !ready(); i++) {
    if (i > 300) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("backups", () => {
  it("is a checked copy of the record only: never sign-ins, AI files, agent database, logs, locks, or model list", async () => {
    const store = openWritable(databasePath(home));
    store.db.exec(
      "INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional')",
    );
    store.close();
    await writeFile(join(home, "models.json"), '{"models":["gpt-6-astra"]}');
    await writeFile(join(home, "core.json"), '{"port":1,"launcher":"x"}');
    await mkdir(join(home, "codex"));
    await writeFile(join(home, "codex", "auth.json"), '{"fictional":true}');
    await mkdir(join(home, "claude"));
    await writeFile(join(home, "claude", ".claude.json"), '{"fictional":true}');
    await writeFile(join(home, "agents.sqlite"), "fictional agent log");
    await mkdir(join(home, "logs"));
    await mkdir(join(home, "rufi.lock"));

    const made = await makeBackup(home, new Date(2026, 9, 8, 9, 14, 3));

    expect(made.name).toBe("2026-10-08-091403");
    const folder = join(backupsPath(home), made.name);
    expect((await readdir(folder)).sort()).toEqual([
      "backup.json",
      "files",
      "rufi.sqlite",
    ]);
    expect(people(join(folder, "rufi.sqlite"))).toEqual([
      { id: "asha", display_name: "Asha Fictional" },
    ]);
  });

  it("holds every original verbatim, and no display copy", async () => {
    const ids = await withDocuments();

    const made = await makeBackup(home, new Date(2026, 9, 8, 9));

    const folder = join(backupsPath(home), made.name);
    expect((await readdir(join(folder, "files"))).sort()).toEqual(ids.sort());
    for (const id of ids) {
      expect(await readFile(join(folder, "files", id))).toEqual(
        await readFile(join(filesPath(home), id)),
      );
    }
    expect((await readdir(folder)).sort()).toEqual([
      "backup.json",
      "files",
      "rufi.sqlite",
    ]);
  });

  it.each([
    ["missing", (path: string) => rm(path)],
    ["changed", (path: string) => flipOneByte(path)],
  ])(
    "fails visibly when an original is %s, and the last good backup stays",
    async (_how, spoil) => {
      const [id = ""] = await withDocuments();
      let now = new Date(2026, 9, 8, 9);
      const good = await makeBackup(home, now);
      await spoil(join(filesPath(home), id));

      now = new Date(2026, 9, 8, 10);
      const job = backupJob(home, () => undefined, { now: () => now });
      await expect(job.backUp()).rejects.toThrow();

      expect(job.status()).toEqual({
        last: undefined,
        failed: { at: now, reason: "a document file is missing or changed" },
        running: false,
      });
      expect(await listBackups(home)).toEqual([good]);
    },
  );

  it("excludes a damaged backup from last good and reports it until a new backup succeeds", async () => {
    let now = new Date(2026, 8, 30, 23);
    const job = backupJob(home, () => undefined, { now: () => now });
    const good = await job.backUp();
    now = new Date(2026, 9, 1, 1);
    const damaged = await job.backUp();
    await job.close();
    const file = join(backupsPath(home), damaged.name, "rufi.sqlite");
    const bytes = await readFile(file);
    bytes.writeUInt8(bytes.readUInt8(100) ^ 0xff, 100);
    await writeFile(file, bytes);

    now = new Date(2026, 9, 1, 11);
    const copying = Promise.withResolvers<undefined>();
    const later = backupJob(home, () => undefined, {
      now: () => now,
      copy: async (...args) => {
        await copying.promise;
        return backup(...args);
      },
    });
    later.start();
    await until(() => later.status().last !== undefined);
    expect(later.status()).toEqual({
      last: good,
      failed: { at: now, reason: "a backup is damaged or incomplete" },
      running: true,
    });
    copying.resolve(undefined);
    await later.close();
    expect(later.status().last?.createdAt).toEqual(now);
    expect(later.status().failed).toBeUndefined();
  });
});
