// Every Rufi tool, for the agent and the screens. What the AI is told about
// using them is in the core (core/chat/instructions.ts) and the skills.
import {
  agentStatus,
  readAgent,
  sendAgent,
  setAgentModel,
  startAgent,
  stopAgent,
  usage,
  waitingMessages,
} from "./agents.ts";
import { queryHealthData } from "./analysis.ts";
import { ask, askedResult } from "./ask.ts";
import { briefResult, createBrief } from "./brief.ts";
import { readChat } from "./chat.ts";
import {
  getDeviceReadings,
  getDeviceTrends,
  getDeviceWindow,
} from "./devices.ts";
import { getDocuments, saveReading, sortDocuments } from "./documents.ts";
import { logDose, logDoseFor, readDoses } from "./doses.ts";
import { showFace } from "./face.ts";
import { getHome, proposeHome, proposalResult } from "./home.ts";
import { stageHomeProposal } from "../home/layout.ts";
import { getOverview } from "./overview.ts";
import {
  dismissedResult,
  dismissItems,
  savedResult,
  saveChanges,
} from "./save.ts";
import { getRecords } from "./records.ts";
import {
  answerOf,
  type AgentTools,
  inputSchema,
  Refusal,
  specOf,
  toolCaller,
  type Tool,
  type ToolAnswer,
  type ToolContext,
} from "./registry.ts";
import type { Transaction } from "kysely";
import type { Log } from "../../platform/logs.ts";
import type { ChatRow, ToolCall, Transcripts } from "../chat/transcript.ts";
import { createBrief as makeBrief } from "../briefs/briefs.ts";
import type { Pages } from "../documents/pages.ts";
import {
  keptReading,
  keptUnsaved,
  type SaveReadingAnswer,
  type SaveReadingInput,
  type SaveReadingScope,
} from "../documents/save-reading.ts";
import type { SortAnswer, SortInput, SortScope } from "../documents/sorting.ts";
import { dismissItems as dismissDrafts } from "../record/items.ts";
import { saveChanges as saveToRecord } from "../record/save.ts";
import type { DoseLog } from "../doses/log.ts";
import type { Store } from "../store/database.ts";
import type { Tables } from "../store/tables.ts";

export const TOOLS: readonly Tool[] = [
  getOverview,
  getHome,
  proposeHome,
  getRecords,
  getDocuments,
  readChat,
  saveChanges,
  dismissItems,
  sortDocuments,
  saveReading,
  createBrief,
  ask,
  readDoses,
  logDose,
  getDeviceTrends,
  getDeviceWindow,
  getDeviceReadings,
  queryHealthData,
  showFace,
  startAgent,
  agentStatus,
  sendAgent,
  readAgent,
  stopAgent,
  waitingMessages,
  setAgentModel,
  usage,
];

/** Only the main chat can preview or ask for a decision on screen. */
export const CHAT_ONLY: readonly string[] = [
  ask.name,
  getHome.name,
  proposeHome.name,
];

/** Every tool the chat's agents can be given, by name (sub-agents.ts drops CHAT_ONLY). */
export const CHAT_TOOLS = TOOLS.filter((tool) => tool.callers !== "ui").map(
  (tool) => tool.name,
);

/**
 * The name the agent knows Rufi's MCP server by: on a code-mode model the AI
 * calls `tools.mcp__rufi__get_overview`. tools.json names them rufi.<tool>.
 */
const SERVER = "rufi";

/** The model's tools: their catalog for the MCP server, and their caller. */
export function forAgent(
  context: () => ToolContext,
  log: Log,
  /** The agent's own tools, by name; when not given, all but the chat's own. */
  names?: readonly string[],
) {
  const tools = TOOLS.filter(
    (tool) =>
      tool.callers !== "ui" &&
      (names === undefined
        ? !CHAT_ONLY.includes(tool.name)
        : names.includes(tool.name)),
  );
  return {
    server: SERVER,
    specs: tools.map(specOf),
    call: toolCaller(tools, context, log),
  };
}

/** tools.json: every tool as documentation, generated (pnpm tools:json). */
export function toolsJson(): string {
  const tools = TOOLS.map((tool) => ({
    name: `${SERVER}.${tool.name}`,
    description: tool.description,
    callers: tool.callers,
    readOnly: tool.readOnly,
    destructive: tool.destructive,
    inputSchema: inputSchema(tool),
    examples: tool.examples,
  }));
  return `${JSON.stringify({ tools }, null, 2)}\n`;
}

/** What a call to Rufi's tools runs with, as the door placed it (server/door.ts). */
export interface CallScope {
  /** Whose the agent is: its chat. */
  chat: ChatRow;
  agent: string;
  /** The agent's conversation: the provider's reference, and its number. */
  thread: string;
  conversation: number;
  /** The agent's turn: in the agent database, and as the provider names it. */
  turn: string;
  ref: string;
  /** Rufi's id for the call: `<agent>/<conversation>/<provider call id>`. */
  callId: string;
  /** Rufi's tools the agent may use. */
  tools: readonly string[];
  /** A sub-agent's title, which its lines in the chat name; none for Rufi AI. */
  label?: string;
  /** Optional cancellation signal for this call (e.g. MCP deadline). */
  signal?: AbortSignal;
}

/** What every call of one turn runs with. */
export type TurnScope = Omit<CallScope, "callId" | "signal">;

/**
 * The one Rufi caller, for an agent's turn, from the scope the door placed
 * its calls in; each call gives Rufi's id for it: the agent's own tools, in its chat, the one place
 * the AI can save, sort or make a brief. Each is written with its line in
 * the chat.
 */
export function rufiCaller(
  reader: Store | undefined,
  transcripts: Transcripts,
  log: Log,
  pages?: Pages,
  sort?: {
    run: (
      scope: SortScope,
      input: SortInput,
      trx: Transaction<Tables>,
    ) => Promise<SortAnswer>;
    /** After a sort is kept. */
    done: (personId: string) => void;
  },
  /** The calling agent's agents, from its scope (server/sub-agents.ts). */
  agents?: (scope: TurnScope) => AgentTools,
  reading?: {
    run: (
      scope: SaveReadingScope,
      input: SaveReadingInput,
      trx: Transaction<Tables>,
    ) => Promise<SaveReadingAnswer>;
    /** After a reading is kept. */
    done: (personId: string) => void;
  },
  /** The dose log, which log_dose adds to. */
  doses?: Pick<DoseLog, "add">,
  focusChanged?: (personId: string, revision: number) => void,
) {
  return (scope: TurnScope) => {
    const { chat, ref } = scope;
    const below = agents?.(scope);
    const call = forAgent(
      () => ({
        store: reader,
        personId: chat.personId,
        chatId: chat.id,
        pages,
        agents: below,
      }),
      log,
      scope.tools,
    ).call;
    /**
     * The writes of one call: each commits with its receipt or line and
     * the call with the answer the AI gets, in one transaction, then
     * `kept` says so.
     */
    const writes = (made: ToolCall, kept: () => void): Partial<ToolContext> => {
      return {
        save: async (input, callId) => {
          const saved = await transcripts.saveWithReceipt(
            chat,
            made,
            (trx, at, refs, turnId) =>
              saveToRecord(
                trx,
                {
                  personId: chat.personId,
                  chatId: chat.id,
                  turnId,
                  callId,
                  now: at,
                  refs,
                  ...(made.label && { by: made.label }),
                },
                input,
              ),
            (done) => answerOf(savedResult(done)),
          );
          kept();
          return saved;
        },
        dismiss: async (input, callId) => {
          const dismissed = await transcripts.saveWithReceipt(
            chat,
            made,
            (trx, _at, refs) =>
              dismissDrafts(
                trx,
                { personId: chat.personId, callId, refs },
                input,
              ),
            (done) => answerOf(dismissedResult(done)),
          );
          kept();
          return dismissed;
        },
        sort: async (input, callId) => {
          if (!sort) throw new Refusal("Rufi can't sort documents here.");
          const sorted = await transcripts.withToolCall(
            chat,
            made,
            (trx) =>
              sort.run(
                {
                  personId: chat.personId,
                  chatId: chat.id,
                  agentTurnId: ref,
                  callId,
                },
                input,
                trx,
              ),
            answerOf,
          );
          kept();
          sort.done(chat.personId);
          return sorted;
        },
        // Kept without its page text: that goes with its document.
        saveReading: async (input, callId) => {
          if (!reading) throw new Refusal("Rufi can't save a reading here.");
          const saved = await transcripts.withToolCall(
            chat,
            { ...made, input: keptReading(input, true) },
            (trx) =>
              reading.run(
                {
                  personId: chat.personId,
                  chatId: chat.id,
                  callId,
                  line: below?.line() ?? [scope.agent],
                },
                input,
                trx,
              ),
            answerOf,
          );
          kept();
          reading.done(chat.personId);
          return saved;
        },
        logDose: (input, callId) => {
          if (!doses) throw new Refusal("Rufi can't log a dose here.");
          return logDoseFor(
            doses,
            reader,
            chat.personId,
            input,
            callId,
            transcripts.now(),
          );
        },
        brief: async (input, callId) => {
          const written = await transcripts.briefWithLine(
            chat,
            made,
            (trx, at, turnId) =>
              makeBrief(
                trx,
                {
                  personId: chat.personId,
                  chatId: chat.id,
                  turnId,
                  callId,
                  now: at,
                },
                input,
              ),
            (done) => answerOf(briefResult(done)),
          );
          kept();
          return written;
        },
        // Rufi AI's alone: the door names a sub-agent by its title.
        ...(scope.label === undefined && {
          proposeHome: async (input, callId) => {
            const preview = await transcripts.homeWithCall(
              chat,
              made,
              (query, turnId) => {
                if (!turnId)
                  throw new Refusal("Focus needs an active chat turn.");
                return stageHomeProposal({ query }, chat.personId, {
                  turnId,
                  callId,
                  baseRevision: input.base_revision,
                  layout: { v: 1, blocks: input.blocks },
                });
              },
              (done) => answerOf(proposalResult(done)),
            );
            kept();
            if (preview.state === "pending")
              focusChanged?.(chat.personId, preview.baseRevision);
            return preview;
          },
          ask: async (input) => {
            const asked = await transcripts.askWithCard(
              chat,
              made,
              { kind: "choice", ...input },
              (done) => answerOf(askedResult(done)),
            );
            kept();
            return asked;
          },
        }),
      };
    };
    return async (
      name: string,
      input: unknown,
      callId: string,
      signal?: AbortSignal,
    ): Promise<ToolAnswer> => {
      const own = { kept: false };
      const answer = await call(name, input, callId, {
        ...writes(
          {
            agent: scope.agent,
            agentTurn: scope.turn,
            ref,
            callId,
            tool: name,
            input,
            startedAt: transcripts.now(),
            ...(scope.label !== undefined && { label: scope.label }),
          },
          () => {
            own.kept = true;
          },
        ),
        ...(signal !== undefined && { signal }),
      });
      if (own.kept) return { ...answer, kept: true };
      // A reading not saved is kept without its page text too.
      return name === saveReading.name
        ? {
            ...answer,
            keep: await keptUnsaved(reader, chat.personId, input, answer),
          }
        : answer;
    };
  };
}
