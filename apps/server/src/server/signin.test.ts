// Codex device-code sign-in, clean RPC error mapping, explicit cancel,
// non-racing restarts, and no-secret logging in signInFlow.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Scenario } from "../../tests/fake-codex.ts";
import { codexAdapter, type CodexAdapter } from "../agent/codex/adapter.ts";
import { diagnostics } from "../platform/logs.ts";
import { agentSetup } from "./core.ts";
import { codexSignIn, signInFlow, type ProviderSignIn } from "./signin.ts";

const FAKE = join(import.meta.dirname, "../../tests/fake-codex.ts");

let home: string;
let codexLog: string;
let adapters: CodexAdapter[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-signin-"));
  codexLog = join(home, "fake-codex.jsonl");
  adapters = [];
});

afterEach(async () => {
  await Promise.all(adapters.map((adapter) => adapter.close()));
  await rm(home, { recursive: true, force: true });
});

function scripted(scenario: Scenario): CodexAdapter {
  const adapter = codexAdapter({
    home,
    ...agentSetup(home),
    command: { file: process.execPath, args: [FAKE] },
    env: {
      PATH: process.env["PATH"] ?? "",
      FAKE_CODEX: JSON.stringify(scenario),
      FAKE_CODEX_LOG: codexLog,
    },
    version: "0.0.0",
  });
  adapters.push(adapter);
  return adapter;
}

async function until(
  ready: () => boolean | Promise<boolean>,
  ms = 5_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ready())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(20);
  }
}

async function receivedMethods(): Promise<
  { method?: string; params?: Record<string, unknown> }[]
> {
  const text = await readFile(codexLog, "utf8").catch(() => "");
  return text
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(
      (line) =>
        (
          JSON.parse(line) as {
            received?: { method?: string; params?: Record<string, unknown> };
          }
        ).received,
    )
    .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
}

describe("signInFlow device-code & cancel", () => {
  it("runs Codex device-code sign-in without opening a Mac browser, completes, clears code, and never logs link or code", async () => {
    const codex = scripted({ signedIn: false, login: { delayMs: 120 } });
    const openBrowser = vi.fn();
    const onSignedIn = vi.fn(() => Promise.resolve());
    const { log, path: logPath } = diagnostics(home);
    const flow = signInFlow(
      { codex: codexSignIn(codex, openBrowser) },
      log,
      onSignedIn,
    );
    try {
      flow.start("codex", { mode: "device" });
      const waiting = await flow.untilReady();
      expect(waiting).toEqual({
        provider: "codex",
        state: "waiting",
        link: "https://auth.openai.com/codex/device",
        code: "FICT-1234",
        error: null,
      });
      expect(openBrowser).not.toHaveBeenCalled();

      await until(() => flow.state().state === "done");
      expect(flow.state()).toEqual({
        provider: "codex",
        state: "done",
        link: null,
        code: null,
        error: null,
      });
      expect(onSignedIn).toHaveBeenCalledWith("codex");
      expect((await codex.account()).signedIn).toBe(true);

      const logText = await readFile(logPath, "utf8");
      expect(logText).toContain("signin.started");
      expect(logText).not.toContain("FICT-1234");
      expect(logText).not.toContain("auth.openai.com");
    } finally {
      await flow.close();
    }
  });

  it("maps device-code-disabled RPC failures to a clean user-facing message", async () => {
    const codex = scripted({
      signedIn: false,
      login: { fail: "Device code authentication is not enabled" },
    });
    const flow = signInFlow(
      { codex: codexSignIn(codex, () => undefined) },
      () => undefined,
    );
    try {
      flow.start("codex", { mode: "device" });
      const failed = await flow.untilReady();
      expect(failed).toEqual({
        provider: "codex",
        state: "failed",
        link: null,
        code: null,
        error:
          "Turn on device code sign-in in ChatGPT Settings › Security, then try again.",
      });
      expect(failed.error).not.toContain("account/login/start");
    } finally {
      await flow.close();
    }
  });

  it("cancels cleanly to idle, sends account/login/cancel, and never lets a cancelled attempt clobber a new start", async () => {
    const codex = scripted({ signedIn: false, login: { hold: true } });
    const events: string[] = [];
    const flow = signInFlow(
      { codex: codexSignIn(codex, () => undefined) },
      (event) => events.push(event),
    );
    try {
      flow.start("codex", { mode: "device" });
      const waiting = await flow.untilReady();
      expect(waiting.state).toBe("waiting");
      expect(waiting.code).toBe("FICT-1234");

      const cancelled = flow.cancel();
      expect(cancelled).toEqual({
        provider: null,
        state: "idle",
        link: null,
        code: null,
        error: null,
      });

      await until(async () => {
        const methods = await receivedMethods();
        return methods.some((m) => m.method === "account/login/cancel");
      });
      expect(flow.state().state).toBe("idle");
      expect(events).toContain("signin.cancelled");
      expect(events).not.toContain("signin.failed");
    } finally {
      await flow.close();
    }

    // Race check: a cancelled attempt that rejects late cannot overwrite a subsequent start().
    let attempt = 0;
    const first = Promise.withResolvers<undefined>();
    const second = Promise.withResolvers<undefined>();
    let lateShowCode: ((link: string, code: string) => void) | undefined;
    const fakeProvider: ProviderSignIn = {
      status: () =>
        Promise.resolve({ state: "signed_out", account: null, text: null }),
      start: () => Promise.resolve(),
      startDevice: ({ showCode }) => {
        attempt += 1;
        if (attempt === 1) {
          lateShowCode = showCode;
          showCode("https://auth.openai.com/codex/device", "OLD-1111");
          return first.promise;
        }
        showCode("https://auth.openai.com/codex/device", "NEW-2222");
        return second.promise;
      },
    };
    const raced = signInFlow({ codex: fakeProvider }, () => undefined);
    try {
      raced.start("codex", { mode: "device" });
      await raced.untilReady();
      expect(raced.state().code).toBe("OLD-1111");

      raced.cancel();
      raced.start("codex", { mode: "device" });
      await raced.untilReady();
      expect(raced.state().code).toBe("NEW-2222");

      // Late rejection and late callback from attempt 1 must be ignored.
      lateShowCode?.("https://auth.openai.com/codex/device", "STALE-9999");
      first.reject(new Error("late cancel failure"));
      await sleep(20);
      expect(raced.state()).toEqual({
        provider: "codex",
        state: "waiting",
        link: "https://auth.openai.com/codex/device",
        code: "NEW-2222",
        error: null,
      });

      second.resolve(undefined);
      await until(() => raced.state().state === "done");
      expect(raced.state()).toEqual({
        provider: "codex",
        state: "done",
        link: null,
        code: null,
        error: null,
      });
    } finally {
      await raced.close();
    }
  });
});
