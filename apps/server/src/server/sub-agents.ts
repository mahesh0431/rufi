// What an agent does with agents (core/tools/agents.ts), in the agent
// system (docs/adr/0026). A child of the calling agent is made by the call
// that starts it, and its id is that call's, so the same call again finds
// it; it is the caller's chat's, on the caller's model and effort, with
// the caller's tools. Each turn's end goes to its parent as a done message
// (the package's). An agent sees how the agents
// below it are, writes to one or to its parent, reads the conversation of
// any agent in its chat, its own too, by pages, stops one below it or
// itself, with or without everything under it, and manages what waits for
// it and for the agents below it: the person's messages and Rufi's notes
// change in Rufi first, as the screens change them. An agent runs only on
// one of Rufi's four models whose provider is signed in: one it starts, or
// one below it moved to another while it isn't running. An agent started or
// written to with documents is handed them to read: a job opens for it
// (core/documents/jobs.ts), beside its owner when it starts.
import type { Agents, WaitingInput } from "@rufi/agents/agents";
import { modelOf, type ProviderStatus, type QueueItem } from "@rufi/contracts";
import type { chatAgents } from "../core/chat/agents.ts";
import {
  handOffsOf,
  openJobs,
  type HandOffInput,
} from "../core/documents/jobs.ts";
import type { Store } from "../core/store/database.ts";
import type { ChatQueue } from "../core/chat/queue.ts";
import { Refusal, type AgentTools } from "../core/tools/registry.ts";
import type { TurnScope } from "../core/tools/tools.ts";
import { ask } from "../core/tools/ask.ts";
import { errorCode, type Log } from "../platform/logs.ts";
import { NOT_A_MODEL, notSignedIn } from "../core/chat/models.ts";
import { ChatRefusal, type Chat } from "./chat.ts";
import type { ProviderUsage } from "./rufi-ai.ts";

/** How many turns a page of an agent's conversation holds. */
const PAGE = 10;

/**
 * Tool allowlists for scoped sub-agent roles, always intersected with the
 * parent's tools so grandchild ceilings can never escalate.
 */
const ROLE_TOOLS: Record<"reader" | "researcher", readonly string[]> = {
  reader: ["get_documents", "save_reading", "send_agent", "start_agent"],
  researcher: [
    "get_overview",
    "get_records",
    "get_documents",
    "read_chat",
    "read_doses",
    "get_device_trends",
    "get_device_window",
    "get_device_readings",
    "prepare_analysis_data",
    "send_agent",
  ],
};

/** The agent, then the agent that started it, up to its root. */
export const lineOf = (agents: Agents, id: string): string[] => {
  const line: string[] = [];
  for (
    let at = agents.get(id);
    at !== undefined && !line.includes(at.id);
    at = at.parent === null ? undefined : agents.get(at.parent)
  ) {
    line.push(at.id);
  }
  return line;
};

/**
 * Whether the agent and every agent below it have stopped working: none
 * has a turn, is running or going on, waits for the answer to a question
 * it asked, or has a message waiting that isn't held (it would start a
 * turn).
 */
export const atRest = (agents: Agents, id: string) =>
  [id, ...agents.below(id)].every((one) => {
    const found = agents.get(one);
    return (
      agents.current(one) === undefined &&
      found?.status !== "running" &&
      found?.status !== "continuing" &&
      found?.waiting !== "asked" &&
      agents.waiting(one).every((input) => input.held !== null)
    );
  });

export function subAgents(deps: {
  agents: Agents;
  kept: ReturnType<typeof chatAgents>;
  /** The record, written: the jobs a hand-off opens. */
  record: Store;
  /** The person's documents changed: their screens read them again. */
  documents?: (personId: string) => void;
  now?: () => string;
  queue: ChatQueue;
  log: Log;
  /** The chat's waiting messages, as its screens change them: Rufi first. */
  messages: () => Chat["queue"];
  /** A provider's sign-in now. */
  signIn: (provider: string) => Promise<ProviderStatus>;
  /** Each provider's usage now, as it reported it. */
  usage: () => Promise<readonly ProviderUsage[]>;
}): (scope: TurnScope) => AgentTools {
  const { agents, kept } = deps;
  const now = deps.now ?? (() => new Date().toISOString());
  /** One of the four whose provider is signed in, else refused in one line. */
  const runnable = async (model: string) => {
    const found = modelOf(model);
    if (!found) throw new Refusal(NOT_A_MODEL);
    if ((await deps.signIn(found.provider)).state !== "signed_in") {
      throw new Refusal(notSignedIn(found.provider));
    }
    return found;
  };
  return (scope) => {
    /** The agent itself or one below it, else nothing: not found. */
    const reachable = (id: string) =>
      id === scope.agent || agents.below(scope.agent).includes(id)
        ? agents.get(id)
        : undefined;
    const personId = scope.chat.personId;
    /** The documents given, checked; none when none are. */
    const handOffs = (documents: HandOffInput | undefined) =>
      documents === undefined
        ? Promise.resolve([])
        : handOffsOf(deps.record.query, personId, documents);
    return {
      start: async (
        { title, task, role, model, effort, documents },
        callId,
      ) => {
        const parent = agents.get(scope.agent);
        if (!parent) throw new Error(`No agent ${scope.agent}.`);
        // Its own or its parent's: one of the four either way.
        const on = await runnable(model ?? parent.model);
        const given = await handOffs(documents);
        // Each step again finds what it did: a crash before the owner is
        // kept leaves an agent the next start removes, its task with it.
        if (!agents.get(callId)) {
          const allowed =
            role === undefined || role === "general"
              ? undefined
              : new Set(ROLE_TOOLS[role]);
          agents.create({
            id: callId,
            parent: scope.agent,
            title,
            provider: on.provider,
            model: on.id,
            effort: effort ?? parent.effort,
            // Scoped to the role allowlist intersected with parent.tools,
            // never including ask (only Rufi AI asks the person).
            tools: parent.tools.filter(
              (name) =>
                name !== ask.name &&
                (allowed === undefined || allowed.has(name)),
            ),
            cwd: parent.cwd,
          });
        }
        agents.send(callId, {
          id: callId,
          sender: scope.agent,
          kind: "queue",
          parts: [task],
        });
        if (!(await kept.owner(callId))) {
          await kept.own(
            {
              agent: callId,
              personId,
              chatId: scope.chat.id,
              root: false,
            },
            undefined,
            (trx) =>
              openJobs(
                trx,
                personId,
                {
                  agent: callId,
                  caller: lineOf(agents, scope.agent),
                  call: callId,
                  handOffs: given,
                },
                now(),
              ),
          );
          if (given.length > 0) deps.documents?.(personId);
        }
        agents.admit(callId);
        return { agent: callId, title: agents.get(callId)?.title ?? title };
      },

      status: ({ agents: asked }) => {
        const below = agents.below(scope.agent);
        return {
          agents: (asked ?? below).map((id) => {
            const found = below.includes(id) ? agents.get(id) : undefined;
            if (!found) return { agent: id, status: "not found" };
            return {
              agent: id,
              title: found.title,
              parent: found.parent === scope.agent ? "self" : found.parent,
              model: found.model,
              effort: found.effort,
              status: found.status,
              ...(found.waiting !== null && { waiting: found.waiting }),
              result: found.result,
            };
          }),
        };
      },

      send: async ({ to, text, kind = "steer", documents, asks }, callId) => {
        const self = agents.get(scope.agent);
        const target =
          to === "parent" ? (self?.parent ?? undefined) : reachable(to)?.id;
        if (!self || target === undefined || target === scope.agent) {
          throw new Refusal(
            to === "parent"
              ? "You have no parent: you are Rufi AI. Answer the user in your reply."
              : `No agent ${to} is below you: write to "parent", or to an agent agent_status lists.`,
          );
        }
        if (documents !== undefined && to === "parent") {
          throw new Refusal(
            "Documents go only to an agent below you: write to the agent that started you without them.",
          );
        }
        const given = await handOffs(documents);
        // The same call again sends nothing, and hands nothing over again.
        const again = agents.input(callId) !== undefined;
        // The message waits first, so its agent isn't at rest when the job
        // opens (rufi-ai.ts ends a job whose agents all are).
        // A question to its parent: it waits for the answer once its turn ends.
        const asked = to === "parent" && asks === true;
        agents.send(target, {
          id: callId,
          sender: scope.agent,
          kind,
          parts: [
            `${self.title} (${self.id}) ${asked ? "asks" : "writes"}:\n\n${text}`,
          ],
          about: asked ? "asked" : "wrote",
          said: text,
        });
        if (given.length > 0 && !again) {
          await deps.record.query.transaction().execute((trx) =>
            openJobs(
              trx,
              personId,
              {
                agent: target,
                caller: lineOf(agents, scope.agent),
                call: callId,
                handOffs: given,
              },
              now(),
            ),
          );
          deps.documents?.(personId);
        }
        return {
          agent: target,
          sent:
            kind === "queue"
              ? "queued"
              : agents.current(target)?.status === "running"
                ? "steered"
                : "will start the next turn",
        };
      },

      read: async ({ agent, before }) => {
        const id = agent === "self" ? scope.agent : agent;
        // The chat's agents share its root.
        const found = agents.get(id);
        if (!found || found.root !== agents.get(scope.agent)?.root) {
          throw new Refusal(
            `No agent ${agent} is in your chat: read "self", or an agent agent_status lists.`,
          );
        }
        const page = agents.history(id, {
          ...(before !== undefined && { before }),
          limit: PAGE,
        });
        // The words Rufi keeps (the person's messages, its own notes) are
        // the chat's, not the agent database's.
        const words = await deps.queue.words(
          scope.chat,
          page.turns.flatMap((turn) =>
            turn.inputs.flatMap((input) =>
              input.parts === null ? [input.id] : [],
            ),
          ),
        );
        return {
          agent: { agent: id, title: found.title, status: found.status },
          turns: page.turns.map((turn) => ({
            turn: turn.id,
            status: turn.status,
            ...(turn.reason !== null && { reason: turn.reason }),
            startedAt: turn.startedAt,
            endedAt: turn.endedAt,
            inputs: turn.inputs.map((input) => ({
              from: input.sender,
              text: input.parts?.join("\n\n") ?? words.get(input.id) ?? null,
            })),
            steps: turn.items
              .filter((item) => item.type !== "text")
              .map(({ type, kind, title, detail, status, text }) => ({
                type,
                kind,
                title,
                detail,
                status,
                text,
              })),
            ...(turn.questions.length > 0 && {
              questions: turn.questions.map(({ title, options }) => ({
                title,
                options,
              })),
            }),
            result: turn.result,
            ...(turn.used && { used: turn.used }),
          })),
          earlier: page.earlier,
        };
      },

      stop: ({ agent, with_children: children = false }) => {
        const id = agent === "self" ? scope.agent : agent;
        if (id !== scope.agent && !agents.below(scope.agent).includes(id)) {
          throw new Refusal(
            `No agent ${agent} is you or below you: stop "self", or an agent agent_status lists.`,
          );
        }
        // It goes on after this answer: an agent can stop itself.
        agents.stop(id, scope.agent, { children }).catch((error: unknown) => {
          deps.log("agents.failed", { error: errorCode(error) });
        });
        return { stopping: children ? [id, ...agents.below(id)] : [id] };
      },

      line: () => lineOf(agents, scope.agent),

      taken: (input) => {
        const state = agents.input(input)?.state;
        return state === "handing_over" || state === "delivered";
      },

      usage: async () => ({
        yours: agents.get(scope.agent)?.provider ?? null,
        providers: (await deps.usage()).map(({ provider, windows }) => ({
          provider,
          windows: windows.map(({ minutes, usedPercent, resetsAt }) => ({
            ...(minutes !== undefined && { minutes }),
            used_percent: usedPercent,
            ...(resetsAt !== undefined && { resets_at: resetsAt }),
          })),
        })),
      }),

      setModel: async ({ agent, model, effort }) => {
        const found = agents.below(scope.agent).includes(agent)
          ? agents.get(agent)
          : undefined;
        if (!found) {
          throw new Refusal(
            `No agent ${agent} is below you: give an agent agent_status lists.`,
          );
        }
        const on = await runnable(model);
        // A model changes only while its agent is idle (ADR 0026).
        if (agents.current(agent) !== undefined) {
          throw new Refusal(
            `${found.title} is running: change its model once its turn has ended.`,
          );
        }
        agents.configure(agent, {
          provider: on.provider,
          model: on.id,
          effort: effort ?? found.effort,
        });
        const held = agents
          .waiting(agent)
          .filter((input) => input.held === "signed_out")
          .map((input) => input.id);
        if (held.length > 0) agents.release(held);
        return {
          agent,
          title: found.title,
          model: on.id,
          effort: effort ?? found.effort,
        };
      },

      waiting: async ({ action, id, text, ids }) => {
        const mine = [scope.agent, ...agents.below(scope.agent)];
        const root = agents.get(scope.agent)?.root;
        const chat = deps.messages();
        /** Rufi's waiting rows, when the chat's own agent is among them. */
        const kept = async () =>
          root !== undefined && mine.includes(root)
            ? new Map(
                (await chat.list(scope.chat)).items
                  .filter((item) => item.state === "waiting")
                  .map((item) => [item.id, item]),
              )
            : new Map<string, QueueItem>();
        const from = (sender: string) =>
          sender === "person"
            ? "user"
            : sender === "rufi"
              ? "Rufi"
              : sender === scope.agent
                ? "self"
                : `${agents.get(sender)?.title ?? "An agent"} (${sender})`;
        const held = (hold: string | null, line: string | null) =>
          hold === null ? null : (line ?? hold);
        const list = async () => {
          const rows = await kept();
          return {
            messages: mine.flatMap((agent) => {
              const queue = agent === scope.agent ? "self" : agent;
              const listed = agents
                .waiting(agent)
                .flatMap((input: WaitingInput) => {
                  const row = rows.get(input.id);
                  rows.delete(input.id);
                  if (input.parts === null && !row) return [];
                  return [
                    {
                      id: input.id,
                      queue,
                      from: from(input.sender),
                      kind: input.kind,
                      text: row?.text ?? input.parts?.join("\n\n") ?? "",
                      held: row
                        ? held(row.held, row.heldText)
                        : held(input.held, input.heldText),
                    },
                  ];
                });
              // Rufi's rows not in the agent's queue: held, or not put in yet.
              const later =
                agent === root
                  ? [...rows.values()]
                      .filter((row) => agents.input(row.id) === undefined)
                      .map((row) => ({
                        id: row.id,
                        queue,
                        from: from(row.origin),
                        text: row.text,
                        held: held(row.held, row.heldText),
                      }))
                  : [];
              return [...listed, ...later];
            }),
          };
        };
        if (action === "list") return list();

        /** Where a message waits: Rufi's row, or an agent's input. */
        const find = async (message: string | undefined) => {
          if (message !== undefined) {
            const row = (await kept()).get(message);
            if (row && root !== undefined) return { agent: root, row };
            const input = agents.input(message);
            if (input?.state === "waiting" && mine.includes(input.agent)) {
              return { agent: input.agent, row: undefined };
            }
          }
          throw new Refusal(
            `No message ${message ?? ""} waits for you or an agent below you: list them, and give an id from the list.`,
          );
        };
        // The person's refusals, as the screens get them.
        const asPerson = async (change: () => Promise<unknown>) => {
          try {
            await change();
          } catch (error) {
            if (error instanceof ChatRefusal) throw new Refusal(error.message);
            throw error;
          }
        };
        switch (action) {
          case "edit": {
            const found = await find(id);
            if (text === undefined) throw new Refusal("edit needs text.");
            if (found.row) {
              await asPerson(() => chat.edit(scope.chat, found.row.id, text));
            } else if (!agents.edit(id ?? "", [text])) {
              throw new Refusal("That message isn't waiting any more.");
            }
            break;
          }
          case "remove": {
            const found = await find(id);
            if (found.row) {
              await asPerson(() => chat.remove(scope.chat, found.row.id));
            } else agents.remove([id ?? ""]);
            break;
          }
          case "steer": {
            const found = await find(id);
            const { row } = found;
            // A held one goes as the screens' Send sends it.
            if (row) {
              const { holdId } = row;
              await asPerson(() =>
                row.held === null
                  ? chat.steer(scope.chat, row.id)
                  : row.held === "open_failed" && holdId !== null
                    ? chat.recover(scope.chat, row.id, holdId, "retry")
                    : chat.send(scope.chat, row.id),
              );
            } else agents.steer(id ?? "");
            break;
          }
          case "reorder": {
            const found = await find(ids?.[0]);
            const order = ids ?? [];
            if (found.agent === root) {
              // Rufi's order is whole, as the screens give it: these take
              // the places they had between them, the others keep theirs.
              const current = (await chat.list(scope.chat)).items
                .filter((item) => item.state === "waiting")
                .map((item) => item.id);
              const moving = [...new Set(order)].filter((message) =>
                current.includes(message),
              );
              let next = 0;
              const whole = current.map((message) =>
                moving.includes(message)
                  ? (moving[next++] ?? message)
                  : message,
              );
              await asPerson(() => chat.reorder(scope.chat, whole));
            }
            agents.reorder(found.agent, order);
            break;
          }
        }
        return list();
      },
    };
  };
}
