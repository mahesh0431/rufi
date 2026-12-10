// Codex runtime security, sandbox, MCP attachment, and process-group guards
// not duplicated by codex/adapter.test.ts.
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentAccess } from "@rufi/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Scenario } from "../../../tests/fake-codex.ts";
import { childEnvironment } from "../../platform/config.ts";
import {
  NotSent,
  type AgentEvent,
  type AgentRuntime,
  type TurnEnd,
} from "../runtime.ts";
import type { Deadlines } from "./appserver.ts";
import { checkExecutable } from "./binary.ts";
import { codexRuntime, type CodexRuntime } from "./codex.ts";
import { isRunning } from "./processes.ts";

const FAKE = join(import.meta.dirname, "../../../tests/fake-codex.ts");
const SETTINGS = { model: "gpt-6.1-sol", instructions: "Be careful." };
const GIVE_UP = { interruptAckMs: 300, interruptEndMs: 300 };

let home: string;
let log: string;
let events: AgentEvent[];
let runtime: CodexRuntime | undefined;
let mcp: Server | undefined;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-codex-"));
  log = join(home, "fake.jsonl");
  events = [];
});
afterEach(async () => {
  await runtime?.close();
  runtime = undefined;
  await new Promise((resolve) => {
    if (mcp) mcp.close(resolve);
    else resolve(null);
  });
  mcp = undefined;
});

async function mcpServer(status = 200) {
  mcp = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "rufi", version: "1.0.0" },
          },
        }),
      );
    });
  });
  const server = mcp;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}/mcp`, key: "key-1" };
}

function start(
  scenario: Scenario = {},
  deadlines?: Partial<Deadlines>,
  access?: () => AgentAccess,
): CodexRuntime {
  runtime = codexRuntime({
    home,
    sandbox: { folder: join(home, "ai"), unreadable: [] },
    skills: [],
    ...(access && { access }),
    command: { file: process.execPath, args: [FAKE] },
    env: {
      PATH: process.env["PATH"] ?? "",
      FAKE_CODEX: JSON.stringify(scenario),
      FAKE_CODEX_LOG: log,
    },
    version: "9.9.9",
    deadlines: {
      startMs: 10_000,
      requestMs: 10_000,
      interruptAckMs: 1_000,
      interruptEndMs: 1_000,
      answerMs: 500,
      toolMs: 200,
      ...deadlines,
    },
    host: { onEvent: (event) => events.push(event) },
  });
  return runtime;
}

interface Entry {
  started?: string[];
  pid?: number;
  env?: string[];
  codexHome?: string;
  received?: { method?: string; params?: Record<string, unknown> };
  answered?: string;
  reply?: unknown;
  command?: number;
  child?: number;
}
const entries = async (): Promise<Entry[]> =>
  (await readFile(log, "utf8").catch(() => ""))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Entry);
const sent = async (method: string) =>
  (await entries())
    .filter((entry) => entry.received?.method === method)
    .map((entry) => entry.received?.params);
const pids = async () =>
  (await entries()).flatMap((entry) => (entry.pid ? [entry.pid] : []));

async function ended(threadId: string): Promise<TurnEnd> {
  await until(() =>
    Promise.resolve(
      events.some((e) => e.threadId === threadId && e.type === "turnEnded"),
    ),
  );
  const end = events.find(
    (e): e is Extract<AgentEvent, { type: "turnEnded" }> =>
      e.threadId === threadId && e.type === "turnEnded",
  );
  if (!end) throw new Error("the turn didn't end");
  return end.end;
}

async function ask(agent: AgentRuntime, text = "How are you?") {
  const { threadId } = await agent.startThread(SETTINGS);
  await agent.send(threadId, { id: `m-${text}`, input: [text] });
  return threadId;
}

describe("Codex security and protocol guards", () => {
  it("runs app-server with Rufi's config and passes only allowlisted env vars, never secrets", async () => {
    expect(
      childEnvironment({
        PATH: "/bin",
        HOME: "/Users/amma",
        OPENAI_API_KEY: "sk-x",
        ACCESS_TOKEN: "old",
      }),
    ).toEqual({ PATH: "/bin", HOME: "/Users/amma" });

    await start().startThread(SETTINGS);
    const [first] = await entries();
    expect(first?.started).toEqual(["app-server", "--listen", "stdio://"]);
    expect(first?.codexHome).toBe(join(home, "codex"));
    expect(first?.env).toEqual(expect.arrayContaining(["CODEX_HOME", "PATH"]));
    expect(first?.env).not.toContain("ACCESS_TOKEN");
    const config = await readFile(join(home, "codex/config.toml"), "utf8");
    expect(config).not.toContain("model_provider");
    expect(config).toContain("daemon_auto_start = false");
  });

  it("refuses a Codex binary that other users can change", async () => {
    const binary = join(home, "codex");
    await writeFile(binary, "#!/bin/sh\n");
    await chmod(binary, 0o755);
    await expect(checkExecutable(binary)).resolves.toBeUndefined();
    await chmod(binary, 0o757);
    await expect(checkExecutable(binary)).rejects.toThrow(
      "can be changed by other users",
    );
  });

  it("refuses Codex when settings, permission profile, or model mismatch Rufi's sandbox, and stops it", async () => {
    await expect(
      start({ features: { daemon_auto_start: true } }).startThread(SETTINGS),
    ).rejects.toThrow("daemon_auto_start is on");
    expect((await pids()).filter(isRunning)).toEqual([]);
    await expect(
      start({ profile: ":workspace" }).startThread(SETTINGS),
    ).rejects.toThrow("its permissions are :workspace");
    await expect(
      start({ model: "gpt-4" }).startThread(SETTINGS),
    ).rejects.toThrow("the model is gpt-4");
  });

  it("attaches Rufi's MCP server with the thread's Bearer key on start and re-attaches on resume", async () => {
    const tools = await mcpServer();
    const agent = start({ threads: { "old-1": {} } });
    await agent.startThread({ ...SETTINGS, tools });
    await agent.resumeThread("old-1", { ...SETTINGS, tools });
    expect(await sent("thread/start")).toMatchObject([
      {
        model: "gpt-6.1-sol",
        cwd: join(home, "ai"),
        approvalPolicy: "never",
        permissions: "rufi-ai",
        config: {
          mcp_servers: {
            rufi: {
              url: tools.url,
              http_headers: { Authorization: "Bearer key-1" },
              required: true,
            },
          },
        },
      },
    ]);
    expect(await sent("thread/resume")).toMatchObject([
      {
        developerInstructions: "Be careful.",
        config: { mcp_servers: { rufi: { url: tools.url } } },
      },
    ]);
  });

  it("declines approvals and rejects unhandled server RPCs", async () => {
    const thread = await ask(
      start({
        ask: [
          {
            method: "item/commandExecution/requestApproval",
            params: { command: "rm -rf /" },
          },
          { method: "item/tool/call", params: { tool: "read_record" } },
          { method: "item/tool/requestUserInput", params: {} },
        ],
      }),
    );
    await ended(thread);
    const replies = (await entries()).filter((entry) => entry.answered);
    expect(replies.map((entry) => entry.reply)).toEqual([
      { decision: "decline" },
      {
        id: 1001,
        error: {
          code: -32601,
          message: "Rufi doesn't handle item/tool/call.",
        },
      },
      {
        id: 1002,
        error: {
          code: -32601,
          message: "Rufi doesn't handle item/tool/requestUserInput.",
        },
      },
    ]);
  });

  it("never starts a second turn while one runs, and clears activeTurn at once on Stop", async () => {
    const agent = start({ ignoreInterrupt: true }, GIVE_UP);
    const thread = await ask(agent, "hang");
    await until(() => Promise.resolve(agent.running(thread)));
    await expect(
      agent.send(thread, { id: "m-2", input: ["second"] }),
    ).rejects.toBeInstanceOf(NotSent);
    expect(await sent("turn/start")).toHaveLength(1);
    expect(agent.activeTurn(thread)).toBeDefined();

    const stopping = agent.stop(thread);
    expect(agent.activeTurn(thread)).toBeUndefined();
    await stopping;
    await ended(thread);
    expect(agent.activeTurn(thread)).toBeUndefined();
  });

  it("keeps a generated picture's saved path whole and strips its base64 bytes from events", async () => {
    const savedPath = join(
      home,
      "codex",
      "generated_images",
      "thread-1",
      `${"call_".repeat(80)}1.png`,
    );
    const thread = await ask(start({ picture: { savedPath } }), "Hello");
    await ended(thread);
    const lines = events.filter(
      (e) =>
        e.threadId === thread &&
        e.type === "activity" &&
        e.itemId === "item-pic",
    );
    expect(lines.at(-1)).toMatchObject({
      activity: "picture",
      detail: savedPath,
      status: "done",
      details: {
        type: "imageGeneration",
        savedPath,
        result: "(a generated picture, not kept)",
      },
    });
    expect(JSON.stringify(lines)).not.toContain("iVBORw0KGgo");
  });

  it("ends a running turn, Codex, and its background child process group on close", async () => {
    const agent = start({ ignoreInterrupt: true });
    const thread = await ask(agent, "command");
    await until(async () => (await entries()).some((entry) => entry.child));
    const programs = (await entries()).find((entry) => entry.child);
    await agent.close();
    expect(await ended(thread)).toMatchObject({
      status: "interrupted",
      reason: "stopped",
    });
    const all = [...(await pids()), programs?.command, programs?.child];
    expect(all.filter((pid) => pid !== undefined && isRunning(pid))).toEqual(
      [],
    );
  });

  it("uses rufi-ai in sandboxed mode, danger-full-access in full mode, and reloads a thread when access changes", async () => {
    let mode: AgentAccess = "sandboxed";
    const agent = start({}, undefined, () => mode);

    const { threadId } = await agent.startThread(SETTINGS);
    await agent.send(threadId, { id: "m-1", input: ["Hello"] });
    await ended(threadId);

    mode = "full";
    await agent.send(threadId, { id: "m-2", input: ["Now full"] });
    await until(() =>
      Promise.resolve(
        events.filter((e) => e.threadId === threadId && e.type === "turnEnded")
          .length === 2,
      ),
    );

    mode = "sandboxed";
    await agent.send(threadId, { id: "m-3", input: ["Back to sandboxed"] });
    await until(() =>
      Promise.resolve(
        events.filter((e) => e.threadId === threadId && e.type === "turnEnded")
          .length === 3,
      ),
    );

    const starts = await sent("thread/start");
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      approvalPolicy: "never",
      permissions: "rufi-ai",
    });
    expect(starts[0]?.["sandbox"]).toBeUndefined();

    const resumes = await sent("thread/resume");
    expect(resumes).toHaveLength(2);
    expect(resumes[0]).toMatchObject({
      threadId,
      approvalPolicy: "never",
      sandbox: "danger-full-access",
    });
    expect(resumes[0]?.["permissions"]).toBeUndefined();
    expect(resumes[1]).toMatchObject({
      threadId,
      approvalPolicy: "never",
      permissions: "rufi-ai",
    });
    expect(resumes[1]?.["sandbox"]).toBeUndefined();
  });
});

async function until(ready: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 4_000;
  while (!(await ready().catch(() => false))) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(10);
  }
}
