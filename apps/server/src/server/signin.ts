// Signing in from the screens, the providers' own way: each provider (Codex,
// Claude) signs in by itself in the browser and keeps and renews its
// sign-in in its folder in the data folder. The core starts the provider's
// sign-in and waits for it; the screens ask how it goes. One sign-in at a
// time, for up to 5 minutes.
import {
  PROVIDERS,
  type Provider,
  type ProviderStatus,
  type SignInState,
} from "@rufi/contracts";
import {
  antigravityFolder,
  antigravitySignedIn,
  findAntigravity,
} from "../agent/antigravity/executable.ts";
import {
  claudeLogIn,
  claudeSignedIn,
  findClaude,
} from "../agent/claude/executable.ts";
import type { CodexAdapter } from "../agent/codex/adapter.ts";
import { errorCode, type Log } from "../platform/logs.ts";

/** How long Rufi waits for the person to finish signing in. */
const WAIT_MS = 5 * 60_000;
/** How often Rufi asks each provider again how it's signed in. */
const KEEP_MS = 5 * 60_000;

/** How a sign-in runs: in the browser on this Mac, or with a device code. */
export type SignInMode = "browser" | "device";

/** A provider's sign-in: how it stands, and how to start it. */
export interface ProviderSignIn {
  /** As the provider reports it; aborting `signal` ends the asking. */
  status: (signal: AbortSignal) => Promise<ProviderStatus>;
  /**
   * Runs the provider's own sign-in in the browser on this Mac: shows its
   * link, and resolves once it has finished. Aborting `signal` cancels it.
   */
  start: (handlers: {
    showLink: (link: string) => void;
    signal: AbortSignal;
  }) => Promise<void>;
  /**
   * Runs the provider's device-code sign-in without opening a browser on
   * this Mac: shows its verification link and one-time code, and resolves
   * once it has finished. Aborting `signal` cancels it.
   */
  startDevice?: (handlers: {
    showCode: (link: string, code: string) => void;
    signal: AbortSignal;
  }) => Promise<void>;
}

const IDLE: SignInState = {
  provider: null,
  state: "idle",
  link: null,
  code: null,
  error: null,
};

interface Attempt {
  readonly provider: Provider;
  readonly mode: SignInMode;
  readonly ownerAppId: string | null;
  readonly cancel: AbortController;
  readonly ready: PromiseWithResolvers<void>;
  cancelled: boolean;
}

export function signInFlow(
  providers: Partial<Record<Provider, ProviderSignIn>>,
  log: Log,
  /** Done once Rufi has heard the provider is signed in. */
  signedIn: (provider: Provider) => Promise<unknown> = () => Promise.resolve(),
) {
  let state: SignInState = IDLE;
  let stateMode: SignInMode | null = null;
  let stateOwnerAppId: string | null = null;
  let current: Attempt | undefined;
  let seq = 0;
  /** Rufi stops: every sign-in under way ends with it. */
  const stopping = new AbortController();
  /** Every attempt whose promise hasn't settled yet, including cancelled ones. */
  const inFlight = new Set<Promise<void>>();
  const cancelActive = (active: Attempt): SignInState => {
    seq += 1;
    active.cancelled = true;
    current = undefined;
    state = IDLE;
    stateMode = null;
    stateOwnerAppId = null;
    log("signin.cancelled", { provider: active.provider, mode: active.mode });
    active.cancel.abort();
    active.ready.resolve();
    return state;
  };
  return {
    state: (): SignInState => state,
    /** The mode of the current or last sign-in state, or null when idle. */
    mode: (): SignInMode | null => stateMode,
    /** The paired app that started the current or last device sign-in, if any. */
    ownerAppId: (): string | null => stateOwnerAppId,
    /** Changes whenever a sign-in starts, finishes, fails, or is cancelled. */
    sequence: (): number => seq,
    /** Starts a provider's sign-in, or gives the one already waiting. */
    start: (
      provider: Provider,
      {
        mode = "browser",
        ownerAppId = null,
      }: { mode?: SignInMode; ownerAppId?: string | null } = {},
    ): SignInState => {
      if (stopping.signal.aborted) return state;
      if (state.state === "waiting") return state;
      const owner = mode === "device" ? ownerAppId : null;
      const signIn = providers[provider];
      if (!signIn) {
        seq += 1;
        stateMode = mode;
        stateOwnerAppId = owner;
        state = {
          provider,
          state: "failed",
          link: null,
          code: null,
          error: "This Rufi can't sign in from the app. Use pnpm rufi signin.",
        };
        return state;
      }
      if (mode === "device" && !signIn.startDevice) {
        seq += 1;
        stateMode = mode;
        stateOwnerAppId = owner;
        state = {
          provider,
          state: "failed",
          link: null,
          code: null,
          error:
            "This provider can't sign in with a code. Sign in on your Mac.",
        };
        return state;
      }
      const attempt: Attempt = {
        provider,
        mode,
        ownerAppId: owner,
        cancel: new AbortController(),
        ready: Promise.withResolvers(),
        cancelled: false,
      };
      seq += 1;
      current = attempt;
      stateMode = mode;
      stateOwnerAppId = owner;
      state = {
        provider,
        state: "waiting",
        link: null,
        code: null,
        error: null,
      };
      log("signin.started", { provider, mode });
      const timedOut = AbortSignal.timeout(WAIT_MS);
      const signal = AbortSignal.any([
        timedOut,
        stopping.signal,
        attempt.cancel.signal,
      ]);
      const startDevice = signIn.startDevice;
      const ended = () =>
        attempt.cancelled || stopping.signal.aborted || current !== attempt;
      const done = Promise.resolve()
        .then(() =>
          mode === "device" && startDevice
            ? startDevice({
                showCode: (link, code) => {
                  if (current !== attempt) return;
                  state = {
                    provider,
                    state: "waiting",
                    link,
                    code,
                    error: null,
                  };
                  attempt.ready.resolve();
                },
                signal,
              })
            : signIn.start({
                showLink: (link) => {
                  if (current !== attempt) return;
                  state = {
                    provider,
                    state: "waiting",
                    link,
                    code: null,
                    error: null,
                  };
                  attempt.ready.resolve();
                },
                signal,
              }),
        )
        .then(async () => {
          if (ended()) {
            attempt.ready.resolve();
            return;
          }
          if (timedOut.aborted) {
            throw new Error(
              "The sign-in didn't finish in 5 minutes. Try again.",
            );
          }
          await signedIn(provider);
          if (ended()) {
            attempt.ready.resolve();
            return;
          }
          seq += 1;
          current = undefined;
          state = {
            provider,
            state: "done",
            link: null,
            code: null,
            error: null,
          };
          attempt.ready.resolve();
        })
        .catch((error: unknown) => {
          if (ended()) {
            attempt.ready.resolve();
            return;
          }
          seq += 1;
          current = undefined;
          log("signin.failed", { provider, mode, error: errorCode(error) });
          state = {
            provider,
            state: "failed",
            link: null,
            code: null,
            error: timedOut.aborted
              ? "The sign-in didn't finish in 5 minutes. Try again."
              : error instanceof Error
                ? error.message
                : "The sign-in didn't finish. Try again.",
          };
          attempt.ready.resolve();
        })
        .finally(() => {
          inFlight.delete(done);
        });
      inFlight.add(done);
      return state;
    },
    /** Waits until the waiting sign-in has its link/code or leaves waiting. */
    untilReady: async (timeoutMs = 5_000): Promise<SignInState> => {
      const active = current;
      if (
        !active ||
        state.state !== "waiting" ||
        state.link !== null ||
        (state.code ?? null) !== null
      ) {
        return state;
      }
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          active.ready.promise,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
            timer.unref();
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      return state;
    },
    /** Cancels the waiting sign-in, if any, and returns cleanly to idle. */
    cancel: (): SignInState => {
      const active = current;
      if (!active) return state;
      return cancelActive(active);
    },
    /** Cancels the waiting device sign-in only when `ownerAppId` started it. */
    cancelForOwner: (ownerAppId: string): boolean => {
      const active = current;
      if (
        !active ||
        active.mode !== "device" ||
        active.ownerAppId !== ownerAppId
      ) {
        return false;
      }
      cancelActive(active);
      return true;
    },
    /** Ends the sign-in under way, its provider's process too, and waits for it. */
    close: async () => {
      const active = current;
      if (active) {
        seq += 1;
        active.cancelled = true;
        current = undefined;
        state = IDLE;
        stateMode = null;
        stateOwnerAppId = null;
        active.cancel.abort();
        active.ready.resolve();
      }
      stopping.abort();
      await Promise.allSettled(inFlight);
    },
  };
}

export type SignInFlow = ReturnType<typeof signInFlow>;

/**
 * Each provider's sign-in as it last said (T3 Code's way), so a send and
 * its hand-over ask neither Codex nor Claude. Rufi asks each at its start,
 * every 5 minutes, and on each sign-in or sign-out in Rufi, one ask per
 * provider at a time; only the first answer is waited for. One not signed
 * in is asked again at the next read, which doesn't wait for it, so a
 * sign-in outside Rufi shows soon.
 */
export function keptSignIns(
  providers: Partial<Record<Provider, ProviderSignIn>>,
  everyMs = KEEP_MS,
  /** A provider said it is signed in, when it didn't before. */
  signedIn: (provider: Provider) => void = () => undefined,
) {
  interface Kept {
    status: ProviderStatus;
    first: Promise<void>;
    /** The ask under way, if one is. */
    asking?: Promise<void>;
  }
  const kept = new Map<Provider, Kept>();
  /** Rufi stops: the asks under way end, their providers' processes too. */
  const stopping = new AbortController();
  const ask = (provider: Provider, one: Kept): Promise<void> => {
    if (stopping.signal.aborted) return Promise.resolve();
    one.asking ??= (
      providers[provider]?.status(stopping.signal) ??
      Promise.resolve(SIGNED_OUT)
    )
      .catch(unavailable)
      .then((status) => {
        const back =
          status.state === "signed_in" && one.status.state !== "signed_in";
        one.status = status;
        if (back) signedIn(provider);
      })
      .finally(() => {
        one.asking = undefined;
      });
    return one.asking;
  };
  for (const provider of PROVIDERS) {
    const one: Kept = { status: SIGNED_OUT, first: Promise.resolve() };
    one.first = ask(provider, one);
    kept.set(provider, one);
  }
  const timer = setInterval(() => {
    for (const [provider, one] of kept) void ask(provider, one);
  }, everyMs);
  timer.unref();
  return {
    /** The provider's sign-in as it last said, without waiting on an ask. */
    peek: (provider: Provider): ProviderStatus =>
      kept.get(provider)?.status ?? SIGNED_OUT,
    /** The provider's sign-in as it last said. */
    status: async (provider: Provider): Promise<ProviderStatus> => {
      const one = kept.get(provider);
      if (!one) return SIGNED_OUT;
      await one.first;
      if (one.status.state !== "signed_in") void ask(provider, one);
      return one.status;
    },
    /** Asks it again once any ask under way has ended; resolves with the fresh status. */
    refresh: async (provider: Provider): Promise<ProviderStatus> => {
      const one = kept.get(provider);
      if (!one) return SIGNED_OUT;
      await one.asking;
      if (stopping.signal.aborted) {
        return unavailable(new Error("Rufi is stopping."));
      }
      await ask(provider, one);
      return one.status;
    },
    /** Ends the asks under way, and waits for them. */
    close: async () => {
      clearInterval(timer);
      stopping.abort();
      await Promise.all(
        [...kept.values()].map((one) => one.asking ?? Promise.resolve()),
      );
    },
  };
}

const SIGNED_OUT: ProviderStatus = {
  state: "signed_out",
  account: null,
  text: null,
};

/** What a provider's sign-in says when Rufi can't ask it. */
const unavailable = (error: unknown): ProviderStatus => ({
  state: "unavailable",
  account: null,
  text: error instanceof Error ? error.message : String(error),
});

/**
 * Codex's sign-in, as Codex reports it: ChatGPT sign-in in the browser on
 * this Mac, or device-code sign-in (never opening a browser on the Mac).
 */
export const codexSignIn = (
  codex: Pick<CodexAdapter, "account" | "signIn" | "signInDeviceCode">,
  openBrowser: (link: string) => void,
): ProviderSignIn => ({
  status: () =>
    codex
      .account()
      .then(
        ({ signedIn, email }): ProviderStatus =>
          signedIn
            ? { state: "signed_in", account: email, text: null }
            : { state: "signed_out", account: null, text: null },
        unavailable,
      ),
  start: async ({ showLink, signal }) => {
    const { link, done } = await codex.signIn(signal);
    if (signal.aborted) {
      void done.catch(() => undefined);
      return;
    }
    showLink(link);
    openBrowser(link);
    await done;
  },
  startDevice: async ({ showCode, signal }) => {
    const { link, code, done } = await codex.signInDeviceCode(signal);
    if (signal.aborted) {
      void done.catch(() => undefined);
      return;
    }
    showCode(link, code);
    await done;
  },
});

/**
 * Claude's sign-in, as Claude reports it; `claude auth login`. `env` names
 * Claude's folder (claudeEnvironment).
 */
export const claudeSignIn = (env: Record<string, string>): ProviderSignIn => ({
  status: (signal) =>
    findClaude()
      .then((claude) => claudeSignedIn(claude, env, signal))
      .then(
        (signedIn): ProviderStatus => ({
          state: signedIn ? "signed_in" : "signed_out",
          account: null,
          text: null,
        }),
        unavailable,
      ),
  start: async (handlers) => {
    await claudeLogIn(await findClaude(), env, handlers);
  },
});

/** User-facing status text for Antigravity probe failures (never raw CLI diagnostics). */
function antigravityUnavailable(error: unknown, log: Log): ProviderStatus {
  log("signin.failed", { error: errorCode(error) });
  const message = error instanceof Error ? error.message : "";
  const needsInstall =
    message.includes("isn't installed") ||
    message.includes("older than Rufi needs");
  return {
    state: "unavailable",
    account: null,
    text: needsInstall
      ? "Install Antigravity (agy 1.5.22+) to use Gemini models."
      : "Antigravity isn't available right now.",
  };
}

/**
 * Antigravity's sign-in, as `agy acp` reports it. Reuses the Mac's existing
 * `agy` Keychain login; interactive sign-in runs in Terminal (`agy acp --login`).
 */
export const antigravitySignIn = (
  home: string,
  env: Record<string, string>,
  log: Log,
): ProviderSignIn => {
  const profileDir = antigravityFolder(home);
  return {
    status: (signal) =>
      findAntigravity()
        .then((binary) =>
          antigravitySignedIn(binary, {
            profileDir,
            cwd: profileDir,
            env,
            signal,
          }),
        )
        .then(
          (signedIn): ProviderStatus => ({
            state: signedIn ? "signed_in" : "signed_out",
            account: null,
            text: null,
          }),
          (error: unknown) => antigravityUnavailable(error, log),
        ),
    start: () =>
      Promise.reject(
        new Error(
          "Sign in to Antigravity in Terminal with: agy acp --login (or pnpm rufi signin antigravity).",
        ),
      ),
  };
};
