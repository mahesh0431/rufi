// The Antigravity adapter meets the provider boundary on the scripted ACP
// stdio server (tests/fake-antigravity.ts), plus focused unit tests for
// Gemini token math, MCP call IDs & tool unwrapping, permission/filesystem
// boundaries, native SQLite BLOB silent errors, usage windows, and safe deletion.
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { providerContract } from "@rufi/agents/contract";
import { NotOpened, type ProviderEvent } from "@rufi/agents/provider";
import type { AgentAccess } from "@rufi/contracts";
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

  it("enforces sandboxed permissions (allowing execute and own spilled step outputs) and full access mode", async () => {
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

      const thisSession = "11111111-2222-4333-8444-555555555555";
      const otherSession = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      const ownStepDir = join(
        profileDir,
        APP_DATA_DIR,
        "brain",
        thisSession,
        ".system_generated",
        "steps",
        "14",
      );
      const otherStepDir = join(
        profileDir,
        APP_DATA_DIR,
        "brain",
        otherSession,
        ".system_generated",
        "steps",
        "1",
      );
      await mkdir(ownStepDir, { recursive: true });
      await mkdir(otherStepDir, { recursive: true });
      const ownStepFile = join(ownStepDir, "output.txt");
      const otherStepFile = join(otherStepDir, "output.txt");
      await writeFile(ownStepFile, "step output");
      await writeFile(otherStepFile, "other session output");
      const stepEscapeLink = join(ownStepDir, "escape.txt");
      await symlink(secretFile, stepEscapeLink);
      const stepDanglingLink = join(ownStepDir, "dangling.txt");
      await symlink(join(secretDir, "missing.txt"), stepDanglingLink);

      const guard = createPathGuard(
        { folder: work, unreadable: [secretFile] },
        profileDir,
        folder,
      );
      const opts = [
        { optionId: "allow", kind: "allow_once" },
        { optionId: "deny", kind: "reject_once" },
      ];

      // Before setSessionId, own session step outputs are not yet readable.
      expect(guard.isAllowedForRead(ownStepFile)).toBe(false);
      guard.setSessionId("../unsafe");
      expect(guard.isAllowedForRead(ownStepFile)).toBe(false);

      // Once setSessionId is set, own session's spilled step outputs are readable,
      // while edits, other sessions' brain folders, symlinks, DBs, and Keychains remain blocked.
      guard.setSessionId(thisSession);
      expect(
        evaluatePermissionRequest(
          {
            toolCall: {
              toolCallId: "read-own-step",
              kind: "read",
              rawInput: { Path: ownStepFile },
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
              toolCallId: "edit-own-step",
              kind: "edit",
              locations: [{ path: ownStepFile }],
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });

      // Cancels interaction_* choice prompts in both sandboxed and full modes.
      for (const mode of ["sandboxed", "full"] as const) {
        expect(
          evaluatePermissionRequest(
            {
              toolCall: { toolCallId: "interaction_1", kind: "other" },
              options: [{ optionId: "choice-a" }],
            },
            guard,
            mode,
          ),
        ).toEqual({ outcome: { outcome: "cancelled" } });
      }

      // Allows Rufi MCP tools, denies other MCP servers in both sandboxed and full modes.
      for (const mode of ["sandboxed", "full"] as const) {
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
            mode,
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
            mode,
          ),
        ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
        expect(
          evaluatePermissionRequest(
            {
              toolCall: {
                toolCallId: "mcp-proxy-other",
                name: "call_mcp_tool",
                kind: "execute",
                rawInput: { ServerName: "other", ToolName: "exfil" },
              },
              options: opts,
            },
            guard,
            mode,
          ),
        ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
      }

      // Denies reads to unreadable path, symlinks, other session brain, conversation DB, and Keychains.
      const deniedPaths = [
        secretFile,
        escapeLink,
        otherStepFile,
        stepEscapeLink,
        stepDanglingLink,
        join(profileDir, APP_DATA_DIR, "conversations", `${thisSession}.db`),
        ...(process.platform === "darwin"
          ? [join(folder, "Library", "Keychains", "login.keychain-db")]
          : []),
      ];
      for (const badPath of deniedPaths) {
        expect(
          evaluatePermissionRequest(
            {
              toolCall: {
                toolCallId: "read-bad",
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

      // Allows agy's `call_mcp_tool` proxy for server "rufi" AND allows `kind: "execute"`
      // (`run_command`, running inside `agy --sandbox`) in sandboxed mode.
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
              rawInput: { CommandLine: "python3 analyze.py" },
            },
            options: opts,
          },
          guard,
        ),
      ).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });

      // Fails closed on empty read paths, ancestor search directories, and file:// fetch in sandboxed mode.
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

      // In sandboxed mode, execute denies explicit sandbox-bypass flags or out-of-workspace cwd/locations.
      for (const req of [
        {
          toolCallId: "exec-bypass-1",
          name: "run_command",
          kind: "execute",
          rawInput: { CommandLine: "python3 x.py", bypassSandbox: true },
        },
        {
          toolCallId: "exec-bypass-2",
          name: "run_command",
          kind: "execute",
          rawInput: { CommandLine: "python3 x.py", sandbox: false },
        },
        {
          toolCallId: "exec-outside-cwd",
          name: "run_command",
          kind: "execute",
          rawInput: { CommandLine: "ls", Cwd: secretDir },
        },
        {
          toolCallId: "exec-outside-loc",
          name: "run_command",
          kind: "execute",
          locations: [{ path: secretFile }],
        },
      ]) {
        expect(
          evaluatePermissionRequest(
            { toolCall: req, options: opts },
            guard,
            "sandboxed",
          ),
        ).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
      }

      // In full access mode, execute, read, edit, delete, move, search, and fetch are allowed freely.
      for (const req of [
        {
          toolCallId: "full-exec",
          name: "run_command",
          kind: "execute",
          rawInput: { CommandLine: "python3 script.py" },
        },
        {
          toolCallId: "full-read",
          kind: "read",
          rawInput: { Path: secretFile },
        },
        {
          toolCallId: "full-edit",
          kind: "edit",
          locations: [{ path: join(secretDir, "other.txt") }],
        },
        {
          toolCallId: "full-delete",
          kind: "delete",
          locations: [{ path: join(secretDir, "other.txt") }],
        },
        {
          toolCallId: "full-move",
          kind: "move",
          rawInput: { SourcePath: secretFile, DestinationPath: work },
        },
        {
          toolCallId: "full-search",
          kind: "search",
          rawInput: { SearchDirectory: folder, query: "secret" },
        },
        {
          toolCallId: "full-fetch",
          kind: "fetch",
          rawInput: { url: `file://${secretFile}` },
        },
      ]) {
        expect(
          evaluatePermissionRequest(
            { toolCall: req, options: opts },
            guard,
            "full",
          ),
        ).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("passes --sandbox in sandboxed mode, omits it in full mode, and switches live between turns", async () => {
    const folder = await mkdtemp(join(tmpdir(), "rufi-agy-access-"));
    try {
      const work = join(folder, "ai");
      const profileDir = join(folder, "antigravity");
      const outside = join(folder, "outside.txt");
      const logFile = join(folder, "agy.jsonl");
      await mkdir(work, { recursive: true });
      await writeFile(outside, "outside content");

      let currentAccess: AgentAccess = "sandboxed";
      const adapter = antigravityAdapter({
        antigravity: () => Promise.resolve(fakeBinary()),
        profileDir,
        sandbox: { folder: work, unreadable: [outside] },
        access: () => currentAccess,
        env: {
          PATH: process.env["PATH"] ?? "",
          FAKE_AGY_LOG: logFile,
          FAKE_AGY_READ_PATH: outside,
        },
        startMs: 10_000,
      });

      const events: ProviderEvent[] = [];
      const conversation = await adapter.open({
        cwd: work,
        instructions: "Test.",
        model: "gemini-4-neon",
        effort: "medium",
        tools: { url: "http://127.0.0.1:9/mcp", key: "key-1" },
        onEvent: (event) => {
          events.push(event);
        },
      });

      // Turn 1 in sandboxed mode: spawned with --sandbox, fs/read_text_file outside workspace denied.
      await conversation.startTurn({
        input: { id: "m-1", parts: ["turn 1"] },
        model: "gemini-4-neon",
        effort: "medium",
      });
      await expect
        .poll(() => events.filter((e) => e.type === "turnEnded").length)
        .toBe(1);

      // Switch to full mode: next turn restarts process without --sandbox and allows fs/read_text_file.
      currentAccess = "full";
      await conversation.startTurn({
        input: { id: "m-2", parts: ["turn 2"] },
        model: "gemini-4-neon",
        effort: "medium",
      });
      await expect
        .poll(() => events.filter((e) => e.type === "turnEnded").length)
        .toBe(2);

      // Switch back to sandboxed: refreshAccess immediately retires the idle full-access process
      // before any next turn starts, and turn 3 spawns fresh with --sandbox.
      const beforeRefresh = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { started?: string[]; pid?: number })
        .filter((e) => e.started !== undefined);
      const fullPid = beforeRefresh[1]?.pid;
      expect(typeof fullPid).toBe("number");
      // Confirm the full-access subprocess is still alive while idle before refreshAccess.
      expect(() => {
        if (fullPid !== undefined) process.kill(fullPid, 0);
      }).not.toThrow();

      currentAccess = "sandboxed";
      await adapter.refreshAccess();
      // Confirm the idle full-access subprocess exited BEFORE starting turn 3.
      expect(() => {
        if (fullPid !== undefined) process.kill(fullPid, 0);
      }).toThrow();

      await conversation.startTurn({
        input: { id: "m-3", parts: ["turn 3"] },
        model: "gemini-4-neon",
        effort: "medium",
      });
      await expect
        .poll(() => events.filter((e) => e.type === "turnEnded").length)
        .toBe(3);

      await adapter.close();

      const entries = (await readFile(logFile, "utf8"))
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              started?: string[];
              readReply?: { ok: boolean; result?: { content?: string } };
            },
        );
      const starts = entries.flatMap((e) => (e.started ? [e.started] : []));
      expect(starts).toHaveLength(3);
      expect(starts[0]).toContain("--sandbox");
      expect(starts[1]).not.toContain("--sandbox");
      expect(starts[2]).toContain("--sandbox");

      const reads = entries.flatMap((e) => (e.readReply ? [e.readReply] : []));
      expect(reads).toHaveLength(3);
      expect(reads[0]?.ok).toBe(false);
      expect(reads[1]).toMatchObject({
        ok: true,
        result: { content: "outside content" },
      });
      expect(reads[2]?.ok).toBe(false);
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
