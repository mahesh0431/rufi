// Google Antigravity behind the provider boundary (@rufi/agents/provider):
// Rufi's agents on the `agy` CLI installed on this Mac, speaking ACP v1 over
// NDJSON stdio (rpc.ts, session.ts). Keeps one warm `agy acp` process per open
// conversation with an idle timer, enforces Rufi's filesystem sandbox via
// explicit ACP permissions and `fs/read_text_file`, attaches Rufi's HTTP MCP
// tools natively, maps streaming thinking/text/tool updates and Gemini token
// counts (items.ts), checks Antigravity's SQLite conversation DB for silent
// API errors, and reads MCP call IDs from `_meta.progressToken`.
import { randomUUID } from "node:crypto";
import {
  Missing,
  NotOpened,
  type Conversation,
  type OpenOptions,
  type ProviderAdapter,
  type ProviderEvent,
  type ProviderModel,
  type TurnEnd,
  type UsageWindow,
} from "@rufi/agents/provider";
import type { AgentAccess } from "@rufi/contracts";
import type { AgentSandbox } from "../runtime.ts";
import { antigravityUsage, type InstalledAntigravity } from "./executable.ts";
import {
  buildProviderModels,
  mergeToolCall,
  parseModelList,
  stepOf,
  thoughtLevelOf,
  turnUsageOf,
  withoutImages,
  type AcpToolCall,
  type AcpToolCallUpdate,
} from "./items.ts";
import { AcpRpcError } from "./rpc.ts";
import {
  AntigravitySignedOut,
  deleteAntigravitySession,
  isSignedOutError,
  openAntigravitySession,
  readLatestStepIndex,
  readSilentError,
  type AcpPromptResponse,
  type AcpSessionUpdate,
  type AntigravitySession,
} from "./session.ts";

/** How long Stop waits for in-flight prompts to settle after `session/cancel`. */
const STOP_MS = 15_000;
/** How long an idle conversation keeps its `agy` process warm (30 min). */
const IDLE_MS = 30 * 60_000;
/** Minimum interval between `agy usage --json` subprocess calls (5 min). */
const USAGE_CACHE_MS = 5 * 60_000;

export interface AntigravityAdapterOptions {
  /** Resolves the installed `agy` CLI when needed (`findAntigravity`). */
  antigravity: () => Promise<InstalledAntigravity>;
  /** Private `--gemini-dir` folder (`antigravityFolder(home)`). */
  profileDir: string;
  /** Rufi AI's sandbox: working folder + protected unreadable paths. */
  sandbox: AgentSandbox;
  /** Scrubbed environment from `antigravityEnvironment()`. */
  env: Readonly<Record<string, string>>;
  /** Whether to pass `--sandbox` to `agy acp` (defaults to true in sandboxed mode). */
  terminalSandbox?: boolean;
  /** Current AI access mode ("sandboxed" by default). */
  access?: () => AgentAccess;
  /** Startup timeout in ms (defaults to 90 s). */
  startMs?: number;
  /** Per-prompt deadline in ms (defaults to 30 min). */
  promptMs?: number;
  /** Stop cancel wait bound in ms (defaults to 15 s). */
  stopMs?: number;
  /** Idle close timeout in ms (defaults to 30 min). */
  idleMs?: number;
  /** Throttle interval for `usage()` in ms (defaults to 5 min). */
  usageCacheMs?: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export type AntigravityAdapter = ProviderAdapter & {
  /** Retires idle sessions whose access mode no longer matches the current setting. */
  refreshAccess: () => Promise<void>;
};

interface ManagedAntigravityConversation {
  conversation: Conversation;
  retireIfAccessChanged: () => Promise<void>;
}

export function antigravityAdapter(
  options: AntigravityAdapterOptions,
): AntigravityAdapter {
  const conversations = new Set<ManagedAntigravityConversation>();
  const usageCacheMs = options.usageCacheMs ?? USAGE_CACHE_MS;
  let cachedUsage: { at: number; windows: UsageWindow[] } | undefined;
  let inFlightUsage: Promise<UsageWindow[]> | undefined;

  return {
    id: "antigravity",
    family: "google",
    models: async (signal) => {
      const binary = await options.antigravity();
      return discoverModels(binary, options, signal);
    },
    open: async (open) => {
      let binary: InstalledAntigravity;
      try {
        binary = await options.antigravity();
      } catch (error) {
        throw new NotOpened("Antigravity isn't available.", { cause: error });
      }
      const managed = await openConversation(binary, options, open);
      conversations.add(managed);
      const close = managed.conversation.close;
      return {
        ...managed.conversation,
        close: async () => {
          conversations.delete(managed);
          await close();
        },
      };
    },
    delete: (ref) => deleteAntigravitySession(options.profileDir, ref),
    usage: async () => {
      const now = Date.now();
      if (cachedUsage && now - cachedUsage.at < usageCacheMs) {
        return cachedUsage.windows;
      }
      if (inFlightUsage) return inFlightUsage;
      inFlightUsage = (async () => {
        let binary: InstalledAntigravity;
        try {
          binary = await options.antigravity();
        } catch {
          return [];
        }
        const windows = await antigravityUsage(binary, options.env);
        if (windows === undefined) return [];
        cachedUsage = { at: Date.now(), windows };
        return windows;
      })().finally(() => {
        inFlightUsage = undefined;
      });
      return inFlightUsage;
    },
    callOf: (meta) => {
      if (!isRecord(meta)) return undefined;
      const token = meta["progressToken"];
      return typeof token === "string" && token !== "" ? token : undefined;
    },
    refreshAccess: async () => {
      await Promise.all(
        [...conversations].map((each) => each.retireIfAccessChanged()),
      );
    },
    close: async () => {
      await Promise.all(
        [...conversations].map((each) => each.conversation.close()),
      );
    },
  };
}

/**
 * Discovers all models and each model's supported `thought_level` options by
 * opening a disposable ACP session, cycling `session/set_config_option("model")`
 * across each model, and removing the temporary session files afterwards.
 */
async function discoverModels(
  binary: InstalledAntigravity,
  options: AntigravityAdapterOptions,
  signal?: AbortSignal,
): Promise<ProviderModel[]> {
  const session = await openAntigravitySession({
    binary,
    profileDir: options.profileDir,
    sandbox: options.sandbox,
    env: options.env,
    ...(options.terminalSandbox !== undefined && {
      terminalSandbox: options.terminalSandbox,
    }),
    ...(options.startMs !== undefined && { startMs: options.startMs }),
    ...(signal && { signal }),
  });
  const sessionId = session.sessionId;
  try {
    const parsed = parseModelList(session.configOptions);
    const effortsByModel = new Map<
      string,
      { efforts: readonly string[]; defaultEffort?: string }
    >();
    if (parsed.current !== undefined) {
      effortsByModel.set(parsed.current, thoughtLevelOf(session.configOptions));
    }
    for (const item of parsed.items) {
      if (signal?.aborted) break;
      if (effortsByModel.has(item.id)) continue;
      try {
        const updated = await session.setModel(item.id, signal);
        effortsByModel.set(item.id, thoughtLevelOf(updated));
      } catch {
        effortsByModel.set(item.id, { efforts: [] });
      }
    }
    return buildProviderModels(parsed.items, effortsByModel);
  } finally {
    await session.close();
    await deleteAntigravitySession(options.profileDir, sessionId).catch(() => {
      return undefined;
    });
  }
}

interface PromptEntry {
  primary: boolean;
  settled: boolean;
}

interface ActiveTurn {
  ref: string;
  stopping: boolean;
  /** True while tearing down a process after a fatal prompt error (distinct from user Stop). */
  terminating: boolean;
  settled: boolean;
  /** True once a mid-turn steer has been sent in this turn. */
  steered: boolean;
  /** Resolves once `turnEnded` has been emitted for this turn. */
  done: PromiseWithResolvers<undefined>;
  /** Resolves once every in-flight prompt RPC in `prompts` has settled. */
  allSettled: PromiseWithResolvers<undefined>;
  /** All prompts belonging to this turn (primary + any mid-turn steers). */
  prompts: Set<PromptEntry>;
  /** SQLite step index before this turn started, for silent error detection. */
  stepIdxBefore: number | undefined;
  /** Tool call state merged across incremental updates by `toolCallId`. */
  tools: Map<string, AcpToolCall>;
  /** Active streaming text item id and accumulated text in the current segment. */
  textItem?: string;
  textSegment: string;
  textCount: number;
  /** Last non-empty assistant answer segment, used as `done.answer`. */
  lastAnswer: string;
  /** Active streaming thinking item id and accumulated thought text. */
  thinkingItem?: string;
  thinkingText: string;
  thinkingCount: number;
  /** Accumulated usage across prompt responses in this turn. */
  usageTotals?: {
    input: number;
    cached: number;
    output: number;
    payloads: unknown[];
  };
  /** If a prompt failed with a fatal reason while another prompt is draining. */
  fatalEnd?: TurnEnd;
}

async function openConversation(
  binary: InstalledAntigravity,
  options: AntigravityAdapterOptions,
  open: OpenOptions,
): Promise<ManagedAntigravityConversation> {
  const stopMs = options.stopMs ?? STOP_MS;
  const idleMs = options.idleMs ?? IDLE_MS;
  const conversationSandbox: AgentSandbox = {
    folder: open.cwd,
    unreadable: options.sandbox.unreadable,
  };

  let model = open.model;
  let effort = open.effort;
  let session: AntigravitySession | undefined;
  let sessionAccess: AgentAccess | undefined;
  let sessionId = open.resume ?? "";
  let sentFirstTurn = open.resume !== undefined;
  let poisoned = false;
  let conversationClosed = false;
  let running: ActiveTurn | undefined;
  let lastTurnRef = "";
  let resting: NodeJS.Timeout | undefined;
  const closingSessions = new WeakSet<AntigravitySession>();

  const emit = (event: ProviderEvent) => {
    open.onEvent(event);
  };

  const rest = () => {
    clearTimeout(resting);
    if (conversationClosed) return;
    if (
      running === undefined &&
      session !== undefined &&
      sessionAccess !== (options.access?.() ?? "sandboxed")
    ) {
      void closeProcess();
      return;
    }
    resting = setTimeout(() => {
      if (running === undefined) void closeProcess();
    }, idleMs);
    resting.unref();
  };

  const flushThinking = (turn: ActiveTurn) => {
    if (turn.thinkingItem === undefined) return;
    emit({
      type: "reasoning",
      turn: turn.ref,
      item: turn.thinkingItem,
      summary: turn.thinkingText,
      payload: { type: "thinking", thinking: turn.thinkingText },
    });
    turn.thinkingItem = undefined;
    turn.thinkingText = "";
  };

  const flushText = (turn: ActiveTurn) => {
    if (turn.textItem === undefined) return;
    emit({
      type: "text",
      turn: turn.ref,
      item: turn.textItem,
      delta: "",
      done: true,
    });
    turn.textItem = undefined;
    turn.textSegment = "";
  };

  const allPromptsSettled = (turn: ActiveTurn) => {
    for (const entry of turn.prompts) {
      if (!entry.settled) return false;
    }
    return true;
  };

  const finishTurn = (turn: ActiveTurn, end: TurnEnd) => {
    if (turn.settled) return;
    turn.settled = true;
    flushThinking(turn);
    flushText(turn);
    if (turn.usageTotals !== undefined) {
      emit({
        type: "turnUsage",
        turn: turn.ref,
        input: turn.usageTotals.input,
        cached: turn.usageTotals.cached,
        output: turn.usageTotals.output,
        payload:
          turn.usageTotals.payloads.length === 1
            ? turn.usageTotals.payloads[0]
            : turn.usageTotals.payloads,
      });
    }
    if (running === turn) running = undefined;
    emit({ type: "turnEnded", turn: turn.ref, end });
    turn.done.resolve(undefined);
    if (end.status === "failed" && end.reason === "signed_out") {
      void closeProcess();
      return;
    }
    rest();
  };

  const handleUpdate = (
    owner: AntigravitySession,
    update: AcpSessionUpdate,
  ) => {
    // Ignore late updates from retired processes.
    if (session !== owner) return;
    const kind = update.sessionUpdate;
    if (kind === "usage_update") {
      const used = update["used"];
      const size = update["size"];
      const turnRef = running?.ref ?? lastTurnRef;
      if (typeof used === "number" && turnRef !== "") {
        emit({
          type: "usage",
          turn: turnRef,
          tokens: used,
          window: typeof size === "number" && size > 0 ? size : null,
        });
      }
      // `usage_update` marks the end of a model reply: start a fresh text item
      // for a follow-up answer when a steer is pending.
      if (running !== undefined && running.steered && !running.settled) {
        flushThinking(running);
        flushText(running);
      }
      return;
    }

    const turn = running;
    if (!turn || turn.settled) return;

    if (kind === "agent_thought_chunk") {
      const content = update["content"];
      const delta =
        isRecord(content) && typeof content["text"] === "string"
          ? content["text"]
          : "";
      if (delta === "" && turn.thinkingItem !== undefined) return;
      if (turn.thinkingItem === undefined) {
        turn.thinkingCount += 1;
        turn.thinkingItem = `${turn.ref}:thinking:${String(turn.thinkingCount)}`;
      }
      turn.thinkingText += delta;
      emit({
        type: "thinking",
        turn: turn.ref,
        item: turn.thinkingItem,
        delta,
      });
      return;
    }

    if (kind === "agent_message_chunk") {
      flushThinking(turn);
      const content = update["content"];
      const delta =
        isRecord(content) && typeof content["text"] === "string"
          ? content["text"]
          : "";
      if (delta === "") return;
      if (turn.textItem === undefined) {
        turn.textCount += 1;
        turn.textItem = `${turn.ref}:text:${String(turn.textCount)}`;
      }
      turn.textSegment += delta;
      turn.lastAnswer = turn.textSegment;
      emit({
        type: "text",
        turn: turn.ref,
        item: turn.textItem,
        delta,
      });
      return;
    }

    if (kind === "tool_call" || kind === "tool_call_update") {
      flushThinking(turn);
      flushText(turn);
      const toolCallId =
        typeof update["toolCallId"] === "string" ? update["toolCallId"] : "";
      if (toolCallId === "") return;
      const merged = mergeToolCall(
        turn.tools.get(toolCallId),
        update as AcpToolCallUpdate,
        toolCallId,
      );
      turn.tools.set(toolCallId, merged);
      emit(stepOf(turn.ref, merged));
      return;
    }

    if (kind === "compaction_update") {
      flushThinking(turn);
      flushText(turn);
      const compactionId =
        typeof update["compactionId"] === "string"
          ? update["compactionId"]
          : `${turn.ref}:compaction`;
      const rawStatus = update["status"];
      const status =
        rawStatus === "failed"
          ? "failed"
          : rawStatus === "completed" || rawStatus === "done"
            ? "done"
            : "running";
      const summary =
        typeof update["summary"] === "string" ? update["summary"] : undefined;
      emit({
        type: "step",
        turn: turn.ref,
        item: compactionId,
        kind: "compaction",
        title: "compaction",
        ...(summary !== undefined && { detail: summary }),
        status,
        payload: withoutImages(update),
      });
    }
  };

  const retireSession = (owner: AntigravitySession | undefined) => {
    if (owner !== undefined && session === owner) {
      session = undefined;
      sessionAccess = undefined;
    }
  };

  const handleExit = (
    owner: AntigravitySession | undefined,
    info: {
      code: number | null;
      signal: NodeJS.Signals | null;
      stderr: string;
    },
  ) => {
    if (owner !== undefined && session !== undefined && session !== owner) {
      return;
    }
    const intentional = owner !== undefined && closingSessions.has(owner);
    retireSession(owner);
    const turn = running;
    if (!turn || turn.settled) return;
    if (turn.stopping) {
      finishTurn(turn, { status: "stopped" });
      return;
    }
    if (turn.terminating) {
      if (turn.fatalEnd !== undefined) finishTurn(turn, turn.fatalEnd);
      return;
    }
    if (intentional) {
      finishTurn(turn, { status: "stopped" });
      return;
    }
    const detail =
      info.code !== null
        ? `Antigravity exited with code ${String(info.code)}.`
        : "Antigravity exited unexpectedly.";
    finishTurn(turn, {
      status: "failed",
      reason: "process_died",
      text: detail,
    });
  };

  const ensureSession = async (
    resumeId?: string,
  ): Promise<AntigravitySession> => {
    const wantedAccess = options.access?.() ?? "sandboxed";
    if (session && !session.isClosed && sessionAccess === wantedAccess) {
      return session;
    }
    if (session && !session.isClosed) {
      await closeProcess();
    }
    session = undefined;
    sessionAccess = undefined;
    const holder: { current?: AntigravitySession } = {};
    const opened = await openAntigravitySession({
      binary,
      profileDir: options.profileDir,
      sandbox: conversationSandbox,
      env: options.env,
      instructions: open.instructions,
      tools: open.tools,
      ...(resumeId !== undefined && { resume: resumeId }),
      model,
      effort,
      access: wantedAccess,
      ...(options.terminalSandbox !== undefined && {
        terminalSandbox: options.terminalSandbox,
      }),
      ...(options.startMs !== undefined && { startMs: options.startMs }),
      ...(options.promptMs !== undefined && { promptMs: options.promptMs }),
      ...(open.signal && { signal: open.signal }),
      onUpdate: (update) => {
        if (holder.current) handleUpdate(holder.current, update);
      },
      onClose: () => {
        // Retire dead RPC transport immediately so no later input hits a closed pipe.
        // Do NOT mark as intentional close so an unexpected crash still reports process_died.
        const current = holder.current;
        if (current && session === current && !closingSessions.has(current)) {
          session = undefined;
          sessionAccess = undefined;
          void current.close();
        }
      },
      onExit: (info) => {
        handleExit(holder.current, info);
      },
    });
    holder.current = opened;
    if (conversationClosed) {
      closingSessions.add(opened);
      await opened.close();
      throw new Error("Conversation closed while opening.");
    }
    session = opened;
    sessionAccess = wantedAccess;
    sessionId = opened.sessionId;
    return opened;
  };

  const closeProcess = async () => {
    clearTimeout(resting);
    const current = session;
    if (!current) return;
    session = undefined;
    sessionAccess = undefined;
    closingSessions.add(current);
    await current.close();
  };

  const finalizeIfDone = (turn: ActiveTurn, response?: AcpPromptResponse) => {
    if (!allPromptsSettled(turn)) return;
    turn.allSettled.resolve(undefined);
    if (turn.settled) return;

    if (turn.stopping || response?.stopReason === "cancelled") {
      finishTurn(turn, { status: "stopped" });
      return;
    }

    if (turn.fatalEnd !== undefined) {
      finishTurn(turn, turn.fatalEnd);
      return;
    }

    const silent = readSilentError(
      options.profileDir,
      sessionId,
      turn.stepIdxBefore,
    );
    if (silent !== undefined) {
      if (silent.poisoned === true) {
        poisoned = true;
        void closeProcess();
      }
      finishTurn(turn, {
        status: "failed",
        reason: silent.reason,
        text: silent.text,
        ...(silent.resetsAt !== undefined && { resetsAt: silent.resetsAt }),
      });
      return;
    }

    if (response?.stopReason === "refusal") {
      finishTurn(turn, {
        status: "failed",
        reason: "usage_limit",
        text: turn.lastAnswer || "Antigravity reached its usage limit.",
      });
      return;
    }

    finishTurn(turn, { status: "done", answer: turn.lastAnswer });
  };

  const settlePromptSuccess = (
    turn: ActiveTurn,
    entry: PromptEntry,
    raw: AcpPromptResponse | null | undefined,
  ) => {
    entry.settled = true;
    const response = isRecord(raw) ? (raw as AcpPromptResponse) : undefined;
    if (!turn.settled && isRecord(response?.usage)) {
      const part = turnUsageOf(turn.ref, response.usage);
      if (turn.usageTotals === undefined) {
        turn.usageTotals = {
          input: part.input,
          cached: part.cached,
          output: part.output,
          payloads: [part.payload],
        };
      } else {
        turn.usageTotals.input += part.input;
        turn.usageTotals.cached += part.cached;
        turn.usageTotals.output += part.output;
        turn.usageTotals.payloads.push(part.payload);
      }
    }
    finalizeIfDone(turn, response);
  };

  const settlePromptFailure = (
    turn: ActiveTurn,
    entry: PromptEntry,
    owner: AntigravitySession,
    error: unknown,
  ) => {
    entry.settled = true;
    if (turn.stopping) {
      if (allPromptsSettled(turn)) {
        turn.allSettled.resolve(undefined);
        finishTurn(turn, { status: "stopped" });
      }
      return;
    }
    if (turn.terminating) {
      if (allPromptsSettled(turn)) turn.allSettled.resolve(undefined);
      return;
    }
    if (closingSessions.has(owner)) {
      if (allPromptsSettled(turn)) {
        turn.allSettled.resolve(undefined);
        finishTurn(turn, { status: "stopped" });
      }
      return;
    }

    const end: TurnEnd = isSignedOutError(error)
      ? {
          status: "failed",
          reason: "signed_out",
          text: messageOf(error),
        }
      : session !== owner || owner.isClosed
        ? {
            status: "failed",
            reason: "process_died",
            text: messageOf(error),
          }
        : error instanceof AcpRpcError
          ? {
              status: "failed",
              reason: "other",
              text: error.message,
            }
          : {
              status: "failed",
              reason: "process_died",
              text: messageOf(error),
            };
    turn.fatalEnd ??= end;

    // Retire the process before finishing on timeouts, transport failures, or
    // multi-prompt failures so no late frames can bleed into a later turn.
    const needsTeardown =
      !(error instanceof AcpRpcError) ||
      end.reason === "signed_out" ||
      !allPromptsSettled(turn);
    if (needsTeardown) {
      turn.terminating = true;
      void closeProcess().then(() => {
        turn.allSettled.resolve(undefined);
        finishTurn(turn, turn.fatalEnd ?? end);
      });
      return;
    }
    turn.allSettled.resolve(undefined);
    finishTurn(turn, turn.fatalEnd);
  };

  const stop = async (turnRef: string) => {
    const turn = running;
    if (!turn || turn.ref !== turnRef) return;
    turn.stopping = true;
    session?.cancel();
    let timer: NodeJS.Timeout | undefined;
    const allDoneInTime = await Promise.race([
      turn.allSettled.promise.then(() => true),
      new Promise<boolean>((resolveTimer) => {
        timer = setTimeout(() => {
          resolveTimer(false);
        }, stopMs);
      }),
    ]).finally(() => {
      clearTimeout(timer);
    });
    if (!allDoneInTime || !allPromptsSettled(turn)) {
      await closeProcess();
    }
    finishTurn(turn, { status: "stopped" });
  };

  // Open immediately so `ref` is known and auth/resume errors surface from `open()`.
  try {
    await ensureSession(open.resume);
  } catch (error) {
    if (error instanceof Missing) throw error;
    if (error instanceof AntigravitySignedOut) {
      throw new NotOpened(error.message, {
        reason: "signed_out",
        cause: error,
      });
    }
    throw new NotOpened("Antigravity couldn't open the conversation.", {
      cause: error,
    });
  }
  rest();

  const onAbort = () => {
    void conversation.close();
  };
  open.signal?.addEventListener("abort", onAbort, { once: true });

  const conversation: Conversation = {
    ref: sessionId,
    startTurn: async (start) => {
      if (running !== undefined) {
        return { status: "not_delivered", text: "A turn is running." };
      }
      if (poisoned) {
        return {
          status: "not_delivered",
          reason: "missing",
          text: "Antigravity's saved conversation can no longer be resumed.",
        };
      }
      clearTimeout(resting);
      let current: AntigravitySession;
      try {
        current = await ensureSession(sessionId !== "" ? sessionId : undefined);
        await current.setModel(start.model);
        await current.setEffort(start.effort);
      } catch (error) {
        rest();
        if (error instanceof Missing) {
          return {
            status: "not_delivered",
            reason: "missing",
            text: "Antigravity no longer keeps this conversation.",
          };
        }
        if (error instanceof AntigravitySignedOut || isSignedOutError(error)) {
          await closeProcess();
          return {
            status: "not_delivered",
            reason: "signed_out",
            text: messageOf(error),
          };
        }
        return {
          status: "not_delivered",
          text: `Antigravity didn't take the turn: ${messageOf(error)}`,
        };
      }

      model = start.model;
      effort = start.effort;
      const parts = [
        ...(open.seed !== undefined && !sentFirstTurn ? [open.seed] : []),
        ...start.input.parts,
      ];
      sentFirstTurn = true;

      const turnRef = randomUUID();
      lastTurnRef = turnRef;
      const primary: PromptEntry = { primary: true, settled: false };
      const turn: ActiveTurn = {
        ref: turnRef,
        stopping: false,
        terminating: false,
        settled: false,
        steered: false,
        done: Promise.withResolvers<undefined>(),
        allSettled: Promise.withResolvers<undefined>(),
        prompts: new Set([primary]),
        stepIdxBefore: readLatestStepIndex(options.profileDir, sessionId),
        tools: new Map(),
        textSegment: "",
        textCount: 0,
        lastAnswer: "",
        thinkingText: "",
        thinkingCount: 0,
      };
      running = turn;

      // Queue `session/prompt` onto stdin BEFORE emitting `turnStarted` so a
      // synchronous `stop()` inside `onEvent` always writes `session/cancel` after it.
      const promptPromise = current.prompt(parts.join("\n\n"));
      emit({ type: "turnStarted", turn: turnRef, inputs: [start.input.id] });

      promptPromise.then(
        (response) => {
          settlePromptSuccess(turn, primary, response);
        },
        (error: unknown) => {
          settlePromptFailure(turn, primary, current, error);
        },
      );
      return { status: "delivered" };
    },
    steer: (steer) => {
      const turn = running;
      const current = session;
      if (
        !turn ||
        turn.settled ||
        turn.stopping ||
        turn.ref !== steer.turn ||
        !current ||
        current.isClosed
      ) {
        return Promise.resolve({
          status: "not_delivered",
          text: turn?.stopping
            ? "Its turn is stopping."
            : "Its turn had ended.",
        });
      }
      const entry: PromptEntry = { primary: false, settled: false };
      turn.steered = true;
      turn.prompts.add(entry);
      current.prompt(steer.input.parts.join("\n\n")).then(
        (response) => {
          settlePromptSuccess(turn, entry, response);
        },
        (error: unknown) => {
          settlePromptFailure(turn, entry, current, error);
        },
      );
      return Promise.resolve({ status: "delivered" });
    },
    stop,
    close: async () => {
      conversationClosed = true;
      open.signal?.removeEventListener("abort", onAbort);
      if (running !== undefined) await stop(running.ref);
      await closeProcess();
    },
  };

  return {
    conversation,
    retireIfAccessChanged: async () => {
      if (
        running === undefined &&
        session !== undefined &&
        sessionAccess !== (options.access?.() ?? "sandboxed")
      ) {
        await closeProcess();
      }
    },
  };
}
