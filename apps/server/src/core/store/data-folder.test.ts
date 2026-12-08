// Which data folder Rufi opens. Every case runs in a scratch home folder
// under the temp folder: the real ~/.rufi is never touched.
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { findDataFolder, locationRoot, MOVING_OUT } from "./data-folder.ts";
import { markerPath } from "./install.ts";
import { cancelMove, finishMove, moveData } from "./move.ts";

let userHome: string;
let root: string;
let data: string;
const place = (env: NodeJS.ProcessEnv = {}) => ({ env, userHome });

beforeEach(async () => {
  userHome = await mkdtemp(join(tmpdir(), "rufi-place-"));
  root = locationRoot(userHome);
  data = join(root, "data");
});

const location = async () =>
  JSON.parse(await readFile(join(root, "location.json"), "utf8")) as unknown;

describe("data folder selection", () => {
  it("makes the default folder with 0700 permissions on first start, remembers it, and reopens it", async () => {
    expect(await findDataFolder(place())).toEqual({
      path: data,
      source: "default",
    });
    expect((await readdir(data)).sort()).toEqual(
      expect.arrayContaining(["installed.json", "rufi.sqlite"]),
    );
    expect((await stat(data)).mode & 0o777).toBe(0o700);
    expect(await location()).toEqual({ version: 1, dataFolder: data });

    const made = await readFile(markerPath(data), "utf8");
    expect(await findDataFolder(place())).toEqual({
      path: data,
      source: "default",
    });
    expect(await readFile(markerPath(data), "utf8")).toBe(made);
  });

  it("stops on a legacy ~/.rufi folder and refuses RUFI_HOME inside it, changing nothing", async () => {
    const old = join(userHome, ".rufi");
    await mkdir(join(old, "records"), { recursive: true });
    await writeFile(join(old, "rufi.db"), "the older app's");
    await writeFile(join(old, MOVING_OUT), "{");
    await chmod(old, 0o500);

    await expect(findDataFolder(place())).rejects.toThrow(
      "aren't this Rufi's home",
    );
    await expect(
      moveData(place(), join(userHome, "new"), () =>
        Promise.resolve("/dev/disk3s1s1 on / (apfs, local, journaled)\n"),
      ),
    ).rejects.toThrow("aren't this Rufi's home");
    await expect(finishMove(place())).rejects.toThrow(
      "aren't this Rufi's home",
    );
    await expect(cancelMove(place())).rejects.toThrow(
      "aren't this Rufi's home",
    );

    const alias = join(userHome, "alias");
    await symlink(old, alias);
    for (const path of [old, join(old, "records"), join(alias, "new")]) {
      await expect(findDataFolder(place({ RUFI_HOME: path }))).rejects.toThrow(
        "aren't this Rufi's home",
      );
    }
    expect((await readdir(old)).sort()).toEqual([
      MOVING_OUT,
      "records",
      "rufi.db",
    ]);
    expect((await stat(old)).mode & 0o777).toBe(0o500);
  });

  it("refuses a missing folder, emptied folder, or damaged location.json without creating a blank DB", async () => {
    await findDataFolder(place());
    await rename(data, join(userHome, "elsewhere"));
    await expect(findDataFolder(place())).rejects.toThrow("isn't there");
    expect(await readdir(root)).not.toContain("data");

    await mkdir(data);
    await expect(findDataFolder(place())).rejects.toThrow(
      "isn't Rufi's data folder any more",
    );
    expect(await readdir(data)).toEqual([]);

    await rm(data, { recursive: true });
    await writeFile(join(root, "location.json"), "{");
    await expect(findDataFolder(place())).rejects.toThrow("is damaged");
    expect(await readdir(root)).not.toContain("data");
  });

  it("picks RUFI_HOME without reading or writing location.json", async () => {
    const chosen = join(userHome, "test-folder");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "location.json"), "{");

    expect(await findDataFolder(place({ RUFI_HOME: ` ${chosen} ` }))).toEqual({
      path: chosen,
      source: "RUFI_HOME",
    });
    expect(await readdir(root)).toEqual(["location.json"]);
    expect(await readFile(join(root, "location.json"), "utf8")).toBe("{");
  });
});
