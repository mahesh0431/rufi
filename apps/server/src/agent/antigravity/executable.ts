// The Google Antigravity CLI (`agy`) installed on this Mac. Rufi ships no
// Antigravity binary of its own. Rufi finds `agy`, checks its version floor,
// prepares its scrubbed environment (keeping conversations/settings/MCP in
// Rufi's own `--gemini-dir` while reusing the user's macOS Keychain login),
// checks sign-in without reading credential files, runs interactive login,
// and reads quota windows via `agy usage --json`.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { access, constants, mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import type { UsageWindow } from "@rufi/agents/provider";
import { killTree, spawnWatched } from "../codex/processes.ts";
import { usageWindowsOf } from "./items.ts";
import { connectAcp } from "./rpc.ts";
import {
  APP_DATA_DIR,
  AntigravitySignedOut,
  deleteAntigravitySession,
  openAntigravitySession,
  type AntigravityBinary,
} from "./session.ts";

/**
 * The oldest `agy` CLI Rufi supports: 1.5.22 adds `agy usage --json` and
 * native HTTP MCP over ACP v1 alongside mid-turn steering and systemPrompt append.
 */
const ANTIGRAVITY_FLOOR = "1.5.22";

const VERSION_MS = 10_000;
const USAGE_MS = 30_000;
const EXIT_MS = 5_000;

/** Ambient Google/Gemini/Antigravity env vars stripped so user shells don't hijack auth. */
const STRIPPED_VARS = new Set([
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "BROWSER",
  "CHROME_CRASHPAD_PIPE_NAME",
]);
const STRIPPED_PREFIXES = ["GEMINI_", "GOOGLE_", "AGY_"];

/** Antigravity's private profile folder inside Rufi's home (`--gemini-dir`). */
export const antigravityFolder = (home: string): string =>
  join(home, "antigravity");

/**
 * Scrubbed environment for `agy` processes: strips ambient `GEMINI_*` /
 * `GOOGLE_*` / `AGY_*` variables, sets `AGY_CLI_DISABLE_AUTO_UPDATE="true"`
 * (must be `"true"`, not `"1"`), `PYTHONUNBUFFERED="1"`, and suppresses
 * unsolicited browser popups for non-interactive runs. Deliberately omits
 * `SSH_CONNECTION` so `agy 1.5.x` reuses the user's macOS Keychain Google login.
 */
export function antigravityEnvironment(
  home: string,
  env: Readonly<Record<string, string>>,
  options?: { interactive?: boolean },
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (STRIPPED_VARS.has(key)) continue;
    if (STRIPPED_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    cleaned[key] = value;
  }
  return {
    ...cleaned,
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    PYTHONUNBUFFERED: "1",
    GEMINI_HOME: antigravityFolder(home),
    ...(options?.interactive !== true && { BROWSER: "/usr/bin/false" }),
  };
}

/** An Antigravity CLI Rufi may run: where it is, and its version. */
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

/** Where Antigravity's installers put `agy`, after PATH. */
const installPlaces = (home: string) => [
  join(home, ".local", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

/**
 * Finds the installed `agy` binary on PATH or in standard install locations,
 * verifies it is not group/world-writable, and checks its version floor.
 */
export async function findAntigravity(
  env: NodeJS.ProcessEnv = process.env,
  places: readonly string[] = installPlaces(env["HOME"] ?? homedir()),
): Promise<InstalledAntigravity> {
  const folders = [
    ...(env["PATH"] ?? "").split(delimiter).filter((folder) => folder !== ""),
    ...places,
  ];
  for (const folder of folders) {
    const path = join(folder, "agy");
    if (!(await isExecutable(path))) continue;
    const mode = (await stat(path)).mode;
    if ((mode & 0o022) !== 0) {
      throw new Error(
        `${path} can be changed by other users, so Rufi won't run it.`,
      );
    }
    const version = await versionOf(path, env);
    if (olderThan(version, ANTIGRAVITY_FLOOR)) {
      throw new AntigravityTooOld(version);
    }
    return { path, version };
  }
  throw new AntigravityMissing();
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    // Not there, or not runnable: check the next folder.
    return false;
  }
}

async function versionOf(
  path: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const { stdout } = await promisify(execFile)(path, ["--version"], {
    timeout: VERSION_MS,
    env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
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

/**
 * Checks whether Antigravity is signed in by running ACP `initialize` +
 * `authenticate` without reading any credential files or opening a browser.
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
  try {
    const session = await openAntigravitySession({
      binary: antigravity,
      profileDir: options.profileDir,
      cwd: options.cwd,
      env: options.env,
      ...(options.signal && { signal: options.signal }),
      ...(options.startMs !== undefined && { startMs: options.startMs }),
    });
    const id = session.sessionId;
    await session.close();
    await deleteAntigravitySession(options.profileDir, id).catch(() => {
      // Best-effort cleanup of the probe session.
    });
    return true;
  } catch (error) {
    if (error instanceof AntigravitySignedOut) return false;
    throw error;
  }
}

async function exitOf(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  const late = setTimeout(() => child.kill("SIGKILL"), EXIT_MS);
  await exited;
  clearTimeout(late);
}

/**
 * Starts Antigravity's own interactive OAuth sign-in (`agy acp --login`),
 * forwarding any Google sign-in URL to `showLink`. Aborting `signal` ends it.
 */
export function antigravityLogIn(
  antigravity: InstalledAntigravity,
  env: Readonly<Record<string, string>>,
  handlers: {
    profileDir: string;
    showLink: (link: string) => void;
    signal: AbortSignal;
  },
): Promise<void> {
  const loginEnv = { ...env };
  delete loginEnv["BROWSER"];
  const login = spawn(
    antigravity.path,
    [
      ...(antigravity.args ?? []),
      "acp",
      "--login",
      "--gemini-dir",
      handlers.profileDir,
      "--app-data-dir",
      APP_DATA_DIR,
      "--disable-telemetry",
    ],
    {
      env: loginEnv,
      signal: handlers.signal,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let said = "";
  let shown = false;
  for (const stream of [login.stdout, login.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      said = (said + chunk).slice(-4_000);
      const link = /https:\/\/\S+/.exec(said)?.[0];
      if (link !== undefined && !shown) {
        shown = true;
        handlers.showLink(link);
      }
    });
  }
  return new Promise((resolve, reject) => {
    login.on("error", (error) => {
      if (handlers.signal.aborted) void exitOf(login);
      else reject(error);
    });
    login.on("exit", (code) => {
      if (code === 0) resolve();
      else {
        const last = said.trim().split("\n").at(-1);
        reject(new Error(last || "Antigravity's sign-in didn't finish."));
      }
    });
  });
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
        env: { ...env, AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
        timeout: USAGE_MS,
        ...(signal && { signal }),
      },
    );
    const parsed: unknown = JSON.parse(stdout);
    return usageWindowsOf(parsed);
  } catch {
    // ProviderAdapter.usage() returns empty when the provider says nothing.
    return [];
  }
}
