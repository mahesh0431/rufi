// Moving the data folder: `pnpm rufi move-data <folder>`, while Rufi isn't
// running. It copies the whole folder into a new empty one, checks the copy,
// and only then switches the location file; the old folder is kept, marked,
// for the person to delete. Every step leaves a state a start refuses or a
// `--finish` or `--cancel` ends; none guesses which copy is right
// (docs/adr/0014):
//
//   source             new folder               location   start opens
//   moving-out         moving-in (copying)      source     neither
//   moving-out         complete                 source     the new one, with RUFI_HOME only
//   moved-to           complete                 source     the new one, with RUFI_HOME only
//   moved-to           complete                 new        the new one
//   (none)             moving-in, cancelled     source     the source
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { rufiHomeOverride } from "../../platform/config.ts";
import { onNetworkDisk } from "../../platform/disks.ts";
import {
  holdRufiLock,
  sha256,
  syncFile,
  syncFolder,
  writePrivateJson,
} from "../../platform/files.ts";
import { checkOriginal, filesPath } from "../documents/originals.ts";
import { checkDatabase, copyDatabase, filesIn } from "./backup.ts";
import {
  locationRoot,
  managedFolder,
  type Mark,
  MOVED_TO,
  MOVING_IN,
  MOVING_OUT,
  checkHomePath,
  type Place,
  readLocation,
  readMark,
  rememberFolder,
  withHome,
} from "./data-folder.ts";
import { databasePath } from "./database.ts";

export interface Move {
  from: string;
  to: string;
}

/**
 * Not copied: the running Rufi's lock and address, the source's own move
 * marks, and the database's files (its copy is made with SQLite's backup,
 * which takes in what its WAL holds). The AI's own folders stay too: Codex
 * keeps this folder's paths in them, and a thread resumed from a copy writes
 * to the old folder, so after a move the AI starts a fresh thread with the
 * saved chat. So do Codex's and Claude's sign-ins: Claude finds its sign-in
 * by its folder's path, so after a move each provider signs in again. The AI's folder (`ai/`) isn't moved yet (a TODO): its
 * programs hold links and this folder's paths. Nor is the agent database
 * (`agents.sqlite`, packages/agents): its conversations are the ones left
 * behind, so the copy starts a new one, as when it's lost.
 */
const NOT_COPIED = new Set([
  "rufi.lock",
  "core.json",
  MOVING_OUT,
  MOVED_TO,
  "rufi.sqlite",
  "rufi.sqlite-wal",
  "rufi.sqlite-shm",
  "rufi.sqlite-journal",
  "codex",
  "claude",
  "antigravity",
  "sub-agents",
  "ai",
  "agents.sqlite",
  "agents.sqlite-wal",
  "agents.sqlite-shm",
  "agents.sqlite-journal",
]);

/** Where an active data folder can't be: a folder that syncs to a cloud. */
const CLOUD = [
  join("Library", "Mobile Documents"),
  join("Library", "CloudStorage"),
];
/**
 * Moves the data folder to `to`, an absolute path that doesn't exist or is an
 * empty folder. `mounts` gives the Mac's list of mounted disks
 * (platform/disks.ts).
 */
export async function moveData(
  place: Place,
  to: string,
  mounts: () => Promise<string>,
): Promise<Move> {
  refuseOverride(place);
  const root = locationRoot(place.userHome);
  return withHome(root, 0, async () => {
    const { path: from } = await managedFolder(root);
    await checkTarget(place.userHome, from, to, mounts);
    // Made by the lock below; their entries are synced before the switch.
    const made = await missingFolders(to);
    return withBoth(from, to, async (held) => {
      const there = await readdir(to);
      if (there.some((name) => name !== "rufi.lock")) {
        throw new Error(
          `${to} isn't empty. Move Rufi's data into a new or empty folder: Rufi never moves it over anything.`,
        );
      }
      if ((await lstat(databasePath(from)).catch(gone)) === undefined) {
        throw new Error(
          `There's no record in ${from} yet. Start Rufi once, then move it.`,
        );
      }
      try {
        await writeMark(from, MOVING_OUT, { folder: to });
        await writeMark(to, MOVING_IN, { folder: from });
        await copyFolder(from, to);
        for (const folder of made) await syncFolder(dirname(folder));
        await verify(from, to);
        held();
      } catch (error) {
        await cancel(from, to);
        throw new Error(
          `Rufi didn't move your data, and still uses ${from}. ${reason(error)} Delete ${to} before you try again.`,
          { cause: error },
        );
      }
      await commit(root, { from, to });
      return { from, to };
    });
  });
}

/** Finishes a move that stopped: checks the copy again, then switches. */
export async function finishMove(place: Place): Promise<Move> {
  refuseOverride(place);
  const root = locationRoot(place.userHome);
  return withHome(root, 0, async () => {
    const { from, to, there, cancelled } = await unfinished(root, "finish");
    if (!there) {
      throw new Error(
        `The new folder ${to} isn't there. If it's on a disk, connect the disk and try again. Rufi needs that folder to finish or cancel the move.`,
      );
    }
    if (cancelled) {
      throw new Error(
        `That copy is marked cancelled, so Rufi can't finish the move. To use ${from} again, run: pnpm rufi move-data --cancel.`,
      );
    }
    return withBoth(from, to, async (held) => {
      try {
        await verify(from, to);
      } catch (error) {
        throw new Error(
          `The copy in ${to} isn't complete, so Rufi can't finish the move. ${reason(error)} To stay with ${from}, run: pnpm rufi move-data --cancel.`,
          { cause: error },
        );
      }
      held();
      await commit(root, { from, to });
      return { from, to };
    });
  });
}

/**
 * Cancels a move that stopped before the switch: marks the new folder
 * cancelled, for good, then makes the old one usable again. Keeps every file.
 */
export async function cancelMove(place: Place): Promise<Move> {
  refuseOverride(place);
  const root = locationRoot(place.userHome);
  return withHome(root, 0, async () => {
    const { from, to, there } = await unfinished(root, "cancel");
    if (!there) {
      throw new Error(
        `The new folder ${to} isn't there. If it's on a disk, connect the disk and try again. Rufi must mark that copy cancelled before it can use ${from} again.`,
      );
    }
    return withBoth(from, to, async () => {
      await cancel(from, to);
      return { from, to };
    });
  });
}

/**
 * The move the location file's folder is in, from its mark. Throws when there
 * is none: after the switch, the location file names the new folder, which
 * has no mark.
 */
async function unfinished(
  root: string,
  doing: "finish" | "cancel",
): Promise<Move & { there: boolean; cancelled: boolean }> {
  const from = await readLocation(root);
  if (from !== undefined) await checkHomePath(root, from);
  const out =
    from === undefined
      ? undefined
      : ((await readMark(join(from, MOVING_OUT))) ??
        (await readMark(join(from, MOVED_TO))));
  if (from === undefined || out === undefined) {
    throw new Error(
      `There's no move to ${doing}${from === undefined ? "" : `: Rufi uses ${from}`}.`,
    );
  }
  const to = out.folder;
  await checkHomePath(root, to);
  if ((await lstat(to).catch(gone)) === undefined) {
    return { from, to, there: false, cancelled: false };
  }
  const mark = await readMark(join(to, MOVING_IN));
  if (mark !== undefined && mark.folder !== from) {
    throw new Error(
      `${to} holds a move from ${mark.folder}, not from ${from}, so Rufi won't touch either. Help: Your data and the AI.`,
    );
  }
  return { from, to, there: true, cancelled: mark?.cancelled === true };
}

/**
 * Switches to the new folder, in an order a crash can't undo: the copy is
 * on the disk (copyFolder), the new folder is complete, the old one says
 * where the data went, and last the location file names the new one.
 */
async function commit(root: string, { from, to }: Move): Promise<void> {
  try {
    await rm(join(to, MOVING_IN), { force: true });
    await syncFolder(to);
    await writeMark(from, MOVED_TO, { folder: to });
    await rm(join(from, MOVING_OUT), { force: true });
    await syncFolder(from);
    await rememberFolder(root, to);
  } catch (error) {
    // Each step can run again: --finish takes it from where it stopped.
    throw new Error(
      `The move to ${to} stopped while Rufi switched to it. ${reason(error)} To finish it, run: pnpm rufi move-data --finish.`,
      { cause: error },
    );
  }
  // The new folder opens as the next start will open it.
  await managedFolder(root);
}

/** Marks the new folder cancelled, for good, then makes the old one usable again. */
async function cancel(from: string, to: string): Promise<void> {
  await writeMark(to, MOVING_IN, { folder: from, cancelled: true });
  await clearSource(from);
}

async function clearSource(from: string): Promise<void> {
  await rm(join(from, MOVED_TO), { force: true });
  await rm(join(from, MOVING_OUT), { force: true });
  await syncFolder(from);
}

const writeMark = (folder: string, name: string, mark: Mark) =>
  writePrivateJson(join(folder, name), mark);

function refuseOverride(place: Place): void {
  const set = rufiHomeOverride(place.env);
  if (set !== undefined) {
    throw new Error(
      `RUFI_HOME is set (${set}), so Rufi doesn't use its remembered data folder now. Unset RUFI_HOME and try again.`,
    );
  }
}

/**
 * Runs `task` while holding rufi.lock in `from`, then in `to`; refuses while
 * Rufi runs on either. `held` throws once either lock was lost (its folder
 * removed, or not refreshed in time), so nothing is switched after.
 */
async function withBoth<T>(
  from: string,
  to: string,
  task: (held: () => void) => Promise<T>,
): Promise<T> {
  return locked(from, (first) =>
    locked(to, (second) =>
      task(() => {
        first();
        second();
      }),
    ),
  );
}

async function locked<T>(
  folder: string,
  task: (held: () => void) => Promise<T>,
): Promise<T> {
  let lost: Error | undefined;
  const release = await holdRufiLock(folder, (error) => {
    lost = error;
  });
  try {
    return await task(() => {
      if (lost) {
        throw new Error(`Rufi lost its lock on ${folder} during the move.`, {
          cause: lost,
        });
      }
    });
  } finally {
    await release().catch(() => undefined);
  }
}

/**
 * The new folder is new or empty, not the data folder or inside it or around
 * it, and not in a cloud folder or on a network disk.
 */
async function checkTarget(
  userHome: string,
  from: string,
  to: string,
  mounts: () => Promise<string>,
): Promise<void> {
  await checkHomePath(locationRoot(userHome), to);
  const there = await lstat(to).catch(gone);
  if (there !== undefined) {
    if (!there.isDirectory()) {
      throw new Error(
        `${to} isn't a folder. Move Rufi's data into a new or empty folder.`,
      );
    }
    if ((await readdir(to)).length > 0) {
      throw new Error(
        `${to} isn't empty. Move Rufi's data into a new or empty folder: Rufi never moves it over anything.`,
      );
    }
  }
  const source = await realpath(from);
  const target = await real(to);
  if (
    target === source ||
    target.startsWith(source + sep) ||
    source.startsWith(target + sep)
  ) {
    throw new Error(
      `${to} is Rufi's data folder, or inside it, or holds it. Choose a folder outside it.`,
    );
  }
  const home = await realpath(userHome);
  if (CLOUD.some((cloud) => target.startsWith(join(home, cloud) + sep))) {
    throw new Error(
      `${to} is in iCloud Drive or a cloud folder. Rufi's data folder must be on this Mac or a disk you connect to it; copy backups to the cloud instead (Help: Backups and export).`,
    );
  }
  if (onNetworkDisk(target, await mounts())) {
    throw new Error(
      `${to} is on a network disk. Rufi's data folder must be on this Mac or a disk you connect to it; copy backups to a network disk instead (Help: Backups and export).`,
    );
  }
}

/** `path` and each folder above it that doesn't exist yet, deepest first. */
async function missingFolders(path: string): Promise<string[]> {
  const missing: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    if ((await lstat(at).catch(gone)) !== undefined || dirname(at) === at) {
      return missing;
    }
    missing.push(at);
  }
}

/** Undefined when the path isn't there; any other error is thrown. */
function gone(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
  throw error;
}

/** The real path of `path`, through its nearest folder that exists. */
async function real(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const parent = dirname(path);
    if (parent === path) throw error;
    return join(await real(parent), basename(path));
  }
}

interface Entry {
  path: string;
  mode: number;
}

/** The folders and files a move copies, as paths inside `folder`; a link or a special file stops it. */
async function contents(
  folder: string,
): Promise<{ folders: Entry[]; files: Entry[] }> {
  const folders: Entry[] = [];
  const files: Entry[] = [];
  async function walk(inside: string): Promise<void> {
    for (const name of (await readdir(join(folder, inside))).sort()) {
      const path = join(inside, name);
      if (inside === "" && NOT_COPIED.has(name)) continue;
      const found = await lstat(join(folder, path));
      const mode = found.mode & 0o777;
      if (found.isDirectory()) {
        folders.push({ path, mode });
        await walk(path);
      } else if (found.isFile()) {
        files.push({ path, mode });
      } else {
        throw new Error(
          `Rufi can't move ${join(folder, path)}: it's a link or a special file, not a file. Move it out of the data folder, then try again.`,
        );
      }
    }
  }
  await walk("");
  return { folders, files };
}

/**
 * Copies everything a move keeps from `from` into `to`, each file with its
 * permissions, and the database as one consistent copy. All of it is on the
 * disk when it returns.
 */
async function copyFolder(from: string, to: string): Promise<void> {
  const { folders, files } = await contents(from);
  for (const { path, mode } of folders) {
    await mkdir(join(to, path), { mode });
  }
  for (const { path, mode } of files) {
    const copy = join(to, path);
    await copyFile(
      join(from, path),
      copy,
      constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
    );
    await chmod(copy, mode);
    await syncFile(copy);
  }
  // A whole database or none: it gets its name once complete.
  const staged = join(to, "rufi.sqlite.moving");
  await copyDatabase(databasePath(from), staged);
  await chmod(staged, 0o600);
  freshThreads(staged);
  await syncFile(staged);
  await rename(staged, databasePath(to));
  for (const { path } of folders.toReversed()) await syncFolder(join(to, path));
  await syncFolder(to);
}

/**
 * Lets each chat's AI thread go: in the new folder, the AI starts a new
 * thread with the saved chat, as it does when its thread is not found.
 */
function freshThreads(path: string): void {
  const db = new DatabaseSync(path);
  try {
    db.exec(
      "UPDATE chats SET thread_id = NULL, thread_provider = NULL, thread_model = NULL, thread_tools = NULL",
    );
  } finally {
    db.close();
  }
}

/**
 * The copy is complete: its database passes SQLite's checks and every
 * original it names is there with the bytes its id (SHA-256) names, and every other file a move keeps is in `to`
 * with the same bytes as in `from`.
 */
async function verify(from: string, to: string): Promise<void> {
  const database = databasePath(to);
  checkDatabase(database);
  for (const { id, size } of filesIn(database)) {
    // By its hash too: a copy of a changed original is no copy of the record.
    await checkOriginal(filesPath(to), id, size, true);
  }
  for (const { path } of (await contents(from)).files) {
    const copy = join(to, path);
    const [one, two] = await Promise.all([
      sha256(join(from, path)),
      sha256(copy).catch(() => undefined),
    ]);
    if (one !== two) throw new Error(`${path} isn't the same in the copy.`);
  }
}

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
