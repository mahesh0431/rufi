// Live-run sign-in isolation: parallel smoke cases cannot read each other's
// codex/auth.json, claude/, or macOS Keychains in Codex or Claude lockdowns.
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { parse } from "smol-toml";
import { describe, expect, it } from "vitest";
import { AI_PROFILE, prepareCodexHome } from "../src/agent/codex/settings.ts";
import { claudeLockDown } from "../src/agent/claude/sandbox.ts";
import { caseFolder, caseSandbox, outFolder, testSignIn } from "./live-run.ts";

const FAKE = join(import.meta.dirname, "../tests/fake-codex.ts");

describe("the test sign-in in a run", () => {
  it("isolates each case's sign-in files and macOS Keychains in Codex config and Claude lockdown", async () => {
    const root = await mkdtemp(join(tmpdir(), "rufi-live-"));
    const home = join(root, "test-home");
    await mkdir(join(home, "codex"), { recursive: true });
    await writeFile(join(home, "codex", "auth.json"), '{"fictional":true}');
    await mkdir(join(home, "claude"));
    await writeFile(join(home, "claude", ".claude.json"), '{"fictional":true}');
    const out = await outFolder(relative(process.cwd(), join(root, "out")));
    const userHome = join(root, "user-home");
    const keychains = join(userHome, "Library", "Keychains");
    const mac = process.platform === "darwin";
    const cases = ["first", "second"].map((name) => caseFolder(out, name));
    const signIn = await testSignIn(home, {
      file: process.execPath,
      args: [FAKE],
    });
    const signIns = signIn.signIns(cases);
    try {
      for (const folder of cases) {
        await mkdir(folder, { recursive: true });
        await signIn.give(folder);
      }
      const found = async () =>
        (await readdir(root, { recursive: true, withFileTypes: true }))
          .filter((entry) =>
            entry.isDirectory()
              ? entry.name === "claude"
              : entry.name === "auth.json",
          )
          .map((entry) => join(entry.parentPath, entry.name))
          .sort();
      expect(await found()).toEqual(
        [
          join(home, "claude"),
          join(home, "codex", "auth.json"),
          ...cases.map((folder) => join(folder, "codex", "auth.json")),
        ].sort(),
      );
      for (const folder of cases) {
        const sandbox = caseSandbox(folder, signIns);
        expect(sandbox.unreadable).toEqual(
          expect.arrayContaining(await found()),
        );
        const { codexHome } = await prepareCodexHome(folder, {
          sandbox,
          userHome,
        });
        const config = parse(
          await readFile(join(codexHome, "config.toml"), "utf8"),
        ) as {
          permissions: Record<string, { filesystem: Record<string, string> }>;
        };
        const paths = Object.keys(
          config.permissions[AI_PROFILE]?.filesystem ?? {},
        );
        expect(paths).toEqual(expect.arrayContaining(await found()));
        expect(paths.includes(keychains)).toBe(mac);
        expect(paths.filter((path) => !isAbsolute(path))).toEqual([]);

        const { settings } = claudeLockDown(
          sandbox,
          join(folder, "plugin"),
          userHome,
        );
        const denyRead = settings.sandbox?.filesystem?.denyRead ?? [];
        expect(denyRead).toEqual(expect.arrayContaining(await found()));
        expect(denyRead.includes(keychains)).toBe(mac);
        expect(
          (settings.permissions?.deny ?? []).includes(`Read(/${keychains}/**)`),
        ).toBe(mac);
      }
      for (const folder of cases) await signIn.take(folder);
      expect(await found()).toEqual(
        [join(home, "claude"), join(home, "codex", "auth.json")].sort(),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
