// Rufi's MCP endpoint over real HTTP: bearer-key auth + CSRF boundary, and
// imageDetail: "original" / isError wire contract.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  callTool,
  initialize,
  type McpServerConfig,
} from "../../tests/mcp-client.ts";
import type { ToolAnswer, ToolSpec } from "../core/tools/registry.ts";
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
});
