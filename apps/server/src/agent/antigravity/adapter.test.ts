// The Antigravity adapter meets the provider boundary on the scripted ACP
// stdio server (tests/fake-antigravity.ts), plus focused unit tests for
// Gemini token math, MCP call IDs & tool unwrapping, silent SQLite errors,
// usage window parsing, and safe session deletion.
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { providerContract } from "@rufi/agents/contract";
import { describe, expect, it } from "vitest";
import { fakeAntigravityBinary } from "../../../tests/fake-antigravity.ts";
import { antigravityAdapter } from "./adapter.ts";
import {
  antigravityEnvironment,
  antigravityFolder,
  antigravityLogIn,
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
  deleteAntigravitySession,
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
        cwd: folder,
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
      cwd: "/tmp",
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

  it("unwraps call_mcp_tool for rufi, strips base64 images, and marks non-zero execute exit codes failed", () => {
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
          },
        },
      },
      "tc-1",
    );
    const updated = mergeToolCall(
      initial,
      {
        toolCallId: "tc-1",
        status: "completed",
        content: [
          {
            type: "content",
            content: {
              type: "image",
              mimeType: "image/png",
              data: "SECRET_BASE64_BYTES",
            },
          },
          { type: "content", content: { type: "text", text: '{"ok":true}' } },
        ],
      },
      "tc-1",
    );
    const step = stepOf("turn-1", updated);
    expect(step).toEqual({
      type: "step",
      turn: "turn-1",
      item: "tc-1",
      kind: "tool",
      title: "rufi.get_documents",
      detail: '{"document":"doc-7","page":2,"full_size":true}',
      status: "done",
      payload: {
        use: {
          name: "get_documents",
          input: { document: "doc-7", page: 2, full_size: true },
        },
        result: {
          content: [
            { type: "image", mimeType: "image/png" },
            { type: "text", text: '{"ok":true}' },
          ],
        },
      },
    });
    expect(JSON.stringify(step)).not.toContain("SECRET_BASE64_BYTES");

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
        source: { type: "base64", data: "BYTES" },
        blob: "BLOB_BYTES",
      }),
    ).toEqual({ source: { type: "base64" } });
  });

  it("classifies silent step_type=17 SQLite errors cleanly", async () => {
    const now = Date.parse("2026-12-08T10:00:00.000Z");

    expect(
      classifySilentError(
        JSON.stringify({
          error: {
            message: "QUOTA_EXHAUSTED",
            quotaResetTimeStamp: "2026-12-08T15:00:00Z",
          },
        }),
        now,
      ),
    ).toEqual({
      reason: "usage_limit",
      text: "QUOTA_EXHAUSTED",
      resetsAt: "2026-12-08T15:00:00.000Z",
    });

    expect(
      classifySilentError(
        '{"error":{"message":"RESOURCE_EXHAUSTED (429)","retryDelay":"120s"}}',
        now,
      ),
    ).toEqual({
      reason: "usage_limit",
      text: "RESOURCE_EXHAUSTED (429)",
      resetsAt: "2026-12-08T10:02:00.000Z",
    });

    expect(
      classifySilentError("HTTP 429 Too Many Requests without reset", now),
    ).toEqual({
      reason: "rate_limit",
      text: "HTTP 429 Too Many Requests without reset",
    });

    expect(
      classifySilentError(
        '{"error":{"message":"VALIDATION_REQUIRED: verify account"}}',
        now,
      ),
    ).toEqual({
      reason: "signed_out",
      text: "VALIDATION_REQUIRED: verify account",
    });

    expect(
      classifySilentError('{"message":"INVALID_THINKING_SIGNATURE"}', now),
    ).toEqual({
      reason: "other",
      text: "INVALID_THINKING_SIGNATURE",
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
        "CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status TEXT, step_payload TEXT)",
      );
      db.prepare(
        "INSERT INTO steps (idx, step_type, status, step_payload) VALUES (1, 1, 'OK', '{}')",
      ).run();
      db.close();

      const before = readLatestStepIndex(folder, sessionId);
      expect(before).toBe(1);
      expect(readSilentError(folder, sessionId, before, now)).toBeUndefined();

      const db2 = new DatabaseSync(dbPath);
      db2
        .prepare(
          "INSERT INTO steps (idx, step_type, status, step_payload) VALUES (2, 17, 'ERROR', ?)",
        )
        .run('{"error":{"message":"QUOTA_EXHAUSTED","quotaResetDelay":"1h"}}');
      db2.close();

      expect(readSilentError(folder, sessionId, before, now)).toEqual({
        reason: "usage_limit",
        text: "QUOTA_EXHAUSTED",
        resetsAt: "2026-12-08T11:00:00.000Z",
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("validates session IDs before deleting on disk and removes all session artifacts", async () => {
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
      await writeFile(join(dataDir, "conversations", `${id}.db-wal`), "x");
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
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("maps agy usage --json buckets and lists per-model thought levels via models()", async () => {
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
      const adapter = antigravityAdapter({
        antigravity: () => Promise.resolve(fakeBinary()),
        profileDir: join(folder, "antigravity"),
        cwd: folder,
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

  it("scrubs ambient Google/Gemini env vars, detects sign-in, and forwards login links", async () => {
    const folder = await mkdtemp(join(tmpdir(), "rufi-agy-env-"));
    try {
      const env = antigravityEnvironment(folder, {
        PATH: "/usr/bin",
        HOME: folder,
        GEMINI_API_KEY: "secret",
        GOOGLE_CLOUD_PROJECT: "proj",
        AGY_CLI_DISABLE_AUTO_UPDATE: "1",
        BROWSER: "open",
      });
      expect(env["GEMINI_API_KEY"]).toBeUndefined();
      expect(env["GOOGLE_CLOUD_PROJECT"]).toBeUndefined();
      expect(env["AGY_CLI_DISABLE_AUTO_UPDATE"]).toBe("true");
      expect(env["PYTHONUNBUFFERED"]).toBe("1");
      expect(env["BROWSER"]).toBe("/usr/bin/false");
      expect(env["GEMINI_HOME"]).toBe(antigravityFolder(folder));
      expect(env["SSH_CONNECTION"]).toBeUndefined();

      await expect(findAntigravity({ PATH: "" }, [])).rejects.toThrow(
        /not installed|isn't installed/i,
      );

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

      const links: string[] = [];
      const controller = new AbortController();
      await antigravityLogIn(
        fakeBinary(),
        { PATH: process.env["PATH"] ?? "" },
        {
          profileDir,
          showLink: (link) => {
            links.push(link);
          },
          signal: controller.signal,
        },
      );
      expect(links).toEqual([
        "https://accounts.example.test/oauth?state=fictional",
      ]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
