// Chat-layer security, auditability, idempotency, tool-scoping, and provider
// isolation on the scripted Codex and Claude adapters.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { ANSWER } from "@rufi/agents/contract";
import { fakeProvider } from "@rufi/agents/fake";
import type { OpenOptions, ProviderAdapter } from "@rufi/agents/provider";
import {
  CLAUDE_SIGNED_OUT,
  signedOutMessage,
  type Entry,
  type ProviderStatus,
} from "@rufi/contracts";
import { v7 as uuid } from "uuid";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeClaude } from "../../tests/fake-claude.ts";
import type { Scenario } from "../../tests/fake-codex.ts";
import { callTool, type McpServerConfig } from "../../tests/mcp-client.ts";
import { rufiAiFor } from "../../tests/rufi-ai.ts";
import { addSent } from "../../tests/sent.ts";
import { claudeAdapter } from "../agent/claude/adapter.ts";
import { claudeFolder } from "../agent/claude/executable.ts";
import { codexAdapter } from "../agent/codex/adapter.ts";
import type { Deadlines } from "../agent/codex/appserver.ts";
import { chatAgents } from "../core/chat/agents.ts";
import { subAgentInstructions } from "../core/chat/instructions.ts";
import { chatQueue, type ChatQueue } from "../core/chat/queue.ts";
import {
  transcripts as openTranscripts,
  type ChatRow,
  type Transcripts,
} from "../core/chat/transcript.ts";
import { documents } from "../core/documents/documents.ts";
import { pages } from "../core/documents/pages.ts";
import { readings } from "../core/documents/reading.ts";
import { saveReading } from "../core/documents/save-reading.ts";
import { sorting } from "../core/documents/sorting.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../core/store/database.ts";
import { forAgent, rufiCaller, TOOLS } from "../core/tools/tools.ts";
import { agentsPath } from "./agents.ts";
import {
  chat as openChat,
  newThreadContext,
  withRefs,
  type Chat,
} from "./chat.ts";
import { agentSetup, claudeSetup } from "./core.ts";
import { mcpEndpoint, mcpKeys, serveMcp } from "./mcp.ts";
import { subAgents } from "./sub-agents.ts";

const FAKE = join(import.meta.dirname, "../../tests/fake-codex.ts");

let home: string;
let store: Store;
let transcripts: Transcripts;
let queue: ChatQueue;
let chat: Chat | undefined;
let ai: Awaited<ReturnType<typeof rufiAiFor>> | undefined;
let codex: ProviderAdapter | undefined;
let signIns: Record<string, ProviderStatus>;
let admitted: string[];
let served: { port: number; close: () => Promise<void> } | undefined;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-chat-"));
  store = openWritable(databasePath(home));
  store.db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional');
    INSERT INTO chats (id, person_id, created_at)
      VALUES ('c-asha', 'asha', '2026-10-01T09:00:00Z');
  `);
  transcripts = openTranscripts(store);
  queue = chatQueue(store);
  signIns = {};
  admitted = [];
});

afterEach(async () => {
  await chat?.close();
  chat = undefined;
  await ai?.close();
  ai = undefined;
  await served?.close();
  served = undefined;
  store.close();
  await rm(home, { recursive: true, force: true });
});

async function startChat(
  options: {
    scenario?: Scenario;
    deadlines?: Partial<Deadlines>;
    waitFor?: (tool: string) => Promise<void> | undefined;
    other?: ProviderAdapter;
    others?: ProviderAdapter[];
  } = {},
): Promise<Chat> {
  const again = chat !== undefined;
  await chat?.close();
  await ai?.close();
  await served?.close();
  const reader = openReadOnly(databasePath(home));
  const log = () => undefined;
  const tools = forAgent(
    () => ({ store: reader, personId: undefined }),
    log,
    TOOLS.map((tool) => tool.name),
  );
  const keys = mcpKeys();
  let port = 0;
  served = await serveMcp(
    mcpEndpoint({
      keys,
      port: () => port,
      log,
    }),
  );
  port = served.port;
  codex = codexAdapter({
    home,
    ...agentSetup(home),
    command: { file: process.execPath, args: [FAKE] },
    env: {
      PATH: process.env["PATH"] ?? "",
      FAKE_CODEX: JSON.stringify(options.scenario ?? {}),
      FAKE_CODEX_LOG: join(home, "fake.jsonl"),
    },
    version: "0.0.0",
    deadlines: { requestMs: 10_000, ...options.deadlines },
    log,
  });
  const others = [
    ...(options.other ? [options.other] : []),
    ...(options.others ?? []),
  ];
  const system = await rufiAiFor({
    home,
    record: store,
    transcripts,
    adapter: codex,
    ...(others.length > 0 && { others }),
    tools: tools.specs.map((spec) => spec.name),
  });
  ai = system;
  if (again) await transcripts.interruptRunning();
  chat = openChat({
    transcripts,
    queue,
    readings: readings(store),
    signIn: (provider) =>
      Promise.resolve(
        signIns[provider] ?? {
          state: "signed_in",
          account: "asha@example.com",
          text: null,
        },
      ),
    agent: ai.agent,
    mcp: { url: () => `http://127.0.0.1:${String(port)}/mcp`, keys },
    rules: ({ region, replies }, helper) =>
      helper
        ? {
            instructions: `Rufi's rules 1 for ${helper.title}, for ${region ?? "no region"}.`,
            version: `rules-1-${region ?? ""}-${helper.title}`,
          }
        : {
            instructions: `Rufi's rules 1, for ${region ?? "no region"}, ${replies.style} replies${replies.words === "" ? "" : `, ${replies.words}`}.`,
            version: `rules-1-${region ?? ""}-${replies.style}${replies.words === "" ? "" : `-${replies.words}`}`,
          },
    tools: {
      specs: tools.specs,
      caller: (scope) => {
        const call = rufiCaller(
          reader,
          transcripts,
          log,
          reader && pages(reader, home),
          { run: sorting(store).sort, done: () => undefined },
          subAgents({
            agents: system.agents,
            kept: chatAgents(store),
            record: store,
            queue,
            log: () => undefined,
            messages: () => {
              if (!chat) throw new Error("no chat");
              return chat.queue;
            },
            signIn: (provider) =>
              Promise.resolve(
                signIns[provider] ?? {
                  state: "signed_in",
                  account: "asha@example.com",
                  text: null,
                },
              ),
            usage: system.usage,
          }),
          { run: saveReading(), done: () => undefined },
        )(scope);
        return async (name, input, callId) => {
          admitted.push(name);
          await options.waitFor?.(name);
          return call(name, input, callId);
        };
      },
    },
    log,
  });
  await chat.carryAll();
  await ai.dispatch();
  return chat;
}

const saveHeadache = {
  tool: "save_changes",
  arguments: {
    changes: [
      {
        kind: "symptom",
        action: "add",
        fields: { name: "Headache" },
      },
    ],
  },
};

const chatRow = async (): Promise<ChatRow> => {
  const found = await transcripts.chat("asha");
  if (!found) throw new Error("no chat");
  return found;
};

const say = (c: ChatRow, text: string) => {
  if (!chat) throw new Error("no chat");
  return chat.send(c, uuid(), text, []);
};

const waiting = async () =>
  (await queue.list(await chatRow())).items.map((item) => [
    item.text,
    item.state,
    item.held,
  ]);

function ownCall(call: string, chatId = "c-asha", conversation = 1): string {
  const owner = store.db
    .prepare("SELECT agent_id FROM agent_owners WHERE chat_id = ? AND root = 1")
    .get(chatId);
  return `${String(owner?.["agent_id"])}/${String(conversation)}/${call}`;
}

function agentRows(
  query = "SELECT id, parent_id, title, status, result FROM agents ORDER BY rowid",
): Record<string, unknown>[] {
  const db = new DatabaseSync(agentsPath(home), { readOnly: true });
  try {
    return db
      .prepare(query)
      .all()
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

async function scriptedClaude(script: { signedIn?: boolean } = {}) {
  const fake = fakeClaude(script);
  const asked: Options[] = [];
  const opened: OpenOptions[] = [];
  const adapter = claudeAdapter({
    claude: () =>
      Promise.resolve({ path: "/fictional/claude", version: "2.1.314" }),
    ...(await claudeSetup(home, {})),
    query: (run) => {
      asked.push(run.options ?? {});
      return fake.query(run);
    },
    sessions: fake.sessions,
  });
  return {
    adapter: {
      ...adapter,
      open: (options: OpenOptions) => {
        opened.push(options);
        return adapter.open(options);
      },
    },
    sessions: () => asked.filter((options) => options.sessionId !== undefined),
    opened,
  };
}

async function transcript() {
  const snapshot = await transcripts.page(await chatRow());
  return {
    entries: snapshot.entries.map((e: Entry) => [e.kind, e.text]),
    turns: snapshot.turns,
    all: snapshot.entries,
  };
}

async function until(
  ready: () => Promise<boolean>,
  ms = 10_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ready().catch(() => false))) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(20);
  }
}

const ended = (n = 1) =>
  until(
    async () =>
      (await transcript()).turns.filter((t) => t.status !== "running").length >=
      n,
  );

const running = () =>
  until(async () =>
    (await transcript()).turns.some((t) => t.status === "running"),
  );

const agentTurn = () =>
  (
    store.db.prepare("SELECT agent_turn_id FROM turns").get() as {
      agent_turn_id: string;
    }
  ).agent_turn_id;

const threadMcp = async (index = 0) => {
  const lines = (await readFile(join(home, "fake.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          received?: {
            method?: string;
            params?: {
              config?: { mcp_servers?: { rufi?: McpServerConfig } };
            };
          };
        },
    );
  const start = lines.filter((l) => l.received?.method === "thread/start")[
    index
  ];
  const server = start?.received?.params?.config?.mcp_servers?.rufi;
  if (!server) throw new Error("the thread got no MCP server");
  return server;
};

describe("chat security, auditability, and provider isolation", () => {
  it("runs an MCP call for the bearer key's own chat, ignoring spoofed _meta for another chat", async () => {
    await startChat({ scenario: { bare: true } });
    store.db.exec(`
      INSERT INTO people (id, display_name) VALUES ('ravi', 'Ravi Fictional');
      INSERT INTO chats (id, person_id, created_at)
        VALUES ('c-ravi', 'ravi', '2026-10-01T09:00:00Z');
    `);
    const asha = await chatRow();
    const ravi = await transcripts.chat("ravi");
    if (!ravi) throw new Error("no chat");
    await say(asha, "hang quiet: I have a headache");
    await running();
    await say(ravi, "hang quiet: hello");
    await until(async () => {
      const row = await transcripts.chat("ravi");
      return (
        row?.threadId !== null &&
        row?.threadId !== undefined &&
        chat?.agent.activeTurn(row.threadId) !== undefined
      );
    });
    const { threadId } = await chatRow();
    const ashaReply = { threadId: threadId ?? "", turnId: agentTurn() };
    const raviServer = await threadMcp(1);
    const read = await callTool(raviServer, {
      name: "get_overview",
      arguments: {},
      ...ashaReply,
      callId: "ravi-read",
    });
    await callTool(raviServer, {
      name: "save_changes",
      arguments: saveHeadache.arguments,
      ...ashaReply,
      callId: "ravi-save",
    });
    expect(read.result?.["content"]).toEqual([
      {
        type: "text",
        text: expect.stringContaining('"person":"Ravi Fictional"') as string,
      },
    ]);
    expect(store.db.prepare("SELECT person_id FROM symptoms").all()).toEqual([
      { person_id: "ravi" },
    ]);
    expect(
      (await transcript()).entries.filter(([kind]) => kind === "receipt"),
    ).toEqual([]);
  });

  it("refuses MCP calls when no reply is running or after Stop; a save admitted before Stop still lands", async () => {
    const release = Promise.withResolvers<undefined>();
    await startChat({
      scenario: {
        callsByText: {
          "hang: I have a headache": [saveHeadache],
        },
        ignoreInterrupt: true,
      },
      waitFor: (tool) =>
        tool === "save_changes" ? release.promise : undefined,
      deadlines: { interruptAckMs: 1_000, interruptEndMs: 1_000 },
    });
    const c = await chatRow();
    await say(c, "Hello");
    await ended(1);

    // No reply running: refused with zero DB trace.
    const { threadId } = await chatRow();
    const idle = await callTool(await threadMcp(), {
      name: "save_changes",
      arguments: saveHeadache.arguments,
      callId: "call-late",
      threadId: threadId ?? "",
      turnId: agentTurn(),
    });
    expect(idle.result).toEqual({
      content: [
        { type: "text", text: '{"ok":false,"error":"No reply is running."}' },
      ],
      isError: true,
    });
    expect(store.db.prepare("SELECT * FROM tool_calls").all()).toEqual([]);
    expect(store.db.prepare("SELECT * FROM symptoms").all()).toEqual([]);

    // Save admitted before Stop lands with its receipt; call after Stop is refused.
    await say(await chatRow(), "hang: I have a headache");
    await until(() => Promise.resolve(admitted.includes("save_changes")));
    const turnId = (
      store.db
        .prepare("SELECT agent_turn_id FROM turns ORDER BY rowid DESC LIMIT 1")
        .get() as { agent_turn_id: string }
    ).agent_turn_id;
    const stopping = chat?.stop(await chatRow());
    await until(() =>
      Promise.resolve(chat?.agent.activeTurn(threadId ?? "") === undefined),
    );
    const afterStop = await callTool(await threadMcp(), {
      name: "save_changes",
      arguments: saveHeadache.arguments,
      callId: "call-after-stop",
      threadId: threadId ?? "",
      turnId,
    });
    expect(afterStop.result?.["isError"]).toBe(true);
    release.resolve(undefined);
    await stopping;
    await ended(2);
    await until(async () =>
      (await transcript()).entries.some(([kind]) => kind === "receipt"),
    );
    expect(
      (await transcript()).entries.filter(([kind]) => kind === "receipt"),
    ).toEqual([["receipt", "**Saved**\n\n- Added symptom **Headache**"]]);
    expect(store.db.prepare("SELECT call_id FROM tool_calls").all()).toEqual([
      { call_id: ownCall("call-0") },
    ]);
  });

  it("refuses save_changes on Rufi-origin event turns that have no user message", async () => {
    await startChat({ scenario: { calls: [saveHeadache] } });
    await chat?.event("asha", {
      kind: "test",
      line: "Lab report read",
      facts: { line: "Lab report read" },
      ask: "Note: Lab report read",
    });
    await ended(1);
    const calls = store.db
      .prepare("SELECT tool, ok, answer FROM tool_calls")
      .all() as { tool: string; ok: number; answer: string }[];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tool: "save_changes", ok: 0 });
    expect(calls[0]?.answer).toContain(
      "This turn has no message of the user's",
    );
    expect(store.db.prepare("SELECT * FROM symptoms").all()).toEqual([]);
    expect(await waiting()).toEqual([]);
  });

  it("refuses sending another person's document or report chip", async () => {
    store.db.exec(`
      INSERT INTO people (id, display_name) VALUES ('ravi', 'Ravi Fictional');
      INSERT INTO files (id, size, media_type, created_at) VALUES ('f-1', 1, 'application/pdf', '2026-10-01T09:00:00Z');
      INSERT INTO documents (id, person_id, added_at, added_from, version, sent_at)
        VALUES ('doc-r', 'ravi', '2026-10-01T09:00:00Z', 'chat', 1, '2026-10-01T09:00:00Z');
      INSERT INTO document_pages (person_id, document_id, position, file_id, page_in_file, file_name)
        VALUES ('ravi', 'doc-r', 1, 'f-1', 1, 'Ravi lipid panel.pdf');
      INSERT INTO reports (id, person_id, document_id, issuer, collected)
        VALUES ('rep-r', 'ravi', 'doc-r', 'Lakeside Diagnostics', '2026-06-30');
    `);
    await startChat();
    const c = await chatRow();
    for (const theirs of [
      { type: "document", id: "doc-r" },
      { type: "report", id: "rep-r" },
    ] as const) {
      await expect(chat?.send(c, uuid(), "And this", [theirs])).rejects.toThrow(
        "Something added to this message isn't in this person's record. Take it out of the message and add it again.",
      );
    }
    expect(await waiting()).toEqual([]);
  });

  it("rolls back a health-record save completely when persisting tool_calls fails", async () => {
    await startChat({ scenario: { calls: [saveHeadache] } });
    const c = await chatRow();
    store.db.exec(
      "CREATE TEMP TRIGGER full BEFORE INSERT ON tool_calls BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END",
    );
    await say(c, "hang");
    await ended();
    expect((await transcript()).turns).toMatchObject([
      { status: "failed", endReason: "save_failed" },
    ]);
    const answered = (await readFile(join(home, "fake.jsonl"), "utf8"))
      .split("\n")
      .filter((line) => line.includes('"answered":"tools/call"'));
    expect(answered).toHaveLength(1);
    expect(answered[0]).toContain("Rufi couldn't keep this call");
    expect(store.db.prepare("SELECT * FROM symptoms").all()).toEqual([]);
    expect(
      (await transcript()).entries.filter(([kind]) => kind === "receipt"),
    ).toEqual([]);
  });

  it("saves once when the same save_changes call replays by its id, returning the same receipt", async () => {
    await startChat({
      scenario: {
        calls: [
          { ...saveHeadache, id: "call-same" },
          { ...saveHeadache, id: "call-same" },
        ],
      },
    });
    const c = await chatRow();
    await say(c, "I have a headache");
    await ended();
    expect(store.db.prepare("SELECT name FROM symptoms").all()).toEqual([
      { name: "Headache" },
    ]);
    const answers = store.db
      .prepare("SELECT call_id, ok, answer FROM tool_calls ORDER BY started_at")
      .all() as { call_id: string; ok: number; answer: string }[];
    expect(answers).toHaveLength(2);
    expect(answers.map((a) => [a.call_id, a.ok])).toEqual([
      [ownCall("call-same"), 1],
      [ownCall("call-same"), 1],
    ]);
    const [first, again] = answers.map(
      (a) => JSON.parse(a.answer) as { result: Record<string, unknown> },
    );
    expect(again?.result).toEqual({
      ...first?.result,
      note: "This call was already saved.",
    });
  });

  it("keeps refused save_reading calls without page text and omits page image bytes from tool_calls and transcript", async () => {
    const bytes = await readFile(
      join(
        import.meta.dirname,
        "../../tests/fixtures/documents/thyroid-recheck.jpg",
      ),
    );
    const [documentId = ""] = (
      await addSent(
        documents(store, home),
        store,
        "asha",
        [{ name: "Fictional thyroid.jpg", bytes: new Uint8Array(bytes) }],
        false,
      )
    ).added;
    const row = "| LDL cholesterol | 142 | mg/dL |";
    const reading = (document: string, pagesArg: unknown) => ({
      tool: "save_reading",
      arguments: { document, pages: pagesArg },
    });
    await startChat({
      scenario: {
        calls: [
          reading(row, row),
          reading("doc-asha-aug", [
            { page: 1, outcome: "read", text: row, [row]: true },
          ]),
          {
            tool: "get_documents",
            arguments: { document: documentId, page: 1 },
          },
        ],
      },
    });
    const c = await chatRow();
    await say(c, "Read it");
    await ended();
    const calls = store.db
      .prepare("SELECT tool, ok, input, answer FROM tool_calls ORDER BY rowid")
      .all();
    expect(calls.map((call) => [call["tool"], call["ok"]])).toEqual([
      ["save_reading", 0],
      ["save_reading", 0],
      ["get_documents", 1],
    ]);
    const persisted = store.db
      .prepare("SELECT * FROM transcript_entries WHERE chat_id = ?")
      .all(c.id);
    expect(JSON.stringify(calls)).not.toContain("LDL cholesterol");
    const serialized = JSON.stringify([
      calls,
      persisted,
      (await transcript()).all,
    ]);
    expect(serialized).not.toContain("data:image/");
    expect(serialized).not.toContain(bytes.toString("base64"));
  });

  it("gives sub-agents and nested sub-agents all parent tools except those reserved for the main chat", async () => {
    await startChat({
      scenario: {
        callsByText: {
          "Ask a reader": [
            {
              tool: "start_agent",
              arguments: { title: "Reader", task: "reader: try" },
            },
          ],
          "reader:": [
            {
              tool: "start_agent",
              arguments: { title: "Helper", task: "helper: try" },
            },
          ],
        },
      },
    });
    const c = await chatRow();
    await say(c, "Ask a reader");
    await ended();
    const reader = ownCall("call-0");
    await until(() =>
      Promise.resolve(
        agentRows().some(
          (row) => row["id"] === reader && row["status"] === "done",
        ),
      ),
    );
    const agents = agentRows("SELECT title, tools FROM agents ORDER BY rowid");
    expect(agents.map((row) => row["title"])).toEqual([
      "Rufi AI",
      "Reader",
      "Helper",
    ]);
    const [own, ...below] = agents.map(
      (row) => JSON.parse(row["tools"] as string) as string[],
    );
    const reserved = ["ask", "get_home", "propose_home"];
    expect(own).toEqual(expect.arrayContaining(reserved));
    for (const tools of below) {
      expect(tools).toEqual(own?.filter((name) => !reserved.includes(name)));
    }
  });

  it("scopes reader and researcher roles, prevents grandchild escalation, refuses disallowed tools, and scopes sub-agent instructions", async () => {
    await startChat({
      scenario: {
        callsByText: {
          "Start scoped helpers": [
            {
              tool: "start_agent",
              arguments: {
                title: "Doc Reader",
                role: "reader",
                task: "reader-task: try tools and spawn",
              },
            },
            {
              tool: "start_agent",
              arguments: {
                title: "Lab Researcher",
                role: "researcher",
                task: "researcher-task: read only",
              },
            },
          ],
          "reader-task:": [
            // Attempt a disallowed tool (save_changes) — must be refused by dispatch.
            {
              tool: "save_changes",
              arguments: {
                changes: [
                  {
                    kind: "symptom",
                    action: "add",
                    fields: { name: "Blocked" },
                  },
                ],
              },
            },
            // Grandchild requesting general role cannot escalate past reader's 4 tools.
            {
              tool: "start_agent",
              arguments: {
                title: "Reader Helper",
                role: "general",
                task: "grandchild-general: done",
              },
            },
            // Grandchild requesting researcher role intersects reader ∩ researcher.
            {
              tool: "start_agent",
              arguments: {
                title: "Reader Lookup",
                role: "researcher",
                task: "grandchild-researcher: done",
              },
            },
          ],
          "researcher-task:": [],
          "grandchild-general:": [],
          "grandchild-researcher:": [],
        },
      },
    });

    const c = await chatRow();
    await say(c, "Start scoped helpers");
    await ended();
    await until(() =>
      Promise.resolve(
        agentRows("SELECT title, status FROM agents").filter(
          (row) => row["title"] !== "Rufi AI" && row["status"] === "done",
        ).length === 4,
      ),
    );

    const byTitle = new Map(
      agentRows("SELECT id, title, tools FROM agents").map((row) => [
        String(row["title"]),
        {
          id: String(row["id"]),
          tools: JSON.parse(String(row["tools"])) as string[],
        },
      ]),
    );

    expect(byTitle.get("Doc Reader")?.tools).toEqual([
      "get_documents",
      "save_reading",
      "start_agent",
      "send_agent",
    ]);
    expect(byTitle.get("Lab Researcher")?.tools).toEqual([
      "get_overview",
      "get_records",
      "get_documents",
      "read_chat",
      "read_doses",
      "get_device_trends",
      "get_device_window",
      "get_device_readings",
      "query_health_data",
      "send_agent",
    ]);
    // Grandchildren never escalate beyond Doc Reader's 4 tools.
    expect(byTitle.get("Reader Helper")?.tools).toEqual([
      "get_documents",
      "save_reading",
      "start_agent",
      "send_agent",
    ]);
    expect(byTitle.get("Reader Lookup")?.tools).toEqual([
      "get_documents",
      "send_agent",
    ]);

    // Dispatch refused the reader's save_changes call and saved no symptom.
    const symptoms = store.db
      .prepare("SELECT count(*) AS n FROM symptoms")
      .get() as { n: number };
    expect(symptoms.n).toBe(0);
    const readerToolCalls = store.db
      .prepare(
        "SELECT tool, ok FROM tool_calls WHERE agent_id = ? AND tool = 'save_changes'",
      )
      .all(byTitle.get("Doc Reader")?.id ?? "") as {
      tool: string;
      ok: number;
    }[];
    expect(readerToolCalls).toEqual([{ tool: "save_changes", ok: 0 }]);

    // Scoped subAgentInstructions lists only the agent's tools and omits irrelevant sections.
    const readerRules = subAgentInstructions("US", {
      title: "Doc Reader",
      parent: { title: "Rufi AI", rufiAi: true },
      tools: byTitle.get("Doc Reader")?.tools ?? [],
    });
    expect(readerRules).toContain(
      "get_documents, save_reading, start_agent and send_agent",
    );
    expect(readerRules).not.toContain("Changing the record:");
    expect(readerRules).not.toContain("waiting_messages");
    expect(readerRules).not.toContain("save_changes");

    const researcherRules = subAgentInstructions("US", {
      title: "Lab Researcher",
      parent: { title: "Rufi AI", rufiAi: true },
      tools: byTitle.get("Lab Researcher")?.tools ?? [],
    });
    expect(researcherRules).not.toContain("Changing the record:");
    expect(researcherRules).not.toContain("start_agent");
    expect(researcherRules).not.toContain("save_changes");
  });

  it("enforces Codex and Claude sandbox profiles and isolates provider threads and sign-in state", async () => {
    await transcripts.saveSetting("emergency_region", "IN");
    const claude = await scriptedClaude();
    await startChat({ other: claude.adapter });
    const c = await chatRow();

    // Codex never reuses a thread belonging to another provider.
    await transcripts.setThread(c, {
      id: "theirs-1",
      provider: "claude",
      model: "gpt-6.1-sol",
      tools: "tools-1",
    });
    await say(await chatRow(), "Hello");
    await ended(1);
    const fakeLog = await readFile(join(home, "fake.jsonl"), "utf8");
    expect(fakeLog).not.toContain("theirs-1");
    expect((await chatRow()).threadProvider).toBe("codex");
    const startParams = fakeLog
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line || "{}") as {
            received?: { method?: string; params?: Record<string, unknown> };
          },
      )
      .find((entry) => entry.received?.method === "thread/start")
      ?.received?.params;
    expect(startParams).toMatchObject({
      model: "gpt-6-astra",
      developerInstructions: "Rufi's rules 1, for IN, visual replies.",
      cwd: join(home, "ai"),
      permissions: "rufi-ai",
      approvalPolicy: "never",
    });
    expect(startParams).not.toHaveProperty("sandbox");

    // Switching to Claude opens afresh with CLAUDE_CONFIG_DIR and readable skills.
    await chat?.selectModel(await chatRow(), "claude-opus-5-5");
    await say(await chatRow(), "Again");
    await ended(2);
    expect(claude.opened).toHaveLength(1);
    expect(claude.opened[0]?.seed).toContain("Hello");
    const [session] = claude.sessions();
    expect(session?.env).toMatchObject({
      CLAUDE_CONFIG_DIR: claudeFolder(home),
    });
    const plugin = session?.plugins?.[0]?.path ?? "";
    expect(plugin).not.toBe("");
    const settings =
      typeof session?.settings === "object" ? session.settings : {};
    expect(
      (settings.sandbox?.filesystem?.denyRead ?? []).filter(
        (denied) => plugin === denied || plugin.startsWith(`${denied}/`),
      ),
    ).toEqual([]);

    // Sign-in state is strictly isolated between providers.
    const signedOutClaude = await scriptedClaude({ signedIn: false });
    await startChat({ other: signedOutClaude.adapter });
    signIns["claude"] = { state: "signed_out", account: null, text: null };
    await expect(say(await chatRow(), "Blocked")).rejects.toMatchObject({
      message: CLAUDE_SIGNED_OUT,
      heldProvider: "claude",
    });
    expect(await waiting()).toEqual([]);

    const signedInClaude = await scriptedClaude();
    await startChat({ other: signedInClaude.adapter });
    delete signIns["claude"];
    signIns["codex"] = { state: "signed_out", account: null, text: null };
    await say(await chatRow(), "Works while Codex is signed out");
    await ended(3);
    expect((await transcript()).entries.at(-1)).toEqual(["reply", ANSWER]);
  });

  it("wakes signed-out held messages when switching to a signed-in provider", async () => {
    const claude = await scriptedClaude();
    const antigravity = fakeProvider({ id: "antigravity" });
    await startChat({ others: [claude.adapter, antigravity.adapter] });
    await transcripts.setModel(await chatRow(), "gpt-6-astra", "codex");
    signIns["codex"] = { state: "signed_out", account: null, text: null };
    signIns["antigravity"] = { state: "signed_out", account: null, text: null };

    await chat?.event("asha", {
      kind: "test",
      line: "Deleted report.pdf",
      facts: { line: "Deleted report.pdf" },
      ask: "Tell Asha.",
    });
    await until(async () =>
      (await waiting()).some(([, , held]) => held === "signed_out"),
    );
    expect((await chat?.queue.list(await chatRow()))?.items).toEqual([
      expect.objectContaining({
        held: "signed_out",
        heldProvider: "codex",
        heldText: signedOutMessage("codex"),
      }),
    ]);

    // Switching to another signed-out provider leaves the held message asleep
    // and keeps both heldProvider and heldText aligned with the newly chosen provider.
    await chat?.selectModel(await chatRow(), "gemini-4-neon");
    expect(await waiting()).toEqual([
      ["Deleted report.pdf", "waiting", "signed_out"],
    ]);
    expect((await chat?.queue.list(await chatRow()))?.items).toEqual([
      expect.objectContaining({
        held: "signed_out",
        heldProvider: "antigravity",
        heldText: signedOutMessage("antigravity"),
      }),
    ]);

    // Switching to a signed-in provider configures the agent and wakes it.
    await chat?.selectModel(await chatRow(), "claude-opus-5-5");
    await ended(1);
    expect(claude.opened).toHaveLength(1);
    expect(await waiting()).toEqual([]);
    expect((await transcript()).entries.at(-1)).toEqual(["reply", ANSWER]);
  });

  it("routes a returning sub-agent result to the newly selected provider after selectModel", async () => {
    const claude = await scriptedClaude();
    let releaseHelper: () => void = () => undefined;
    const helperGate = new Promise<void>((resolve) => {
      releaseHelper = resolve;
    });
    let markStarted: () => void = () => undefined;
    const helperStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    await startChat({
      other: claude.adapter,
      scenario: {
        callsByText: {
          "Start helper": [
            {
              tool: "start_agent",
              arguments: { title: "Helper", task: "helper: check" },
            },
          ],
          "helper:": [{ tool: "get_overview", arguments: {} }],
        },
      },
      waitFor: (tool) => {
        if (tool !== "get_overview") return undefined;
        markStarted();
        return helperGate;
      },
    });
    await say(await chatRow(), "Start helper");
    await ended(1);
    await helperStarted;

    // Switch the idle chat to Claude before the helper finishes (with no holds).
    await chat?.selectModel(await chatRow(), "claude-opus-5-5");
    releaseHelper();
    await ended(2);

    expect(claude.opened).toHaveLength(1);
    const codexTurns = (await readFile(join(home, "fake.jsonl"), "utf8"))
      .split("\n")
      .filter((line) => line.includes('"method":"turn/start"'));
    // Only the initial chat turn and the helper's turn ran on Codex; never the follow-up.
    expect(codexTurns).toHaveLength(2);
    expect((await transcript()).turns.at(-1)?.model).toBe("claude-opus-5-5");
    expect((await transcript()).entries.at(-1)).toEqual(["reply", ANSWER]);
  });

  it("keeps the previous provider when a model write fails while a sub-agent returns", async () => {
    const claude = await scriptedClaude();
    let releaseHelper: () => void = () => undefined;
    const helperGate = new Promise<void>((resolve) => {
      releaseHelper = resolve;
    });
    let markStarted: () => void = () => undefined;
    const helperStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    await startChat({
      other: claude.adapter,
      scenario: {
        callsByText: {
          "Start helper": [
            {
              tool: "start_agent",
              arguments: { title: "Helper", task: "helper: check" },
            },
          ],
          "helper:": [{ tool: "get_overview", arguments: {} }],
        },
      },
      waitFor: (tool) => {
        if (tool !== "get_overview") return undefined;
        markStarted();
        return helperGate;
      },
    });
    await say(await chatRow(), "Start helper");
    await ended(1);
    await helperStarted;

    store.db.exec(`
      CREATE TEMP TRIGGER fail_claude_switch BEFORE UPDATE OF model ON chats
      WHEN NEW.model = 'claude-opus-5-5'
      BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;
    `);
    await expect(
      chat?.selectModel(await chatRow(), "claude-opus-5-5"),
    ).rejects.toThrow(/simulated write failure/);
    releaseHelper();
    await ended(2);

    expect(claude.opened).toHaveLength(0);
    expect((await chatRow()).modelProvider).toBe("codex");
    const codexTurns = (await readFile(join(home, "fake.jsonl"), "utf8"))
      .split("\n")
      .filter((line) => line.includes('"method":"turn/start"'));
    expect(codexTurns).toHaveLength(3);
    expect((await transcript()).turns.at(-1)?.model).toBe("gpt-6-astra");
  });

  it("threads sender device to the AI turn without mutating stored transcript text", async () => {
    await startChat();
    const row = await chatRow();
    await chat?.send(
      row,
      uuid(),
      "Show sleep trend",
      [],
      "steer",
      false,
      "mobile",
    );
    await ended(1);
    await chat?.send(row, uuid(), "Show labs", [], "steer", false, "desktop");
    await ended(2);

    const log = (await readFile(join(home, "fake.jsonl"), "utf8"))
      .split("\n")
      .filter((line) => line.includes('"method":"turn/start"'));
    expect(log).toHaveLength(2);
    expect(log[0]).toContain("[Device: iPhone]");
    expect(log[1]).toContain("[Device: Mac]");
    // Live turns carry local time and the previous user message's committed seq.
    expect(log[0]).toMatch(/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\]/);
    expect(log[1]).toMatch(
      /\[Previous user msg #1 · \d{4}-\d{2}-\d{2} \d{2}:\d{2}\]/,
    );

    const messages = (await transcript()).entries.filter(
      ([kind]) => kind === "message",
    );
    expect(messages).toEqual([
      ["message", "Show sleep trend"],
      ["message", "Show labs"],
    ]);
  });

  it("preserves original queue timestamp on transcript entry when held across midnight and delivered later", async () => {
    const prevTz = process.env["TZ"];
    try {
      process.env["TZ"] = "UTC";
      let releaseTurn1: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        releaseTurn1 = resolve;
      });
      let markStarted: () => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      await startChat({
        scenario: {
          callsByText: {
            "First turn": [{ tool: "get_overview", arguments: {} }],
          },
        },
        waitFor: (tool) => {
          if (tool !== "get_overview") return undefined;
          markStarted();
          return gate;
        },
      });
      const row = await chatRow();

      // Start a turn so the next queued message waits before delivery.
      await chat?.send(row, uuid(), "First turn", [], "steer", false, "mobile");
      await started;

      const msgId = uuid();
      await chat?.send(
        row,
        msgId,
        "I started Magnesium yesterday",
        [],
        "queue",
        false,
        "mobile",
      );
      await until(async () =>
        (await waiting()).some(
          ([text]) => text === "I started Magnesium yesterday",
        ),
      );
      // Backdate the queued row to 23:59 on an earlier calendar day (held across midnight).
      store.db
        .prepare("UPDATE chat_queue SET created_at = ? WHERE id = ?")
        .run("2026-10-08T23:59:00.000Z", msgId);

      // Finish turn 1 so the queued message delivers at the current clock (later day).
      releaseTurn1();
      await ended(2);

      const entryRow = store.db
        .prepare("SELECT seq, created_at FROM transcript_entries WHERE id = ?")
        .get(msgId) as { seq: number; created_at: string } | undefined;
      expect(entryRow?.created_at).toBe("2026-10-08T23:59:00.000Z");

      // Follow-up turn sees the original 23:59 timestamp for the previous message.
      await chat?.send(
        row,
        uuid(),
        "Yes, save it",
        [],
        "steer",
        false,
        "mobile",
      );
      await ended(3);
      const turns = (await readFile(join(home, "fake.jsonl"), "utf8"))
        .split("\n")
        .filter((line) => line.includes('"method":"turn/start"'));
      expect(turns[1]).toContain("[2026-10-08 23:59]");
      expect(turns[2]).toContain(
        `[Previous user msg #${String(entryRow?.seq ?? 1)} · 2026-10-08 23:59]`,
      );
    } finally {
      if (prevTz === undefined) delete process.env["TZ"];
      else process.env["TZ"] = prevTz;
    }
  });

  it("stamps user messages with seq and local wall-clock time across edge cases and timezones", () => {
    const prevTz = process.env["TZ"];
    try {
      process.env["TZ"] = "Asia/Kolkata";
      expect(
        withRefs("I started Magnesium yesterday", [], "mobile", {
          seq: 41,
          at: "2026-10-08T03:45:00.000Z",
        }),
      ).toBe(
        "I started Magnesium yesterday\n\n[msg #41 · 2026-10-08 09:15]\n\n[Device: iPhone]",
      );

      // Pending/missing seq omits #seq without fabricating one.
      expect(
        withRefs("Yes, save it", [], undefined, {
          at: "2026-10-08T03:46:00.000Z",
          previous: { seq: 41, at: "2026-10-08T03:45:00.000Z" },
        }),
      ).toBe(
        "Yes, save it\n\n[2026-10-08 09:16]\n\n[Previous user msg #41 · 2026-10-08 09:15]",
      );

      // Missing/invalid timestamp with valid seq, and neither seq nor timestamp.
      expect(
        withRefs("Check TSH", [], undefined, { seq: 7, at: "not-a-date" }),
      ).toBe("Check TSH\n\n[msg #7]");
      expect(withRefs("Check TSH", [], undefined, {})).toBe("Check TSH");

      // Timezone formatting shifts wall clock cleanly.
      process.env["TZ"] = "America/New_York";
      expect(
        withRefs("Evening dose", [], undefined, {
          seq: 12,
          at: "2026-10-08T03:45:00.000Z",
        }),
      ).toBe("Evening dose\n\n[msg #12 · 2026-10-07 23:45]");

      // newThreadContext stamps user lines only and preserves AI/Rufi/agent lines.
      const context = newThreadContext([
        {
          from: "user",
          seq: 41,
          at: "2026-10-08T03:45:00.000Z",
          text: "I started Magnesium 200 mg",
        },
        { from: "ai", text: "Shall I save Magnesium 200 mg?" },
        { from: "user", text: "Pending turn without meta" },
        { from: "rufi", text: "Saved: Magnesium 200 mg" },
      ]);
      expect(context).toContain(
        "User [msg #41 · 2026-10-07 23:45]: I started Magnesium 200 mg",
      );
      expect(context).toContain("AI: Shall I save Magnesium 200 mg?");
      expect(context).toContain("User: Pending turn without meta");
      expect(context).toContain("Rufi: Saved: Magnesium 200 mg");
    } finally {
      if (prevTz === undefined) delete process.env["TZ"];
      else process.env["TZ"] = prevTz;
    }
  });
});
