// Google Antigravity behind the provider boundary (@rufi/agents/provider):
// Rufi's agents on the `agy` CLI installed on this Mac, speaking ACP v1 over
// NDJSON stdio (rpc.ts, session.ts). Keeps one warm `agy acp` process per open
// conversation with an idle timer, attaches Rufi's HTTP MCP tools natively,
// maps streaming thinking/text/tool updates and Gemini token counts (items.ts),
// checks Antigravity's SQLite conversation DB for silent API errors, and reads
// MCP call IDs from `_meta.progressToken`.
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
import { antigravityUsage, type InstalledAntigravity } from "./executable.ts";
import {
  buildProviderModels,
  mergeToolCall,
  parseModelList,
  stepOf,
  thoughtLevelOf,
  turnUsageOf,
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

/** How long Stop waits for `session/prompt` to settle after `session/cancel`. */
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
  /** Default working directory used when listing models. */
  cwd: string;
  /** Scrubbed environment from `antigravityEnvironment()`. */
  env: Readonly<Record<string, string>>;
  /** Whether to pass `--sandbox` to `agy acp`. */
  sandbox?: boolean;
  /** Startup timeout in ms (defaults to 90 s). */
  startMs?: number;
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

export function antigravityAdapter(
  options: AntigravityAdapterOptions,
): ProviderAdapter {
  const conversations = new Set<Conversation>();
  const usageCacheMs = options.usageCacheMs ?? USAGE_CACHE_MS;
  let cachedUsage: { at: number; windows: UsageWindow[] } | undefined;

  return {
    id: "antigravity",
    family: "google",
    models: async (signal) => {
      const binary = await options.antigravity();
      return discoverModels(binary, options, signal);
    },
    open: async (open) => {
      const binary = await options.antigravity();
      const conversation = await openConversation(binary, options, open);
      conversations.add(conversation);
      const close = conversation.close;
      return {
        ...conversation,
        close: async () => {
          conversations.delete(conversation);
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
      let binary: InstalledAntigravity;
      try {
        binary = await options.antigravity();
      } catch {
        // Binary missing or unusable: report no usage windows cleanly.
        return [];
      }
      const windows = await antigravityUsage(binary, options.env);
      cachedUsage = { at: Date.now(), windows };
      return windows;
    },
    callOf: (meta) => {
      if (!isRecord(meta)) return undefined;
      const token = meta["progressToken"];
      return typeof token === "string" && token !== "" ? token : undefined;
    },
    close: async () => {
      await Promise.all([...conversations].map((each) => each.close()));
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
    cwd: options.cwd,
    env: options.env,
    ...(options.sandbox !== undefined && { sandbox: options.sandbox }),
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
      if (effortsByModel.has(item.id)) continue;
      try {
        const updated = await session.setModel(item.id);
        effortsByModel.set(item.id, thoughtLevelOf(updated));
      } catch {
        // If switching to one model fails, still keep it listed with no efforts.
        effortsByModel.set(item.id, { efforts: [] });
      }
    }
    return buildProviderModels(parsed.items, effortsByModel);
  } finally {
    await session.close();
    await deleteAntigravitySession(options.profileDir, sessionId).catch(() => {
      // Best-effort cleanup of the disposable model-listing session.
    });
  }
}

interface ActiveTurn {
  ref: string;
  stopping: boolean;
  settled: boolean;
  /** Resolves once `turnEnded` has been emitted for this turn. */
  done: PromiseWithResolvers<undefined>;
  /** Number of in-flight `session/prompt` RPCs (primary + any mid-turn steers). */
  pendingPrompts: number;
  /** SQLite step index before this turn started, for silent error detection. */
  stepIdxBefore: number;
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
  /** Latest prompt response received before all prompts settle. */
  lastResponse?: AcpPromptResponse;
}

async function openConversation(
  binary: InstalledAntigravity,
  options: AntigravityAdapterOptions,
  open: OpenOptions,
): Promise<Conversation> {
  const stopMs = options.stopMs ?? STOP_MS;
  const idleMs = options.idleMs ?? IDLE_MS;

  let model = open.model;
  let effort = open.effort;
  let session: AntigravitySession | undefined;
  let sessionId = open.resume ?? "";
  let sentFirstTurn = open.resume !== undefined;
  let running: ActiveTurn | undefined;
  let lastTurnRef = "";
  let resting: NodeJS.Timeout | undefined;
  let closingProcess = false;

  const emit = (event: ProviderEvent) => {
    open.onEvent(event);
  };

  const rest = () => {
    clearTimeout(resting);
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

  const finishTurn = (turn: ActiveTurn, end: TurnEnd) => {
    if (turn.settled) return;
    turn.settled = true;
    flushThinking(turn);
    flushText(turn);
    if (running === turn) running = undefined;
    emit({ type: "turnEnded", turn: turn.ref, end });
    turn.done.resolve(undefined);
    if (end.status === "failed" && end.reason === "signed_out") {
      void closeProcess();
      return;
    }
    rest();
  };

  const handleUpdate = (update: AcpSessionUpdate) => {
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
        payload: update,
      });
    }
  };

  const handleExit = (
    current: AntigravitySession | undefined,
    info: {
      code: number | null;
      signal: NodeJS.Signals | null;
      stderr: string;
    },
  ) => {
    if (session !== undefined && current !== undefined && session !== current) {
      return;
    }
    session = undefined;
    const turn = running;
    if (!turn || turn.settled) return;
    if (turn.stopping || closingProcess) {
      finishTurn(turn, { status: "stopped" });
      return;
    }
    const detail =
      info.stderr.trim().split("\n").at(-1) ||
      (info.code !== null
        ? `Antigravity exited with code ${String(info.code)}.`
        : "Antigravity exited unexpectedly.");
    finishTurn(turn, {
      status: "failed",
      reason: "process_died",
      text: detail,
    });
  };

  const ensureSession = async (
    resumeId?: string,
  ): Promise<AntigravitySession> => {
    if (session) return session;
    const holder: { current?: AntigravitySession } = {};
    const opened = await openAntigravitySession({
      binary,
      profileDir: options.profileDir,
      cwd: open.cwd,
      env: options.env,
      instructions: open.instructions,
      tools: open.tools,
      ...(resumeId !== undefined && { resume: resumeId }),
      model,
      effort,
      ...(options.sandbox !== undefined && { sandbox: options.sandbox }),
      ...(options.startMs !== undefined && { startMs: options.startMs }),
      ...(open.signal && { signal: open.signal }),
      onUpdate: handleUpdate,
      onExit: (info) => {
        handleExit(holder.current, info);
      },
    });
    holder.current = opened;
    session = opened;
    sessionId = opened.sessionId;
    return opened;
  };

  const closeProcess = async () => {
    clearTimeout(resting);
    const current = session;
    if (!current) return;
    session = undefined;
    closingProcess = true;
    try {
      await current.close();
    } finally {
      closingProcess = false;
    }
  };

  const settlePromptSuccess = (
    turn: ActiveTurn,
    response: AcpPromptResponse,
  ) => {
    if (turn.settled) return;
    turn.lastResponse = response;
    turn.pendingPrompts -= 1;
    if (turn.pendingPrompts > 0) return;

    if (response.usage !== undefined) {
      emit(turnUsageOf(turn.ref, response.usage));
    }

    if (turn.stopping || response.stopReason === "cancelled") {
      finishTurn(turn, { status: "stopped" });
      return;
    }

    const silent = readSilentError(
      options.profileDir,
      sessionId,
      turn.stepIdxBefore,
    );
    if (silent !== undefined) {
      finishTurn(turn, {
        status: "failed",
        reason: silent.reason,
        text: silent.text,
        ...(silent.resetsAt !== undefined && { resetsAt: silent.resetsAt }),
      });
      if (silent.poisoned === true) {
        void closeProcess();
      }
      return;
    }

    if (response.stopReason === "refusal") {
      finishTurn(turn, {
        status: "failed",
        reason: "other",
        text: turn.lastAnswer || "Antigravity refused the turn.",
      });
      return;
    }

    finishTurn(turn, { status: "done", answer: turn.lastAnswer });
  };

  const settlePromptFailure = (turn: ActiveTurn, error: unknown) => {
    if (turn.settled) return;
    turn.pendingPrompts -= 1;
    if (turn.stopping || closingProcess) {
      finishTurn(turn, { status: "stopped" });
      return;
    }
    if (isSignedOutError(error)) {
      finishTurn(turn, {
        status: "failed",
        reason: "signed_out",
        text: messageOf(error),
      });
      return;
    }
    if (session === undefined) {
      finishTurn(turn, {
        status: "failed",
        reason: "process_died",
        text: messageOf(error),
      });
      return;
    }
    if (error instanceof AcpRpcError) {
      finishTurn(turn, {
        status: "failed",
        reason: "other",
        text: error.message,
      });
      return;
    }
    finishTurn(turn, {
      status: "failed",
      reason: "process_died",
      text: messageOf(error),
    });
  };

  const stop = async (turnRef: string) => {
    const turn = running;
    if (!turn || turn.ref !== turnRef) return;
    turn.stopping = true;
    session?.cancel();
    let timer: NodeJS.Timeout | undefined;
    const settledInTime = await Promise.race([
      turn.done.promise.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, stopMs);
      }),
    ]).finally(() => {
      clearTimeout(timer);
    });
    if (!settledInTime || !turn.settled) {
      await closeProcess();
      finishTurn(turn, { status: "stopped" });
    }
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

  const conversation: Conversation = {
    ref: sessionId,
    startTurn: async (start) => {
      if (running !== undefined) {
        return { status: "not_delivered", text: "A turn is running." };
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
      const turn: ActiveTurn = {
        ref: turnRef,
        stopping: false,
        settled: false,
        done: Promise.withResolvers<undefined>(),
        pendingPrompts: 1,
        stepIdxBefore: readLatestStepIndex(options.profileDir, sessionId),
        tools: new Map(),
        textSegment: "",
        textCount: 0,
        lastAnswer: "",
        thinkingText: "",
        thinkingCount: 0,
      };
      running = turn;
      emit({ type: "turnStarted", turn: turnRef, inputs: [start.input.id] });

      current.prompt(parts.join("\n\n")).then(
        (response) => {
          settlePromptSuccess(turn, response);
        },
        (error: unknown) => {
          settlePromptFailure(turn, error);
        },
      );
      return { status: "delivered" };
    },
    steer: (steer) => {
      const turn = running;
      const current = session;
      if (!turn || turn.settled || turn.ref !== steer.turn || !current) {
        return Promise.resolve({
          status: "not_delivered",
          text: "Its turn had ended.",
        });
      }
      turn.pendingPrompts += 1;
      current.prompt(steer.input.parts.join("\n\n")).then(
        (response) => {
          settlePromptSuccess(turn, response);
        },
        (error: unknown) => {
          settlePromptFailure(turn, error);
        },
      );
      return Promise.resolve({ status: "delivered" });
    },
    stop,
    close: async () => {
      if (running !== undefined) await stop(running.ref);
      await closeProcess();
    },
  };

  open.signal?.addEventListener("abort", () => {
    void conversation.close();
  });

  return conversation;
}
