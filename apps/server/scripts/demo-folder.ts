// The demo folder: Rufi's data folder for `pnpm demo`, apart from every
// other. Each run resets it to the golden data set and keeps only Codex's and
// Claude's sign-ins, so you sign in once; Claude's conversations go.
import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { openRecord } from "../src/core/store/install.ts";
import { holdRufiLock } from "../src/platform/files.ts";
import { signals } from "./golden-demo/signals.ts";
import { story } from "./golden-demo/story.ts";

/** The demo folder: in your home folder, not in a checkout, so every worktree shares its sign-in. */
export const demoFolder = (home = homedir()) => join(home, "Rufi-demo");

/**
 * Says a folder is a demo folder, so a reset never clears another one: a
 * file with exactly this content, which only a reset writes. It names the
 * folder's real path, so the same folder reached through a moved and linked
 * parent isn't it.
 */
const MARK = "demo.json";
const markFor = (folder: string) => ({ kind: "rufi-demo-folder", folder });

/**
 * What a reset keeps: the mark, the lock it holds, and Claude's folder,
 * whose sign-in Claude keeps in the Keychain under the folder's path, but
 * not the conversations Claude keeps in it. Of Codex's folder it keeps only
 * Codex's sign-in.
 */
const KEPT = new Set([MARK, "rufi.lock", "claude"]);
const CODEX_SIGN_IN = "auth.json";
const CLAUDE_CONVERSATIONS = "projects";

/**
 * Resets `folder` to the golden data set, dated up to `today`. Refuses when
 * RUFI_HOME names another folder, when the folder holds files but isn't a
 * demo folder, when it or one of its own files is a link (a reset deletes
 * only inside the folder), and while Rufi runs on it.
 */
export async function resetDemo(
  folder: string,
  env: NodeJS.ProcessEnv,
  today: Date,
): Promise<void> {
  const asked = env["RUFI_HOME"]?.trim();
  if (asked && resolve(asked) !== folder) {
    throw new Error(
      `pnpm demo uses only its own folder, ${folder}, and RUFI_HOME is ${asked}. Unset RUFI_HOME and try again.`,
    );
  }
  if (!(await lstat(folder).catch(missing))) {
    await mkdir(folder, { mode: 0o700 });
  }
  // Checked before the lock is made in it, and again once it is held.
  await checkDemo(folder);
  let lost: Error | undefined;
  const release = await holdRufiLock(folder, (error) => {
    lost = error;
  });
  try {
    await checkDemo(folder);
    await writeMark(folder);
    // rm removes a link deeper inside without following it.
    await rm(join(folder, "claude", CLAUDE_CONVERSATIONS), {
      recursive: true,
      force: true,
    });
    for (const name of await readdir(folder)) {
      if (KEPT.has(name)) continue;
      if (name === "codex" && (await lstat(join(folder, name))).isDirectory()) {
        for (const inner of await readdir(join(folder, name))) {
          if (inner === CODEX_SIGN_IN) continue;
          await rm(join(folder, name, inner), { recursive: true, force: true });
        }
        continue;
      }
      await rm(join(folder, name), { recursive: true, force: true });
    }
    const store = await openRecord(folder);
    try {
      await story(store, folder, today);
      await signals(store, today);
    } finally {
      store.close();
    }
    if (lost) {
      throw new Error("The demo folder's lock was lost during the reset.", {
        cause: lost,
      });
    }
  } finally {
    await release();
  }
}

/**
 * Refuses a folder a reset mustn't clear: a link, one that holds files
 * without the mark, and one whose own files include a link.
 */
async function checkDemo(folder: string): Promise<void> {
  if (!(await lstat(folder)).isDirectory()) {
    throw new Error(
      `${folder} is a link or a file, not a folder, so pnpm demo won't use it. Move it away and try again.`,
    );
  }
  const names = await readdir(folder);
  // The lock is the reset's own.
  if (names.every((name) => name === "rufi.lock")) return;
  if (!(await marked(folder))) {
    throw new Error(
      `${folder} isn't a demo folder that pnpm demo made, so it won't clear it. Move it away and try again.`,
    );
  }
  for (const name of names) {
    const path = join(folder, name);
    if ((await lstat(path)).isSymbolicLink()) {
      throw new Error(
        `${path} is a link, so pnpm demo won't clear the folder. Move it away and try again.`,
      );
    }
  }
}

/** Whether the folder holds the mark a reset wrote for it, as a plain file. */
async function marked(folder: string): Promise<boolean> {
  const path = join(folder, MARK);
  if (!(await lstat(path).catch(missing))?.isFile()) return false;
  try {
    const found: unknown = JSON.parse(await readFile(path, "utf8"));
    return isDeepStrictEqual(found, markFor(await realpath(folder)));
  } catch (error) {
    // Not JSON: not the mark.
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

/**
 * Writes the mark through a new file of its own, then moves it in place, so
 * no file already in the folder is written through.
 */
async function writeMark(folder: string): Promise<void> {
  const temp = join(folder, `${MARK}.${randomUUID()}.tmp`);
  const mark = markFor(await realpath(folder));
  await writeFile(temp, `${JSON.stringify(mark, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  await rename(temp, join(folder, MARK));
}

/** Undefined for a path that isn't there; any other failure stands. */
function missing(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
  throw error;
}
