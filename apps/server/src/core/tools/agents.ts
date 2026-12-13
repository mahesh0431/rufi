// Rufi's agent tools: an agent starts agents of its own, sees how the ones
// below it are, writes to one or to the agent that started it, reads the
// conversation of any agent in its chat, stops one below it or itself,
// with or without everything under it, manages what waits for it and for
// the agents below it, and moves an agent below it to another of Rufi's
// four models, which their schema names. Rufi's chat does them in the agent
// system (server/sub-agents.ts); a sub-agent gets the tools of the agent
// that starts it.
import { Effort, ModelId } from "@rufi/contracts";
import { Schema } from "effect";
import { HandOffInput } from "../documents/jobs.ts";
import { defineTool, NoInput, Refusal } from "./registry.ts";

export const StartAgentInput = Schema.Struct({
  title: Schema.String.annotate({
    description: 'Short label (e.g. "Reading report.pdf").',
  }).check(Schema.isMinLength(1)),
  task: Schema.String.annotate({
    description: "Complete first message.",
  }).check(Schema.isMinLength(1)),
  role: Schema.optionalKey(
    Schema.Literals(["general", "reader", "researcher"]).annotate({
      description:
        'Tool scope: "reader" (document reading), "researcher" (read-only lookup), or "general" (default).',
    }),
  ),
  model: Schema.optionalKey(ModelId),
  effort: Schema.optionalKey(Effort),
  documents: Schema.optionalKey(HandOffInput),
});
export type StartAgentInput = typeof StartAgentInput.Type;

export const SetAgentModelInput = Schema.Struct({
  agent: Schema.String.annotate({ description: "Child agent id." }).check(
    Schema.isMinLength(1),
  ),
  model: ModelId,
  effort: Schema.optionalKey(Effort),
});
export type SetAgentModelInput = typeof SetAgentModelInput.Type;

export const AgentStatusInput = Schema.Struct({
  agents: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Agent ids; omit for all below you.",
    }),
  ),
});
export type AgentStatusInput = typeof AgentStatusInput.Type;

export const SendAgentInput = Schema.Struct({
  to: Schema.String.annotate({
    description: 'Child agent id, or "parent".',
  }).check(Schema.isMinLength(1)),
  text: Schema.String.annotate({
    description: "Complete message text.",
  }).check(Schema.isMinLength(1)),
  kind: Schema.optionalKey(
    Schema.Literals(["steer", "queue"]).annotate({
      description: "steer (default, ASAP) or queue (after current turn).",
    }),
  ),
  documents: Schema.optionalKey(HandOffInput),
  asks: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: 'true when asking "parent" and waiting for its reply.',
    }),
  ),
});
export type SendAgentInput = typeof SendAgentInput.Type;

export const ReadAgentInput = Schema.Struct({
  agent: Schema.String.annotate({
    description: 'Agent id in this chat, or "self".',
  }).check(Schema.isMinLength(1)),
  before: Schema.optionalKey(
    Schema.String.annotate({ description: "`earlier` cursor." }),
  ),
});
export type ReadAgentInput = typeof ReadAgentInput.Type;

export const StopAgentInput = Schema.Struct({
  agent: Schema.String.annotate({
    description: 'Child agent id, or "self".',
  }).check(Schema.isMinLength(1)),
  with_children: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "true to stop descendants too and drop their waiting queue.",
    }),
  ),
});
export type StopAgentInput = typeof StopAgentInput.Type;

export const WaitingMessagesInput = Schema.Struct({
  action: Schema.Literals(["list", "edit", "remove", "reorder", "steer"]),
  id: Schema.optionalKey(
    Schema.String.annotate({
      description: "Message id (for edit, remove, steer).",
    }),
  ),
  text: Schema.optionalKey(
    Schema.String.annotate({ description: "New text (for edit)." }).check(
      Schema.isMinLength(1),
    ),
  ),
  ids: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description: "Ordered message ids of one queue (for reorder).",
    }),
  ),
});
export type WaitingMessagesInput = typeof WaitingMessagesInput.Type;

const outside = () =>
  new Refusal("Agents can be started only by an agent in Rufi's chat.");

export const startAgent = defineTool({
  name: "start_agent",
  description:
    'Starts a background sub-agent (runs immediately on your model/effort unless specified; refuses signed-out providers). Use `role: "reader"` for document readers, `role: "researcher"` for read-only lookups, or omit/`"general"` for your full tools (never broader than yours). Give `documents` when handing off document reading. Returns its id; its result comes back automatically when its turn ends (and `agent_status` / `read_agent` inspect it when available).',
  input: StartAgentInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [
    {
      title: "Checking the thyroid results",
      role: "researcher",
      task: "Read the user's thyroid results with get_records and say which are outside the lab's range.",
    },
    {
      title: "Reading report.pdf",
      role: "reader",
      task: "Read pages 1–4 of document 01a12345-0000-7000-8000-000000000000 with the reading-documents skill.",
      documents: [
        { id: "01a12345-0000-7000-8000-000000000000", pages: [1, 2, 3, 4] },
      ],
    },
  ],
  run: (input, { agents, callId }) => {
    if (!agents || callId === undefined) throw outside();
    return agents.start(input, callId);
  },
});

export const agentStatus = defineTool({
  name: "agent_status",
  description:
    "Returns current status (idle|running|waiting|done|stopped|failed), waiting reason (asked|signed_out), model/effort, and latest result for sub-agents below you. Non-blocking.",
  input: AgentStatusInput,
  callers: "model",
  readOnly: true,
  destructive: false,
  examples: [{}],
  run: (input, { agents }) => {
    if (!agents) throw outside();
    return agents.status(input);
  },
});

export const sendAgent = defineTool({
  name: "send_agent",
  description:
    'Sends a message to a child agent or "parent" (starts an idle agent; never refused for being busy). Pass `documents` when handing off pages. Children auto-report their final reply to their parent; to reply to a child, message its id explicitly.',
  input: SendAgentInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [
    {
      to: "parent",
      text: "Page 3 is cut off. Shall I read the rest?",
      asks: true,
    },
  ],
  run: (input, { agents, callId }) => {
    if (!agents || callId === undefined) throw outside();
    return agents.send(input, callId);
  },
});

export const readAgent = defineTool({
  name: "read_agent",
  description:
    'Reads turns of an agent in this chat (or "self"), newest page first, with inputs, steps, questions, result, and token usage. Pass `earlier` as `before` to page back.',
  input: ReadAgentInput,
  callers: "model",
  readOnly: true,
  destructive: false,
  examples: [{ agent: "self" }],
  run: (input, { agents }) => {
    if (!agents) throw outside();
    return agents.read(input);
  },
});

export const stopAgent = defineTool({
  name: "stop_agent",
  description:
    'Stops a child agent or "self" immediately (queued work continues unless `with_children:true`, which stops descendants and drops their waiting messages). Check `agent_status` for completion.',
  input: StopAgentInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [{ agent: "self", with_children: true }],
  run: (input, { agents }) => {
    if (!agents) throw outside();
    return agents.stop(input);
  },
});

export const waitingMessages = defineTool({
  name: "waiting_messages",
  description:
    "Manages queued/held messages for you and descendants: `list`, `edit` (id+text), `remove` (id), `reorder` (ids of one queue), or `steer` (id; sends ASAP and lifts holds). Always returns the updated list.",
  input: WaitingMessagesInput,
  callers: "model",
  readOnly: false,
  destructive: true,
  examples: [{ action: "list" }, { action: "steer", id: "<id from list>" }],
  run: (input, { agents }) => {
    if (!agents) throw outside();
    return agents.waiting(input);
  },
});

export const usage = defineTool({
  name: "usage",
  description:
    "Returns last-reported plan usage windows (minutes, percent used, reset time) per provider; providers with no reply yet have no windows.",
  input: NoInput,
  callers: "model",
  readOnly: true,
  destructive: false,
  examples: [{}],
  run: (_input, { agents }) => {
    if (!agents) throw outside();
    return agents.usage();
  },
});

export const setAgentModel = defineTool({
  name: "set_agent_model",
  description:
    "Changes an idle child agent's model (and optional effort) from its next turn; never your own. Switching providers starts a new conversation seeded with its last 10 turns.",
  input: SetAgentModelInput,
  callers: "model",
  readOnly: false,
  destructive: false,
  examples: [{ agent: "<id from agent_status>", model: "claude-opus-5-5" }],
  run: (input, { agents }) => {
    if (!agents) throw outside();
    return agents.setModel(input);
  },
});
