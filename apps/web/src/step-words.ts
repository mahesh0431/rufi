// Activity step display helpers for the web chat surface, matching
// apps/ios/Rufi/ChatWords.swift. The server formats labels and filters internal
// plumbing (apps/server/src/server/activity-labels.ts); this module prefers
// server-provided labels directly and keeps a compact legacy fallback only for
// older transcript rows saved before server-side labeling.
import type { Entry } from "@rufi/contracts";

type StepState = "running" | "failed" | "stopped" | "done";
type PhraseTuple = readonly [running: string, done: string, failed: string];

function stateOf(status: string | null | undefined): StepState {
  const value = status?.toLowerCase() ?? "";
  if (value === "running" || value === "failed" || value === "stopped") {
    return value;
  }
  return "done";
}

function pickPhrase(
  [running, done, failed]: PhraseTuple,
  state: StepState,
  stopped = `Stopped · ${running}`,
): string {
  switch (state) {
    case "running":
      return running;
    case "done":
      return done;
    case "failed":
      return failed;
    case "stopped":
      return stopped;
  }
}

/** Compact legacy fallback for older rows saved with raw Rufi tool slugs. */
const LEGACY_CHECK: Readonly<Record<string, string>> = {
  get_device_trends: "health device trends",
  get_device_window: "health device details",
  get_device_readings: "health device readings",
  get_overview: "health record",
  get_records: "health record",
  get_documents: "documents",
  read_chat: "chat history",
  read_doses: "medicine doses",
  agent_status: "helper",
  read_agent: "helper",
  waiting_messages: "waiting messages",
  usage: "usage",
};

const LEGACY_ACTION: Readonly<
  Record<string, readonly [string, string, string, string]>
> = {
  query_health_data: ["Querying", "Queried", "query", "health data"],
  log_dose: ["Logging", "Logged", "log", "medicine dose"],
  save_changes: ["Updating", "Updated", "update", "health record"],
  save_reading: ["Saving", "Saved", "save", "document reading"],
  sort_documents: ["Sorting", "Sorted", "sort", "documents"],
  dismiss_items: ["Dismissing", "Dismissed", "dismiss", "draft items"],
  create_brief: ["Creating", "Created", "create", "visit brief"],
  show_face: ["Showing", "Showed", "show", "expression"],
  ask: ["Asking", "Asked", "ask", "a question"],
  start_agent: ["Starting", "Started", "start", "helper"],
  send_agent: ["Messaging", "Messaged", "message", "helper"],
  stop_agent: ["Stopping", "Stopped", "stop", "helper"],
  set_agent_model: ["Switching", "Switched", "switch", "model"],
};

function legacyToolLabel(name: string, state: StepState): string | undefined {
  const checked = LEGACY_CHECK[name];
  if (checked !== undefined) {
    return pickPhrase(
      [
        `Checking ${checked}`,
        `Checked ${checked}`,
        `Couldn't check ${checked}`,
      ],
      state,
    );
  }
  const action = LEGACY_ACTION[name];
  if (action !== undefined) {
    const [ing, ed, verb, noun] = action;
    return pickPhrase(
      [`${ing} ${noun}`, `${ed} ${noun}`, `Couldn't ${verb} ${noun}`],
      state,
    );
  }
  return undefined;
}

function exactRufiToolName(raw: string): string | undefined {
  if (raw === "" || /\s/.test(raw) || raw.includes("/")) return undefined;
  const lower = raw.toLowerCase();
  const bare = lower.startsWith("rufi.")
    ? lower.slice(5)
    : lower.startsWith("mcp__rufi__")
      ? lower.slice(11)
      : !lower.includes(".")
        ? lower
        : "";
  return bare === "" || bare.includes(".") ? undefined : bare;
}

function humanizedToolSlug(raw: string, state: StepState): string | undefined {
  if (
    raw === "" ||
    /\s/.test(raw) ||
    raw.includes("/") ||
    !(raw.includes(".") || raw.includes("_"))
  ) {
    return undefined;
  }
  const bare = raw.toLowerCase().startsWith("mcp__")
    ? raw.slice(raw.indexOf("__", 5) === -1 ? 0 : raw.indexOf("__", 5) + 2)
    : (raw.split(".").at(-1) ?? raw);
  const words = bare.replaceAll("_", " ").trim();
  if (words === "") return undefined;
  const title = words.charAt(0).toUpperCase() + words.slice(1);
  return pickPhrase(
    [`Running ${words.toLowerCase()}`, title, `${title} failed`],
    state,
    `${title} stopped`,
  );
}

const USER_WORKSPACE_PATH = /(?:^|\/)work\//i;
const BUNDLED_SKILL_PATH = /(?:^|\/)skills\/[a-z0-9-]+\/skill\.md$/i;
const INTERNAL_MCP_SCHEMA_PATH =
  /(?:^|\/)(?:mcp\/[^/\s]+\/(?:[^/\s]+\.json|instructions\.md)|(?:antigravity(?:-[^/\s]+)?|\.rufi)\/(?:[^/\s]+\/)*(?:tools|mcp)\/[^/\s]+\.json)$/i;

function candidatePaths(text: string, detail: string | null): string[] {
  const paths: string[] = [];
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("file ") || lower.startsWith("read ")) {
    paths.push(trimmed.slice(5).trim());
  } else if (trimmed.includes("/")) {
    paths.push(trimmed);
  }
  if (detail !== null && detail.trim() !== "") paths.push(detail.trim());
  return paths.map((p) =>
    p.replace(/^['"`]+|['"`]+$/g, "").replaceAll("\\", "/"),
  );
}

/**
 * Legacy fallback filter for older rows saved before server-side filtering:
 * hides ToolSearch, Skill, bundled SKILL.md reads, and internal MCP tool schema
 * JSONs while never hiding user workspace files like `work/glucose-schema.json`.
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
  const lower = entry.text.trim().toLowerCase();
  if (lower === "toolsearch" || lower === "tool_search" || lower === "skill") {
    return true;
  }
  return candidatePaths(entry.text, entry.detail).some(
    (p) =>
      !USER_WORKSPACE_PATH.test(p) &&
      (BUNDLED_SKILL_PATH.test(p) || INTERNAL_MCP_SCHEMA_PATH.test(p)),
  );
}

/**
 * Plain-English summary for an Activity step on the chat surface: prefers the
 * server-formatted label directly and falls back cleanly for legacy rows.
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
        const legacy = legacyToolLabel(name, state);
        if (legacy !== undefined) return legacy;
      }
      return humanizedToolSlug(trimmed, state) ?? trimmed;
    }
    case "command":
      return pickPhrase(
        ["Running analysis", "Ran analysis", "Analysis failed"],
        state,
        "Analysis stopped",
      );
    case "web_search":
      if (trimmed === "") {
        return pickPhrase(
          ["Searching the web", "Searched the web", "Web search failed"],
          state,
          "Web search stopped",
        );
      }
      if (
        /^(?:Search(?:ing|ed| failed| stopped):|Web search\b)/.test(trimmed)
      ) {
        return trimmed;
      }
      return pickPhrase(
        [
          `Searching: ${trimmed}`,
          `Searched: ${trimmed}`,
          `Search failed: ${trimmed}`,
        ],
        state,
        `Search stopped: ${trimmed}`,
      );
    case "file_change":
      return pickPhrase(
        ["Updating files", "Updated files", "Couldn't update files"],
        state,
        "Stopped updating files",
      );
    case "sub_agent":
      return pickPhrase(
        ["Running helper", "Helper finished", "Helper failed"],
        state,
        "Helper stopped",
      );
    case "compaction":
      return pickPhrase(
        [
          "Compacting chat history",
          "Compacted chat history",
          "Couldn't compact chat history",
        ],
        state,
        "Stopped compacting chat history",
      );
    case "picture":
      return pickPhrase(
        ["Creating image", "Created image", "Couldn't create image"],
        state,
        "Stopped creating image",
      );
    case "reading":
    case "other":
    case null: {
      const lower = trimmed.toLowerCase();
      if (lower === "toolsearch" || lower === "tool_search") {
        return pickPhrase(
          ["Checking tools", "Checked tools", "Couldn't check tools"],
          state,
        );
      }
      const paths = candidatePaths(trimmed, entry.detail);
      if (
        paths.some(
          (p) =>
            !USER_WORKSPACE_PATH.test(p) && INTERNAL_MCP_SCHEMA_PATH.test(p),
        )
      ) {
        return pickPhrase(
          ["Checking tools", "Checked tools", "Couldn't check tools"],
          state,
        );
      }
      if (
        lower === "skill" ||
        paths.some(
          (p) => !USER_WORKSPACE_PATH.test(p) && BUNDLED_SKILL_PATH.test(p),
        )
      ) {
        return pickPhrase(
          [
            "Checking instructions",
            "Checked instructions",
            "Couldn't check instructions",
          ],
          state,
        );
      }
      if (
        lower.startsWith("file ") ||
        lower.startsWith("read ") ||
        lower === "read" ||
        lower.startsWith("../") ||
        lower.startsWith("./") ||
        lower.startsWith("/")
      ) {
        return pickPhrase(
          ["Reading file", "Read file", "Couldn't read file"],
          state,
        );
      }
      return trimmed;
    }
  }
}
