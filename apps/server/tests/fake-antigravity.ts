// A small, deterministic fake Antigravity CLI (`agy`) over NDJSON stdio for
// adapter contract and unit tests. Speaks ACP v1 (`initialize`, `authenticate`,
// `session/new`, `session/resume`, `session/set_config_option`, `session/prompt`,
// `session/cancel`) and `usage --json`, persisting sessions under `--gemini-dir`
// so resume and delete behave like the real CLI across processes.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { ANSWER, type Script } from "@rufi/agents/contract";
import type { InstalledAntigravity } from "../src/agent/antigravity/executable.ts";

/** Returns a fake `agy` binary descriptor that runs this script via Node. */
export function fakeAntigravityBinary(): InstalledAntigravity {
  return {
    path: process.execPath,
    args: [import.meta.filename],
    version: "1.5.26",
  };
}

const MODEL_OPTIONS = [
  { value: "gemini-4-neon", name: "Gemini 4 Neon" },
  { value: "gemini-4-flash", name: "Gemini 4 Flash" },
  { value: "gemini-4-alt", name: "Gemini 4 Flash" },
];

const EFFORTS_BY_MODEL: Record<string, { current?: string; values: string[] }> =
  {
    "gemini-4-neon": { current: "medium", values: ["low", "medium", "high"] },
    "gemini-4-flash": { current: "low", values: ["low", "high"] },
    "gemini-4-alt": { values: [] },
  };

function configOptionsFor(modelId: string, effort?: string) {
  const modelOption = {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: modelId,
    options: MODEL_OPTIONS,
  };
  const info = EFFORTS_BY_MODEL[modelId];
  if (!info || info.values.length === 0) return [modelOption];
  const current =
    effort !== undefined && info.values.includes(effort)
      ? effort
      : (info.current ?? info.values[0]);
  return [
    modelOption,
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: current,
      options: info.values.map((value) => ({ value, name: value })),
    },
  ];
}

function parseArgs(argv: readonly string[]) {
  let command = "";
  let geminiDir = "";
  let appDataDir = "antigravity-acp";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--gemini-dir") {
      geminiDir = argv[++i] ?? "";
    } else if (arg === "--app-data-dir") {
      appDataDir = argv[++i] ?? "";
    } else if (!arg.startsWith("-") && command === "") {
      command = arg;
    }
  }
  return { command, geminiDir, appDataDir };
}

function writeSilentErrorDb(dbPath: string, payload: string): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status TEXT, step_payload TEXT)",
    );
    db.prepare(
      "INSERT INTO steps (idx, step_type, status, step_payload) VALUES (1, 17, 'ERROR', ?)",
    ).run(payload);
  } finally {
    db.close();
  }
}

function runFakeCli() {
  const script: Script = process.env["FAKE_AGY_SCRIPT"]
    ? (JSON.parse(process.env["FAKE_AGY_SCRIPT"]) as Script)
    : {};
  const logFile = process.env["FAKE_AGY_LOG"] ?? "";
  const record = (entry: object) => {
    if (logFile !== "") appendFileSync(logFile, `${JSON.stringify(entry)}\n`);
  };
  record({ started: process.argv.slice(2), pid: process.pid });

  const { command, geminiDir, appDataDir } = parseArgs(process.argv.slice(2));

  if (command === "usage") {
    process.stdout.write(
      `${JSON.stringify({
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  {
                    id: "gemini-5h",
                    window: "5h",
                    remaining_fraction: 0.65,
                    reset_time: "2026-12-08T12:00:00Z",
                  },
                  {
                    id: "gemini-weekly",
                    window: "weekly",
                    remaining_fraction: 1,
                    reset_time: "1970-01-01T00:00:00Z",
                  },
                ],
              },
            ],
          },
        },
      })}\n`,
    );
    process.exit(0);
  }

  const conversationsDir = join(geminiDir, appDataDir, "conversations");
  mkdirSync(conversationsDir, { recursive: true });

  const send = (message: object) => {
    process.stdout.write(`${JSON.stringify(message)}\n`);
  };

  const str = (value: unknown, fallback = "") =>
    typeof value === "string" ? value : fallback;

  let currentModel = "gemini-4-neon";
  let currentEffort: string | undefined = "medium";
  let activeSessionId = "";
  let nextClientReqId = 5000;
  const clientRequests = new Map<
    number,
    (msg: Record<string, unknown>) => void
  >();
  const openPrompts: { id: unknown; sessionId: string }[] = [];

  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity });
  reader.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    const msg = JSON.parse(trimmed) as {
      id?: unknown;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: unknown;
    };
    const { id, method, params = {} } = msg;
    if (method === undefined && typeof id === "number") {
      const handler = clientRequests.get(id);
      if (handler) {
        clientRequests.delete(id);
        handler(msg);
      }
      return;
    }

    if (method === "initialize") {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {}, close: {}, list: {} },
            mcpCapabilities: { http: true },
            _meta: {
              antigravity: {
                systemPrompt: { append: true },
              },
            },
          },
          agentInfo: { name: "Fake Antigravity ACP Server", version: "1.5.26" },
          authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
        },
      });
      return;
    }

    if (method === "authenticate") {
      if (script.signedIn === false) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "Authentication required." },
        });
        return;
      }
      send({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "session/new") {
      const sessionId = randomUUID();
      activeSessionId = sessionId;
      writeFileSync(join(conversationsDir, `${sessionId}.meta`), "{}");
      send({
        jsonrpc: "2.0",
        id,
        result: {
          sessionId,
          configOptions: configOptionsFor(currentModel, currentEffort),
        },
      });
      return;
    }

    if (method === "session/resume") {
      const sessionId = str(params["sessionId"]);
      if (script.resumeFails === true) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: "Failed to reopen session." },
        });
        return;
      }
      if (!existsSync(join(conversationsDir, `${sessionId}.meta`))) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32002, message: `Session ${sessionId} not found.` },
        });
        return;
      }
      activeSessionId = sessionId;
      send({
        jsonrpc: "2.0",
        id,
        result: {
          sessionId,
          configOptions: configOptionsFor(currentModel, currentEffort),
        },
      });
      return;
    }

    if (method === "session/set_config_option") {
      if (script.start === "refuses") {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: "Model unavailable." },
        });
        return;
      }
      const configId = str(params["configId"]);
      const value = str(params["value"]);
      if (configId === "model") {
        currentModel = value;
        currentEffort = EFFORTS_BY_MODEL[value]?.current;
      } else if (configId === "thought_level") {
        const allowed = EFFORTS_BY_MODEL[currentModel]?.values ?? [];
        if (!allowed.includes(value)) {
          send({
            jsonrpc: "2.0",
            id,
            error: {
              code: -32602,
              message: `Unsupported thought_level: ${value}`,
            },
          });
          return;
        }
        currentEffort = value;
      }
      send({
        jsonrpc: "2.0",
        id,
        result: {
          configOptions: configOptionsFor(currentModel, currentEffort),
        },
      });
      return;
    }

    if (method === "session/prompt") {
      const sessionId = str(params["sessionId"], activeSessionId);
      const readPath = process.env["FAKE_AGY_READ_PATH"];
      if (readPath !== undefined && readPath !== "") {
        const reqId = nextClientReqId++;
        clientRequests.set(reqId, (reply) => {
          record({
            readReply: {
              path: readPath,
              ok: "result" in reply,
              result: reply["result"],
              error: reply["error"],
            },
          });
          send({
            jsonrpc: "2.0",
            id,
            result: { stopReason: "end_turn" },
          });
        });
        send({
          jsonrpc: "2.0",
          id: reqId,
          method: "fs/read_text_file",
          params: { path: readPath },
        });
        return;
      }
      const mode = script.turn ?? "answers";

      if (mode === "dies") {
        process.stderr.write("fatal: simulated crash\n");
        process.exit(1);
      }

      if (mode === "fails") {
        send({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: "The fictional model couldn't answer.",
          },
        });
        return;
      }

      if (mode === "renewal_fails") {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "Please sign in again." },
        });
        return;
      }

      if (mode === "usage_limit") {
        writeSilentErrorDb(
          join(conversationsDir, `${sessionId}.db`),
          JSON.stringify({
            error: {
              message: "QUOTA_EXHAUSTED: fictional limit reached",
              quotaResetTimeStamp: new Date(
                Date.now() + 3_600_000,
              ).toISOString(),
            },
          }),
        );
        send({
          jsonrpc: "2.0",
          id,
          result: { stopReason: "end_turn" },
        });
        return;
      }

      if (mode === "runs") {
        openPrompts.push({ id, sessionId });
        return;
      }

      if (script.picture !== undefined) {
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId,
            update: {
              sessionUpdate: "tool_call",
              toolCallId: "tc-picture-1",
              title: "MCP Tool get_documents",
              kind: "other",
              status: "in_progress",
              rawInput: {
                ServerName: "rufi",
                ToolName: "get_documents",
                Arguments: { document: "doc-1", page: 1, full_size: true },
              },
            },
          },
        });
        send({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: "tc-picture-1",
              status: "completed",
              content: [
                {
                  type: "content",
                  content: {
                    type: "image",
                    mimeType: "image/png",
                    data: script.picture,
                  },
                },
                {
                  type: "content",
                  content: { type: "text", text: '{"ok":true}' },
                },
              ],
            },
          },
        });
      }

      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_thought_chunk",
            content: {
              type: "text",
              text: "Checking Asha's fictional record.",
            },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: ANSWER },
          },
        },
      });
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "usage_update",
            used: 120,
            size: 1_000_000,
          },
        },
      });
      send({
        jsonrpc: "2.0",
        id,
        result: {
          stopReason: "end_turn",
          usage: {
            inputTokens: 80,
            cachedReadTokens: 40,
            outputTokens: 15,
          },
        },
      });
      return;
    }

    if (method === "session/cancel") {
      if (script.ignoresInterrupt === true) return;
      while (openPrompts.length > 0) {
        const prompt = openPrompts.shift();
        if (!prompt) continue;
        send({
          jsonrpc: "2.0",
          id: prompt.id,
          result: { stopReason: "cancelled" },
        });
      }
      return;
    }

    if (id !== undefined) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown method: ${String(method)}` },
      });
    }
  });
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === import.meta.filename
) {
  runFakeCli();
}
