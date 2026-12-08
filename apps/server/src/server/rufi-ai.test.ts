// Rufi AI on the agent package: agent_cursor and reply persistence commit or
// roll back in one SQLite transaction, and replaying from cursor 0 writes every
// reply exactly once.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeProvider } from "@rufi/agents/fake";
import type { ProviderAdapter, ProviderEvent } from "@rufi/agents/provider";
import { openAgentStore, type AgentStore } from "@rufi/agents/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { chatQueue } from "../core/chat/queue.ts";
import {
  transcripts as openTranscripts,
  type ChatRow,
} from "../core/chat/transcript.ts";
import { readings } from "../core/documents/reading.ts";
import {
  databasePath,
  openWritable,
  type Store,
} from "../core/store/database.ts";
import { agentsPath } from "./agents.ts";
import { chat as openChat } from "./chat.ts";
import { mcpKeys } from "./mcp.ts";
import { startRufiAi } from "./rufi-ai.ts";

let home: string;
let record: Store;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-ai-"));
  record = openWritable(databasePath(home));
  record.db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional');
    INSERT INTO chats (id, person_id, created_at)
      VALUES ('c-asha', 'asha', '2026-10-08T09:00:00Z');
  `);
});

afterEach(async () => {
  record.close();
  await rm(home, { recursive: true, force: true });
});

const rows = (sql: string) =>
  record.db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

async function start(adapter: ProviderAdapter, logged: string[] = []) {
  const store = openAgentStore(agentsPath(home));
  const transcripts = openTranscripts(record);
  const system = await startRufiAi({
    store,
    record,
    transcripts,
    adapters: [adapter],
    tools: [],
    cwd: join(home, "ai"),
    model: "fake-model",
    log: (event) => logged.push(event),
  });
  await transcripts.interruptRunning();
  const chat = openChat({
    transcripts,
    queue: chatQueue(record),
    readings: readings(record),
    signIn: () =>
      Promise.resolve({ state: "signed_in", account: null, text: null }),
    agent: system.rufiAi,
    mcp: { url: () => "http://127.0.0.1:9/mcp", keys: mcpKeys() },
    rules: () => ({ instructions: "Fictional rules.", version: "rules-1" }),
    tools: {
      specs: [],
      caller: () => () => Promise.reject(new Error("No tools here.")),
    },
    log: () => undefined,
  });
  await chat.carryAll();
  await system.agents.dispatch();
  const row = async () => (await transcripts.chat("asha")) as ChatRow;
  return {
    store,
    system,
    row,
    send: async (id: string, text: string) =>
      chat.send(await row(), id, text, []),
    running: async () => {
      const agent = await system.root("c-asha");
      return vi.waitFor(() => {
        const current = system.agents.current(agent);
        if (current?.status !== "running") throw new Error("Not running.");
        return current.ref;
      });
    },
    close: async () => {
      await chat.close();
      await system.close();
      store.close();
    },
  };
}

const cursor = () =>
  Number(rows("SELECT number FROM agent_cursor")[0]?.["number"]);
const lastEvent = (store: AgentStore) =>
  store.eventsAfter(0, Number.MAX_SAFE_INTEGER).at(-1)?.number ?? 0;
const replies = () =>
  rows(
    "SELECT id, text, status FROM transcript_entries WHERE kind = 'reply' ORDER BY seq",
  );

it("commits agent_cursor and replies in one transaction, rolls back together on failure, and replays idempotently from cursor 0", async () => {
  const fake = fakeProvider({ id: "codex", script: { turn: "runs" } });
  let emit: (event: ProviderEvent) => void = () => undefined;
  const adapter: ProviderAdapter = {
    ...fake.adapter,
    open: (options) => {
      emit = options.onEvent;
      return fake.adapter.open(options);
    },
  };
  const logged: string[] = [];
  let rufi = await start(adapter, logged);

  await rufi.send("message-1", "What was my last TSH?");
  const first = await rufi.running();
  emit({
    type: "text",
    turn: first,
    item: "answer-1",
    delta: "Your last TSH",
  });
  await vi.waitFor(() => {
    expect(replies()).toHaveLength(1);
  });

  // Trigger write failure after cursor would advance: both must roll back.
  record.db.exec(`
    CREATE TRIGGER fictional_failure BEFORE UPDATE OF text ON transcript_entries
    WHEN NEW.text = 'Your last TSH was 2.1.'
    BEGIN SELECT RAISE(ABORT, 'A fictional write failure.'); END;
  `);
  const thread = (await rufi.row()).threadId ?? "";
  fake.end(thread, { status: "done", answer: "Your last TSH was 2.1." });
  await vi.waitFor(() => {
    expect(logged).toContain("agents.failed");
  });
  expect(rufi.store.eventsAfter(cursor()).map((event) => event.type)).toContain(
    "turn.ended",
  );

  // Drop trigger and wake cursor: full reply lands and cursor advances.
  record.db.exec("DROP TRIGGER fictional_failure");
  rufi.system.agents.configure(await rufi.system.root("c-asha"), {
    model: "fake-model",
    effort: "low",
  });
  await vi.waitFor(() => {
    expect(cursor()).toBe(lastEvent(rufi.store));
  });
  const whole = replies();
  expect(whole).toEqual([
    expect.objectContaining({ text: "Your last TSH was 2.1.", status: "done" }),
  ]);

  // Replay entire agent event log from cursor 0: replies are written once.
  await rufi.close();
  record.db.exec("UPDATE agent_cursor SET number = 0");
  rufi = await start(adapter);
  await vi.waitFor(() => {
    expect(cursor()).toBe(lastEvent(rufi.store));
  });
  expect(replies()).toEqual(whole);
  await rufi.close();
});
