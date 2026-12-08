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

/** A provider's sign-in: how it stands, and how to start it. */
export interface ProviderSignIn {
  /** As the provider reports it; aborting `signal` ends the asking. */
  status: (signal: AbortSignal) => Promise<ProviderStatus>;
  /**
   * Runs the provider's own sign-in: shows its link, and resolves once it
   * has finished. Aborting `signal` cancels it.
   */
  start: (handlers: {
    showLink: (link: string) => void;
    signal: AbortSignal;
  }) => Promise<void>;
}

export function signInFlow(
  providers: Partial<Record<Provider, ProviderSignIn>>,
  log: Log,
  /** Done once Rufi has heard the provider is signed in. */
  signedIn: (provider: Provider) => Promise<void> = () => Promise.resolve(),
) {
  let state: SignInState = {
    provider: null,
    state: "idle",
    link: null,
    error: null,
  };
  /** Rufi stops: the sign-in under way ends with it. */
  const stopping = new AbortController();
  let running: Promise<void> | undefined;
  return {
    state: (): SignInState => state,
    /** Starts a provider's sign-in, or gives the one already waiting. */
    start: (provider: Provider): SignInState => {
      if (state.state === "waiting") return state;
      const signIn = providers[provider];
      if (!signIn) {
        state = {
          provider,
          state: "failed",
          link: null,
          error: "This Rufi can't sign in from the app. Use pnpm rufi signin.",
        };
        return state;
      }
      state = { provider, state: "waiting", link: null, error: null };
      const signal = AbortSignal.any([
        AbortSignal.timeout(WAIT_MS),
        stopping.signal,
      ]);
      running = signIn
        .start({
          showLink: (link) => {
            state = { provider, state: "waiting", link, error: null };
          },
          signal,
        })
        .then(
          async () => {
            await signedIn(provider);
            state = { provider, state: "done", link: null, error: null };
          },
          (error: unknown) => {
            log("signin.failed", { error: errorCode(error) });
            state = {
              provider,
              state: "failed",
              link: null,
              error: signal.aborted
                ? "The sign-in didn't finish in 5 minutes. Try again."
                : error instanceof Error
                  ? error.message
                  : "The sign-in didn't finish. Try again.",
            };
          },
        );
      return state;
    },
    /** Ends the sign-in under way, its provider's process too, and waits for it. */
    close: async () => {
      stopping.abort();
      await running;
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
    /** Asks it again once any ask under way has ended; resolves once it said. */
    refresh: async (provider: Provider): Promise<void> => {
      const one = kept.get(provider);
      if (!one) return;
      await one.asking;
      await ask(provider, one);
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
 * Codex's sign-in, as Codex reports it; its own ChatGPT sign-in, opened in
 * the browser.
 */
export const codexSignIn = (
  codex: Pick<CodexAdapter, "account" | "signIn">,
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
    showLink(link);
    openBrowser(link);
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
