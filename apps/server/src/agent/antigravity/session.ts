// One Antigravity ACP conversation: one `agy acp` process under Rufi's process
// watcher, communicating over JSON-RPC 2.0 NDJSON stdio (rpc.ts). Enforces
// Rufi's filesystem boundary via explicit `session/request_permission` +
// `fs/read_text_file` policies (no `--dangerously-skip-permissions`), keeps
// state isolated under `--gemini-dir`, decodes BLOB `step_payload` rows from
// Antigravity's SQLite DB read-only for silent API failures, and deletes
// session artifacts safely without following symlinks.
import type { ChildProcess } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { lstat, mkdir, open, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Missing, type McpRegistration } from "@rufi/agents/provider";
import type { AgentAccess } from "@rufi/contracts";
import { killTree, spawnWatched } from "../codex/processes.ts";
import { withKeychains, type AgentSandbox } from "../runtime.ts";
import {
  classifySilentError,
  findModelOption,
  findThoughtLevelOption,
  unwrapMcpCall,
  type AcpConfigOption,
  type AcpPromptUsage,
  type SilentError,
} from "./items.ts";
import { AcpRpcError, connectAcp, type AcpRpc } from "./rpc.ts";

/** Subdirectory passed to `--app-data-dir` (joined beneath `--gemini-dir`). */
export const APP_DATA_DIR = "antigravity-acp";

/** Cold startup of `agy` unpacks a large runtime (T3 Code uses 90 s). */
const DEFAULT_START_MS = 90_000;
/** Timeout for quick control RPCs (`session/set_config_option`). */
const CONTROL_MS = 15_000;
/** Default long deadline for an open prompt turn (30 min). */
const DEFAULT_PROMPT_MS = 30 * 60_000;
/** Grace period before killing the process tree on close. */
const DEFAULT_CLOSE_MS = 5_000;
/** Max bytes returned by `fs/read_text_file`. */
const MAX_READ_BYTES = 1_048_576;
/** Marker printed by `agy` when it tries to start interactive OAuth. */
const AUTH_LINK_MARKER = "Open the following link to authenticate";
/** CORTEX_STEP_TYPE_ERROR_MESSAGE in Antigravity's trajectory DB. */
const ERROR_STEP_TYPE = 17;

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
  /** Rufi's sandbox policy: working folder + protected unreadable paths. */
  sandbox: AgentSandbox;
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
  /** Whether to pass `--sandbox` to `agy acp` (defaults to true in sandboxed mode). */
  terminalSandbox?: boolean;
  /** Whether scripts run inside `agy --sandbox` ("sandboxed", default) or without restrictions ("full"). */
  access?: AgentAccess;
  /** Receives every `session/update` notification for this session. */
  onUpdate?: (update: AcpSessionUpdate) => void;
  /** Called once when the RPC transport closes. */
  onClose?: (reason: Error) => void;
  /** Called once when the child process exits. */
  onExit?: (info: {
    code: number | null;
    signal: NodeJS.Signals | null;
    stderr: string;
  }) => void;
  /** Startup timeout in ms (defaults to 90 s). */
  startMs?: number;
  /** Per-prompt deadline in ms (defaults to 30 min). */
  promptMs?: number;
  /** Close grace timeout in ms. */
  closeMs?: number;
  signal?: AbortSignal;
}

export interface AntigravitySession {
  readonly sessionId: string;
  /** Latest configOptions reported by `session/new`, `session/resume`, or updates. */
  configOptions: readonly AcpConfigOption[];
  readonly isClosed: boolean;
  setModel: (
    modelId: string,
    signal?: AbortSignal,
  ) => Promise<readonly AcpConfigOption[]>;
  setEffort: (
    effort: string,
    signal?: AbortSignal,
  ) => Promise<readonly AcpConfigOption[]>;
  /** Sends `session/prompt`; resolves when the turn settles. */
  prompt: (text: string) => Promise<AcpPromptResponse>;
  /** Sends `session/cancel` notification for the running turn. */
  cancel: () => void;
  /** Closes the session and ensures the process tree is gone. */
  close: () => Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isEnoent = (error: unknown): boolean =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Validates that a session ID is a safe single path component (no slashes,
 * backslashes, NUL bytes, or `..`) before touching disk paths under `profileDir`.
 */
export function isSafeSessionId(ref: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(ref) && !ref.includes("..");
}

/**
 * Resolves a path canonically through its nearest existing ancestor (symlink-aware).
 * Fails closed (returns `undefined`) on any non-ENOENT error (ELOOP, ENOTDIR, EACCES).
 */
function canonicalPath(target: string): string | undefined {
  const abs = resolve(target);
  try {
    return realpathSync(abs);
  } catch (error) {
    if (!isEnoent(error)) return undefined;
    const parent = dirname(abs);
    if (parent === abs) return abs;
    const resolvedParent = canonicalPath(parent);
    if (resolvedParent === undefined) return undefined;
    const base = abs.slice(parent.length).replace(/^\/+/, "");
    return join(resolvedParent, base);
  }
}

/** True when `candidate` equals or sits inside `root`. */
function isWithin(candidate: string, root: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

/** Strips trailing glob wildcards (e.g. `core.json.*.tmp`) to guard its prefix. */
function protectedEntry(raw: string): {
  root: string;
  matches: (canonicalTarget: string) => boolean;
} {
  if (!raw.includes("*")) {
    const resolved = canonicalPath(raw) ?? resolve(raw);
    return { root: resolved, matches: (target) => isWithin(target, resolved) };
  }
  const dir = canonicalPath(dirname(raw)) ?? resolve(dirname(raw));
  const prefix = raw
    .slice(dirname(raw).length)
    .replace(/^\/+/, "")
    .split("*")[0];
  return {
    root: dir,
    matches: (target) =>
      isWithin(target, dir) &&
      prefix !== undefined &&
      prefix !== "" &&
      target.slice(dir.length + 1).startsWith(prefix),
  };
}

/** Builds a fail-closed, symlink-aware filesystem guard for one Antigravity session. */
export function createPathGuard(
  sandbox: AgentSandbox,
  profileDir: string,
  userHome: string | undefined,
) {
  const full = withKeychains(sandbox, userHome);
  const workspace = canonicalPath(full.folder);
  const resolvedProfile = canonicalPath(profileDir) ?? resolve(profileDir);
  const protectedEntries = [...full.unreadable, profileDir].map(protectedEntry);
  const mcpRufiSchemaDir =
    canonicalPath(join(profileDir, APP_DATA_DIR, "mcp", "rufi")) ??
    resolve(profileDir, APP_DATA_DIR, "mcp", "rufi");
  let activeSessionId: string | undefined;

  const setSessionId = (id: string | undefined): void => {
    activeSessionId = id !== undefined && isSafeSessionId(id) ? id : undefined;
  };

  const resolveInput = (target: string): string | undefined => {
    if (workspace === undefined) return undefined;
    let pathText = target;
    if (pathText.startsWith("file://")) {
      try {
        pathText = fileURLToPath(pathText);
      } catch {
        return undefined;
      }
    }
    return canonicalPath(
      isAbsolute(pathText) ? pathText : resolve(workspace, pathText),
    );
  };

  const isProtected = (resolved: string): boolean =>
    protectedEntries.some((entry) => entry.matches(resolved));

  /** True when `resolved` is one of `agy`'s cached JSON schemas for Rufi's MCP tools. */
  const isRufiMcpSchemaFile = (resolved: string): boolean =>
    dirname(resolved) === mcpRufiSchemaDir && resolved.endsWith(".json");

  /**
   * True when `resolved` sits inside this active session's own spilled step
   * outputs (`<profileDir>/antigravity-acp/brain/<sessionId>/.system_generated/steps/`),
   * never following symlinks out of that folder and never matching other sessions.
   */
  const isOwnSessionStepOutput = (resolved: string): boolean => {
    if (activeSessionId === undefined) return false;
    const expectedDir = join(
      resolvedProfile,
      APP_DATA_DIR,
      "brain",
      activeSessionId,
      ".system_generated",
      "steps",
    );
    const rawDir = join(
      profileDir,
      APP_DATA_DIR,
      "brain",
      activeSessionId,
      ".system_generated",
      "steps",
    );
    if (canonicalPath(rawDir) !== expectedDir) return false;
    if (resolved === expectedDir || !isWithin(resolved, expectedDir)) {
      return false;
    }
    try {
      if (lstatSync(resolved).isSymbolicLink()) return false;
    } catch (error) {
      if (!isEnoent(error)) return false;
    }
    return true;
  };

  const isAllowedInWorkspace = (target: string): boolean => {
    if (workspace === undefined) return false;
    const resolved = resolveInput(target);
    if (resolved === undefined) return false;
    return isWithin(resolved, workspace) && !isProtected(resolved);
  };

  const isAllowedForRead = (target: string): boolean => {
    if (workspace === undefined) return false;
    const resolved = resolveInput(target);
    if (resolved === undefined) return false;
    if (isRufiMcpSchemaFile(resolved) || isOwnSessionStepOutput(resolved)) {
      return true;
    }
    return isWithin(resolved, workspace) && !isProtected(resolved);
  };

  /** True when `target` is an ancestor of any protected path (e.g., `/`, `~`, `$RUFI_HOME`). */
  const isAncestorOfProtected = (target: string): boolean => {
    const resolved = resolveInput(target);
    if (resolved === undefined) return true;
    return protectedEntries.some((entry) => isWithin(entry.root, resolved));
  };

  return {
    workspace,
    setSessionId,
    resolveInput,
    isProtected: (target: string) => {
      const resolved = resolveInput(target);
      return resolved === undefined || isProtected(resolved);
    },
    isAllowedInWorkspace,
    isAllowedForRead,
    isAncestorOfProtected,
  };
}

/** Verifies none of the managed directory chain under `profileDir` is a symlink. */
async function assertManagedDirSafe(
  profileDir: string,
  ...segments: string[]
): Promise<void> {
  let current = profileDir;
  for (const part of ["", ...segments]) {
    if (part !== "") current = join(current, part);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (isEnoent(error)) return;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(
        `Refusing to touch non-directory or symlinked Antigravity path: ${current}.`,
      );
    }
  }
}

/** Synchronous version of managed-directory symlink verification for DB reads. */
function isManagedFileSafe(profileDir: string, dbPath: string): boolean {
  let current = profileDir;
  for (const part of ["", APP_DATA_DIR, "conversations"]) {
    if (part !== "") current = join(current, part);
    try {
      const info = lstatSync(current);
      if (info.isSymbolicLink() || !info.isDirectory()) return false;
    } catch {
      return false;
    }
  }
  try {
    const fileInfo = lstatSync(dbPath);
    return !fileInfo.isSymbolicLink() && fileInfo.isFile();
  } catch {
    return false;
  }
}

/**
 * Removes all on-disk files for an Antigravity session under `profileDir`.
 * Rejects unsafe references and symlinks, uses non-recursive deletion for
 * single files, and counts already-absent artifacts as removed.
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
  await assertManagedDirSafe(profileDir, APP_DATA_DIR);
  await assertManagedDirSafe(profileDir, APP_DATA_DIR, "conversations");
  await assertManagedDirSafe(profileDir, APP_DATA_DIR, "brain");
  await assertManagedDirSafe(profileDir, APP_DATA_DIR, "annotations");

  const dataDir = join(profileDir, APP_DATA_DIR);
  const fileTargets = [
    join(dataDir, "conversations", `${ref}.db`),
    join(dataDir, "conversations", `${ref}.db-wal`),
    join(dataDir, "conversations", `${ref}.db-shm`),
    join(dataDir, "conversations", `${ref}.db-journal`),
    join(dataDir, "conversations", `${ref}.meta`),
    join(dataDir, "annotations", `${ref}.pbtxt`),
  ];
  for (const target of fileTargets) {
    let info;
    try {
      info = await lstat(target);
    } catch (error) {
      if (isEnoent(error)) continue;
      throw error;
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(
        `Refusing to delete unexpected Antigravity artifact: ${target}.`,
      );
    }
    await rm(target, { force: true });
  }

  const brainDir = join(dataDir, "brain", ref);
  try {
    const info = await lstat(brainDir);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(
        `Refusing to delete unexpected Antigravity brain path: ${brainDir}.`,
      );
    }
    await rm(brainDir, { recursive: true, force: true });
  } catch (error) {
    if (!isEnoent(error)) throw error;
  }
}

/** Path to Antigravity's per-session SQLite conversation DB. */
export function conversationDbPath(
  profileDir: string,
  sessionId: string,
): string {
  return join(profileDir, APP_DATA_DIR, "conversations", `${sessionId}.db`);
}

/** Authoritative local check for a stored conversation before `session/resume`. */
function checkStoredSession(
  profileDir: string,
  ref: string,
): "present" | "missing" | "error" {
  if (!isSafeSessionId(ref)) return "missing";
  let current = profileDir;
  for (const part of ["", APP_DATA_DIR, "conversations"]) {
    if (part !== "") current = join(current, part);
    try {
      const info = lstatSync(current);
      if (info.isSymbolicLink() || !info.isDirectory()) return "error";
    } catch (error) {
      return isEnoent(error) ? "missing" : "error";
    }
  }
  const candidates = [
    conversationDbPath(profileDir, ref),
    join(profileDir, APP_DATA_DIR, "conversations", `${ref}.meta`),
  ];
  let sawMissing = 0;
  for (const candidate of candidates) {
    try {
      const info = lstatSync(candidate);
      if (info.isSymbolicLink() || !info.isFile()) return "error";
      return "present";
    } catch (error) {
      if (isEnoent(error)) sawMissing += 1;
      else return "error";
    }
  }
  return sawMissing === candidates.length ? "missing" : "error";
}

/**
 * Reads the highest `idx` currently recorded in `steps` before a turn starts.
 * Returns `-1` when a brand-new conversation has no DB/steps yet, or
 * `undefined` when reading failed (so post-turn checks skip DB classification).
 */
export function readLatestStepIndex(
  profileDir: string,
  sessionId: string,
): number | undefined {
  if (!isSafeSessionId(sessionId)) return undefined;
  const dbPath = conversationDbPath(profileDir, sessionId);
  try {
    const info = lstatSync(dbPath);
    if (info.isSymbolicLink() || !info.isFile()) return undefined;
  } catch (error) {
    return isEnoent(error) ? -1 : undefined;
  }
  if (!isManagedFileSafe(profileDir, dbPath)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 100");
    const hasSteps =
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'",
        )
        .get() !== undefined;
    if (!hasSteps) return -1;
    const row = db
      .prepare("SELECT COALESCE(MAX(idx), -1) AS max_idx FROM steps")
      .get() as { max_idx?: unknown } | undefined;
    return typeof row?.max_idx === "number" ? row.max_idx : -1;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/**
 * Checks Antigravity's conversation SQLite DB read-only for a silent upstream
 * error (`step_type = 17`) on the FINAL step recorded after `afterIdx`.
 * Decodes both native `Uint8Array` BLOBs and `TEXT` payloads.
 */
export function readSilentError(
  profileDir: string,
  sessionId: string,
  afterIdx: number | undefined,
  now = Date.now(),
): SilentError | undefined {
  if (afterIdx === undefined || !isSafeSessionId(sessionId)) return undefined;
  const dbPath = conversationDbPath(profileDir, sessionId);
  if (!isManagedFileSafe(profileDir, dbPath)) return undefined;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 100");
    const hasSteps =
      db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'steps'",
        )
        .get() !== undefined;
    if (!hasSteps) return undefined;
    const row = db
      .prepare(
        "SELECT step_type, substr(step_payload, 1, 16384) AS payload FROM steps WHERE idx > ? ORDER BY idx DESC LIMIT 1",
      )
      .get(afterIdx) as { step_type?: unknown; payload?: unknown } | undefined;
    if (row?.step_type !== ERROR_STEP_TYPE) return undefined;
    const text =
      row.payload instanceof Uint8Array
        ? new TextDecoder().decode(row.payload)
        : typeof row.payload === "string"
          ? row.payload
          : "";
    return classifySilentError(text, now);
  } catch {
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

/** Extracts capabilities from the negotiated ACP v1 `initialize` response. */
function capabilitiesOf(
  initResult: unknown,
): Record<string, unknown> | undefined {
  if (!isRecord(initResult)) return undefined;
  const caps = initResult["agentCapabilities"];
  return isRecord(caps) ? caps : undefined;
}

/** Checks whether `initialize` advertised `_meta.antigravity.systemPrompt.append`. */
function supportsSystemPromptAppend(initResult: unknown): boolean {
  const caps = capabilitiesOf(initResult);
  if (!caps) return false;
  const meta = caps["_meta"];
  if (!isRecord(meta)) return false;
  const agy = meta["antigravity"];
  if (!isRecord(agy)) return false;
  const sp = agy["systemPrompt"];
  return isRecord(sp) && sp["append"] === true;
}

/** Checks whether `initialize` advertised `agentCapabilities.sessionCapabilities.resume`. */
function supportsResume(initResult: unknown): boolean {
  const caps = capabilitiesOf(initResult);
  if (!caps) return false;
  const sessionCaps = caps["sessionCapabilities"];
  return isRecord(sessionCaps) && isRecord(sessionCaps["resume"]);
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

const PATH_INPUT_KEYS = [
  "path",
  "paths",
  "file",
  "files",
  "file_path",
  "FilePath",
  "Path",
  "TargetFile",
  "TargetPath",
  "AbsolutePath",
  "SearchPath",
  "SearchDirectory",
  "DirectoryPath",
  "Directory",
  "dir",
  "directory",
  "root",
  "cwd",
  "SourcePath",
  "DestinationPath",
];

const LOCAL_SEARCH_KEYS = new Set([
  ...PATH_INPUT_KEYS,
  "glob",
  "pattern",
  "Pattern",
  "Includes",
  "Excludes",
  "Extensions",
]);

/** Collects all candidate file paths referenced by a toolCall permission request. */
function pathsOfToolCall(toolCall: Record<string, unknown>): string[] {
  const paths: string[] = [];
  if (Array.isArray(toolCall["locations"])) {
    for (const loc of toolCall["locations"]) {
      if (
        isRecord(loc) &&
        typeof loc["path"] === "string" &&
        loc["path"] !== ""
      ) {
        paths.push(loc["path"]);
      }
    }
  }
  const rawInput = toolCall["rawInput"];
  if (isRecord(rawInput)) {
    for (const key of PATH_INPUT_KEYS) {
      const value = rawInput[key];
      if (typeof value === "string" && value !== "") {
        paths.push(value);
      } else if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === "string" && item !== "") paths.push(item);
        }
      }
    }
  }
  return paths;
}

function isHttpUrl(raw: unknown): boolean {
  if (typeof raw !== "string" || raw.trim() === "") return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Evaluates an ACP `session/request_permission` request against Rufi's access
 * mode. Always cancels `interaction_*` prompts and denies non-Rufi MCP servers.
 * In `sandboxed` mode (default), allows `execute` (inside `agy --sandbox`),
 * web/workspace search, HTTP(S) fetch, workspace writes, and reads of workspace
 * files, Rufi MCP schemas, and this session's own spilled step outputs.
 * In `full` mode, allows native execute/read/edit/delete/move/search/fetch freely.
 */
export function evaluatePermissionRequest(
  params: unknown,
  guard: ReturnType<typeof createPathGuard>,
  access: AgentAccess = "sandboxed",
): unknown {
  if (!isRecord(params) || !Array.isArray(params["options"])) {
    return { outcome: { outcome: "cancelled" } };
  }
  const options = params["options"].filter(isRecord);
  const pickAllow = () => {
    const opt =
      options.find((o) => o["kind"] === "allow_once") ??
      options.find((o) => o["kind"] === "allow_always");
    const id = opt?.["optionId"];
    return typeof id === "string"
      ? { outcome: { outcome: "selected", optionId: id } }
      : { outcome: { outcome: "cancelled" } };
  };
  const pickDeny = () => {
    const opt =
      options.find((o) => o["kind"] === "reject_once") ??
      options.find((o) => o["kind"] === "reject_always");
    const id = opt?.["optionId"];
    return typeof id === "string"
      ? { outcome: { outcome: "selected", optionId: id } }
      : { outcome: { outcome: "cancelled" } };
  };

  const toolCall = isRecord(params["toolCall"])
    ? params["toolCall"]
    : undefined;
  if (!toolCall) return pickDeny();

  // Never auto-answer user choice prompts (`interaction_*`).
  const toolCallId =
    typeof toolCall["toolCallId"] === "string" ? toolCall["toolCallId"] : "";
  if (toolCallId.startsWith("interaction_")) {
    return { outcome: { outcome: "cancelled" } };
  }

  const kind = typeof toolCall["kind"] === "string" ? toolCall["kind"] : "";
  const toolName = typeof toolCall["name"] === "string" ? toolCall["name"] : "";

  // `agy` sends `call_mcp_tool` with `kind: "execute"`, `name: "call_mcp_tool"`,
  // and `rawInput: { ServerName, ToolName, Arguments }` (never `CommandLine`).
  // Check this BEFORE `kind === "execute"` so non-Rufi MCP servers are denied
  // in both sandboxed and full access modes.
  if (toolName === "call_mcp_tool" && isRecord(toolCall["rawInput"])) {
    const raw = toolCall["rawInput"];
    const hasShellKeys =
      "CommandLine" in raw || "command" in raw || "cmd" in raw;
    if (
      !hasShellKeys &&
      raw["ServerName"] === "rufi" &&
      typeof raw["ToolName"] === "string"
    ) {
      return pickAllow();
    }
    return pickDeny();
  }

  if (access === "full") {
    if (
      kind === "execute" ||
      kind === "read" ||
      kind === "edit" ||
      kind === "delete" ||
      kind === "move" ||
      kind === "search" ||
      kind === "fetch" ||
      kind === "think"
    ) {
      return pickAllow();
    }
  }

  // In sandboxed mode, commands run inside `agy --sandbox`. Reject any request
  // asking to bypass/leave the sandbox or run with an explicit cwd/location
  // outside the agent's workspace.
  if (kind === "execute") {
    const raw = isRecord(toolCall["rawInput"])
      ? toolCall["rawInput"]
      : undefined;
    if (raw !== undefined) {
      const asksToLeaveSandbox =
        raw["bypassSandbox"] === true ||
        raw["BypassSandbox"] === true ||
        raw["unsandboxed"] === true ||
        raw["outsideSandbox"] === true ||
        raw["allowUnsandboxed"] === true ||
        raw["runOutsideSandbox"] === true ||
        raw["sandbox"] === false ||
        raw["Sandbox"] === false;
      if (asksToLeaveSandbox) return pickDeny();
      for (const key of ["Cwd", "cwd", "directory", "dir"] as const) {
        const value = raw[key];
        if (typeof value === "string" && value.trim() !== "") {
          if (!guard.isAllowedInWorkspace(value)) return pickDeny();
        }
      }
    }
    const locations = pathsOfToolCall(toolCall);
    if (
      locations.length > 0 &&
      !locations.every((p) => guard.isAllowedInWorkspace(p))
    ) {
      return pickDeny();
    }
    return pickAllow();
  }

  if (kind === "edit" || kind === "delete" || kind === "move") {
    const paths = pathsOfToolCall(toolCall);
    if (paths.length === 0) return pickDeny();
    return paths.every((p) => guard.isAllowedInWorkspace(p))
      ? pickAllow()
      : pickDeny();
  }

  if (kind === "read") {
    const paths = pathsOfToolCall(toolCall);
    if (paths.length === 0) return pickDeny();
    return paths.every((p) => guard.isAllowedForRead(p))
      ? pickAllow()
      : pickDeny();
  }

  if (kind === "search") {
    const paths = pathsOfToolCall(toolCall);
    if (paths.length === 0) {
      const rawInput = toolCall["rawInput"];
      const isWebSearch =
        isRecord(rawInput) &&
        typeof rawInput["query"] === "string" &&
        rawInput["query"].trim() !== "" &&
        !Object.keys(rawInput).some((key) => LOCAL_SEARCH_KEYS.has(key));
      return isWebSearch ? pickAllow() : pickDeny();
    }
    return paths.every(
      (p) => guard.isAllowedInWorkspace(p) && !guard.isAncestorOfProtected(p),
    )
      ? pickAllow()
      : pickDeny();
  }

  if (kind === "fetch") {
    const rawInput = toolCall["rawInput"];
    const url = isRecord(rawInput)
      ? (rawInput["url"] ?? rawInput["Url"] ?? rawInput["URL"])
      : undefined;
    return isHttpUrl(url) ? pickAllow() : pickDeny();
  }

  if (kind === "think") {
    return pickAllow();
  }

  // Only allow MCP unwrapping for `other` / unset tool kinds.
  if (kind === "other" || kind === "") {
    const mcp = unwrapMcpCall({
      ...(typeof toolCall["title"] === "string" && {
        title: toolCall["title"],
      }),
      rawInput: toolCall["rawInput"],
    });
    if (mcp !== undefined) {
      return mcp.server === "rufi" ? pickAllow() : pickDeny();
    }
  }

  return pickDeny();
}

/** Handles ACP `fs/read_text_file`, enforcing workspace boundary in sandboxed mode and bounded regular-file reads. */
async function handleReadTextFile(
  params: unknown,
  guard: ReturnType<typeof createPathGuard>,
  access: AgentAccess = "sandboxed",
): Promise<{ content: string }> {
  if (!isRecord(params) || typeof params["path"] !== "string") {
    throw new AcpRpcError(-32602, "Missing path for fs/read_text_file.");
  }
  const rawPath = params["path"];
  if (access !== "full" && !guard.isAllowedForRead(rawPath)) {
    throw new AcpRpcError(
      -32603,
      "Reading outside the allowed workspace is not permitted.",
    );
  }
  const resolved = guard.resolveInput(rawPath);
  if (resolved === undefined) {
    throw new AcpRpcError(
      -32603,
      "Reading outside the allowed workspace is not permitted.",
    );
  }
  const handle = await open(resolved, "r");
  let text: string;
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      throw new AcpRpcError(-32603, "Only regular files may be read.");
    }
    const toRead = Math.min(info.size, MAX_READ_BYTES);
    const buffer = Buffer.allocUnsafe(toRead);
    const { bytesRead } = await handle.read(buffer, 0, toRead, 0);
    text = buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
  const line = typeof params["line"] === "number" ? params["line"] : undefined;
  const limit =
    typeof params["limit"] === "number" ? params["limit"] : undefined;
  if (line === undefined && limit === undefined) return { content: text };
  const lines = text.split("\n");
  const start = Math.max(0, (line ?? 1) - 1);
  const end = limit !== undefined ? start + Math.max(0, limit) : lines.length;
  return { content: lines.slice(start, end).join("\n") };
}

/** Spawns `agy acp` under Rufi's process watcher and completes ACP handshake. */
export async function openAntigravitySession(
  options: AntigravitySessionOptions,
): Promise<AntigravitySession> {
  if (options.resume !== undefined) {
    const stored = checkStoredSession(options.profileDir, options.resume);
    if (stored === "missing") {
      throw new Missing("Antigravity doesn't keep this conversation.");
    }
    if (stored === "error") {
      throw new Error(
        "Antigravity couldn't verify the stored conversation safely.",
      );
    }
  }
  await mkdir(options.profileDir, { recursive: true, mode: 0o700 });
  await mkdir(options.sandbox.folder, { recursive: true, mode: 0o700 });

  const guard = createPathGuard(
    options.sandbox,
    options.profileDir,
    options.env["HOME"],
  );
  const startMs = options.startMs ?? DEFAULT_START_MS;
  const promptMs = options.promptMs ?? DEFAULT_PROMPT_MS;
  const closeMs = options.closeMs ?? DEFAULT_CLOSE_MS;

  const access = options.access ?? "sandboxed";
  const useSandbox =
    access === "full" ? false : options.terminalSandbox !== false;

  const args: string[] = [
    ...(options.binary.args ?? []),
    "acp",
    "--gemini-dir",
    options.profileDir,
    "--app-data-dir",
    APP_DATA_DIR,
    "--disable-telemetry",
    "--include-default-customizations=false",
    ...(useSandbox ? ["--sandbox"] : []),
  ];

  const child = spawnWatched("rufi-antigravity", options.binary.path, args, {
    cwd: options.sandbox.folder,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  if (!child.stdout || !child.stdin || !child.stderr) {
    await terminateChild(child, closeMs);
    throw new Error("Antigravity started without stdio pipes.");
  }

  let stderrTail = "";
  let stderrLineBuf = "";
  let authPromptSeen = false;
  let closed = false;
  let configOptions: readonly AcpConfigOption[] = [];

  const rpc: AcpRpc = connectAcp(child.stdout, child.stdin, {
    request: (method, params) => {
      if (method === "session/request_permission") {
        return Promise.resolve(
          evaluatePermissionRequest(params, guard, access),
        );
      }
      if (method === "fs/read_text_file") {
        return handleReadTextFile(params, guard, access);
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
    onClose: (reason) => {
      options.onClose?.(reason);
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
    stderrLineBuf += chunk;
    let nl = stderrLineBuf.indexOf("\n");
    while (nl !== -1) {
      abortIfAuthPrompt(stderrLineBuf.slice(0, nl));
      stderrLineBuf = stderrLineBuf.slice(nl + 1);
      nl = stderrLineBuf.indexOf("\n");
    }
    if (stderrLineBuf.includes(AUTH_LINK_MARKER)) {
      abortIfAuthPrompt(stderrLineBuf);
      stderrLineBuf = "";
    }
  });

  const exited = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolveExit) => {
    child.once("exit", (code, signal) => {
      const reason = authPromptSeen
        ? new AntigravitySignedOut("Antigravity isn't signed in.")
        : new Error(
            code !== null
              ? `Antigravity exited with code ${String(code)}.`
              : `Antigravity exited with signal ${String(signal)}.`,
          );
      rpc.close(reason);
      resolveExit({ code, signal });
      options.onExit?.({ code, signal, stderr: stderrTail });
    });
    child.once("error", (error) => {
      rpc.close(new Error("Antigravity failed to start.", { cause: error }));
      resolveExit({ code: null, signal: null });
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
          fs: { readTextFile: true, writeTextFile: false },
          terminal: false,
        },
        clientInfo: { name: "rufi", version: "1.0.0" },
      },
      { timeoutMs: startMs, ...(options.signal && { signal: options.signal }) },
    );

    if (capabilitiesOf(initResult) === undefined) {
      throw new Error(
        "Antigravity returned an unsupported initialize payload.",
      );
    }
    if (
      options.instructions !== undefined &&
      options.instructions !== "" &&
      !supportsSystemPromptAppend(initResult)
    ) {
      throw new Error(
        "Antigravity doesn't advertise systemPrompt.append capability.",
      );
    }
    if (options.resume !== undefined && !supportsResume(initResult)) {
      throw new Error("Antigravity doesn't advertise session/resume.");
    }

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
      options.instructions !== undefined && options.instructions !== ""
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
            cwd: options.sandbox.folder,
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
        // Only classify as Missing if the session file disappeared authoritatively.
        if (
          checkStoredSession(options.profileDir, options.resume) === "missing"
        ) {
          throw new Missing("Antigravity doesn't keep this conversation.", {
            cause: error,
          });
        }
        throw error;
      }
      if (isRecord(resumed) && Array.isArray(resumed["configOptions"])) {
        configOptions = resumed["configOptions"] as AcpConfigOption[];
      }
      const returnedId =
        isRecord(resumed) && typeof resumed["sessionId"] === "string"
          ? resumed["sessionId"]
          : options.resume;
      if (returnedId !== options.resume) {
        throw new Error(
          `Antigravity resumed unexpected session id: ${returnedId}.`,
        );
      }
      sessionId = options.resume;
    } else {
      let created: unknown;
      try {
        created = await rpc.request<unknown>(
          "session/new",
          {
            cwd: options.sandbox.folder,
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
        throw error;
      }
      if (
        !isRecord(created) ||
        typeof created["sessionId"] !== "string" ||
        !isSafeSessionId(created["sessionId"])
      ) {
        throw new Error("Antigravity returned an invalid session id.");
      }
      sessionId = created["sessionId"];
      if (Array.isArray(created["configOptions"])) {
        configOptions = created["configOptions"] as AcpConfigOption[];
      }
    }
    guard.setSessionId(sessionId);

    const applyConfig = async (
      configId: string,
      value: string,
      signal?: AbortSignal,
    ): Promise<readonly AcpConfigOption[]> => {
      const result = await rpc.request<unknown>(
        "session/set_config_option",
        { sessionId, configId, value },
        { timeoutMs: CONTROL_MS, ...(signal && { signal }) },
      );
      if (isRecord(result) && Array.isArray(result["configOptions"])) {
        configOptions = result["configOptions"] as AcpConfigOption[];
      }
      return configOptions;
    };

    const setModel = async (modelId: string, signal?: AbortSignal) => {
      const option = findModelOption(configOptions);
      if (option?.currentValue === modelId) return configOptions;
      return applyConfig(option?.id ?? "model", modelId, signal);
    };

    const setEffort = async (effort: string, signal?: AbortSignal) => {
      if (effort === "") return configOptions;
      const option = findThoughtLevelOption(configOptions);
      if (!option || option.currentValue === effort) return configOptions;
      try {
        return await applyConfig(option.id, effort, signal);
      } catch (error) {
        // -32602 means this model does not support the requested thought_level.
        if (error instanceof AcpRpcError && error.code === -32602) {
          return configOptions;
        }
        throw error;
      }
    };

    if (options.model !== undefined && options.model !== "") {
      await setModel(options.model, options.signal);
    }
    if (options.effort !== undefined && options.effort !== "") {
      await setEffort(options.effort, options.signal);
    }

    return {
      sessionId,
      get configOptions() {
        return configOptions;
      },
      set configOptions(next) {
        configOptions = next;
      },
      get isClosed() {
        return rpc.isClosed;
      },
      setModel,
      setEffort,
      prompt: (text) =>
        rpc.request<AcpPromptResponse>(
          "session/prompt",
          {
            sessionId,
            prompt: [{ type: "text", text }],
          },
          { timeoutMs: promptMs },
        ),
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
