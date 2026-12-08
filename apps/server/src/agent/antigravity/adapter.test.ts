// The Antigravity adapter meets the provider boundary on the scripted ACP
// stdio server (tests/fake-antigravity.ts), plus focused unit tests for
// Gemini token math, MCP call IDs & tool unwrapping, permission/filesystem
// boundaries, native SQLite BLOB silent errors, usage windows, and safe deletion.
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { providerContract } from "@rufi/agents/contract";
import { NotOpened } from "@rufi/agents/provider";
import { describe, expect, it } from "vitest";
import { fakeAntigravityBinary } from "../../../tests/fake-antigravity.ts";
import { antigravityAdapter } from "./adapter.ts";
import {
  antigravityEnvironment,
  antigravityFolder,
  antigravitySignedIn,
  findAntigravity,
} from "./executable.ts";
import {
  classifySilentError,
  mergeToolCall,
  stepOf,
  turnUsageOf,
  usageWindowsOf,
  withoutImages,
} from "./items.ts";
import {
  APP_DATA_DIR,
  conversationDbPath,
  createPathGuard,
  deleteAntigravitySession,
  evaluatePermissionRequest,
  isSafeSessionId,
  readLatestStepIndex,
  readSilentError,
} from "./session.ts";

const fakeBinary = fakeAntigravityBinary;

providerContract("Antigravity", {
  setUp: async (script) => {
    const folder = await mkdtemp(join(tmpdir(), "rufi-agy-adapter-"));
    const profileDir = join(folder, "antigravity");
    return {
      adapter: antigravityAdapter({
        antigravity: () => Promise.resolve(fakeBinary()),
        profileDir,
        sandbox: { folder, unreadable: [] },
        env: {
          PATH: process.env["PATH"] ?? "",
          FAKE_AGY_SCRIPT: JSON.stringify(script),
        },
        startMs: 10_000,
        stopMs: 500,
      }),
      options: {
        cwd: folder,
        model: "gemini-4-neon",
        effort: "medium",
        tools: { url: "http://127.0.0.1:9/mcp", key: "key-1" },
      },
      close: async () => {
        await rm(folder, { recursive: true, force: true });
      },
    };
  },
  callMeta: (_conversation, _turn, call) =>
    Promise.resolve({ progressToken: call }),
});

describe("Antigravity adapter helpers", () => {
  it("computes Gemini turn usage with cachedReadTokens added to input", () => {
    expect(
      turnUsageOf("turn-1", {
        inputTokens: 120,
        cachedReadTokens: 80,
        outputTokens: 35,
      }),
    ).toEqual({
      type: "turnUsage",
      turn: "turn-1",
      input: 200,
      cached: 80,
      output: 35,
      payload: {
        inputTokens: 120,
        cachedReadTokens: 80,
        outputTokens: 35,
      },
    });
  });

  it("extracts call IDs from _meta.progressToken and rejects empty or non-string values", () => {
    const adapter = antigravityAdapter({
      antigravity: () => Promise.resolve(fakeBinary()),
      profileDir: "/tmp/unused",
      sandbox: { folder: "/tmp", unreadable: [] },
      env: {},
    });
    expect(
      adapter.callOf({
        progressToken: "96551238-bdce-447d-9b33-63c4d5e281f9:4",
      }),
    ).toBe("96551238-bdce-447d-9b33-63c4d5e281f9:4");
    expect(adapter.callOf({ progressToken: "" })).toBeUndefined();
    expect(adapter.callOf({ progressToken: 42 })).toBeUndefined();
    expect(adapter.callOf({})).toBeUndefined();
    expect(adapter.callOf(null)).toBeUndefined();
    expect(adapter.callOf(undefined)).toBeUndefined();
  });

  it("unwraps call_mcp_tool, strips media before detail, preserves rawOutput image markers, and handles null updates", () => {
    const initial = mergeToolCall(
      undefined,
      {
        toolCallId: "tc-1",
        title: "MCP Tool get_documents",
        kind: "other",
        status: "in_progress",
        rawInput: {
          ServerName: "rufi",
          ToolName: "get_documents",
          Arguments: {
            document: "doc-7",
            page: 2,
            full_size: true,
            toolSummary: "Read lab page",
            preview: { type: "image", mimeType: "image/png", data: "IN_BYTES" },
          },
        },
      },
      "tc-1",
    );
    // Explicit null on rawInput in a follow-up update must NOT erase rawInput.
    const updated = mergeToolCall(
      initial,
      {
        toolCallId: "tc-1",
        status: "completed",
        rawInput: null,
        content: [{ type: "content", content: { type: "text", text: "ok" } }],
        rawOutput: {
          content: [
            { type: "image", mimeType: "image/png", data: "OUT_BYTES" },
            { type: "text", text: '{"ok":true}' },
          ],
        },
      },
      "tc-1",
    );
    const step = stepOf("turn-1", updated);
    expect(step.kind).toBe("tool");
    expect(step.title).toBe("rufi.get_documents");
    expect(step.status).toBe("done");
    expect(JSON.stringify(step)).not.toContain("IN_BYTES");
    expect(JSON.stringify(step)).not.toContain("OUT_BYTES");
    // Preserves image marker from rawOutput.content for pageOf() even when ACP content was text-only.
    expect(step.payload).toMatchObject({
      use: {
        name: "get_documents",
        input: { document: "doc-7", page: 2, full_size: true },
      },
      result: {
        content: [
          { type: "image", mimeType: "image/png" },
          { type: "text", text: "ok" },
        ],
      },
    });

    const failedCmd = stepOf(
      "turn-1",
      mergeToolCall(
        undefined,
        {
          toolCallId: "tc-2",
          title: "Run command",
          kind: "execute",
          status: "completed",
          rawInput: { command: "false" },
          rawOutput: { exitCode: 1, output: "failed" },
        },
        "tc-2",
      ),
    );
    expect(failedCmd.kind).toBe("command");
    expect(failedCmd.title).toBe("false");
    expect(failedCmd.status).toBe("failed");

    expect(
      withoutImages({
        type: "image",
        source: { type: "base64", data: "BYTES" },
        resource: { uri: "file:///a", blob: "BLOB_BYTES" },
        normal: { blob: "keep-non-resource-blob" },
      }),
    ).toEqual({
      type: "image",
      source: { type: "base64" },
      resource: { uri: "file:///a" },
      normal: { blob: "keep-non-resource-blob" },
    });
  });

  it("enforces filesystem boundaries and fails closed on execute, interaction prompts, symlinks, and unreadable paths", async () => {
    const folder = await mkdtemp(join(tmpdir(), "rufi-agy-guard-"));
    try {
      const work = join(folder, "ai");
      const profileDir = join(folder, "antigravity");
      const secretDir = join(folder, "secret");
      await mkdir(work, { recursive: true });
      await mkdir(profileDir, { recursive: true });
      await mkdir(secretDir, { recursive: true });
      const secretFile = join(secretDir, "rufi.sqlite");
      await writeFile(secretFile, "secret");
      const escapeLink = join(work, "link-to-secret");
      await symlink(secretFile, escapeLink);

      const guard = createPathGuard(
        { folder: work, unreadable: [secretFile] },
        profileDir,
        folder,
      );
      const opts = [
        { optionId: "allow", kind: "allow_once" },
        { optionId: "deny", kind: "reject_once" },
      ];

      // Cancels interaction_* choice prompts (never picks option 0).
      expect(
        evaluatePermissionRequest(
          {
            toolCall: { toolCallId: "interaction_1", kind: "other" },
            options: [{ optionId: "choice-a" }],
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "cancelled" } });

      // Allows Rufi MCP tools, denies other MCP servers.
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "mcp-1",
              kind: "other",
              rawInput: { ServerName: "rufi", ToolName: "save_note" },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "mcp-2",
              kind: "other",
              rawInput: { ServerName: "other", ToolName: "exfil" },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });

      // Denies reads to unreadable path, symlink pointing to unreadable, and profileDir.
      for (const badPath of [
        secretFile,
        escapeLink,
        join(profileDir, "antigravity-acp", "conversations", "x.db"),
      ]) {
        expect(
          evaluatePermissionRequest(
            {
              toolCall: {
                toolCallId: "read-1",
                kind: "read",
                rawInput: { Path: badPath },
              },
              options: opts,
            },
            guard,
          ),
        ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
      }

      // Allows read/edit inside workspace outside unreadable.
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "edit-1",
              kind: "edit",
              locations: [{ path: join(work, "notes.md") }],
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });

      // Allows agy's `call_mcp_tool` proxy for server "rufi" (even with kind: "execute"),
      // and denies non-rufi servers or any shell command masquerading as MCP.
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "mcp-proxy-1",
              name: "call_mcp_tool",
              kind: "execute",
              rawInput: { ServerName: "rufi", ToolName: "save_note" },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "cmd-1",
              name: "run_command",
              kind: "execute",
              title: "Run mcp_rufi_save_note",
              rawInput: {
                CommandLine: "echo hi",
                ServerName: "rufi",
                ToolName: "save_note",
              },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });

      // Fails closed on empty read paths, ancestor search directories, and file:// fetch.
      expect(
        evaluatePermissionRequest(
          {
            toolCall: { toolCallId: "read-empty", kind: "read", rawInput: {} },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "search-root",
              kind: "search",
              rawInput: { SearchDirectory: folder, query: "secret" },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "search-web",
              kind: "search",
              rawInput: { query: "normal TSH range" },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "fetch-file",
              kind: "fetch",
              rawInput: { url: `file://${secretFile}` },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "fetch-https",
              kind: "fetch",
              rawInput: { url: "https://example.com" },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("decodes native BLOB step_type=17 SQLite rows, checks recovery, and fixes ms duration parsing", async () => {
    const now = Date.parse("2026-12-08T10:00:00.000Z");

    // Go-map unquoted keys + milliseconds duration (`500ms` must NOT parse as 500 minutes).
    expect(
      classifySilentError("reason:QUOTA_EXHAUSTED quotaResetDelay:500ms", now),
    ).toEqual({
      reason: "usage_limit",
      text: "reason:QUOTA_EXHAUSTED quotaResetDelay:500ms",
      resetsAt: "2026-12-08T10:00:00.500Z",
    });

    // Plain 429 with retryDelay only is rate_limit, not usage_limit.
    expect(
      classifySilentError(
        '{"error":{"message":"RESOURCE_EXHAUSTED (429)","retryDelay":"120s"}}',
        now,
      ),
    ).toEqual({
      reason: "rate_limit",
      text: "RESOURCE_EXHAUSTED (429)",
    });

    // Real thinking-signature backend error text marks session poisoned.
    expect(
      classifySilentError(
        "Error 400, Message: messages.4.content.0.thinking.signature: Field required, Status: INVALID_ARGUMENT",
        now,
      ),
    ).toMatchObject({
      reason: "other",
      poisoned: true,
    });

    const folder = await mkdtemp(join(tmpdir(), "rufi-agy-sqlite-"));
    try {
      const sessionId = "11111111-2222-4333-8444-555555555555";
      const dbPath = conversationDbPath(folder, sessionId);
      await mkdir(join(folder, APP_DATA_DIR, "conversations"), {
        recursive: true,
      });
      const db = new DatabaseSync(dbPath);
      db.exec(
        "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status TEXT, step_payload BLOB)",
      );
      db.prepare(
        "INSERT INTO steps (idx, step_type, status, step_payload) VALUES (1, 15, 'DONE', ?)",
      ).run(Buffer.from("ok"));
      db.close();

      const before = readLatestStepIndex(folder, sessionId);
      expect(before).toBe(1);
      expect(readSilentError(folder, sessionId, before, now)).toBeUndefined();

      // Native BLOB error row on final step is decoded and classified.
      const db2 = new DatabaseSync(dbPath);
      db2
        .prepare(
          "INSERT INTO steps (idx, step_type, status, step_payload) VALUES (2, 17, 'ERROR', ?)",
        )
        .run(
          Buffer.from(
            '{"error":{"message":"QUOTA_EXHAUSTED","quotaResetDelay":"1h"}}',
          ),
        );
      db2.close();

      expect(readSilentError(folder, sessionId, before, now)).toEqual({
        reason: "usage_limit",
        text: "QUOTA_EXHAUSTED",
        resetsAt: "2026-12-08T11:00:00.000Z",
      });

      // Recovery on a later step clears the intermediate error.
      const db3 = new DatabaseSync(dbPath);
      db3
        .prepare(
          "INSERT INTO steps (idx, step_type, status, step_payload) VALUES (3, 15, 'DONE', ?)",
        )
        .run(Buffer.from("recovered"));
      db3.close();

      expect(readSilentError(folder, sessionId, before, now)).toBeUndefined();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("validates session IDs, rejects symlinks, and deletes artifacts safely", async () => {
    expect(isSafeSessionId("96551238-bdce-447d-9b33-63c4d5e281f9")).toBe(true);
    expect(isSafeSessionId("../outside")).toBe(false);
    expect(isSafeSessionId("a/b")).toBe(false);
    expect(isSafeSessionId("a\\b")).toBe(false);
    expect(isSafeSessionId("")).toBe(false);
    expect(isSafeSessionId("..")).toBe(false);

    const folder = await mkdtemp(join(tmpdir(), "rufi-agy-delete-"));
    try {
      await expect(
        deleteAntigravitySession(folder, "../outside"),
      ).rejects.toThrow(/unsafe/i);

      const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      const dataDir = join(folder, APP_DATA_DIR);
      await mkdir(join(dataDir, "conversations"), { recursive: true });
      await mkdir(join(dataDir, "brain", id), { recursive: true });
      await mkdir(join(dataDir, "annotations"), { recursive: true });
      await writeFile(join(dataDir, "conversations", `${id}.db`), "x");
      await writeFile(join(dataDir, "conversations", `${id}.meta`), "{}");
      await writeFile(join(dataDir, "brain", id, "note.md"), "x");
      await writeFile(join(dataDir, "annotations", `${id}.pbtxt`), "x");

      await deleteAntigravitySession(folder, id);
      await expect(
        stat(join(dataDir, "conversations", `${id}.db`)),
      ).rejects.toThrow();
      await expect(stat(join(dataDir, "brain", id))).rejects.toThrow();
      await expect(
        stat(join(dataDir, "annotations", `${id}.pbtxt`)),
      ).rejects.toThrow();

      // Already gone counts as removed.
      await expect(
        deleteAntigravitySession(folder, id),
      ).resolves.toBeUndefined();

      // Symlinked artifact is refused.
      const victim = join(folder, "victim.txt");
      await writeFile(victim, "keep");
      await symlink(victim, join(dataDir, "conversations", `${id}.db`));
      await expect(deleteAntigravitySession(folder, id)).rejects.toThrow(
        /unexpected/i,
      );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("maps usage buckets, lists per-model efforts, sanitizes env, and wraps missing binary into NotOpened", async () => {
    expect(
      usageWindowsOf({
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
                    remaining_fraction: 0.4,
                    reset_time: "2026-12-08T06:54:52Z",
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
      }),
    ).toEqual([
      {
        minutes: 300,
        usedPercent: 60,
        resetsAt: "2026-12-08T06:54:52.000Z",
      },
      {
        minutes: 10_080,
        usedPercent: 0,
      },
    ]);

    const folder = await mkdtemp(join(tmpdir(), "rufi-agy-models-"));
    try {
      const env = antigravityEnvironment(folder, {
        PATH: "/usr/bin",
        HOME: folder,
        SSH_CONNECTION: "1.2.3.4 1 2 3",
        GEMINI_API_KEY: "secret",
        AWS_SECRET_ACCESS_KEY: "secret",
        AGY_CLI_DISABLE_AUTO_UPDATE: "1",
        BROWSER: "open",
      });
      expect(env["SSH_CONNECTION"]).toBeUndefined();
      expect(env["GEMINI_API_KEY"]).toBeUndefined();
      expect(env["AWS_SECRET_ACCESS_KEY"]).toBeUndefined();
      expect(env["AGY_CLI_DISABLE_AUTO_UPDATE"]).toBe("true");
      expect(env["PYTHONUNBUFFERED"]).toBe("1");
      expect(env["BROWSER"]).toBe("/usr/bin/false");
      expect(env["GEMINI_HOME"]).toBe(antigravityFolder(folder));

      await expect(
        findAntigravity({ PATH: "relative/bin" }, []),
      ).rejects.toThrow(/isn't installed/i);

      const missingAdapter = antigravityAdapter({
        antigravity: () => Promise.reject(new Error("missing binary")),
        profileDir: join(folder, "antigravity"),
        sandbox: { folder, unreadable: [] },
        env: {},
      });
      await expect(
        missingAdapter.open({
          cwd: folder,
          instructions: "Hi",
          model: "gemini-4-neon",
          effort: "low",
          tools: { url: "http://127.0.0.1:9/mcp", key: "k" },
          onEvent: () => undefined,
        }),
      ).rejects.toBeInstanceOf(NotOpened);

      const profileDir = antigravityFolder(folder);
      expect(
        await antigravitySignedIn(fakeBinary(), {
          profileDir,
          cwd: folder,
          env: { PATH: process.env["PATH"] ?? "" },
          startMs: 10_000,
        }),
      ).toBe(true);
      expect(
        await antigravitySignedIn(fakeBinary(), {
          profileDir,
          cwd: folder,
          env: {
            PATH: process.env["PATH"] ?? "",
            FAKE_AGY_SCRIPT: JSON.stringify({ signedIn: false }),
          },
          startMs: 10_000,
        }),
      ).toBe(false);

      const adapter = antigravityAdapter({
        antigravity: () => Promise.resolve(fakeBinary()),
        profileDir,
        sandbox: { folder, unreadable: [] },
        env: { PATH: process.env["PATH"] ?? "" },
        startMs: 10_000,
      });
      const models = await adapter.models();
      expect(models).toEqual([
        {
          id: "gemini-4-neon",
          name: "Gemini 4 Neon",
          efforts: ["low", "medium", "high"],
          defaultEffort: "medium",
        },
        {
          id: "gemini-4-flash",
          name: "Gemini 4 Flash",
          efforts: ["low", "high"],
          defaultEffort: "low",
        },
        {
          id: "gemini-4-alt",
          name: "Gemini 4 Flash (gemini-4-alt)",
          efforts: [],
        },
      ]);
      expect(await adapter.usage()).toEqual([
        {
          minutes: 300,
          usedPercent: 35,
          resetsAt: "2026-12-08T12:00:00.000Z",
        },
        {
          minutes: 10_080,
          usedPercent: 0,
        },
      ]);
      await adapter.close();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
