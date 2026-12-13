// Rufi's door for every agent's calls to its tools (docs/adr/0016, 0024).
// Each agent has a key of its own for this run of Rufi, given with its
// conversation each time it opens. A call belongs to the key's agent and
// goes under its running turn; while none runs, or a Stop closed it, the
// call is refused, reading tools too. Here, the one place, Rufi's id for
// the call is made (`<agent>/<conversation>/<call>`, callIdOf), for every
// provider. The call then runs with that scope to its end, also after the
// agent stopped waiting for it.
import type { McpRegistration } from "@rufi/agents/provider";
import { callIdOf } from "../core/chat/agents.ts";
import type { CallScope } from "../core/tools/tools.ts";
import type { ToolAnswer, ToolSpec } from "../core/tools/registry.ts";
import type { Log } from "../platform/logs.ts";
import type { McpKeys } from "./mcp.ts";

/** A call under its agent's running turn, with the provider's id for it. */
export type Placed = Omit<CallScope, "callId"> & { call: string };

/**
 * Tools Claude keeps loaded on turn 1 when a scope has many tools; the rest
 * are deferred behind Claude's native ToolSearch so read-only turns don't pay
 * for write, device, or sub-agent schemas up front.
 */
const EAGER_CLAUDE_TOOLS = new Set([
  "get_overview",
  "get_records",
  "get_documents",
  "read_chat",
  "ask",
]);

/** Small scopes (such as a 4-tool document reader) stay eager on Claude. */
const CLAUDE_DEFER_THRESHOLD = 6;

export function agentDoor(deps: {
  mcp: { url: () => string; keys: McpKeys };
  /** Every tool Rufi has for agents; an agent sees only its own. */
  specs: readonly ToolSpec[];
  /**
   * The agent's running turn, with whose the agent is and its tools;
   * nothing when the call is refused.
   */
  place: (agent: string, meta: unknown) => Promise<Placed | undefined>;
  /** Runs a placed call: its answer, kept as the agent gets it. */
  run: (scope: CallScope, tool: string, input: unknown) => Promise<ToolAnswer>;
  log: Log;
}) {
  /** Each agent's active key and its provider/tools policy, for this run of Rufi. */
  const keys = new Map<string, { policy: string; key: string }>();
  return {
    /** Rufi's tools for the agent's conversation: the door and its key. */
    registration: (
      agent: string,
      tools: readonly string[],
      provider?: string,
    ): McpRegistration => {
      const policy = `${provider ?? ""}:${tools.join(",")}`;
      const existing = keys.get(agent);
      if (existing?.policy === policy) {
        return { url: deps.mcp.url(), key: existing.key };
      }
      if (existing !== undefined) {
        deps.mcp.keys.revoke(existing.key);
      }
      const inlineRefs = provider === undefined || provider === "codex";
      const defer =
        provider === "claude" && tools.length > CLAUDE_DEFER_THRESHOLD
          ? new Set(tools.filter((name) => !EAGER_CLAUDE_TOOLS.has(name)))
          : undefined;
      const key = deps.mcp.keys.issue({
        tools: deps.specs.filter((spec) => tools.includes(spec.name)),
        inlineRefs,
        ...(defer !== undefined && defer.size > 0 && { defer }),
        call: async ({ tool, input, meta, signal }) => {
          const placed = await deps.place(agent, meta);
          if (!placed) {
            deps.log("mcp.refused", { reason: "no_reply" });
            return {
              ok: false,
              text: JSON.stringify({
                ok: false,
                error: "No reply is running.",
              }),
            };
          }
          const { call, ...scope } = placed;
          return deps.run(
            {
              ...scope,
              callId: callIdOf(placed.agent, placed.conversation, call),
              signal,
            },
            tool,
            input,
          );
        },
      });
      keys.set(agent, { policy, key });
      return { url: deps.mcp.url(), key };
    },
  };
}
