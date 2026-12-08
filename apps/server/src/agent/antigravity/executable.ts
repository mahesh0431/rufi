// The Google Antigravity CLI (`agy`) installed on this Mac. Rufi ships no
// Antigravity binary of its own. Rufi finds the canonical `agy` executable,
// verifies its permissions and version floor, prepares a strict allowlisted
// environment (keeping conversations/settings/MCP in Rufi's `--gemini-dir`
// while reusing the user's macOS Keychain login), checks sign-in without
// reading credential files, signs out via ACP `logout`, and reads quota
// windows via `agy usage --json`.
import { execFile } from "node:child_process";
import { access, constants, mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { UsageWindow } from "@rufi/agents/provider";
import { childEnvironment } from "../../platform/config.ts";
import { killTree, spawnWatched } from "../codex/processes.ts";
import { usageWindowsOf } from "./items.ts";
import { connectAcp } from "./rpc.ts";
import {
  APP_DATA_DIR,
  AntigravitySignedOut,
  isSignedOutError,
  type AntigravityBinary,
} from "./session.ts";

/**
 * The oldest `agy` CLI Rufi supports: 1.5.22 adds `agy usage --json` and
 * native HTTP MCP over ACP v1 alongside mid-turn steering and systemPrompt append.
 */
const ANTIGRAVITY_FLOOR = "1.5.22";

const VERSION_MS = 10_000;
const USAGE_MS = 30_000;

/** Antigravity's private profile folder inside Rufi's home (`--gemini-dir`). */
export const antigravityFolder = (home: string): string =>
  join(home, "antigravity");

/**
 * Scrubbed environment for `agy` processes: built strictly from Rufi's child
 * allowlist (`childEnvironment`, dropping `SSH_CONNECTION` and all ambient
 * `GEMINI_*` / `GOOGLE_*` / `AGY_*` / secret variables), then adds only the
 * required Antigravity variables. `AGY_CLI_DISABLE_AUTO_UPDATE` MUST be `"true"`
 * (not `"1"`). Omitting `SSH_CONNECTION` lets `agy 1.5.x` reuse the user's
 * macOS Keychain Google login while isolating state in `--gemini-dir`.
 */
export function antigravityEnvironment(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  options?: { interactive?: boolean },
): Record<string, string> {
  return {
    ...childEnvironment(env),
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    PYTHONUNBUFFERED: "1",
    GEMINI_HOME: antigravityFolder(home),
    ...(options?.interactive !== true && { BROWSER: "/usr/bin/false" }),
  };
}

/** An Antigravity CLI Rufi may run: its canonical path and version. */
export type InstalledAntigravity = AntigravityBinary;

class AntigravityMissing extends Error {
  constructor() {
    super(
      "Antigravity isn't installed on this Mac. Install `agy`, then try again.",
    );
  }
}

class AntigravityTooOld extends Error {
  constructor(version: string) {
    super(
      `Antigravity ${version} is older than Rufi needs (${ANTIGRAVITY_FLOOR}). Update it with: agy update`,
    );
  }
}

/** Where Antigravity's installers put `agy`, after absolute PATH entries. */
const installPlaces = (home: string) => [
  join(home, ".local", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

/**
 * Finds the installed `agy` binary on absolute PATH entries or standard
 * install locations, pins its canonical `realpath`, verifies neither the
 * binary nor its containing directory is group/world-writable, and checks
 * its version floor using a sanitized child environment.
 */
export async function findAntigravity(
  env: NodeJS.ProcessEnv = process.env,
  places: readonly string[] = installPlaces(env["HOME"] ?? homedir()),
): Promise<InstalledAntigravity> {
  const folders = [
    ...(env["PATH"] ?? "")
      .split(delimiter)
      .filter((folder) => folder !== "" && isAbsolute(folder)),
    ...places.filter((folder) => isAbsolute(folder)),
  ];
  const seen = new Set<string>();
  for (const folder of folders) {
    const candidate = join(folder, "agy");
    if (!(await isExecutable(candidate))) continue;
    let canonical: string;
    try {
      canonical = await realpath(candidate);
    } catch {
      continue;
    }
    if (seen.has(canonical)) continue;
    seen.add(canonical);

    const fileMode = (await stat(canonical)).mode;
    if ((fileMode & 0o022) !== 0) {
      throw new Error(
        `${canonical} can be changed by other users, so Rufi won't run it.`,
      );
    }
    const dirMode = (await stat(dirname(canonical))).mode;
    if ((dirMode & 0o022) !== 0) {
      throw new Error(
        `${dirname(canonical)} can be changed by other users, so Rufi won't run ${canonical}.`,
      );
    }

    const version = await versionOf(canonical, env);
    if (olderThan(version, ANTIGRAVITY_FLOOR)) {
      throw new AntigravityTooOld(version);
    }
    return { path: canonical, version };
  }
  throw new AntigravityMissing();
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function versionOf(
  path: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const { stdout } = await promisify(execFile)(path, ["--version"], {
    timeout: VERSION_MS,
    env: {
      ...childEnvironment(env),
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    },
  });
  const version = /(\d+\.\d+\.\d+)/.exec(stdout.trim())?.[1];
  if (version === undefined) {
    throw new Error(`${path} didn't say its version.`);
  }
  return version;
}

function olderThan(version: string, floor: string): boolean {
  const parts = (text: string) => text.split(".").map(Number);
  const [a, b] = [parts(version), parts(floor)];
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

const AUTH_LINK_MARKER = "Open the following link to authenticate";
const SIGNIN_PROBE_MS = 90_000;

/**
 * Checks whether Antigravity is signed in by running ACP `initialize` +
 * `authenticate` only (no `session/new`, no credential file reads, no browser).
 * Aborting `signal` kills the probe process tree immediately.
 */
export async function antigravitySignedIn(
  antigravity: InstalledAntigravity,
  options: {
    profileDir: string;
    cwd: string;
    env: Readonly<Record<string, string>>;
    signal?: AbortSignal;
    startMs?: number;
  },
): Promise<boolean> {
  if (options.signal?.aborted) {
    throw new Error("Antigravity sign-in check aborted.", {
      cause: options.signal.reason,
    });
  }
  await mkdir(options.profileDir, { recursive: true, mode: 0o700 });
  const timeoutMs = options.startMs ?? SIGNIN_PROBE_MS;
  const child = spawnWatched(
    "rufi-antigravity-auth",
    antigravity.path,
    [
      ...(antigravity.args ?? []),
      "acp",
      "--gemini-dir",
      options.profileDir,
      "--app-data-dir",
      APP_DATA_DIR,
      "--disable-telemetry",
      "--include-default-customizations=false",
    ],
    {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  if (!child.stdout || !child.stdin || !child.stderr) {
    if (child.pid !== undefined) await killTree(child.pid, [], 1_000);
    throw new Error("Antigravity started without stdio pipes.");
  }

  let authPromptSeen = false;
  let stderrBuf = "";
  const rpc = connectAcp(child.stdout, child.stdin, {
    request: () => Promise.reject(new Error("Unsupported request.")),
    notification: () => undefined,
    onNonJsonLine: (line) => {
      if (line.includes(AUTH_LINK_MARKER)) {
        authPromptSeen = true;
        rpc.close(new AntigravitySignedOut("Antigravity isn't signed in."));
      }
    },
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrBuf = (stderrBuf + chunk).slice(-2_000);
    if (stderrBuf.includes(AUTH_LINK_MARKER) && !authPromptSeen) {
      authPromptSeen = true;
      rpc.close(new AntigravitySignedOut("Antigravity isn't signed in."));
    }
  });

  const onAbort = () => {
    rpc.close(
      new Error("Antigravity sign-in check aborted.", {
        cause: options.signal?.reason,
      }),
    );
    if (child.pid !== undefined) void killTree(child.pid, [], 500);
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    await rpc.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "rufi", version: "1.0.0" },
      },
      { timeoutMs, ...(options.signal && { signal: options.signal }) },
    );
    await rpc.request(
      "authenticate",
      { methodId: "oauth-personal" },
      { timeoutMs, ...(options.signal && { signal: options.signal }) },
    );
    return true;
  } catch (error) {
    if (isSignedOutError(error)) return false;
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    rpc.close(new Error("Antigravity sign-in check finished."));
    if (child.pid !== undefined) await killTree(child.pid, [], 1_000);
  }
}

/**
 * Signs Antigravity out via ACP v1 `logout` RPC without touching credential files.
 */
export async function antigravityLogOut(
  antigravity: InstalledAntigravity,
  options: {
    profileDir: string;
    cwd: string;
    env: Readonly<Record<string, string>>;
  },
): Promise<void> {
  await mkdir(options.profileDir, { recursive: true, mode: 0o700 });
  const child = spawnWatched(
    "rufi-antigravity-logout",
    antigravity.path,
    [
      ...(antigravity.args ?? []),
      "acp",
      "--gemini-dir",
      options.profileDir,
      "--app-data-dir",
      APP_DATA_DIR,
      "--disable-telemetry",
    ],
    {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  if (!child.stdout || !child.stdin) {
    if (child.pid !== undefined) await killTree(child.pid, [], 2_000);
    throw new Error("Antigravity started without stdio pipes.");
  }
  const rpc = connectAcp(child.stdout, child.stdin, {
    request: () => Promise.reject(new Error("Unsupported request.")),
    notification: () => undefined,
  });
  try {
    await rpc.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "rufi", version: "1.0.0" },
      },
      { timeoutMs: USAGE_MS },
    );
    await rpc.request("logout", {}, { timeoutMs: USAGE_MS });
  } finally {
    rpc.close(new Error("Antigravity logout finished."));
    if (child.pid !== undefined) await killTree(child.pid, [], 2_000);
  }
}

/**
 * Queries account quota windows via `agy usage --json`. Returns an empty
 * array when usage cannot be fetched or the account reports no buckets.
 */
export async function antigravityUsage(
  antigravity: InstalledAntigravity,
  env: Readonly<Record<string, string>>,
  signal?: AbortSignal,
): Promise<UsageWindow[]> {
  try {
    const { stdout } = await promisify(execFile)(
      antigravity.path,
      [...(antigravity.args ?? []), "usage", "--json"],
      {
        env: {
          ...childEnvironment(env),
          AGY_CLI_DISABLE_AUTO_UPDATE: "true",
        },
        timeout: USAGE_MS,
        ...(signal && { signal }),
      },
    );
    const parsed: unknown = JSON.parse(stdout);
    return usageWindowsOf(parsed);
  } catch {
    return [];
  }
}
