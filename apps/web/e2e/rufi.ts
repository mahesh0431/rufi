// Rufi as `pnpm start` runs it, for the screens' tests: the real core with
// the built screens, on a fresh fictional data folder, with the scripted
// Codex instead of the real one. Nothing here reaches OpenAI.
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test as base } from "@playwright/test";
import { Effect, Exit, Scope } from "effect";
import type { Scenario } from "../../server/tests/fake-codex.ts";
import {
  FAMILY,
  familyFiles,
  FIRST_RUN_DONE,
} from "../../server/tests/fixtures/golden.ts";
import { codexAdapter } from "../../server/src/agent/codex/adapter.ts";
import {
  databasePath,
  openWritable,
} from "../../server/src/core/store/database.ts";
import {
  agentSetup,
  startCore,
  type Core,
} from "../../server/src/server/core.ts";
import type { Reach } from "../../server/src/server/remote.ts";
import type { Tailscale } from "../../server/src/server/tailscale.ts";

const SERVER = join(import.meta.dirname, "../../server");
const FAKE = join(SERVER, "tests/fake-codex.ts");
const SCREENS = join(import.meta.dirname, "../dist");

export class Rufi {
  #scope: Scope.Closeable | undefined;
  #core: Core | undefined;

  readonly home: string;

  constructor(home: string) {
    this.home = home;
  }

  /**
   * Adds the fictional family (and any more rows) to the data folder, with
   * the first run done.
   */
  async family(...more: string[]): Promise<void> {
    const store = openWritable(databasePath(this.home));
    try {
      store.db.exec(await readFile(FAMILY, "utf8"));
      await familyFiles(this.home);
      store.db.exec(FIRST_RUN_DONE);
      for (const statements of more) store.db.exec(statements);
    } finally {
      store.close();
    }
  }

  /** Starts the core on the scripted Codex playing `scenario`. */
  async start(
    options: {
      scenario?: Scenario;
      tailscale?: Tailscale;
      reach?: Reach;
    } = {},
  ): Promise<Core> {
    const scope = await Effect.runPromise(Scope.make());
    this.#scope = scope;
    this.#core = await Effect.runPromise(
      startCore({
        home: this.home,
        adapters: [
          codexAdapter({
            home: this.home,
            ...agentSetup(this.home),
            command: { file: process.execPath, args: [FAKE] },
            env: {
              PATH: process.env["PATH"] ?? "",
              FAKE_CODEX: JSON.stringify(options.scenario ?? {}),
              FAKE_CODEX_LOG: join(this.home, "fake-codex.jsonl"),
            },
            version: "0.0.0",
          }),
        ],
        log: () => undefined,
        signIns: {
          codex: {
            status: () =>
              Promise.resolve({
                state: "signed_in",
                account: "asha@example.com",
                text: null,
              }),
            start: () => Promise.resolve(),
          },
        },
        screens: SCREENS,
        tailscale: options.tailscale ?? {
          name: () => Promise.resolve("asha-mbp.tail1234.ts.net"),
          serve: () => Promise.resolve(),
          off: () => Promise.resolve(),
          served: () => Promise.resolve({}),
          funnel: () => Promise.resolve(),
          funnelOff: () => Promise.resolve(),
        },
        ...(options.reach !== undefined && { reach: options.reach }),
        macName: () => Promise.resolve("Asha's MacBook Pro"),
      }).pipe(Scope.provide(scope)),
    );
    return this.#core;
  }

  get core(): Core {
    if (!this.#core) throw new Error("Rufi isn't running.");
    return this.#core;
  }

  /** A fresh single-use link, as `pnpm start` prints it. */
  link(): string {
    return this.core.launchUrl();
  }

  async close(): Promise<void> {
    const scope = this.#scope;
    this.#scope = undefined;
    this.#core = undefined;
    if (scope) await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}

export const test = base.extend<{ rufi: Rufi }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads the fixtures from the pattern
  rufi: async ({}, use) => {
    await access(join(SCREENS, "index.html")).catch((error: unknown) => {
      throw new Error(
        "Build the screens first: pnpm --filter @rufi/web build",
        {
          cause: error,
        },
      );
    });
    const rufi = new Rufi(await mkdtemp(join(tmpdir(), "rufi-screens-")));
    await use(rufi);
    await rufi.close();
    await rm(rufi.home, { recursive: true, force: true });
  },
});

/**
 * How long a test waits for work on files: each file is looked at, and each
 * page drawn, in a worker thread of its own (core/documents/inspect.ts).
 */
export const FILE_WORK_MS = 20_000;

/**
 * How long a test waits for the first thing a core's first turn makes:
 * that turn also starts Codex and opens its thread.
 */
export const FIRST_TURN_MS = 20_000;

export { expect };
