// The agent system as Rufi starts it (docs/adr/0024). The package keeps its
// own database beside the record; before anything goes to a provider, the
// two are brought into step in this order (docs/how-rufi-works.md): a new
// agent database ends Rufi's links to the old one; owners and admission
// agree; each chat has its own agent, Rufi AI, which takes over the chat's
// thread; and Rufi reads the events it hasn't. Dispatching starts after
// Rufi's own recovery (core.ts).
import { join } from "node:path";
import { DEFAULT_EFFORT } from "@rufi/contracts";
import { createAgents, type Agents, type Host } from "@rufi/agents/agents";
import type { ProviderAdapter, ProviderEvent } from "@rufi/agents/provider";
import type { AgentStore, StoredEvent } from "@rufi/agents/store";
import type { Kysely } from "kysely";
import { v7 as uuid } from "uuid";
import { chatAgents, type Unrooted } from "../core/chat/agents.ts";
import type { Store } from "../core/store/database.ts";
import type { Tables } from "../core/store/tables.ts";
import { errorCode, type Log } from "../platform/logs.ts";

/** `agents.sqlite` in Rufi's data folder. */
export const agentsPath = (home: string) => join(home, "agents.sqlite");

export interface AgentSystem {
  agents: Agents;
  /** The chat's own agent, Rufi AI: made, owned and admitted if it has none. */
  root: (chatId: string) => Promise<string>;
  /** Stops reading events and lets go of every conversation. */
  close: () => Promise<void>;
}

/**
 * Applies an event of the agent database to Rufi's record, with `advance`
 * (Rufi's cursor, past this event) in the same transaction. False: the
 * event changes nothing there.
 */
export type Apply = (
  event: StoredEvent,
  advance: (trx: Kysely<Tables>) => Promise<void>,
  /** The agents as they are now. */
  agents: Agents,
) => Promise<boolean>;

export async function startAgents(options: {
  store: AgentStore;
  /** The record, written. */
  record: Store;
  adapters: readonly ProviderAdapter[];
  /** What a conversation opens with, and Rufi's claim of each hand-over. */
  host: Pick<Host, "opening" | "outdated" | "claim">;
  /** What the package shows of each open conversation as it comes. */
  live?: (agent: string, conversation: string, event: ProviderEvent) => void;
  /**
   * A new conversation of an owned agent, once in the ledger, before any
   * of Rufi's content goes into it.
   */
  opened?: Host["ledger"];
  /** What Rufi applies of the events it reads. */
  apply?: Apply;
  /** Rufi AI's tools, by name, and where it works. */
  tools: readonly string[];
  cwd: string;
  /** A chat's model when it has chosen none. */
  model: string;
  log: Log;
  now?: () => string;
}): Promise<AgentSystem> {
  const { store, log } = options;
  const kept = chatAgents(options.record, options.now);
  const failed = (error: unknown) => {
    log("agents.failed", { error: errorCode(error) });
  };

  // 1. A new agent database: its agents' work is gone, and Rufi's links to
  // the old one end.
  let cursor = await kept.begin(store.fresh);

  // Rufi reads the events after its cursor one reading at a time, until
  // none is left. What it applies of one moves the cursor in the same
  // transaction.
  let reading = Promise.resolve();
  const read = () => {
    reading = reading
      .then(async () => {
        for (;;) {
          const events = store.eventsAfter(cursor);
          const last = events.at(-1);
          if (!last) return;
          for (const event of events) {
            const applied = await options.apply?.(
              event,
              (trx) => kept.advance(event.number, trx),
              agents,
            );
            if (applied) cursor = event.number;
          }
          if (cursor < last.number) {
            await kept.advance(last.number);
            cursor = last.number;
          }
        }
      })
      .catch(failed);
    return reading;
  };

  const agents = createAgents({
    store,
    adapters: options.adapters,
    host: {
      ...options.host,
      // Rufi answers a claim once it has read what the package did before
      // it: a steer the provider refused is waiting again in Rufi's queue
      // before the next turn claims it.
      claim: async (claim) => {
        await read();
        return options.host.claim(claim);
      },
      ledger: async (entry) => {
        await kept.ledger(entry);
        await options.opened?.(entry);
      },
    },
    onError: failed,
    ...(options.live && { live: options.live }),
  });

  // 2. Owners and admission agree: an agent with no owner, admitted or
  // not, goes with everything below it and its waiting inputs; an owner
  // whose agent is gone goes; an owned agent is admitted. Each chat's own
  // agent has Rufi's tools as they are now; the agents it starts keep the
  // ones they were given.
  const owners = await kept.owners();
  const owned = new Set(owners.map((owner) => owner.agent));
  const unowned = agents.list().filter((id) => !owned.has(id));
  if (unowned.length > 0) await agents.forget(unowned);
  for (const owner of owners) {
    const agent = agents.get(owner.agent);
    if (!agent) {
      await kept.drop(owner.agent);
      continue;
    }
    if (owner.root) {
      agents.configure(agent.id, {
        model: agent.model,
        effort: agent.effort,
        tools: options.tools,
      });
    }
    agents.admit(agent.id);
  }

  // Each chat's own agent: made, owned (with the thread it takes over, in
  // the ledger), then admitted. A crash between leaves an agent with no
  // owner, removed above at the next start, or an owner, admitted there.
  const make = async (chat: Unrooted) => {
    const id = uuid();
    agents.create({
      id,
      title: "Rufi AI",
      provider: chat.thread?.provider ?? "codex",
      model: chat.model ?? chat.thread?.model ?? options.model,
      effort: chat.effort ?? DEFAULT_EFFORT,
      tools: options.tools,
      cwd: options.cwd,
      ...(chat.thread && { adopt: chat.thread.ref }),
    });
    await kept.own(
      { agent: id, personId: chat.personId, chatId: chat.chatId, root: true },
      chat.thread,
    );
    agents.admit(id);
    return id;
  };
  for (const chat of await kept.unrooted()) await make(chat);

  // 3. Rufi reads every event after its cursor, now and as they commit.
  const unfollow = store.onCommit(() => void read());
  await read();

  const making = new Map<string, Promise<string>>();
  return {
    agents,
    root: async (chatId) => {
      const found = await kept.root(chatId);
      if (found !== undefined) return found;
      let pending = making.get(chatId);
      if (!pending) {
        pending = (async () => {
          const again = await kept.root(chatId);
          if (again !== undefined) return again;
          const [chat] = await kept.unrooted(chatId);
          if (!chat) throw new Error(`No chat ${chatId}.`);
          return make(chat);
        })().finally(() => {
          making.delete(chatId);
        });
        making.set(chatId, pending);
      }
      return pending;
    },
    close: async () => {
      unfollow();
      await reading;
      await agents.close();
    },
  };
}
