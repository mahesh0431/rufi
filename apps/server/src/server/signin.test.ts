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

  it("redacts Codex device-code completion errors to a short remote-safe line and preserves cause", async () => {
    const codex = scripted({
      signedIn: false,
      login: {
        completeFail: "raw protocol diagnostic: HTTP 502 upstream_token_error",
        delayMs: 60,
      },
    });
    const controller = new AbortController();
    const { done } = await codex.signInDeviceCode(controller.signal);
    const caught = await done.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error;
    expect(err.message).toBe("ChatGPT sign-in didn't finish. Try again.");
    expect(err.message).not.toContain("HTTP 502");
    expect(err.cause).toBeInstanceOf(Error);
    expect((err.cause as Error).message).toContain("upstream_token_error");

    const expiredCodex = scripted({
      signedIn: false,
      login: {
        completeFail: "device code expired on auth server",
        delayMs: 60,
      },
    });
    const flow = signInFlow(
      { codex: codexSignIn(expiredCodex, () => undefined) },
      () => undefined,
    );
    try {
      flow.start("codex", { mode: "device", ownerAppId: "app-1" });
      await until(() => flow.state().state === "failed");
      expect(flow.state()).toEqual({
        provider: "codex",
        state: "failed",
        link: null,
        code: null,
        error: "That code expired. Try again.",
      });
      expect(flow.mode()).toBe("device");
      expect(flow.ownerAppId()).toBe("app-1");
    } finally {
      await flow.close();
    }
  });

  it("handles pre-aborted signals without sending login RPC or opening a browser, and ignores start() after close()", async () => {
    const codex = scripted({ signedIn: false, login: { hold: true } });
    // Bring app-server up first so we can verify no account/login/start is sent.
    expect((await codex.account()).signedIn).toBe(false);

    const openBrowser = vi.fn();
    const provider = codexSignIn(codex, openBrowser);
    const aborted = new AbortController();
    aborted.abort();

    await expect(codex.signIn(aborted.signal)).rejects.toThrow();
    await expect(
      provider.start({ showLink: () => undefined, signal: aborted.signal }),
    ).rejects.toThrow();
    expect(openBrowser).not.toHaveBeenCalled();

    const methods = await receivedMethods();
    expect(methods.some((m) => m.method === "account/login/start")).toBe(false);

    // If signal aborts right as codex.signIn resolves, openBrowser is still skipped.
    const lateAbort = new AbortController();
    const fakeCodex = {
      account: () => Promise.resolve({ signedIn: false, email: null }),
      signIn: () => {
        lateAbort.abort();
        return Promise.resolve({
          link: "https://auth.openai.com/oauth/authorize?fictional=1",
          done: Promise.reject(new Error("aborted")),
        });
      },
      signInDeviceCode: () => Promise.reject(new Error("unused")),
    };
    const showLink = vi.fn();
    const lateBrowser = vi.fn();
    await codexSignIn(fakeCodex, lateBrowser).start({
      showLink,
      signal: lateAbort.signal,
    });
    expect(showLink).not.toHaveBeenCalled();
    expect(lateBrowser).not.toHaveBeenCalled();

    // start() after close() returns cleanly without starting a new attempt.
    const startSpy = vi.fn(() => Promise.resolve());
    const closedFlow = signInFlow(
      {
        codex: {
          status: () =>
            Promise.resolve({ state: "signed_out", account: null, text: null }),
          start: startSpy,
        },
      },
      () => undefined,
    );
    await closedFlow.close();
    const afterClose = closedFlow.start("codex");
    expect(afterClose.state).toBe("idle");
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("scopes cancelForOwner strictly to the owning paired app's device attempt", async () => {
    const hold = Promise.withResolvers<undefined>();
    const fakeProvider: ProviderSignIn = {
      status: () =>
        Promise.resolve({ state: "signed_out", account: null, text: null }),
      start: ({ showLink }) => {
        showLink("https://auth.openai.com/oauth/authorize?fictional=1");
        return hold.promise;
      },
      startDevice: ({ showCode }) => {
        showCode("https://auth.openai.com/codex/device", "FICT-9999");
        return hold.promise;
      },
    };
    const flow = signInFlow({ codex: fakeProvider }, () => undefined);
    try {
      flow.start("codex", { mode: "browser" });
      await flow.untilReady();
      expect(flow.cancelForOwner("app-1")).toBe(false);
      expect(flow.state().state).toBe("waiting");
      flow.cancel();

      flow.start("codex", { mode: "device", ownerAppId: "app-1" });
      await flow.untilReady();
      expect(flow.cancelForOwner("app-2")).toBe(false);
      expect(flow.state().state).toBe("waiting");
      expect(flow.cancelForOwner("app-1")).toBe(true);
      expect(flow.state().state).toBe("idle");
      expect(flow.mode()).toBeNull();
      expect(flow.ownerAppId()).toBeNull();
    } finally {
      hold.resolve(undefined);
      await flow.close();
    }
  });
});
