// Demo-folder safety rails: refuse if RUFI_HOME points elsewhere, and refuse
// any folder with files that lacks a demo.json mark.
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { demoFolder, resetDemo } from "./demo-folder.ts";

const TODAY = new Date("2026-10-08T12:00:00Z");

let root: string;
let folder: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rufi-demo-"));
  folder = demoFolder(root);
});

describe("pnpm demo's safety rails", () => {
  it("refuses when RUFI_HOME names another folder, and changes nothing", async () => {
    const other = join(root, "other");
    await expect(
      resetDemo(folder, { RUFI_HOME: other }, TODAY),
    ).rejects.toThrow(`RUFI_HOME is ${other}`);
    expect(await readdir(root)).toEqual([]);
  });

  it("refuses a folder that holds files with no mark, and leaves them untouched", async () => {
    await mkdir(folder);
    await writeFile(join(folder, "must-survive.txt"), "someone's file");

    await expect(resetDemo(folder, {}, TODAY)).rejects.toThrow(
      `${folder} isn't a demo folder that pnpm demo made`,
    );
    expect(await readFile(join(folder, "must-survive.txt"), "utf8")).toBe(
      "someone's file",
    );
  });
});
