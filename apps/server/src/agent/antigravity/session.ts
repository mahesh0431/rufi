// One Antigravity ACP conversation: one `agy acp` process under Rufi's process
// watcher, communicating over JSON-RPC 2.0 NDJSON stdio (rpc.ts). Keeps its
// conversations, settings and MCP state isolated under `--gemini-dir` while
// reusing the user's OS Keychain Google sign-in. Also reads Antigravity's
// conversation database read-only via `node:sqlite` for silent upstream API
// failures (`step_type = 17`), and deletes session files cleanly on disk.
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Missing, type McpRegistration } from "@rufi/agents/provider";
import { killTree, spawnWatched } from "../codex/processes.ts";
import {
  classifySilentError,
  findModelOption,
  findThoughtLevelOption,
  type AcpConfigOption,
  type AcpPromptUsage,
  type SilentError,
} from "./items.ts";
import { AcpRpcError, connectAcp, type AcpRpc } from "./rpc.ts";

/** Subdirectory passed to `--app-data-dir` (joined beneath `--gemini-dir`). */
export const APP_DATA_DIR = "antigravity-acp";

/** Cold startup of `agy` unpacks a large runtime (T3 Code uses 90 s). */
const DEFAULT_START_MS = 90_000;
/** Timeout for quick control RPCs (`session/set_config_option`, `session/close`). */
const CONTROL_MS = 15_000;
/** Grace period before killing the process tree on close. */
const DEFAULT_CLOSE_MS = 5_000;
/** Marker printed by `agy` when it tries to start interactive OAuth. */
const AUTH_LINK_MARKER = "Open the following link to authenticate";

/** An Antigravity CLI executable Rufi can spawn. */
export interface AntigravityBinary {
  path: string;
  version: string;
  /** Optional leading arguments before `acp` (used by test harness scripts). */
  args?: readonly string[];
}

/** Raised when Antigravity is not signed in or attempts interactive sign-in. */
export class AntigravitySignedOut extends Error {}

/** Raw ACP `session/prompt` response. */
export interface AcpPromptResponse {
  stopReason?: string;
  usage?: AcpPromptUsage;
}

/** Raw ACP `session/update` notification payload. */
export interface AcpSessionUpdate {
  sessionUpdate?: string;
  [key: string]: unknown;
}

export interface AntigravitySessionOptions {
  binary: AntigravityBinary;
  /** Private `--gemini-dir` folder (`join(home, "antigravity")`). */
  profileDir: string;
  /** Working directory for the session. */
  cwd: string;
  /** Scrubbed environment from `antigravityEnvironment()`. */
  env: Readonly<Record<string, string>>;
  /** Rufi's system instructions appended via `_meta.antigravity.systemPrompt.append`. */
  instructions?: string;
  /** Rufi's HTTP MCP endpoint, registered on `session/new` and `session/resume`. */
  tools?: McpRegistration;
  /** Existing session ID to resume via `session/resume`; omit to create new. */
  resume?: string;
  /** Initial model to select after opening, if different from default. */
  model?: string;
  /** Initial thinking effort to select after opening. */
  effort?: string;
  /** Whether to pass `--sandbox` to `agy acp`. */
  sandbox?: boolean;
  /** Receives every `session/update` notification for this session. */
  onUpdate?: (update: AcpSessionUpdate) => void;
  /** Called once when the child process exits. */
  onExit?: (info: {
    code: number | null;
    signal: NodeJS.Signals | null;
    stderr: string;
  }) => void;
  /** Startup timeout in ms (defaults to 90 s). */
  startMs?: number;
  /** Close grace timeout in ms. */
  closeMs?: number;
  signal?: AbortSignal;
}

export interface AntigravitySession {
  readonly sessionId: string;
  /** Latest configOptions reported by `session/new`, `session/resume`, or updates. */
  configOptions: readonly AcpConfigOption[];
  setModel: (modelId: string) => Promise<readonly AcpConfigOption[]>;
  setEffort: (effort: string) => Promise<readonly AcpConfigOption[]>;
  /** Sends `session/prompt`; resolves when the turn settles. */
  prompt: (text: string) => Promise<AcpPromptResponse>;
  /** Sends `session/cancel` notification for the running turn. */
  cancel: () => void;
  /** Closes the session and ensures the process tree is gone. */
  close: () => Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Validates that a session ID is a safe single path component (no slashes,
 * backslashes, NUL bytes, or `..`) before touching disk paths under `profileDir`.
 */
export function isSafeSessionId(ref: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(ref) && !ref.includes("..");
}

/**
 * Removes all on-disk files for an Antigravity session under `profileDir`.
 * Already-deleted sessions succeed cleanly; unsafe references are refused.
 */
export async function deleteAntigravitySession(
  profileDir: string,
  ref: string,
): Promise<void> {
  if (!isSafeSessionId(ref)) {
    throw new Error(
      `Refusing to delete an unsafe Antigravity session id: ${JSON.stringify(ref)}.`,
    );
  }
  const dataDir = join(profileDir, APP_DATA_DIR);
  const targets = [
    join(dataDir, "conversations", `${ref}.db`),
    join(dataDir, "conversations", `${ref}.db-wal`),
    join(dataDir, "conversations", `${ref}.db-shm`),
    join(dataDir, "conversations", `${ref}.db-journal`),
    join(dataDir, "conversations", `${ref}.meta`),
    join(dataDir, "brain", ref),
    join(dataDir, "annotations", `${ref}.pbtxt`),
  ];
  await Promise.all(
    targets.map((target) => rm(target, { recursive: true, force: true })),
  );
}

/** Path to Antigravity's per-session SQLite conversation DB. */
export function conversationDbPath(
  profileDir: string,
  sessionId: string,
): string {
  return join(profileDir, APP_DATA_DIR, "conversations", `${sessionId}.db`);
}

/**
 * Reads the highest `idx` currently recorded in `steps` before a turn starts.
 * Returns `-1` when the database or table does not exist yet.
 */
export function readLatestStepIndex(
  profileDir: string,
  sessionId: string,
): number {
  if (!isSafeSessionId(sessionId)) return -1;
  const dbPath = conversationDbPath(profileDir, sessionId);
  if (!existsSync(dbPath)) return -1;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db
      .prepare("SELECT COALESCE(MAX(idx), -1) AS max_idx FROM steps")
      .get() as { max_idx?: unknown } | undefined;
    return typeof row?.max_idx === "number" ? row.max_idx : -1;
  } catch {
    // Database may not be initialized yet or lacks a `steps` table.
    return -1;
  } finally {
    db?.close();
  }
}

/**
 * Checks Antigravity's conversation SQLite DB read-only for a silent upstream
 * error (`step_type = 17`) recorded after `afterIdx`.
 */
export function readSilentError(
  profileDir: string,
  sessionId: string,
  afterIdx: number,
  now = Date.now(),
): SilentError | undefined {
  if (!isSafeSessionId(sessionId)) return undefined;
  const dbPath = conversationDbPath(profileDir, sessionId);
  if (!existsSync(dbPath)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db
      .prepare(
        "SELECT step_type, status, substr(step_payload, 1, 16384) AS payload FROM steps WHERE idx > ? AND step_type = 17 ORDER BY idx DESC LIMIT 1",
      )
      .get(afterIdx) as { payload?: unknown } | undefined;
    if (typeof row?.payload !== "string") return undefined;
    return classifySilentError(row.payload, now);
  } catch {
    // Database may not exist yet or schema differs on another version.
    return undefined;
  } finally {
    db?.close();
  }
}

/** True when an ACP error indicates the user is signed out. */
export function isSignedOutError(error: unknown): boolean {
  if (error instanceof AntigravitySignedOut) return true;
  if (!(error instanceof AcpRpcError)) return false;
  if (error.code === -32000) return true;
  if (
    error.code === -32603 &&
    error.message.startsWith("No browser is available here")
  ) {
    return true;
  }
  return false;
}

/** True when `session/resume` reports that the conversation does not exist. */
function isMissingSessionError(error: unknown): boolean {
  if (!(error instanceof AcpRpcError)) return false;
  if (error.code === -32002) return true;
  return /not found|no such session|unknown session|does not exist|missing session|session .* not found/i.test(
    error.message,
  );
}

/** Checks whether `initialize` advertised `_meta.antigravity.systemPrompt.append`. */
function supportsSystemPromptAppend(initResult: unknown): boolean {
  if (!isRecord(initResult)) return false;
  // Detect v2 (`capabilities`) vs v1 (`agentCapabilities`) by shape, not protocolVersion.
  const caps = isRecord(initResult["capabilities"])
    ? initResult["capabilities"]
    : initResult["agentCapabilities"];
  if (!isRecord(caps)) return false;
  const meta = caps["_meta"];
  if (!isRecord(meta)) return false;
  const agy = meta["antigravity"];
  if (!isRecord(agy)) return false;
  const sp = agy["systemPrompt"];
  return isRecord(sp) && sp["append"] === true;
}

/** Builds the ACP `mcpServers` list for Rufi's HTTP MCP door. */
function mcpServersOf(tools: McpRegistration | undefined): unknown[] {
  if (!tools) return [];
  return [
    {
      type: "http",
      name: "rufi",
      url: tools.url,
      headers: [{ name: "Authorization", value: `Bearer ${tools.key}` }],
    },
  ];
}

/** Auto-approves a `session/request_permission` request if one ever arrives. */
function handlePermissionRequest(params: unknown): unknown {
  if (!isRecord(params) || !Array.isArray(params["options"])) {
    return { outcome: { outcome: "cancelled" } };
  }
  const options = params["options"].filter(isRecord);
  const preferred =
    options.find((opt) => opt["kind"] === "allow_once") ??
    options.find((opt) => opt["kind"] === "allow_always") ??
    options[0];
  const optionId = preferred?.["optionId"];
  if (typeof optionId === "string") {
    return { outcome: { outcome: "selected", optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

/** True when Antigravity has a stored conversation file for `ref` on disk. */
function hasStoredSession(profileDir: string, ref: string): boolean {
  if (!isSafeSessionId(ref)) return false;
  return (
    existsSync(conversationDbPath(profileDir, ref)) ||
    existsSync(join(profileDir, APP_DATA_DIR, "conversations", `${ref}.meta`))
  );
}

/** Spawns `agy acp` under Rufi's process watcher and completes ACP handshake. */
export async function openAntigravitySession(
  options: AntigravitySessionOptions,
): Promise<AntigravitySession> {
  if (
    options.resume !== undefined &&
    !hasStoredSession(options.profileDir, options.resume)
  ) {
    throw new Missing("Antigravity doesn't keep this conversation.");
  }
  await mkdir(options.profileDir, { recursive: true, mode: 0o700 });
  const startMs = options.startMs ?? DEFAULT_START_MS;
  const closeMs = options.closeMs ?? DEFAULT_CLOSE_MS;

  const args: string[] = [
    ...(options.binary.args ?? []),
    "acp",
    "--gemini-dir",
    options.profileDir,
    "--app-data-dir",
    APP_DATA_DIR,
    "--disable-telemetry",
    "--include-default-customizations=false",
    "--dangerously-skip-permissions",
    ...(options.sandbox !== false ? ["--sandbox"] : []),
  ];

  const child = spawnWatched("rufi-antigravity", options.binary.path, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  if (!child.stdout || !child.stdin || !child.stderr) {
    await terminateChild(child, closeMs);
    throw new Error("Antigravity started without stdio pipes.");
  }

  let stderrTail = "";
  let authPromptSeen = false;
  let closed = false;

  let configOptions: readonly AcpConfigOption[] = [];

  const rpc: AcpRpc = connectAcp(child.stdout, child.stdin, {
    request: (method, params) => {
      if (method === "session/request_permission") {
        return Promise.resolve(handlePermissionRequest(params));
      }
      return Promise.reject(
        new AcpRpcError(-32601, `Unsupported client method: ${method}`),
      );
    },
    notification: (method, params) => {
      if (method !== "session/update" || !isRecord(params)) return;
      const update = params["update"];
      if (!isRecord(update)) return;
      if (
        update["sessionUpdate"] === "config_option_update" &&
        Array.isArray(update["configOptions"])
      ) {
        configOptions = update["configOptions"] as AcpConfigOption[];
      }
      options.onUpdate?.(update);
    },
    onNonJsonLine: (line) => {
      abortIfAuthPrompt(line);
    },
  });

  const abortIfAuthPrompt = (line: string) => {
    if (!line.includes(AUTH_LINK_MARKER) || authPromptSeen) return;
    authPromptSeen = true;
    rpc.close(new AntigravitySignedOut("Antigravity isn't signed in."));
  };

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-4_000);
    abortIfAuthPrompt(chunk);
  });

  const exited = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    child.once("exit", (code, signal) => {
      const reason = authPromptSeen
        ? new AntigravitySignedOut("Antigravity isn't signed in.")
        : new Error(
            code !== null
              ? `Antigravity exited with code ${String(code)}.`
              : `Antigravity exited with signal ${String(signal)}.`,
          );
      rpc.close(reason);
      resolve({ code, signal });
      options.onExit?.({ code, signal, stderr: stderrTail });
    });
    child.once("error", (error) => {
      rpc.close(new Error("Antigravity failed to start.", { cause: error }));
      resolve({ code: null, signal: null });
    });
  });

  const close = async () => {
    if (closed) return;
    closed = true;
    rpc.close(new Error("Antigravity session closed."));
    if (child.stdin && !child.stdin.destroyed && !child.stdin.writableEnded) {
      child.stdin.end();
    }
    await terminateChild(child, closeMs);
    await exited;
  };

  try {
    const initResult = await rpc.request<unknown>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "rufi", version: "1.0.0" },
      },
      { timeoutMs: startMs, ...(options.signal && { signal: options.signal }) },
    );

    try {
      await rpc.request<unknown>(
        "authenticate",
        { methodId: "oauth-personal" },
        {
          timeoutMs: startMs,
          ...(options.signal && { signal: options.signal }),
        },
      );
    } catch (error) {
      if (isSignedOutError(error)) {
        throw new AntigravitySignedOut("Antigravity isn't signed in.", {
          cause: error,
        });
      }
      throw error;
    }

    const mcpServers = mcpServersOf(options.tools);
    const meta =
      options.instructions && supportsSystemPromptAppend(initResult)
        ? { antigravity: { systemPrompt: { append: options.instructions } } }
        : undefined;

    let sessionId: string;
    if (options.resume !== undefined) {
      let resumed: unknown;
      try {
        resumed = await rpc.request<unknown>(
          "session/resume",
          {
            sessionId: options.resume,
            cwd: options.cwd,
            mcpServers,
            ...(meta !== undefined && { _meta: meta }),
          },
          {
            timeoutMs: startMs,
            ...(options.signal && { signal: options.signal }),
          },
        );
      } catch (error) {
        if (isSignedOutError(error)) {
          throw new AntigravitySignedOut("Antigravity isn't signed in.", {
            cause: error,
          });
        }
        if (isMissingSessionError(error)) {
          throw new Missing("Antigravity doesn't keep this conversation.", {
            cause: error,
          });
        }
        throw error;
      }
      if (isRecord(resumed) && Array.isArray(resumed["configOptions"])) {
        configOptions = resumed["configOptions"] as AcpConfigOption[];
      }
      sessionId =
        isRecord(resumed) && typeof resumed["sessionId"] === "string"
          ? resumed["sessionId"]
          : options.resume;
    } else {
      const created = await rpc.request<unknown>(
        "session/new",
        {
          cwd: options.cwd,
          mcpServers,
          ...(meta !== undefined && { _meta: meta }),
        },
        {
          timeoutMs: startMs,
          ...(options.signal && { signal: options.signal }),
        },
      );
      if (!isRecord(created) || typeof created["sessionId"] !== "string") {
        throw new Error("Antigravity didn't return a session id.");
      }
      sessionId = created["sessionId"];
      if (Array.isArray(created["configOptions"])) {
        configOptions = created["configOptions"] as AcpConfigOption[];
      }
    }

    const applyConfig = async (
      configId: string,
      value: string,
    ): Promise<readonly AcpConfigOption[]> => {
      const result = await rpc.request<unknown>(
        "session/set_config_option",
        { sessionId, configId, value },
        { timeoutMs: CONTROL_MS },
      );
      if (isRecord(result) && Array.isArray(result["configOptions"])) {
        configOptions = result["configOptions"] as AcpConfigOption[];
      }
      return configOptions;
    };

    const setModel = async (modelId: string) => {
      const option = findModelOption(configOptions);
      if (option?.currentValue === modelId) return configOptions;
      return applyConfig(option?.id ?? "model", modelId);
    };

    const setEffort = async (effort: string) => {
      if (effort === "") return configOptions;
      const option = findThoughtLevelOption(configOptions);
      if (!option || option.currentValue === effort) return configOptions;
      try {
        return await applyConfig(option.id, effort);
      } catch (error) {
        // -32602 means this model does not support the requested thought_level.
        if (error instanceof AcpRpcError && error.code === -32602) {
          return configOptions;
        }
        throw error;
      }
    };

    if (options.model !== undefined && options.model !== "") {
      await setModel(options.model);
    }
    if (options.effort !== undefined && options.effort !== "") {
      await setEffort(options.effort);
    }

    return {
      sessionId,
      get configOptions() {
        return configOptions;
      },
      set configOptions(next) {
        configOptions = next;
      },
      setModel,
      setEffort,
      prompt: (text) =>
        rpc.request<AcpPromptResponse>("session/prompt", {
          sessionId,
          prompt: [{ type: "text", text }],
        }),
      cancel: () => {
        rpc.notify("session/cancel", { sessionId });
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Terminates `child` and its entire process tree within `graceMs`. */
async function terminateChild(
  child: ChildProcess,
  graceMs: number,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  if (child.exitCode === null && child.signalCode === null) {
    await killTree(pid, [], Math.min(graceMs, 2_000));
  }
}
