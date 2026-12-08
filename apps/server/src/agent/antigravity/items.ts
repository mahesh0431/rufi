// What Antigravity reports over ACP, translated to the provider boundary's
// events, models and usage windows: tool calls merged incrementally by id
// (treating explicit null as omitted and stripping media bytes before storing
// or stringifying), Rufi MCP tools unwrapped so Activity and document page
// links work, Gemini prompt token accounting, and silent API error
// classification from Antigravity's conversation database.
import type {
  FailReason,
  ProviderEvent,
  ProviderModel,
  StepKind,
  UsageWindow,
} from "@rufi/agents/provider";

type Step = Extract<ProviderEvent, { type: "step" }>;

/** One option inside an ACP `select` configOption. */
interface AcpSelectValue {
  value: string;
  name?: string;
  description?: string;
}

/** One option group inside an ACP `select` configOption. */
interface AcpSelectGroup {
  group: string;
  name?: string;
  options: readonly AcpSelectValue[];
}

/** One configOption returned by `session/new`, `session/resume`, or updates. */
export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: readonly (AcpSelectValue | AcpSelectGroup)[];
}

/** ACP `tool_call` or `tool_call_update` notification payload. */
export interface AcpToolCallUpdate {
  toolCallId?: string | null;
  title?: string | null;
  kind?: string | null;
  status?: string | null;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: unknown;
  locations?: unknown;
  _meta?: unknown;
}

/** Merged state of one ACP tool call across incremental updates. */
export interface AcpToolCall {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: unknown;
  locations?: unknown;
  _meta?: unknown;
}

/** Per-turn token counters in ACP `PromptResponse.usage`. */
export interface AcpPromptUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

/** A silent upstream API failure read from Antigravity's conversation DB. */
export interface SilentError {
  reason: FailReason;
  text: string;
  resetsAt?: string;
  /** True when the native session history is corrupted and must roll over. */
  poisoned?: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Flattens flat or grouped ACP select options into `{ value, name }[]`. */
function flattenSelectOptions(
  options: readonly (AcpSelectValue | AcpSelectGroup)[] | undefined,
): AcpSelectValue[] {
  if (options === undefined) return [];
  const flat: AcpSelectValue[] = [];
  for (const item of options) {
    if ("options" in item) {
      flat.push(...item.options);
    } else {
      flat.push(item);
    }
  }
  return flat;
}

/** Finds the model selector option in `configOptions`. */
export function findModelOption(
  configOptions: readonly AcpConfigOption[] | undefined,
): AcpConfigOption | undefined {
  return configOptions?.find(
    (option) => option.id === "model" || option.category === "model",
  );
}

/** Finds the thinking/effort selector option in `configOptions`. */
export function findThoughtLevelOption(
  configOptions: readonly AcpConfigOption[] | undefined,
): AcpConfigOption | undefined {
  return configOptions?.find((option) => option.category === "thought_level");
}

/** Extracts the supported effort values and default for the current model. */
export function thoughtLevelOf(
  configOptions: readonly AcpConfigOption[] | undefined,
): { id?: string; efforts: string[]; defaultEffort?: string } {
  const option = findThoughtLevelOption(configOptions);
  if (!option) return { efforts: [] };
  const efforts = flattenSelectOptions(option.options).map(
    (item) => item.value,
  );
  const defaultEffort =
    typeof option.currentValue === "string" &&
    efforts.includes(option.currentValue)
      ? option.currentValue
      : undefined;
  return {
    id: option.id,
    efforts,
    ...(defaultEffort !== undefined && { defaultEffort }),
  };
}

/**
 * Parses model entries from `configOptions` and disambiguates duplicate
 * display names as `${name} (${id})`, matching T3 Code.
 */
export function parseModelList(
  configOptions: readonly AcpConfigOption[] | undefined,
): {
  configId: string;
  current?: string;
  items: { id: string; name: string }[];
} {
  const option = findModelOption(configOptions);
  if (!option) return { configId: "model", items: [] };
  const raw = flattenSelectOptions(option.options);
  const seenIds = new Set<string>();
  const nameCounts = new Map<string, number>();
  const deduped: { id: string; name: string }[] = [];
  for (const item of raw) {
    if (seenIds.has(item.value)) continue;
    seenIds.add(item.value);
    const name = item.name?.trim() || item.value;
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    deduped.push({ id: item.value, name });
  }
  const usedNames = new Set<string>();
  const items = deduped.map((item) => {
    if ((nameCounts.get(item.name) ?? 0) > 1 && usedNames.has(item.name)) {
      return { id: item.id, name: `${item.name} (${item.id})` };
    }
    usedNames.add(item.name);
    return item;
  });
  return {
    configId: option.id,
    ...(option.currentValue !== undefined && { current: option.currentValue }),
    items,
  };
}

/** Combines discovered model ids/names with each model's effort options. */
export function buildProviderModels(
  items: readonly { id: string; name: string }[],
  effortsByModel: ReadonlyMap<
    string,
    { efforts: readonly string[]; defaultEffort?: string }
  >,
): ProviderModel[] {
  return items.map((item) => {
    const info = effortsByModel.get(item.id);
    return {
      id: item.id,
      name: item.name,
      efforts: info?.efforts ?? [],
      ...(info?.defaultEffort !== undefined && {
        defaultEffort: info.defaultEffort,
      }),
    };
  });
}

const definedString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const definedValue = (value: unknown): unknown =>
  value === undefined || value === null ? undefined : value;

/**
 * Strips base64 image, audio, document and MCP resource blob bytes from known
 * media shapes, preserving normal tool fields and image markers for `pageOf()`.
 */
export function withoutImages(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutImages);
  if (!isRecord(value)) return value;
  const type = value["type"];
  const isMedia = type === "image" || type === "audio" || type === "document";
  const isResource =
    typeof value["mimeType"] === "string" || typeof value["uri"] === "string";
  const result: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (isMedia && key === "data" && typeof inner === "string") continue;
    if (isResource && key === "blob" && typeof inner === "string") continue;
    if (key === "source" && isRecord(inner)) {
      const isBase64Source =
        isMedia ||
        inner["type"] === "base64" ||
        typeof inner["media_type"] === "string";
      if (isBase64Source && typeof inner["data"] === "string") {
        const { data: _bytes, ...rest } = inner;
        result[key] = withoutImages(rest);
        continue;
      }
    }
    result[key] = withoutImages(inner);
  }
  return result;
}

/**
 * Merges an incremental ACP `tool_call` or `tool_call_update` into existing
 * state. Treats explicit `null` on update fields as omitted (ACP semantics)
 * and strips media bytes before retaining payloads.
 */
export function mergeToolCall(
  existing: AcpToolCall | undefined,
  update: AcpToolCallUpdate,
  toolCallId: string,
): AcpToolCall {
  const title = definedString(update.title) ?? existing?.title;
  const kind = definedString(update.kind) ?? existing?.kind;
  const status = definedString(update.status) ?? existing?.status;
  const rawInput =
    definedValue(update.rawInput) !== undefined
      ? withoutImages(update.rawInput)
      : existing?.rawInput;
  const rawOutput =
    definedValue(update.rawOutput) !== undefined
      ? withoutImages(update.rawOutput)
      : existing?.rawOutput;
  const content =
    definedValue(update.content) !== undefined
      ? withoutImages(update.content)
      : existing?.content;
  const locations =
    definedValue(update.locations) !== undefined
      ? update.locations
      : existing?.locations;
  const meta =
    definedValue(update._meta) !== undefined
      ? withoutImages(update._meta)
      : existing?._meta;
  return {
    toolCallId,
    ...(title !== undefined && { title }),
    ...(kind !== undefined && { kind }),
    ...(status !== undefined && { status }),
    ...(rawInput !== undefined && { rawInput }),
    ...(rawOutput !== undefined && { rawOutput }),
    ...(content !== undefined && { content }),
    ...(locations !== undefined && { locations }),
    ...(meta !== undefined && { _meta: meta }),
  };
}

/** Removes Antigravity's synthetic `toolSummary` field from tool arguments. */
function stripToolSummary(
  input: Record<string, unknown>,
): Record<string, unknown> {
  if (!("toolSummary" in input)) return input;
  const { toolSummary: _summary, ...rest } = input;
  return rest;
}

/** Serializes tool arguments as JSON; undefined when empty. */
function argumentsOf(
  input: Record<string, unknown> | undefined,
): string | undefined {
  if (!input) return undefined;
  const text = JSON.stringify(input);
  return text === "{}" ? undefined : text;
}

/** Extracts an MCP server + tool + sanitized arguments from proxy or direct ACP forms. */
export function unwrapMcpCall(
  call: Pick<AcpToolCall, "title" | "rawInput">,
):
  | { server: string; tool: string; input: Record<string, unknown> }
  | undefined {
  // Proxy form: `call_mcp_tool` with `{ ServerName, ToolName, Arguments }`
  if (isRecord(call.rawInput)) {
    const serverName = call.rawInput["ServerName"];
    const toolName = call.rawInput["ToolName"];
    if (typeof serverName === "string" && typeof toolName === "string") {
      const rawArgs = call.rawInput["Arguments"];
      const cleaned = isRecord(rawArgs)
        ? (withoutImages(stripToolSummary(rawArgs)) as Record<string, unknown>)
        : {};
      return { server: serverName, tool: toolName, input: cleaned };
    }
  }
  // Direct form: title `"Run mcp_<server>_<tool>"` (strict identifier chars only)
  const title = call.title ?? "";
  const direct =
    /^Run mcp_([A-Za-z0-9-]+)_([A-Za-z0-9_-]+)\??$/.exec(title) ??
    /^mcp__([A-Za-z0-9-]+)__([A-Za-z0-9_-]+)$/.exec(title);
  if (direct) {
    const server = direct[1] ?? "";
    const tool = direct[2] ?? "";
    const input = isRecord(call.rawInput)
      ? (withoutImages(stripToolSummary(call.rawInput)) as Record<
          string,
          unknown
        >)
      : {};
    return { server, tool, input };
  }
  return undefined;
}

function hasImageBlock(blocks: readonly unknown[]): boolean {
  return blocks.some((part) => isRecord(part) && part["type"] === "image");
}

/** Unwraps ACP `ToolCallContent` / `rawOutput` into `{ content }` for `pageOf()`. */
function extractResult(call: AcpToolCall): unknown {
  const blocks: unknown[] = [];
  if (Array.isArray(call.content)) {
    for (const entry of call.content) {
      if (
        isRecord(entry) &&
        entry["type"] === "content" &&
        "content" in entry
      ) {
        blocks.push(withoutImages(entry["content"]));
      } else {
        blocks.push(withoutImages(entry));
      }
    }
  }
  const rawContent =
    isRecord(call.rawOutput) && Array.isArray(call.rawOutput["content"])
      ? (withoutImages(call.rawOutput["content"]) as unknown[])
      : undefined;

  // Preserve image markers from rawOutput.content when ACP content only held text.
  if (rawContent !== undefined && rawContent.length > 0) {
    if (blocks.length === 0) {
      return {
        ...(withoutImages(call.rawOutput) as Record<string, unknown>),
        content: rawContent,
      };
    }
    if (!hasImageBlock(blocks) && hasImageBlock(rawContent)) {
      const imageMarkers = rawContent.filter(
        (part) => isRecord(part) && part["type"] === "image",
      );
      return { content: [...imageMarkers, ...blocks] };
    }
  }
  if (blocks.length > 0) {
    return { content: blocks };
  }
  if (call.rawOutput !== undefined) {
    return withoutImages(call.rawOutput);
  }
  return undefined;
}

/** Reads an exit code from `rawOutput` when present. */
function exitCodeOf(rawOutput: unknown): number | undefined {
  if (!isRecord(rawOutput)) return undefined;
  const code = rawOutput["exitCode"] ?? rawOutput["exit_code"];
  return typeof code === "number" ? code : undefined;
}

/** Extracts a command string from execute `rawInput`. */
function commandOf(rawInput: unknown): string | undefined {
  if (!isRecord(rawInput)) return undefined;
  const value =
    rawInput["command"] ?? rawInput["CommandLine"] ?? rawInput["cmd"];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** Extracts a file path from `rawInput` or `locations`. */
function pathOf(call: AcpToolCall): string | undefined {
  if (isRecord(call.rawInput)) {
    for (const key of [
      "path",
      "file_path",
      "Path",
      "TargetFile",
      "AbsolutePath",
    ]) {
      const value = call.rawInput[key];
      if (typeof value === "string" && value !== "") return value;
    }
  }
  if (Array.isArray(call.locations)) {
    const first: unknown = call.locations[0];
    if (isRecord(first) && typeof first["path"] === "string") {
      return first["path"];
    }
  }
  return undefined;
}

/** Maps a merged ACP tool call to a Rufi `step` event. */
export function stepOf(turn: string, call: AcpToolCall): Step {
  const exitCode = exitCodeOf(call.rawOutput);
  let status: "running" | "done" | "failed";
  if (call.status === "failed" || call.status === "cancelled") {
    status = "failed";
  } else if (call.status === "completed") {
    status =
      call.kind === "execute" && exitCode !== undefined && exitCode !== 0
        ? "failed"
        : "done";
  } else {
    status = "running";
  }

  const result = extractResult(call);
  const mcp = unwrapMcpCall(call);
  if (mcp) {
    const detail = argumentsOf(mcp.input);
    return {
      type: "step",
      turn,
      item: call.toolCallId,
      kind: "tool",
      title: `${mcp.server}.${mcp.tool}`,
      ...(detail !== undefined && { detail }),
      status,
      payload: {
        use: { name: mcp.tool, input: mcp.input },
        ...(result !== undefined && { result }),
      },
    };
  }

  const rawInput = isRecord(call.rawInput)
    ? (withoutImages(stripToolSummary(call.rawInput)) as Record<
        string,
        unknown
      >)
    : undefined;

  let kind: StepKind = "other";
  let title = call.title ?? call.kind ?? "tool";
  let detail: string | undefined;

  if (call.kind === "execute") {
    kind = "command";
    title = commandOf(call.rawInput) ?? title;
    if (exitCode !== undefined && exitCode !== 0) {
      detail = `exit ${String(exitCode)}`;
    }
  } else if (
    call.kind === "edit" ||
    call.kind === "delete" ||
    call.kind === "move"
  ) {
    kind = "file_change";
    detail = pathOf(call) ?? argumentsOf(rawInput);
  } else if (call.kind === "fetch") {
    kind = "web_search";
    const url = isRecord(call.rawInput) ? call.rawInput["url"] : undefined;
    detail = typeof url === "string" ? url : argumentsOf(rawInput);
  } else if (call.kind === "search") {
    const query = isRecord(call.rawInput) ? call.rawInput["query"] : undefined;
    const isWeb =
      typeof query === "string" &&
      (title.toLowerCase().includes("web") ||
        !isRecord(call.rawInput) ||
        !("SearchPath" in call.rawInput || "path" in call.rawInput));
    kind = isWeb ? "web_search" : "other";
    detail =
      typeof query === "string"
        ? query
        : (pathOf(call) ?? argumentsOf(rawInput));
  } else if (
    call.kind === "sub_agent" ||
    title.toLowerCase().includes("subagent")
  ) {
    kind = "sub_agent";
    detail = argumentsOf(rawInput);
  } else {
    detail = pathOf(call) ?? argumentsOf(rawInput);
  }

  return {
    type: "step",
    turn,
    item: call.toolCallId,
    kind,
    title,
    ...(detail !== undefined && { detail }),
    status,
    payload: {
      use: {
        name: call.title ?? call.kind ?? "tool",
        ...(rawInput !== undefined && { input: rawInput }),
      },
      ...(result !== undefined && { result }),
    },
  };
}

/**
 * Gemini per-turn token accounting: Antigravity's `inputTokens` excludes
 * `cachedReadTokens`, so total input read is `inputTokens + cachedReadTokens`.
 */
export function turnUsageOf(
  turn: string,
  usage: AcpPromptUsage,
): Extract<ProviderEvent, { type: "turnUsage" }> {
  const cachedRead = Math.max(0, usage.cachedReadTokens ?? 0);
  const input = Math.max(0, usage.inputTokens ?? 0) + cachedRead;
  const cached = Math.min(cachedRead, input);
  const output = Math.max(0, usage.outputTokens ?? 0);
  return {
    type: "turnUsage",
    turn,
    input,
    cached,
    output,
    payload: usage,
  };
}

const USAGE_MINUTES: Record<string, number> = {
  "5h": 300,
  weekly: 10_080,
};

/** Maps `agy usage --json` output into Rufi's `UsageWindow[]`. */
export function usageWindowsOf(raw: unknown): UsageWindow[] {
  if (!isRecord(raw)) return [];
  const command = raw["command"];
  if (!isRecord(command)) return [];
  const data = command["data"];
  if (!isRecord(data)) return [];
  const groups = data["groups"];
  if (!Array.isArray(groups)) return [];

  const windows: UsageWindow[] = [];
  for (const group of groups) {
    if (!isRecord(group) || !Array.isArray(group["buckets"])) continue;
    for (const bucket of group["buckets"]) {
      if (!isRecord(bucket)) continue;
      const remaining = bucket["remaining_fraction"];
      if (typeof remaining !== "number" || !Number.isFinite(remaining)) {
        continue;
      }
      const clamped = Math.min(100, Math.max(0, (1 - remaining) * 100));
      const usedPercent = Math.round(clamped * 100) / 100;
      const windowName = bucket["window"];
      const minutes =
        typeof windowName === "string" ? USAGE_MINUTES[windowName] : undefined;
      const resetRaw = bucket["reset_time"];
      let resetsAt: string | undefined;
      if (typeof resetRaw === "string" && resetRaw !== "") {
        const parsed = new Date(resetRaw);
        // Epoch 0 (`1970-01-01T00:00:00Z`) means an untouched quota window.
        if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > 0) {
          resetsAt = parsed.toISOString();
        }
      }
      windows.push({
        ...(minutes !== undefined && { minutes }),
        usedPercent,
        ...(resetsAt !== undefined && { resetsAt }),
      });
    }
  }
  return windows;
}

const QUOTA_EXHAUSTED =
  /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b|\bQUOTA_EXHAUSTED\b/;
const INVALID_THINKING_SIGNATURE =
  /\bmessages\.\d+\.content\.\d+(?:\.thinking\.signature: Field required|: Invalid `signature` in `thinking` block)|\bINVALID_THINKING_SIGNATURE\b/;
const RESET_TIMESTAMP =
  /\b(?:quotaResetTimeStamp|resetTime)"?\s*:\s*"?([^\s\]",}]+)/;
const RESET_DELAY =
  /\bquotaResetDelay"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]",}]|$)/;
const RETRY_DELAY =
  /\bretryDelay"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]",}]|$)/;
const RESETS_IN =
  /\bResets in ((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?!\w|\.\d)/;
const GO_DURATION_PART = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)/g;
const GO_DURATION_UNIT_MS: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  μs: 1e-3,
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

/** Parses a Go duration like `"1h2m3s"`, `"500ms"`, `"45s"` into milliseconds. */
function parseGoDurationMs(raw: string): number | undefined {
  let totalMs = 0;
  let matched = false;
  for (const match of raw.matchAll(GO_DURATION_PART)) {
    const amount = Number(match[1]);
    const unit = match[2] ?? "";
    const factor = GO_DURATION_UNIT_MS[unit];
    if (!Number.isFinite(amount) || factor === undefined) continue;
    matched = true;
    totalMs += amount * factor;
  }
  return matched && totalMs > 0 ? totalMs : undefined;
}

/** Extracts a quota reset timestamp (not a plain rate-limit retryDelay). */
function extractQuotaResetAt(payload: string, now: number): string | undefined {
  const ts = RESET_TIMESTAMP.exec(payload)?.[1];
  if (ts !== undefined) {
    const parsed = new Date(ts);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > 0) {
      return parsed.toISOString();
    }
  }
  const delay = RESET_DELAY.exec(payload)?.[1] ?? RESETS_IN.exec(payload)?.[1];
  if (delay !== undefined) {
    const ms = parseGoDurationMs(delay);
    if (ms !== undefined) return new Date(now + ms).toISOString();
  }
  return undefined;
}

/** Extracts an optional retryDelay ISO timestamp when only RetryInfo is present. */
function extractRetryAt(payload: string, now: number): string | undefined {
  const delay = RETRY_DELAY.exec(payload)?.[1];
  if (delay === undefined) return undefined;
  const ms = parseGoDurationMs(delay);
  return ms !== undefined ? new Date(now + ms).toISOString() : undefined;
}

/** Extracts a concise human-readable message from a step_type=17 payload. */
function extractErrorText(payload: string): string {
  const trimmed = payload.trim();
  const fallback =
    trimmed.length > 400 ? `${trimmed.slice(0, 400)}...` : trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return fallback;
  }
  if (isRecord(parsed)) {
    const candidates = [
      parsed["userErrorMessage"],
      parsed["shortError"],
      parsed["message"],
      isRecord(parsed["error"])
        ? parsed["error"]["userErrorMessage"]
        : undefined,
      isRecord(parsed["error"]) ? parsed["error"]["shortError"] : undefined,
      isRecord(parsed["error"]) ? parsed["error"]["message"] : undefined,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim() !== "") {
        return candidate.trim();
      }
    }
  }
  return fallback;
}

/**
 * Classifies an Antigravity `step_type = 17` (`CORTEX_STEP_TYPE_ERROR_MESSAGE`)
 * payload captured from `conversations/<sessionId>.db` after `session/prompt`.
 */
export function classifySilentError(
  payload: string,
  now = Date.now(),
): SilentError | undefined {
  if (payload.trim() === "") return undefined;
  const text = extractErrorText(payload);
  const quotaReset = extractQuotaResetAt(payload, now);

  if (INVALID_THINKING_SIGNATURE.test(payload)) {
    return {
      reason: "other",
      text: "Antigravity's saved conversation can no longer be sent to the model.",
      poisoned: true,
    };
  }
  if (
    payload.includes("VALIDATION_REQUIRED") ||
    payload.includes("UNAUTHENTICATED") ||
    payload.includes("AUTH_REQUIRED")
  ) {
    return {
      reason: "signed_out",
      text: text || "Antigravity requires sign-in or account validation.",
    };
  }
  if (QUOTA_EXHAUSTED.test(payload)) {
    const resetsAt = quotaReset ?? extractRetryAt(payload, now);
    return {
      reason: "usage_limit",
      text: text || "Antigravity usage limit reached.",
      ...(resetsAt !== undefined && { resetsAt }),
    };
  }
  if (payload.includes("RESOURCE_EXHAUSTED") || /\b429\b/.test(payload)) {
    if (quotaReset !== undefined) {
      return {
        reason: "usage_limit",
        text: text || "Antigravity usage limit reached.",
        resetsAt: quotaReset,
      };
    }
    return {
      reason: "rate_limit",
      text: text || "Antigravity rate limit reached.",
    };
  }
  if (
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|UNAVAILABLE|network/i.test(
      payload,
    )
  ) {
    return {
      reason: "connection",
      text: text || "Could not reach Antigravity.",
    };
  }
  return {
    reason: "other",
    text: text || "Antigravity reported an error.",
  };
}
