// The small fictional family shared by the screen, server and live tests.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { originalPath } from "../../src/core/documents/originals.ts";
import { sha256 } from "../../src/platform/files.ts";

export const FAMILY = join(import.meta.dirname, "fictional-family.sql");

/** The family's document files (fictional), which FAMILY's rows name by hash. */
const FAMILY_FILES = [
  "sunrise-labs-august.pdf",
  "thyroid-recheck.jpg",
  "ravi-lipid-panel.pdf",
];

/**
 * Puts the family's document files (or the files of `tests/fixtures/documents`
 * named) in the data folder, as Rufi keeps them.
 */
export async function familyFiles(
  home: string,
  names: readonly string[] = FAMILY_FILES,
): Promise<void> {
  await mkdir(join(home, "files"), { recursive: true, mode: 0o700 });
  for (const name of names) {
    const file = join(import.meta.dirname, "documents", name);
    await writeFile(
      originalPath(home, await sha256(file)),
      await readFile(file),
      {
        mode: 0o600,
      },
    );
  }
}

/** First run, finished on 1 Oct 2026. */
export const FIRST_RUN_DONE = `INSERT INTO settings (key, value) VALUES
  ('first_run.understood', '2026-10-01T09:00:00Z'),
  ('first_run.sign_in_skipped', '2026-10-01T09:00:00Z'),
  ('first_run.done', '2026-10-01T09:00:00Z');`;
