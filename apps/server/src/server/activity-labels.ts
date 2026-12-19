// Canonical server-side Activity step labels and internal plumbing filter.
// Owns the single tool-name -> human-readable phrase table, optional AI-supplied
// `summary` overrides on read/analysis tools, and strict internal-plumbing
// classification (ToolSearch, bundled SKILL.md reads, and internal MCP tool
// schema JSONs) without falsely hiding user workspace files like
// `work/glucose-schema.json`.

export const ACTIVITY_SUMMARY_MAX_CHARS = 60;

type StepState = "running" | "failed" | "stopped" | "done";

export interface StepPhrases {
  readonly running: string;
  readonly done: string;
  readonly failed: string;
  readonly stopped: string;
}

const phrases = (
  running: string,
  done: string,
  failed: string,
  stopped = `Stopped · ${running}`,
): StepPhrases => ({ running, done, failed, stopped });

function stateOf(status: string | null | undefined): StepState {
  const value = status?.toLowerCase() ?? "";
  if (value === "running" || value === "failed" || value === "stopped") {
    return value;
  }
  return "done";
}

/**
 * Canonical plain-English labels for every Rufi MCP tool (1:1 with `TOOLS` in
 * `core/tools/tools.ts`, vendor-neutral for health devices).
 */
export const TOOL_LABELS: Readonly<Record<string, StepPhrases>> = {
  get_overview: phrases(
    "Checking health record",
    "Checked health record",
    "Couldn't check health record",
  ),
  get_records: phrases(
    "Checking health record",
    "Checked health record",
    "Couldn't check health record",
  ),
  get_documents: phrases(
    "Checking documents",
    "Checked documents",
    "Couldn't check documents",
  ),
  read_chat: phrases(
    "Checking chat history",
    "Checked chat history",
    "Couldn't check chat history",
  ),
  save_changes: phrases(
    "Updating health record",
    "Updated health record",
    "Couldn't update health record",
  ),
  dismiss_items: phrases(
    "Dismissing draft items",
    "Dismissed draft items",
    "Couldn't dismiss draft items",
  ),
  sort_documents: phrases(
    "Sorting documents",
    "Sorted documents",
    "Couldn't sort documents",
  ),
  save_reading: phrases(
    "Saving document reading",
    "Saved document reading",
    "Couldn't save document reading",
  ),
  create_brief: phrases(
    "Creating visit brief",
    "Created visit brief",
    "Couldn't create visit brief",
  ),
  ask: phrases(
    "Asking a question",
    "Asked a question",
    "Couldn't ask a question",
  ),
  read_doses: phrases(
    "Checking medicine doses",
    "Checked medicine doses",
    "Couldn't check medicine doses",
  ),
  log_dose: phrases(
    "Logging medicine dose",
    "Logged medicine dose",
    "Couldn't log medicine dose",
  ),
  get_device_trends: phrases(
    "Checking health device trends",
    "Checked health device trends",
    "Couldn't check health device trends",
  ),
  get_device_window: phrases(
    "Checking health device details",
    "Checked health device details",
    "Couldn't check health device details",
  ),
  get_device_readings: phrases(
    "Checking health device readings",
    "Checked health device readings",
    "Couldn't check health device readings",
  ),
  query_health_data: phrases(
    "Querying health data",
    "Queried health data",
    "Couldn't query health data",
  ),
  get_home: phrases(
    "Checking Focus layout",
    "Checked Focus layout",
    "Couldn't check Focus layout",
  ),
  propose_home: phrases(
    "Drafting Focus layout",
    "Drafted Focus layout",
    "Couldn't draft Focus layout",
  ),
  show_face: phrases(
    "Showing expression",
    "Showed expression",
    "Couldn't show expression",
  ),
  start_agent: phrases(
    "Starting helper",
    "Started helper",
    "Couldn't start helper",
  ),
  agent_status: phrases(
    "Checking helper",
    "Checked helper",
    "Couldn't check helper",
  ),
  send_agent: phrases(
    "Messaging helper",
    "Messaged helper",
    "Couldn't message helper",
  ),
  read_agent: phrases(
    "Checking helper",
    "Checked helper",
    "Couldn't check helper",
  ),
  stop_agent: phrases(
    "Stopping helper",
    "Stopped helper",
    "Couldn't stop helper",
  ),
  waiting_messages: phrases(
    "Checking waiting messages",
    "Checked waiting messages",
    "Couldn't check waiting messages",
  ),
  set_agent_model: phrases(
    "Switching model",
    "Switched model",
    "Couldn't switch model",
  ),
  usage: phrases("Checking usage", "Checked usage", "Couldn't check usage"),
};

/**
 * Trims, collapses whitespace/control chars to a single line, and caps an
 * AI-supplied activity `summary` to 60 characters.
 */
export function sanitizeActivitySummary(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw
    // oxlint-disable-next-line no-control-regex -- intentionally strips ASCII control chars from AI labels
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean === "") return undefined;
  if (clean.length <= ACTIVITY_SUMMARY_MAX_CHARS) return clean;
  return `${clean.slice(0, ACTIVITY_SUMMARY_MAX_CHARS - 1).trimEnd()}…`;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseJsonRecord(text: string): Record<string, unknown> | undefined {
  if (!text.trimStart().startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Extracts an optional AI-supplied `summary` from tool call arguments. */
export function extractActivitySummary(
  detail: string | null | undefined,
  payload?: unknown,
): string | undefined {
  if (typeof detail === "string") {
    const parsed = parseJsonRecord(detail);
    if (parsed !== undefined) {
      const found = sanitizeActivitySummary(parsed["summary"]);
      if (found !== undefined) return found;
    }
  }
  if (isRecord(payload)) {
    const args = payload["arguments"];
    if (isRecord(args)) {
      const found = sanitizeActivitySummary(args["summary"]);
      if (found !== undefined) return found;
    }
    const use = payload["use"];
    if (isRecord(use) && isRecord(use["input"])) {
      const found = sanitizeActivitySummary(use["input"]["summary"]);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/**
 * Extracts an exact Rufi tool slug (`rufi.<name>`, `mcp__rufi__<name>`, or bare
 * `<name>`) only when the input is a single structured tool identifier.
 */
function exactRufiToolName(raw: string): string | undefined {
  if (raw === "" || /\s/.test(raw) || raw.includes("/")) return undefined;
  const lower = raw.toLowerCase();
  let bare: string;
  if (lower.startsWith("rufi.")) {
    bare = lower.slice("rufi.".length);
  } else if (lower.startsWith("mcp__rufi__")) {
    bare = lower.slice("mcp__rufi__".length);
  } else if (!lower.includes(".")) {
    bare = lower;
  } else {
    return undefined;
  }
  return bare === "" || bare.includes(".") ? undefined : bare;
}

function looksLikeToolSlug(raw: string): boolean {
  return (
    raw !== "" &&
    !/\s/.test(raw) &&
    !raw.includes("/") &&
    (raw.includes(".") || raw.includes("_"))
  );
}

function humanizedToolLabel(raw: string, state: StepState): string | undefined {
  if (!looksLikeToolSlug(raw)) return undefined;
  let bare: string;
  if (raw.toLowerCase().startsWith("mcp__")) {
    const second = raw.indexOf("__", 5);
    bare = second === -1 ? raw : raw.slice(second + 2);
  } else {
    bare = raw.split(".").at(-1) ?? raw;
  }
  const words = bare.replaceAll("_", " ").trim();
  if (words === "") return undefined;
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  switch (state) {
    case "running":
      return `Running ${words.toLowerCase()}`;
    case "done":
      return title;
    case "failed":
      return `${title} failed`;
    case "stopped":
      return `${title} stopped`;
  }
}

function fallbackLabel(base: string, state: StepState): string {
  if (state === "failed") return `${base} (failed)`;
  if (state === "stopped") return `${base} (stopped)`;
  return base;
}

const PATH_KEYS = [
  "file_path",
  "path",
  "Path",
  "TargetFile",
  "AbsolutePath",
] as const;

function normalizePath(raw: string): string {
  return raw
    .trim()
    .replace(/^['"`]+|['"`]+$/g, "")
    .replaceAll("\\", "/");
}

function pathsFromInput(input: Record<string, unknown>): string[] {
  const found: string[] = [];
  for (const key of PATH_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") {
      found.push(normalizePath(value));
    }
  }
  return found;
}

function candidatePaths(step: {
  title?: string | null | undefined;
  detail?: string | null | undefined;
  payload?: unknown;
}): string[] {
  const paths: string[] = [];
  const title = (step.title ?? "").trim();
  const lower = title.toLowerCase();
  if (lower.startsWith("file ")) {
    paths.push(normalizePath(title.slice("file ".length)));
  } else if (lower.startsWith("read ")) {
    paths.push(normalizePath(title.slice("read ".length)));
  } else if (title.includes("/")) {
    paths.push(normalizePath(title));
  }
  const detail = step.detail?.trim();
  if (detail !== undefined && detail !== "") {
    const parsed = parseJsonRecord(detail);
    if (parsed !== undefined) paths.push(...pathsFromInput(parsed));
    else if (!detail.startsWith("{")) paths.push(normalizePath(detail));
  }
  if (isRecord(step.payload)) {
    const use = step.payload["use"];
    if (isRecord(use) && isRecord(use["input"])) {
      paths.push(...pathsFromInput(use["input"]));
    }
  }
  return paths;
}

const USER_WORKSPACE_PATH = /(?:^|\/)work\//i;
const BUNDLED_SKILL_PATH = /(?:^|\/)skills\/[a-z0-9-]+\/skill\.md$/i;
const INTERNAL_MCP_SCHEMA_PATH =
  /(?:^|\/)(?:mcp\/[^/\s]+\/(?:[^/\s]+\.json|instructions\.md)|(?:antigravity(?:-[^/\s]+)?|\.rufi)\/(?:[^/\s]+\/)*(?:tools|mcp)\/[^/\s]+\.json)$/i;

/**
 * Classifies internal provider/harness plumbing (`ToolSearch`, `Skill`, reading
 * Rufi's own bundled `skills/<name>/SKILL.md` files, or reading internal MCP
 * tool schema JSONs) so it is never shown as user-facing Activity — while user
 * workspace files like `work/glucose-schema.json` are NEVER hidden.
 */
/** Tools that opt into AI-supplied `summary` overrides (matching `activitySummary: true`). */
const SUMMARY_OPTED_IN_TOOLS: ReadonlySet<string> = new Set([
  "get_overview",
  "get_records",
  "get_documents",
  "read_chat",
  "read_doses",
  "get_device_trends",
  "get_device_window",
  "get_device_readings",
  "query_health_data",
]);

export function isInternalPlumbingStep(step: {
  kind?: string | null | undefined;
  title?: string | null | undefined;
  detail?: string | null | undefined;
  payload?: unknown;
}): boolean {
  const title = (step.title ?? "").trim();
  const lower = title.toLowerCase();
  if (
    (step.kind === undefined ||
      step.kind === null ||
      step.kind === "other" ||
      step.kind === "tool") &&
    (lower === "toolsearch" || lower === "tool_search" || lower === "skill")
  ) {
    return true;
  }
  if (step.kind !== undefined && step.kind !== null && step.kind !== "other") {
    return false;
  }
  for (const path of candidatePaths(step)) {
    if (path === "" || USER_WORKSPACE_PATH.test(path)) continue;
    if (BUNDLED_SKILL_PATH.test(path) || INTERNAL_MCP_SCHEMA_PATH.test(path)) {
      return true;
    }
  }
  return false;
}

/**
 * Produces the canonical plain-English Activity label for a step, preferring a
 * sanitized AI-supplied `summary` on Rufi tool calls when provided.
 */
export function formatActivityLabel(step: {
  kind: string | null | undefined;
  title: string | null | undefined;
  detail?: string | null | undefined;
  status: string | null | undefined;
  payload?: unknown;
}): string {
  const trimmed = (step.title ?? "").trim();
  const state = stateOf(step.status);

  switch (step.kind) {
    case "note":
      return trimmed;

    case "tool": {
      const name = exactRufiToolName(trimmed);
      if (name !== undefined && name in TOOL_LABELS) {
        const summary = SUMMARY_OPTED_IN_TOOLS.has(name)
          ? extractActivitySummary(step.detail, step.payload)
          : undefined;
        if (summary !== undefined) {
          switch (state) {
            case "running":
            case "done":
              return summary;
            case "failed":
              return `${summary} (failed)`;
            case "stopped":
              return `Stopped · ${summary}`;
          }
        }
        const known = TOOL_LABELS[name];
        if (known !== undefined) return known[state];
      }
      const humanized = humanizedToolLabel(trimmed, state);
      if (humanized !== undefined) return humanized;
      return fallbackLabel(trimmed, state);
    }

    case "command":
      return phrases(
        "Running analysis",
        "Ran analysis",
        "Analysis failed",
        "Analysis stopped",
      )[state];

    case "web_search":
      if (trimmed === "") {
        return phrases(
          "Searching the web",
          "Searched the web",
          "Web search failed",
          "Web search stopped",
        )[state];
      }
      return phrases(
        `Searching: ${trimmed}`,
        `Searched: ${trimmed}`,
        `Search failed: ${trimmed}`,
        `Search stopped: ${trimmed}`,
      )[state];

    case "file_change":
      return phrases(
        "Updating files",
        "Updated files",
        "Couldn't update files",
        "Stopped updating files",
      )[state];

    case "sub_agent":
      return phrases(
        "Running helper",
        "Helper finished",
        "Helper failed",
        "Helper stopped",
      )[state];

    case "compaction":
      return phrases(
        "Compacting chat history",
        "Compacted chat history",
        "Couldn't compact chat history",
        "Stopped compacting chat history",
      )[state];

    case "picture":
      return phrases(
        "Creating image",
        "Created image",
        "Couldn't create image",
        "Stopped creating image",
      )[state];

    case "reading":
    case "other":
    case null:
    case undefined: {
      const lower = trimmed.toLowerCase();
      if (
        lower.startsWith("file ") ||
        lower.startsWith("read ") ||
        lower === "read" ||
        lower.startsWith("../") ||
        lower.startsWith("./") ||
        lower.startsWith("/")
      ) {
        return phrases("Reading file", "Read file", "Couldn't read file")[
          state
        ];
      }
      return fallbackLabel(trimmed, state);
    }
    default:
      return fallbackLabel(trimmed, state);
  }
}
