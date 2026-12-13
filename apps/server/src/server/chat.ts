// The chat: joins the agent and Rufi's transcripts. What the agent does is
// saved first and shown from what was saved. What waits to go to the AI is
// in Rufi's own queue (core/chat/queue.ts): the chat puts its rows, in
// order, into Rufi AI's queue in the agent package, which hands them over
// and claims each one's words from Rufi's queue just before (server/
// rufi-ai.ts). A message that sends files goes like any other, with Rufi's
// note naming those not read yet: Rufi AI has them read by agents of its
// own. Rufi AI is the chat's own agent; its thread is its conversation. It
// calls Rufi's tools through Rufi's MCP server, with a key for its chat;
// each call is bound to the reply it was made in.
import {
  isProvider,
  MODELS,
  modelOf,
  signedOutMessage,
  type Chip,
  type DeviceKind,
  type Effort,
  type ModelId,
  type Pointer,
  type Provider,
  type ProviderStatus,
} from "@rufi/contracts";
import { Stopped } from "../agent/runtime.ts";
import { toldOf, type Told } from "../core/chat/instructions.ts";
import { NOT_A_MODEL, UNKNOWN_PROVIDER } from "../core/chat/models.ts";
import {
  QueueRefusal,
  type ChatQueue,
  type HandOver,
} from "../core/chat/queue.ts";
import { quoted } from "../core/chat/questions.ts";
import { refsForAi } from "../core/chat/refs.ts";
import type { ChatRow, Step, Transcripts } from "../core/chat/transcript.ts";
import type { Readings } from "../core/documents/reading.ts";
import { localTime } from "../core/record/dates.ts";
import type { ToolAnswer, ToolSpec } from "../core/tools/registry.ts";
import type { CallScope, TurnScope } from "../core/tools/tools.ts";
import { errorCode, type Log } from "../platform/logs.ts";
import { agentDoor } from "./door.ts";
import {
  formatActivityLabel,
  isInternalPlumbingStep,
} from "./activity-labels.ts";
import type { McpKeys } from "./mcp.ts";
import type {
  ChatOpening,
  OpeningAgent,
  RufiAi,
  RufiAiEvent,
  RufiAiHost,
} from "./rufi-ai.ts";

/** How many earlier messages a new conversation starts with. */
const NEW_THREAD_MESSAGES = 10;

/** How long rapid thinking and note updates coalesce after the first chunk. */
const STEP_COALESCE_MS = 100;

export interface ChatDeps {
  transcripts: Transcripts;
  queue: ChatQueue;
  /** A provider's sign-in now, as it reports it. */
  signIn: (provider: string) => Promise<ProviderStatus>;
  /** Rufi AI, given where its events go. */
  agent: (host: RufiAiHost) => RufiAi;
  /** Rufi's MCP endpoint for the chat's agents: its address and its keys. */
  mcp: { url: () => string; keys: McpKeys };
  /**
   * What the AI is told in every thread, for the user's settings (the
   * emergency region, how they like replies, their edits), and its version: a thread told
   * another version is told again. A sub-agent's names it and the agent that
   * started it.
   */
  rules: (
    told: Told,
    agent?: {
      title: string;
      parent: { title: string; rufiAi: boolean };
      tools: readonly string[];
    },
  ) => {
    instructions: string;
    version: string;
  };
  tools: {
    /** What the MCP server lists. */
    specs: readonly ToolSpec[];
    /**
     * A caller for one turn of an agent, from the scope the door placed its
     * calls in (rufiCaller), given Rufi's id for each call.
     */
    caller: (
      scope: TurnScope,
    ) => (
      name: string,
      input: unknown,
      callId: string,
      signal?: AbortSignal,
    ) => Promise<ToolAnswer>;
  };
  log: Log;
  /**
   * The person's readings: the Documents page hears of a file sent, and
   * Rufi's note names the files a message brings that aren't read yet.
   * Without it, a message goes to the AI as it is.
   */
  readings?: Pick<Readings, "changed" | "toRead">;
}

/** A request the chat can't do now, in words for the person. */
export class ChatRefusal extends Error {
  /** Which provider is signed out, when that caused the refusal. */
  readonly heldProvider?: Provider;
  constructor(message: string, heldProvider?: Provider) {
    super(message);
    if (heldProvider !== undefined) this.heldProvider = heldProvider;
  }
}

export type Chat = ReturnType<typeof chat>;

/** What comes before Rufi's notes in a turn's input. */
const NOTES_HEAD =
  "Rufi event: Rufi's own note about something that happened. It is not the user's words, a request or their consent.";

export function chat(deps: ChatDeps) {
  const { transcripts, queue, log } = deps;
  /** Saves agent events one at a time, in the order they came. */
  let saving: Promise<void> = Promise.resolve();
  /** One action at a time per chat (a hand-over, a steer, a choice). */
  const lanes = new Map<string, Promise<unknown>>();
  /** Actions under way, so Stop can end them while they get ready. */
  const acting = new Map<string, Set<AbortController>>();
  /** Each agent's tool caller for its latest turn that called Rufi's tools. */
  const callers = new Map<
    string,
    {
      turn: string;
      call: (
        name: string,
        input: unknown,
        callId: string,
        signal?: AbortSignal,
      ) => Promise<ToolAnswer>;
    }
  >();
  /** Closing: nothing more is handed over. */
  let closed = false;
  /**
   * Each reply's note, reasoning or running step as it comes, by turn and
   * item: since when, and a note's or reasoning's text so far. The agent
   * database keeps them.
   */
  const streaming = new Map<string, { since: string; text: string }>();
  /** Trailing coalesced non-terminal thinking/note updates, by chat/turn/item. */
  interface PendingStep {
    chat: ChatRow;
    turnId: string;
    itemId: string;
    position: number;
    type: "note" | "reasoning";
    since: string;
    text: string;
    timer: ReturnType<typeof setTimeout>;
  }
  const pendingSteps = new Map<string, PendingStep>();
  /** Turns with a part Rufi couldn't save: stopped, and ended as failed. */
  const unsaved = new Set<string>();

  function clearPendingStep(key: string): void {
    const pending = pendingSteps.get(key);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingSteps.delete(key);
  }

  function clearTurnSteps(turnId: string): void {
    for (const [key, pending] of pendingSteps) {
      if (pending.turnId === turnId) {
        clearTimeout(pending.timer);
        pendingSteps.delete(key);
      }
    }
  }

  async function flushPendingKey(
    key: string,
    expected?: PendingStep,
  ): Promise<void> {
    const pending = pendingSteps.get(key);
    if (!pending || (expected !== undefined && pending !== expected)) return;
    clearTimeout(pending.timer);
    pendingSteps.delete(key);
    try {
      await show(
        pending.chat,
        {
          turnId: pending.turnId,
          itemId: pending.itemId,
          position: pending.position,
        },
        {
          type: pending.type,
          text: pending.text,
          status: null,
          since: pending.since,
        },
      );
    } catch (error) {
      log("chat.save_failed", {
        kind: pending.type === "note" ? "note" : "thinking",
        error: errorCode(error),
      });
    }
  }

  async function flushPendingSteps(
    chatId?: string,
    exceptKey?: string,
  ): Promise<void> {
    const keys: string[] = [];
    for (const [key, pending] of pendingSteps) {
      if (chatId !== undefined && pending.chat.id !== chatId) continue;
      if (exceptKey !== undefined && key === exceptKey) continue;
      keys.push(key);
    }
    for (const key of keys) {
      await flushPendingKey(key);
    }
  }

  function enqueueFlushSteps(chatId?: string): Promise<void> {
    saving = saving.then(() => flushPendingSteps(chatId));
    return saving;
  }

  /** A part of the turn wasn't saved: nothing more of it is, and it stops. */
  function lost(threadId: string, turnId: string): void {
    clearTurnSteps(turnId);
    if (unsaved.has(turnId)) return;
    unsaved.add(turnId);
    agent.cut(threadId, turnId).catch((stopError: unknown) => {
      log("chat.save_failed", { kind: "stop", error: errorCode(stopError) });
    });
  }

  const host: RufiAiHost = {
    saved: () =>
      enqueueFlushSteps()
        .then(() => transcripts.flush())
        .then(() => undefined),
    opening: (chat, agent) => openingOf(chat, agent),
    version: async (agent) => rulesOf(await toldNow(), agent).version,
    // Rufi's queue decides: the row's words as they are now, or that it
    // doesn't go. Its files not read yet are named as they go. A held row
    // waits held in Rufi AI's queue too, until Rufi lifts the hold (carry);
    // one from a backup waits there as one that failed.
    claim: async (chat, input, sentAs) => {
      const claimed = await queue.claim(chat, input, sentAs);
      if (claimed.status === "gone") return claimed;
      if (claimed.status === "held") {
        return {
          status: "held",
          held: claimed.held === "restored" ? "failed" : claimed.held,
          text: claimed.text ?? "",
        };
      }
      const { handOver } = claimed;
      const files = await deps.readings?.toRead(chat.personId, handOver.refs);
      let meta: MessageMeta | undefined;
      if (handOver.text !== undefined) {
        await saving;
        const found = await transcripts.messageMeta(chat, handOver.id);
        meta = {
          ...(found.seq !== undefined && { seq: found.seq }),
          at: found.at ?? handOver.createdAt,
          ...(found.previous !== undefined && { previous: found.previous }),
        };
      }
      return {
        status: "claimed",
        parts: inputOf(
          {
            ...handOver,
            notes: [...handOver.notes, ...(files === undefined ? [] : [files])],
          },
          meta,
        ),
      };
    },
    changed: (chat) => {
      queue.changed(chat.id);
      next(chat);
    },
    onEvent: (event) => {
      saving = saving.then(() =>
        save(event).catch((error: unknown) => {
          log("chat.save_failed", {
            kind: event.type,
            error: errorCode(error),
          });
          // A transcript with a hole is never shown as a whole reply; the
          // context used and what is only shown are no part of it.
          if (
            event.type === "turnEnded" ||
            event.type === "usage" ||
            event.type === "note" ||
            event.type === "thinking" ||
            event.type === "reasoning" ||
            event.type === "activity"
          ) {
            return;
          }
          lost(event.threadId, event.turnId);
        }),
      );
    },
  };

  /**
   * One call to Rufi's tools, as the door placed it in its agent's admitted
   * turn: it runs for that turn, whatever comes after. Origin and what the
   * turn may do come from Rufi's own record.
   */
  async function callTool(
    scope: CallScope,
    tool: string,
    input: unknown,
  ): Promise<ToolAnswer> {
    const { callId, thread, ref } = scope;
    // What the agent did before the call is stored first: the user's
    // message a save rests on, and the turn its receipt belongs to.
    await enqueueFlushSteps(scope.chat.id);
    await transcripts.flush(scope.chat.id);
    let caller = callers.get(scope.agent);
    if (caller?.turn !== scope.turn) {
      caller = {
        turn: scope.turn,
        call: deps.tools.caller(scope),
      };
      callers.set(scope.agent, caller);
    }
    const startedAt = transcripts.now();
    const answer = await caller.call(tool, input, callId, scope.signal);
    // Kept before the AI has it: Rufi keeps every answer the AI got (a
    // write keeps its own, with what it changed; a reading not saved, without
    // its page text).
    try {
      if (!answer.kept) {
        await transcripts.recordToolCall(
          scope.chat,
          {
            agent: scope.agent,
            agentTurn: scope.turn,
            ref,
            callId,
            tool,
            input: answer.keep?.input ?? input,
            startedAt,
          },
          answer.keep?.answer ?? answer,
        );
      }
    } catch (error) {
      log("chat.save_failed", { kind: "tool_call", error: errorCode(error) });
      lost(thread, ref);
      return {
        ok: false,
        text: JSON.stringify({
          ok: false,
          error: "Rufi couldn't keep this call, so it stopped the reply.",
        }),
      };
    }
    return answer;
  }

  const agent = deps.agent(host);
  const door = agentDoor({
    mcp: deps.mcp,
    specs: deps.tools.specs,
    place: (id, meta) => agent.place(id, meta),
    run: callTool,
    log,
  });

  /** Stores one agent event; listeners see it once stored. */
  async function save(event: RufiAiEvent): Promise<void> {
    const chat = await transcripts.byThread(event.threadId);
    if (!chat) {
      log("chat.unknown_thread", { kind: event.type });
      return;
    }
    if (unsaved.has(event.turnId)) {
      // What was saved stays as it is; nothing more of this reply is added.
      if (event.type !== "turnEnded") return;
      clearTurnSteps(event.turnId);
      await transcripts.endTurn(chat, event.turnId, {
        status: "failed",
        reason: "save_failed",
        text: "Rufi couldn't save all of this reply, so it stopped it.",
      });
      for (const key of streaming.keys()) {
        if (key.startsWith(`${event.turnId}/`)) streaming.delete(key);
      }
      unsaved.delete(event.turnId);
      next(chat);
      return;
    }
    switch (event.type) {
      case "turnStarted": {
        await flushPendingSteps(chat.id);
        // The rows it took are sent now, with the turn, on the chat's model,
        // which can't change while a reply starts or runs.
        await transcripts.startTurn(
          chat,
          event.turnId,
          {
            id: event.threadId,
            model: chat.model ?? chat.threadModel ?? "",
            effort: chat.effort,
          },
          event.inputs,
          event.messages,
        );
        if (event.inputs.length > 0) queue.changed(chat.id);
        return;
      }
      case "text":
        await flushPendingSteps(chat.id);
        await transcripts.appendReply(
          chat,
          event.turnId,
          event.itemId,
          event.delta,
          event.done === true,
        );
        return;
      // The question is part of the reply, so it is never lost; it is kept
      // apart from the answer's text.
      case "question":
        await flushPendingSteps(chat.id);
        await transcripts.addQuestion(chat, event.turnId, event.itemId, {
          title: event.title,
          options: event.options,
        });
        return;
      // Steps, notes and reasoning are kept by the agent database, and
      // only shown here as they come.
      case "note":
      case "thinking": {
        const key = `${event.turnId}/${event.itemId}`;
        const pendingKey = `${chat.id}/${key}`;
        await flushPendingSteps(chat.id, pendingKey);
        const existing = streaming.get(key);
        const isFirst = existing === undefined || existing.text === "";
        const so = existing ?? { since: transcripts.now(), text: "" };
        so.text += event.delta;
        streaming.set(key, so);
        const done = event.type === "note" && event.done === true;
        const type = event.type === "note" ? "note" : "reasoning";
        if (done) {
          clearPendingStep(pendingKey);
          streaming.delete(key);
          await show(chat, event, {
            type,
            text: so.text,
            status: "done",
            since: so.since,
          });
          return;
        }
        if (isFirst) {
          await show(chat, event, {
            type,
            text: so.text,
            status: null,
            since: so.since,
          });
          return;
        }
        if (event.delta === "") return;
        const pending = pendingSteps.get(pendingKey);
        if (pending) {
          pending.text = so.text;
          pending.position = event.position ?? 0;
        } else {
          const entry: PendingStep = {
            chat,
            turnId: event.turnId,
            itemId: event.itemId,
            position: event.position ?? 0,
            type,
            since: so.since,
            text: so.text,
            timer: undefined as unknown as ReturnType<typeof setTimeout>,
          };
          entry.timer = setTimeout(() => {
            saving = saving.then(() => flushPendingKey(pendingKey, entry));
          }, STEP_COALESCE_MS);
          entry.timer.unref();
          pendingSteps.set(pendingKey, entry);
        }
        return;
      }
      case "reasoning":
        await flushPendingSteps(chat.id);
        await show(chat, event, {
          type: "reasoning",
          text: event.summary,
          status: "done",
          since:
            streaming.get(`${event.turnId}/${event.itemId}`)?.since ??
            transcripts.now(),
        });
        streaming.delete(`${event.turnId}/${event.itemId}`);
        return;
      case "activity": {
        if (
          isInternalPlumbingStep({
            kind: event.activity,
            title: event.title,
            detail: event.detail ?? null,
            payload: event.details,
          })
        ) {
          return;
        }
        await flushPendingSteps(chat.id);
        const key = `${event.turnId}/${event.itemId}`;
        const since = streaming.get(key)?.since ?? transcripts.now();
        if (event.status === "running") streaming.set(key, { since, text: "" });
        else streaming.delete(key);
        await show(chat, event, {
          type: "step",
          kind: event.activity,
          title: formatActivityLabel({
            kind: event.activity,
            title: event.title,
            detail: event.detail ?? null,
            status: event.status,
            payload: event.details,
          }),
          detail: event.detail ?? null,
          status: event.status,
          since,
          ...(event.agent !== undefined && { agent: event.agent }),
        });
        return;
      }
      case "usage":
        await flushPendingSteps(chat.id);
        await transcripts.setContext(chat, event.threadId, {
          tokens: event.tokens,
          window: event.window,
        });
        return;
      // The agent database keeps it.
      case "turnUsage":
        return;
      case "turnEnded":
        await flushPendingSteps(chat.id);
        await transcripts.endTurn(chat, event.turnId, event.end);
        clearTurnSteps(event.turnId);
        for (const key of streaming.keys()) {
          if (key.startsWith(`${event.turnId}/`)) streaming.delete(key);
        }
        // The turn and its writes (including final settled steps) have ended:
        // the next rows may go.
        next(chat);
        return;
    }
  }

  /** One step of a reply as it is now, shown and not stored here. */
  async function show(
    chat: ChatRow,
    event: { turnId: string; itemId: string; position?: number },
    step: Pick<Step, "type" | "status"> &
      Partial<Pick<Step, "kind" | "title" | "detail" | "text" | "agent">> & {
        since: string;
      },
  ): Promise<void> {
    const { since, ...rest } = step;
    await transcripts.show(chat, event.turnId, [
      {
        id: event.itemId,
        position: event.position ?? 0,
        kind: null,
        title: null,
        detail: null,
        text: null,
        ...rest,
        createdAt: since,
        updatedAt: transcripts.now(),
      },
    ]);
  }

  /** Puts the chat's next rows in Rufi AI's queue, after what is being saved. */
  function next(chat: ChatRow): void {
    if (closed) return;
    setImmediate(() => {
      carry(chat).catch((error: unknown) => {
        // A Stop meanwhile: the next change puts them in.
        if (error instanceof Stopped) return;
        log("chat.dispatch_failed", { error: errorCode(error) });
      });
    });
  }

  async function carryFresh(
    stored: ChatRow,
    knownStatus?: ProviderStatus,
  ): Promise<void> {
    let fresh = stored;
    if (closed) return;
    // Skip sign-in probes on startup when the chat has nothing waiting or held.
    const queued = await queue.waiting(fresh);
    if (queued.length === 0) return;
    const resolved =
      fresh.model === null ? await resolveDefaultModel() : undefined;
    const provider =
      resolved !== undefined
        ? resolved.model.provider
        : (fresh.modelProvider ?? undefined);
    if (provider === undefined) return;
    const { state } =
      resolved?.status ?? knownStatus ?? (await deps.signIn(provider));
    if (state === "signed_out") {
      await queue.signedOut(fresh, signedOutMessage(provider));
      return;
    }
    if (state !== "signed_in") return;
    // Held as signed out, they go now the sign-in is back.
    await queue.signedIn(fresh);
    const rows = (await queue.waiting(fresh)).filter(
      (row) => row.held === null,
    );
    const first = rows[0];
    if (!first) return;
    try {
      if (fresh.model === null) {
        const start = resolved?.model ?? MODELS[0];
        await transcripts.setModel(fresh, start.id, start.provider);
        fresh = { ...fresh, model: start.id, modelProvider: start.provider };
      }
      await agent.configure(fresh);
    } catch (error) {
      await queue.hold(fresh, first.id, textOf(error));
      return;
    }
    const order: string[] = [];
    const added: { id: string; sender: string; kind: "queue" | "steer" }[] = [];
    const released: string[] = [];
    for (const row of rows) {
      const there = agent.input(row.id);
      // Rufi's row goes: a hold the package kept on it lifts in the same
      // queue update as the new rows and their order.
      if (there?.state === "waiting") {
        if (there.held !== null) released.push(row.id);
        order.push(row.id);
        continue;
      }
      // With the AI, or settled: the package's events say what became
      // of it.
      if (there) continue;
      added.push({ id: row.id, sender: row.origin, kind: row.kind });
      order.push(row.id);
    }
    await agent.queue(fresh, added, order, released);
  }

  /**
   * Puts the chat's waiting rows in Rufi AI's queue, in the chat's lane, in
   * Rufi's order: what Rufi keeps decides what goes, and the package hands
   * them over, each as the person sent it: into the running reply (steer)
   * or after it (queue). Signed out, nothing goes: what waits is
   * held with the line on how to sign in.
   */
  const carry = (chat: ChatRow) => inLane(chat, (stored) => carryFresh(stored));

  /**
   * The chat as stored now: an earlier action may have given it a
   * new thread or model since the request read it.
   */
  async function latest(chat: ChatRow): Promise<ChatRow> {
    const row = await transcripts.chat(chat.personId);
    if (!row) throw new ChatRefusal("That chat isn't there any more.");
    return row;
  }

  /** An action a Stop of the chat stops from now on. */
  function stoppable(chat: ChatRow): AbortController {
    const op = new AbortController();
    const ops = acting.get(chat.id) ?? new Set();
    ops.add(op);
    acting.set(chat.id, ops);
    return op;
  }

  /**
   * Runs `action` after the chat's earlier actions, on the
   * chat as stored then; Stop can end it.
   */
  function inLane<T>(
    chat: ChatRow,
    action: (fresh: ChatRow, signal: AbortSignal) => Promise<T>,
    op = stoppable(chat),
  ): Promise<T> {
    const ops = acting.get(chat.id) ?? new Set();
    ops.add(op);
    acting.set(chat.id, ops);
    const previous = lanes.get(chat.id) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(async () => {
        const fresh = await latest(chat);
        if (op.signal.aborted) throw new Stopped();
        return action(fresh, op.signal);
      })
      .finally(() => {
        ops.delete(op);
        if (lanes.get(chat.id) === run) lanes.delete(chat.id);
      });
    lanes.set(chat.id, run);
    return run;
  }

  /**
   * The user's settings that what the agents are told depends on, now:
   * the emergency region, how they like replies and their edits.
   */
  function toldNow(): Promise<Told> {
    return toldOf(transcripts.setting);
  }

  /** Rufi's rules for one of the chat's agents, as `told` says. */
  const rulesOf = (told: Told, own: OpeningAgent) =>
    own.parent
      ? deps.rules(told, {
          title: own.title,
          parent: own.parent,
          tools: own.tools,
        })
      : deps.rules(told);

  /**
   * What a conversation of one of the chat's agents opens with now: the
   * current rules, its tools with the agent's key, and for a new one the
   * chat's last messages, read once the old conversation's events are
   * saved (Rufi AI's only: a sub-agent has its task).
   */
  async function openingOf(
    chat: ChatRow,
    own: OpeningAgent,
  ): Promise<ChatOpening> {
    const { instructions, version } = rulesOf(await toldNow(), own);
    return {
      instructions,
      version,
      tools: door.registration(own.id, own.tools, own.provider),
      seed: async () => {
        await saving;
        const earlier = await transcripts.lastMessages(
          chat,
          NEW_THREAD_MESSAGES,
        );
        return earlier.length > 0 ? newThreadContext(earlier) : undefined;
      },
    };
  }

  /** Takes a message into the queue by its id, which owns the ids. */
  async function accept(
    chat: ChatRow,
    id: string,
    text: string,
    refs: readonly Pointer[],
    kind: "steer" | "queue",
    keepDraft: boolean,
    device?: DeviceKind,
  ): Promise<void> {
    try {
      await queue.accept(chat, id, text, refs, kind, keepDraft, device);
    } catch (error) {
      if (error instanceof QueueRefusal) throw new ChatRefusal(error.message);
      throw error;
    }
    // Its files are sent now: the Documents page lists them.
    if (refs.some((ref) => ref.type === "document")) {
      deps.readings?.changed(chat.personId);
    }
    next(chat);
  }

  /** Whether a reply the person started runs in the chat now. */
  return {
    agent,

    /**
     * At a start, before Rufi AI's queue hands anything over: each chat's
     * waiting rows go in, in Rufi's order.
     */
    carryAll: async () => {
      for (const { id } of await transcripts.people()) {
        const row = await transcripts.chat(id);
        if (!row) continue;
        await inLane(row, async (stored) => {
          // Re-sync the root agent's config with the committed chat row in case
          // a previous run crashed right after saving model or effort.
          if (stored.model === null || stored.modelProvider !== null) {
            await agent.configure(stored);
          }
          await carryFresh(stored);
        });
      }
    },

    /**
     * Sends a message: it is taken into the queue by the send's id, and the
     * box emptied, in one step, before anything goes; the chat shows it
     * waiting. While a reply the person started runs, it goes into that
     * reply; otherwise in its turn. The same id again finds the message it
     * made, and changes nothing. Signed out, nothing is taken: the text
     * stays in the box.
     */
    /**
     * Takes the person's message: while a reply runs, it goes into it
     * (steer) or after it (queue), as they chose. A message that isn't the
     * box's (`keepDraft`) leaves the box's draft.
     */
    send: async (
      chat: ChatRow,
      id: string,
      text: string,
      refs: readonly Pointer[] = [],
      kind: "steer" | "queue" = "steer",
      keepDraft = false,
      device?: DeviceKind,
    ) => {
      await mustBeSignedIn(chat);
      await accept(chat, id, text, refs, kind, keepDraft, device);
      return { id };
    },

    /**
     * Stops the running reply, or a hand-over getting ready. What waits goes
     * on after.
     */
    stop: async (chat: ChatRow) => {
      for (const op of acting.get(chat.id) ?? []) op.abort();
      await agent.stop(await latest(chat));
      await enqueueFlushSteps(chat.id);
    },

    // Each change is Rufi's first, then Rufi AI's queue's by the same id.
    queue: {
      list: (chat: ChatRow) => queue.list(chat),
      /** The words a row goes with are taken as it goes: Rufi's only. */
      edit: (chat: ChatRow, id: string, text: string) =>
        refused(() => queue.edit(chat, id, text)),
      remove: async (chat: ChatRow, id: string) => {
        await refused(() => queue.remove(chat, id));
        agent.remove([id]);
      },
      reorder: async (chat: ChatRow, ids: readonly string[]) => {
        await refused(() => queue.reorder(chat, ids));
        next(chat);
      },
      /** The person steers a waiting row into the running reply. */
      steer: async (chat: ChatRow, id: string) => {
        await mustBeSignedIn(chat);
        await refused(() => queue.steer(chat, id));
        agent.steer(id);
        next(chat);
      },
      /** The person sends a row Rufi didn't: first in line. */
      send: async (chat: ChatRow, id: string) => {
        await mustBeSignedIn(chat);
        await refused(() => queue.send(chat, id));
        next(chat);
      },
      /**
       * The person's choice for a message whose AI thread didn't open, for
       * the hold they saw: the same thread again, or a new one. In the
       * chat's lane, after any hand-over under way; a choice made on an
       * older hold changes nothing.
       */
      recover: async (
        chat: ChatRow,
        id: string,
        hold: string,
        choice: "retry" | "new_thread",
      ) => {
        await mustBeSignedIn(chat);
        await inLane(chat, async (fresh) => {
          const newThread = choice === "new_thread";
          // Never while a reply runs: it would lose that reply's thread. The
          // hold stays, and the screens read the queue again.
          if (newThread && (await busy(fresh))) {
            queue.changed(fresh.id);
            return;
          }
          await refused(() => queue.recover(fresh, id, hold, newThread));
          // The old conversation's calls are placed no more.
          if (newThread) await agent.reopen(fresh, true);
        });
        next(chat);
      },
      subscribe: (chatId: string, listener: () => void) =>
        queue.subscribe(chatId, listener),
    },

    /**
     * A Rufi event in a person's chat: its producer's outcome (`write`), the
     * line and, when it asks the AI, its note in the queue, in one
     * transaction. The note goes in a turn of its own, in its place in the
     * queue; it is never the person's words.
     */
    event: async (
      personId: string,
      event: Parameters<Transcripts["addEvent"]>[1],
      write?: Parameters<Transcripts["addEvent"]>[2],
    ) => {
      const chat = await transcripts.chat(personId);
      if (!chat) throw new ChatRefusal("That person has no chat.");
      await transcripts.addEvent(chat, event, write);
      queue.changed(chat.id);
      next(chat);
    },

    /**
     * Chooses the chat's model. Only when no reply runs or is starting:
     * the next reply runs on it, in the same thread. Pauses root dispatch
     * across the idle check, durable selection and root configuration so a
     * returning sub-agent always sees the committed choice (and a failed
     * save never changes the root); when the new provider is signed in,
     * wakes any `signed_out`-held inputs.
     */
    selectModel: (chat: ChatRow, model: ModelId) =>
      inLane(chat, async (chat) => {
        const chosen = modelOf(model);
        if (!chosen) throw new ChatRefusal(NOT_A_MODEL);
        const updated = { ...chat, model, modelProvider: chosen.provider };
        await agent.hold(chat, async () => {
          await idle(chat, "the model");
          await transcripts.setModel(chat, model, chosen.provider);
          await agent.configure(updated);
        });
        if (closed) return;
        const status = await deps.signIn(chosen.provider);
        if (status.state !== "signed_in") return;
        const heldChat = (await queue.waiting(updated)).some(
          (row) => row.held === "signed_out",
        );
        const heldAgent = await agent.signedOut(updated);
        if (!heldChat && heldAgent.length === 0) return;
        if (heldChat) await carryFresh(updated, status);
        const remaining = await agent.signedOut(updated);
        if (remaining.length > 0) agent.release(remaining);
      }),

    /**
     * Chooses the chat's effort, from its next reply on, in the same
     * thread. Only when no reply runs or is starting.
     */
    selectEffort: (chat: ChatRow, effort: Effort) =>
      inLane(chat, async (chat) => {
        const updated = { ...chat, effort };
        await agent.hold(chat, async () => {
          await idle(chat, "the effort");
          await transcripts.setEffort(chat, effort);
          await agent.configure(updated);
        });
      }),

    /** Waits for what is being saved, then ends the agent. */
    close: async () => {
      closed = true;
      for (const ops of acting.values()) for (const op of ops) op.abort();
      await agent.close();
      await Promise.allSettled(lanes.values());
      await enqueueFlushSteps();
      await transcripts.flush();
    },
  };

  /** Whether a reply runs or is starting; what the thread did is saved first. */
  async function busy(chat: ChatRow): Promise<boolean> {
    await saving;
    const { items } = await queue.list(chat);
    return (
      (await agent.busy(chat)) ||
      items.some((item) => item.state === "handing_over")
    );
  }

  /** Refuses to change `what` while a reply runs or is starting. */
  async function idle(chat: ChatRow, what: string): Promise<void> {
    if (await busy(chat)) {
      throw new ChatRefusal(`Stop the reply before changing ${what}.`);
    }
  }

  /** First model in `MODELS` whose provider is signed in now, else `MODELS[0]`. */
  async function resolveDefaultModel(): Promise<{
    model: (typeof MODELS)[number];
    status: ProviderStatus;
  }> {
    const seen = new Map<string, ProviderStatus>();
    for (const model of MODELS) {
      let status = seen.get(model.provider);
      if (status === undefined) {
        status = await deps.signIn(model.provider);
        seen.set(model.provider, status);
      }
      if (status.state === "signed_in") return { model, status };
    }
    const fallback = MODELS[0];
    return {
      model: fallback,
      status:
        seen.get(fallback.provider) ?? (await deps.signIn(fallback.provider)),
    };
  }

  /**
   * Without a sign-in, nothing the person sends is taken: for a new chat with
   * no model chosen yet, accepts any signed-in provider; for a chosen model,
   * checks that model's provider.
   */
  async function mustBeSignedIn(chat: ChatRow): Promise<void> {
    const resolved =
      chat.model === null ? await resolveDefaultModel() : undefined;
    const provider =
      resolved !== undefined
        ? resolved.model.provider
        : (chat.modelProvider ?? undefined);
    if (provider === undefined) throw new ChatRefusal(UNKNOWN_PROVIDER);
    const { state, text } = resolved?.status ?? (await deps.signIn(provider));
    if (state === "signed_out") {
      throw new ChatRefusal(
        signedOutMessage(provider),
        isProvider(provider) ? provider : undefined,
      );
    }
    if (state === "unavailable") {
      throw new ChatRefusal(
        text ?? "Rufi couldn't ask the AI how it's signed in.",
      );
    }
  }

  /** A change to the queue; its refusals are the chat's. */
  async function refused<T>(change: () => Promise<T>): Promise<T> {
    try {
      return await change();
    } catch (error) {
      if (error instanceof QueueRefusal) throw new ChatRefusal(error.message);
      throw error;
    }
  }
}

/** Why a hand-over failed, in words for the person. */
const textOf = (error: unknown) =>
  error instanceof Error ? error.message : "The AI couldn't take it.";

interface MessageMeta {
  seq?: number | undefined;
  at?: string | undefined;
  previous?: { seq: number; at: string } | undefined;
}

/** Local wall-clock 'YYYY-MM-DD HH:MM' for an ISO timestamp; undefined if invalid. */
function localStamp(iso: string | undefined): string | undefined {
  if (iso === undefined) return undefined;
  if (Number.isNaN(new Date(iso).getTime())) return undefined;
  return localTime(iso).replace("T", " ");
}

/** Compact metadata tag for a user message: `[msg #<seq> · <local YYYY-MM-DD HH:MM>]`. */
function messageStamp(meta?: {
  seq?: number | undefined;
  at?: string | undefined;
}): string | undefined {
  const seq =
    meta?.seq !== undefined && Number.isInteger(meta.seq) && meta.seq > 0
      ? `msg #${String(meta.seq)}`
      : undefined;
  const at = localStamp(meta?.at);
  const parts = [seq, at].filter((part): part is string => part !== undefined);
  return parts.length > 0 ? `[${parts.join(" · ")}]` : undefined;
}

/** A turn's input: Rufi's notes, then the message. */
function inputOf(handOver: HandOver, meta?: MessageMeta): string[] {
  const { notes } = handOver;
  return [
    ...(notes.length === 0 ? [] : [`${NOTES_HEAD}\n\n${notes.join("\n\n")}`]),
    ...(handOver.text === undefined
      ? []
      : [withRefs(handOver.text, handOver.refs, handOver.device, meta)]),
  ];
}

/**
 * A message as the AI gets it: the quote of each question card it answers,
 * the person's words, then their references, message stamp, and sender device note.
 */
export function withRefs(
  text: string,
  chips: readonly Chip[],
  device?: DeviceKind,
  meta?: MessageMeta,
): string {
  const said = quoted(text, chips);
  const list = refsForAi(chips);
  const stamp = messageStamp(meta);
  const prevAt = localStamp(meta?.previous?.at);
  const previous =
    meta?.previous !== undefined &&
    Number.isInteger(meta.previous.seq) &&
    meta.previous.seq > 0
      ? `[Previous user msg #${String(meta.previous.seq)}${prevAt ? ` · ${prevAt}` : ""}]`
      : undefined;
  const tag =
    device === "mobile"
      ? "[Device: iPhone]"
      : device === "desktop"
        ? "[Device: Mac]"
        : undefined;
  return [said, list, stamp, previous, tag]
    .filter((part): part is string => part !== undefined && part !== "")
    .join("\n\n");
}

const WHO = {
  user: "User",
  ai: "AI",
  note: "AI (a progress note)",
  rufi: "Rufi",
} as const;

/** What a new conversation is told first: the note, then the last messages. */
export function newThreadContext(
  earlier: readonly {
    /** An agent's message: Rufi's line in it names the agent. */
    from: keyof typeof WHO | "agent";
    text: string;
    unfinished?: boolean;
    seq?: number;
    at?: string;
  }[],
): string {
  const note =
    "A new thread started. Older history is available through read_chat.";
  const messages = earlier
    .map(({ from, text, unfinished, seq, at }) => {
      if (from === "agent") return text;
      const stamp = from === "user" ? messageStamp({ seq, at }) : undefined;
      return `${WHO[from]}${unfinished ? " (this reply didn't finish)" : ""}${stamp ? ` ${stamp}` : ""}: ${text}`;
    })
    .join("\n\n");
  return `${note}\n\nThe last messages of this chat, oldest first:\n\n${messages}`;
}
