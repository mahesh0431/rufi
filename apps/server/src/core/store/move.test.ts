// Moving the data folder, in a scratch Mac home: full move preserves the
// record and strips secrets, unsafe targets are refused untouched, and
// interrupted moves refuse start and resolve via --finish or --cancel.
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { holdRufiLock, writePrivateJson } from "../../platform/files.ts";
import { documents } from "../documents/documents.ts";
import { backupsPath, makeBackup } from "./backup.ts";
import {
  findDataFolder,
  locationRoot,
  MOVED_TO,
  MOVING_IN,
  MOVING_OUT,
} from "./data-folder.ts";
import { databasePath, openWritable } from "./database.ts";
import { cancelMove, finishMove, moveData } from "./move.ts";

const FIXTURES = join(import.meta.dirname, "../../../tests/fixtures/documents");

let userHome: string;
let root: string;
let from: string;
let to: string;
const place = (env: NodeJS.ProcessEnv = {}) => ({ env, userHome });
const disks = async () =>
  `/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
//asha@nas.local/Health on ${await realpath(userHome)}/Health (smbfs, nodev, nosuid, mounted by asha)
`;
const releases: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const release of releases.splice(0)) await release();
});

async function saveInWal(folder: string, sql: string): Promise<void> {
  const db = new DatabaseSync(databasePath(folder));
  db.exec("PRAGMA wal_autocheckpoint = 0");
  db.exec(sql);
  const crashed = await mkdtemp(join(tmpdir(), "rufi-crashed-"));
  for (const suffix of ["", "-wal"]) {
    await copyFile(databasePath(folder) + suffix, join(crashed, `db${suffix}`));
  }
  db.close();
  for (const suffix of ["", "-wal"]) {
    await copyFile(join(crashed, `db${suffix}`), databasePath(folder) + suffix);
  }
}

beforeEach(async () => {
  userHome = await mkdtemp(join(tmpdir(), "rufi-move-"));
  root = locationRoot(userHome);
  from = (await findDataFolder(place())).path;
  to = join(userHome, "Rufi data");
  const db = new DatabaseSync(databasePath(from));
  db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional');
    INSERT INTO chats (id, person_id, thread_id, thread_provider, thread_model, thread_tools, created_at)
      VALUES ('chat-asha', 'asha', 'thread-1', 'codex', 'gpt-5.5', 'tools-1', '2026-10-01T09:00:00Z');
  `);
  db.close();
  const name = "sunrise-labs-august.pdf";
  const store = openWritable(databasePath(from));
  await documents(store, from).add(
    "asha",
    [{ name, bytes: new Uint8Array(await readFile(join(FIXTURES, name))) }],
    true,
  );
  store.close();
  await makeBackup(from, new Date("2026-10-08T09:14:03Z"));
  for (const [path, text] of [
    ["codex/auth.json", '{"fictional": true}'],
    ["claude/.claude.json", '{"fictional": true}'],
    ["antigravity/antigravity-acp/fictional.db", "fictional"],
    ["agents.sqlite", "fictional agent log"],
    ["core.json", '{"port":1}'],
  ] as const) {
    await mkdir(join(from, path, ".."), { recursive: true });
    await writeFile(join(from, path), text);
  }
  await saveInWal(
    from,
    "INSERT INTO people (id, display_name) VALUES ('amir', 'Amir Fictional')",
  );
});

const people = (folder: string) => {
  const db = new DatabaseSync(databasePath(folder), { readOnly: true });
  try {
    return db
      .prepare("SELECT id FROM people ORDER BY id")
      .all()
      .map((row) => row["id"]);
  } finally {
    db.close();
  }
};
const location = async () =>
  JSON.parse(await readFile(join(root, "location.json"), "utf8")) as unknown;

describe("move-data", () => {
  it("moves WAL, originals, and backups, strips sign-ins/AI/core.json, clears thread_id, and retires source", async () => {
    await moveData(place(), to, disks);

    expect(await findDataFolder(place())).toEqual({
      path: to,
      source: "moved",
    });
    expect(await location()).toEqual({ version: 1, dataFolder: to });
    expect(people(to)).toEqual(["amir", "asha"]);
    expect(await readdir(to)).not.toContain("rufi.sqlite-wal");
    expect(await readdir(join(to, "files"))).toEqual(
      await readdir(join(from, "files")),
    );
    expect(await readdir(backupsPath(to))).toEqual(
      await readdir(backupsPath(from)),
    );
    for (const secret of [
      "codex",
      "claude",
      "antigravity",
      "ai",
      "agents.sqlite",
      "core.json",
    ]) {
      expect(await readdir(to)).not.toContain(secret);
    }
    const db = new DatabaseSync(databasePath(to), { readOnly: true });
    expect(
      db.prepare("SELECT thread_id, thread_model FROM chats").all(),
    ).toEqual([{ thread_id: null, thread_model: null }]);
    db.close();
    await expect(findDataFolder(place({ RUFI_HOME: from }))).rejects.toThrow(
      `Rufi's data moved from ${from} to ${to}`,
    );
  });

  it("refuses lock, non-empty, self-nested, iCloud/cloud, network disk, and RUFI_HOME without changing anything", async () => {
    const cases: [string, () => Promise<string>, NodeJS.ProcessEnv, string][] =
      [
        [
          "non-empty",
          async () => {
            const dir = join(userHome, "non-empty");
            await mkdir(dir);
            await writeFile(join(dir, "mine.txt"), "mine");
            return dir;
          },
          {},
          "isn't empty",
        ],
        [
          "self-nested",
          () => Promise.resolve(join(from, "inside")),
          {},
          "outside it",
        ],
        [
          "iCloud Drive",
          () =>
            Promise.resolve(
              join(
                userHome,
                "Library/Mobile Documents/com~apple~CloudDocs/Rufi",
              ),
            ),
          {},
          "cloud folder",
        ],
        [
          "cloud folder",
          () =>
            Promise.resolve(
              join(userHome, "Library/CloudStorage/Dropbox/Rufi"),
            ),
          {},
          "cloud folder",
        ],
        [
          "network disk",
          () => Promise.resolve(join(userHome, "Health/Rufi")),
          {},
          "network disk",
        ],
        [
          "RUFI_HOME",
          () => Promise.resolve(to),
          { RUFI_HOME: from },
          "Unset RUFI_HOME",
        ],
      ];
    for (const [label, target, env, says] of cases) {
      await expect(
        moveData(place(env), await target(), disks),
        label,
      ).rejects.toThrow(says);
    }
    releases.push(await holdRufiLock(from, () => undefined));
    await expect(moveData(place(), to, disks)).rejects.toThrow(
      "already running",
    );
    expect(await location()).toEqual({ version: 1, dataFolder: from });
    expect(await readdir(from)).not.toContain(MOVING_OUT);
  });

  it("refuses start after an interrupted move and resolves via --finish or --cancel", async () => {
    await moveData(place(), to, disks);
    await writePrivateJson(join(root, "location.json"), {
      version: 1,
      dataFolder: from,
    });
    await rename(join(from, MOVED_TO), join(from, MOVING_OUT));
    await writePrivateJson(join(to, MOVING_IN), { folder: from });

    await expect(findDataFolder(place())).rejects.toThrow("--finish");
    await expect(findDataFolder(place({ RUFI_HOME: to }))).rejects.toThrow(
      "--finish",
    );

    // Cancel returns cleanly to source, keeping both copies.
    await expect(cancelMove(place())).resolves.toEqual({ from, to });
    expect(await findDataFolder(place())).toEqual({
      path: from,
      source: "default",
    });
    await expect(findDataFolder(place({ RUFI_HOME: to }))).rejects.toThrow(
      "a cancelled move",
    );

    // A second interrupted move finishes cleanly with --finish.
    const to2 = join(userHome, "Rufi data 2");
    await moveData(place(), to2, disks);
    await writePrivateJson(join(root, "location.json"), {
      version: 1,
      dataFolder: from,
    });
    await expect(finishMove(place())).resolves.toEqual({ from, to: to2 });
    expect(await findDataFolder(place())).toEqual({
      path: to2,
      source: "moved",
    });
  });
});
