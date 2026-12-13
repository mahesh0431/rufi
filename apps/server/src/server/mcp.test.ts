// Rufi's MCP endpoint over real HTTP: bearer-key auth + CSRF boundary, and
// imageDetail: "original" / isError wire contract.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  callTool,
  initialize,
  listTools,
  type McpServerConfig,
} from "../../tests/mcp-client.ts";
import type { ToolAnswer, ToolSpec } from "../core/tools/registry.ts";
import { agentDoor } from "./door.ts";
import { mcpEndpoint, mcpKeys, serveMcp, type McpCall } from "./mcp.ts";

const OVERVIEW: ToolSpec = {
  name: "get_overview",
  description: "The record at a glance.",
  inputSchema: { type: "object", properties: {} },
  readOnly: true,
  destructive: false,
};

let calls: McpCall[];
let answer: (call: McpCall) => Promise<ToolAnswer>;
let refused: string[];
let chatKeys: ReturnType<typeof mcpKeys>;
let served: { port: number; close: () => Promise<void> };

beforeEach(async () => {
  calls = [];
  refused = [];
  answer = () => Promise.resolve({ ok: true, text: '{"ok":true}' });
  chatKeys = mcpKeys();
  let port = 0;
  const chat = mcpEndpoint({
    keys: chatKeys,
    port: () => port,
    log: (event, fields) => {
      if (event === "mcp.refused") refused.push(String(fields?.reason));
    },
  });
  served = await serveMcp(chat);
  port = served.port;
});
afterEach(async () => {
  await served.close();
});

const scope = () => ({
  tools: [OVERVIEW],
  call: (call: McpCall) => {
    calls.push(call);
    return answer(call);
  },
});

const at = (key: string): McpServerConfig => ({
  url: `http://127.0.0.1:${String(served.port)}/mcp`,
  http_headers: { Authorization: `Bearer ${key}` },
});

const call = (server: McpServerConfig) =>
  callTool(server, {
    name: "get_overview",
    arguments: {},
    callId: "call-1",
    threadId: "thread-1",
    turnId: "turn-1",
  });

describe("Rufi's MCP endpoint", () => {
  it("rejects missing, wrong, or revoked bearer keys (401), foreign Origin/Host (403), and X-Forwarded-For (400)", async () => {
    const key = chatKeys.issue(scope());
    const server = at(key);
    const url = `http://127.0.0.1:${String(served.port)}/mcp`;

    expect((await initialize({ url })).status).toBe(401);
    expect((await initialize(at("not-a-key"))).status).toBe(401);
    expect((await initialize(server)).status).toBe(200);
    expect(
      (await initialize(server, { origin: "http://evil.example" })).status,
    ).toBe(403);
    expect((await initialize(server, { host: "rufi.example" })).status).toBe(
      403,
    );
    expect(
      (await initialize(server, { "x-forwarded-for": "10.0.0.1" })).status,
    ).toBe(400);

    chatKeys.revoke(key);
    expect((await call(server)).status).toBe(401);
    expect(calls).toEqual([]);
    expect(refused).toEqual([
      "key",
      "key",
      "origin",
      "host",
      "forwarded",
      "key",
    ]);
  });

  it("emits full-size page images with codex/imageDetail: original before text, and sets isError on refusal", async () => {
    const server = at(chatKeys.issue(scope()));
    answer = () =>
      Promise.resolve({
        ok: true,
        text: '{"ok":true,"result":{"page":1}}',
        images: [{ mimeType: "image/png", data: "iVBORw0KGgo=", full: true }],
      });
    expect((await call(server)).result).toEqual({
      content: [
        {
          type: "image",
          data: "iVBORw0KGgo=",
          mimeType: "image/png",
          _meta: { "codex/imageDetail": "original" },
        },
        { type: "text", text: '{"ok":true,"result":{"page":1}}' },
      ],
    });

    answer = () =>
      Promise.resolve({ ok: false, text: '{"ok":false,"error":"No."}' });
    expect((await call(server)).result).toEqual({
      content: [{ type: "text", text: '{"ok":false,"error":"No."}' }],
      isError: true,
    });
  });

  it("supports inlineRefs: false (keeping $defs) and per-tool defer metadata", async () => {
    const withDefs: ToolSpec = {
      name: "save_changes",
      description: "Save record changes.",
      inputSchema: {
        type: "object",
        $defs: {
          Note: { type: "string", minLength: 1 },
        },
        properties: {
          note: { $ref: "#/$defs/Note" },
        },
      },
      readOnly: false,
      destructive: false,
    };

    const inlinedKey = chatKeys.issue({
      tools: [OVERVIEW, withDefs],
      call: () => Promise.resolve({ ok: true, text: "{}" }),
    });
    const inlinedRes = await listTools(at(inlinedKey));
    const inlinedTools = inlinedRes.result?.["tools"] as {
      name: string;
      inputSchema: Record<string, unknown>;
      _meta?: Record<string, unknown>;
    }[];
    const inlinedSave = inlinedTools.find((t) => t.name === "save_changes");
    expect(inlinedSave?.inputSchema).not.toHaveProperty("$defs");
    expect(inlinedSave?.inputSchema).toMatchObject({
      properties: { note: { type: "string", minLength: 1 } },
    });
    expect(inlinedSave?._meta).toBeUndefined();

    const rawDeferredKey = chatKeys.issue({
      tools: [OVERVIEW, withDefs],
      inlineRefs: false,
      defer: new Set(["save_changes"]),
      call: () => Promise.resolve({ ok: true, text: "{}" }),
    });
    const rawRes = await listTools(at(rawDeferredKey));
    const rawTools = rawRes.result?.["tools"] as {
      name: string;
      inputSchema: Record<string, unknown>;
      _meta?: Record<string, unknown>;
    }[];
    const rawOverview = rawTools.find((t) => t.name === "get_overview");
    const rawSave = rawTools.find((t) => t.name === "save_changes");
    expect(rawOverview?._meta).toBeUndefined();
    expect(rawSave?._meta).toEqual({ "anthropic/alwaysLoad": false });
    expect(rawSave?.inputSchema).toHaveProperty("$defs");
    expect(rawSave?.inputSchema).toMatchObject({
      properties: { note: { $ref: "#/$defs/Note" } },
    });
  });

  it("re-issues and revokes agentDoor keys when provider or tool list changes, and defers only large Claude scopes", async () => {
    const specWithDefs = (name: string): ToolSpec => ({
      name,
      description: `Tool ${name}`,
      inputSchema: {
        type: "object",
        $defs: { T: { type: "string" } },
        properties: { value: { $ref: "#/$defs/T" } },
      },
      readOnly: true,
      destructive: false,
    });
    const toolNames = [
      "get_overview",
      "get_records",
      "get_documents",
      "read_chat",
      "ask",
      "save_changes",
      "sort_documents",
    ];
    const door = agentDoor({
      mcp: {
        url: () => `http://127.0.0.1:${String(served.port)}/mcp`,
        keys: chatKeys,
      },
      specs: toolNames.map(specWithDefs),
      place: () => Promise.resolve(undefined),
      run: () => Promise.resolve({ ok: true, text: "{}" }),
      log: () => undefined,
    });

    // Codex keeps inlineRefs: true and no defer metadata.
    const codexReg = door.registration("agent-1", toolNames, "codex");
    const codexSame = door.registration("agent-1", toolNames, "codex");
    expect(codexSame.key).toBe(codexReg.key);
    const codexTools = (await listTools(at(codexReg.key))).result?.[
      "tools"
    ] as {
      name: string;
      inputSchema: Record<string, unknown>;
      _meta?: Record<string, unknown>;
    }[];
    expect(codexTools[0]?.inputSchema).not.toHaveProperty("$defs");
    expect(codexTools.every((t) => t._meta === undefined)).toBe(true);

    // Switching provider to Claude revokes the Codex key, keeps $defs, and defers non-eager tools.
    const claudeReg = door.registration("agent-1", toolNames, "claude");
    expect(claudeReg.key).not.toBe(codexReg.key);
    expect((await initialize(at(codexReg.key))).status).toBe(401);
    const claudeTools = (await listTools(at(claudeReg.key))).result?.[
      "tools"
    ] as {
      name: string;
      inputSchema: Record<string, unknown>;
      _meta?: Record<string, unknown>;
    }[];
    expect(claudeTools[0]?.inputSchema).toHaveProperty("$defs");
    expect(
      claudeTools
        .filter((t) => t._meta?.["anthropic/alwaysLoad"] === false)
        .map((t) => t.name),
    ).toEqual(["save_changes", "sort_documents"]);
    expect(
      claudeTools.filter((t) => t._meta === undefined).map((t) => t.name),
    ).toEqual([
      "get_overview",
      "get_records",
      "get_documents",
      "read_chat",
      "ask",
    ]);

    // Switching to Antigravity keeps $defs and emits no Anthropic defer metadata.
    const agyReg = door.registration("agent-1", toolNames, "antigravity");
    expect((await initialize(at(claudeReg.key))).status).toBe(401);
    const agyTools = (await listTools(at(agyReg.key))).result?.["tools"] as {
      name: string;
      inputSchema: Record<string, unknown>;
      _meta?: Record<string, unknown>;
    }[];
    expect(agyTools[0]?.inputSchema).toHaveProperty("$defs");
    expect(agyTools.every((t) => t._meta === undefined)).toBe(true);

    // Small Claude scope (<= 6 tools, e.g. a reader sub-agent) stays 100% eager.
    const smallClaude = door.registration(
      "agent-reader",
      ["get_documents", "save_changes"],
      "claude",
    );
    const smallTools = (await listTools(at(smallClaude.key))).result?.[
      "tools"
    ] as { name: string; _meta?: Record<string, unknown> }[];
    expect(smallTools.every((t) => t._meta === undefined)).toBe(true);
  });
});
