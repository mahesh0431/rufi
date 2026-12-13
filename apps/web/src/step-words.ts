// Plain-English labels for Activity steps on the chat surface, matching
// apps/ios/Rufi/ChatWords.swift, plus the narrow presentation filter that
// hides internal tool-schema and skill-file plumbing reads from Activity.
// Raw details stay untouched in the database and open in StepDetails on click.
import type { Entry } from "@rufi/contracts";

type StepState = "running" | "failed" | "stopped" | "done";

interface StepPhrases {
  running: string;
  done: string;
  failed: string;
  stopped: string;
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

const TOOL_LABELS: Readonly<Record<string, StepPhrases>> = {
  get_device_trends: phrases(
    "Checking Apple Health trends",
    "Checked Apple Health trends",
    "Couldn't check Apple Health trends",
  ),
  get_device_window: phrases(
    "Checking Apple Health details",
    "Checked Apple Health details",
    "Couldn't check Apple Health details",
  ),
  get_device_readings: phrases(
    "Checking Apple Health readings",
    "Checked Apple Health readings",
    "Couldn't check Apple Health readings",
  ),
  get_health_series: phrases(
    "Checking health trends",
    "Checked health trends",
    "Couldn't check health trends",
  ),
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
  search_records: phrases(
    "Checking health record",
    "Checked health record",
    "Couldn't check health record",
  ),
  get_documents: phrases(
    "Checking documents",
    "Checked documents",
    "Couldn't check documents",
  ),
  read_document: phrases(
    "Reading document",
    "Read document",
    "Couldn't read document",
  ),
  read_chat: phrases(
    "Checking chat history",
    "Checked chat history",
    "Couldn't check chat history",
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
  save_changes: phrases(
    "Updating health record",
    "Updated health record",
    "Couldn't update health record",
  ),
  save_reading: phrases(
    "Saving document reading",
    "Saved document reading",
    "Couldn't save document reading",
  ),
  sort_documents: phrases(
    "Sorting documents",
    "Sorted documents",
    "Couldn't sort documents",
  ),
  dismiss_items: phrases(
    "Dismissing draft items",
    "Dismissed draft items",
    "Couldn't dismiss draft items",
  ),
  create_brief: phrases(
    "Creating visit brief",
    "Created visit brief",
    "Couldn't create visit brief",
  ),
  show_face: phrases(
    "Showing expression",
    "Showed expression",
    "Couldn't show expression",
  ),
  ask: phrases(
    "Asking a question",
    "Asked a question",
    "Couldn't ask a question",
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
  read_agent: phrases(
    "Checking helper",
    "Checked helper",
    "Couldn't check helper",
  ),
  send_agent: phrases(
    "Messaging helper",
    "Messaged helper",
    "Couldn't message helper",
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

function humanizedToolLabel(raw: string, state: StepState): string | undefined {
  if (raw === "" || /\s/.test(raw) || raw.includes("/")) return undefined;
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

function stepLine(text: string, detail: string | null): string {
  const raw = detail === null ? text : `${text} · ${detail}`;
  return raw.replace(/\s+/g, " ").trim();
}

function fallbackLabel(base: string, state: StepState): string {
  if (state === "failed") return `${base} (failed)`;
  if (state === "stopped") return `${base} (stopped)`;
  return base;
}

/**
 * Whether an Activity step is a non-tool internal read of MCP tool schema JSONs
 * or `SKILL.md` / `/skills/` instruction files that should stay hidden from
 * user-facing Activity.
 */
export function isInternalPlumbing(
  entry: Pick<Entry, "kind" | "activity" | "text" | "detail">,
): boolean {
  if (
    entry.kind !== "activity" ||
    (entry.activity !== null && entry.activity !== "other")
  ) {
    return false;
  }
  const trimmed = entry.text.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "toolsearch" || lower === "tool_search") {
    return true;
  }
  const combined =
    entry.detail === null ? lower : `${lower} ${entry.detail.toLowerCase()}`;
  if (!(
    lower.startsWith("file ") ||
    lower.startsWith("read ") ||
    lower === "read" ||
    lower === "skill" ||
    trimmed.includes("/")
  )) {
    return false;
  }
  if (
    combined.includes(".json") &&
    (combined.includes("antigravity") ||
      combined.includes("/tools/") ||
      combined.includes("schema") ||
      combined.includes("mcp"))
  ) {
    return true;
  }
  return (
    combined.includes("skill.md") ||
    combined.includes("/skills/") ||
    lower === "skill"
  );
}

/**
 * Plain-English summary for an Activity step on the chat surface, hiding raw
 * MCP tool slugs, schema paths, and shell commands while keeping exact raw
 * details inside `StepDetails`.
 */
export function friendlyStep(
  entry: Pick<Entry, "kind" | "text" | "detail" | "activity" | "status">,
): string {
  const trimmed = entry.text.trim();
  if (entry.kind === "reply" || entry.activity === "note") return trimmed;
  const state = stateOf(entry.status);

  switch (entry.activity) {
    case "tool": {
      const name = exactRufiToolName(trimmed);
      if (name !== undefined) {
        const known = TOOL_LABELS[name];
        if (known !== undefined) return known[state];
      }
      const humanized = humanizedToolLabel(trimmed, state);
      if (humanized !== undefined) return humanized;
      return fallbackLabel(stepLine(trimmed, entry.detail), state);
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
    case null: {
      const lower = trimmed.toLowerCase();
      if (lower === "toolsearch" || lower === "tool_search") {
        return phrases(
          "Checking tools",
          "Checked tools",
          "Couldn't check tools",
        )[state];
      }
      const combined =
        entry.detail === null
          ? lower
          : `${lower} ${entry.detail.toLowerCase()}`;
      if (
        lower.startsWith("file ") ||
        lower.startsWith("read ") ||
        lower === "read" ||
        lower === "skill" ||
        trimmed.includes("/")
      ) {
        if (
          combined.includes(".json") &&
          (combined.includes("antigravity") ||
            combined.includes("/tools/") ||
            combined.includes("schema") ||
            combined.includes("mcp"))
        ) {
          return phrases(
            "Checking tools",
            "Checked tools",
            "Couldn't check tools",
          )[state];
        }
        if (
          combined.includes("skill.md") ||
          combined.includes("/skills/") ||
          lower === "skill"
        ) {
          return phrases(
            "Checking instructions",
            "Checked instructions",
            "Couldn't check instructions",
          )[state];
        }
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
      }
      return fallbackLabel(stepLine(trimmed, entry.detail), state);
    }
  }
}
