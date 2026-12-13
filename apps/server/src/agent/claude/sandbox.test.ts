// Claude sandboxed lock-down vs full access mode, plus live mode switching
// across turns without losing the conversation.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, query } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderEvent } from "@rufi/agents/provider";
import type { AgentAccess } from "@rufi/contracts";
import { describe, expect, it, vi } from "vitest";
import { fakeClaude } from "../../../tests/fake-claude.ts";
import { claudeAdapter } from "./adapter.ts";
import { lineOf } from "./items.ts";
import { claudeLockDown } from "./sandbox.ts";
import { openClaudeSession } from "./session.ts";

describe("Claude access mode", () => {
  it("preserves the existing lock-down in sandboxed mode and disables it cleanly in full mode", () => {
    const folder = join(tmpdir(), "rufi-claude-sandbox-ai");
    const unreadable = [join(tmpdir(), "rufi.sqlite")];
    const skills = join(tmpdir(), "rufi-claude-plugin");
    const userHome = join(tmpdir(), "fictional-home");

    const sandboxed = claudeLockDown(
      { folder, unreadable },
      skills,
      userHome,
      "sandboxed",
    );
    expect(sandboxed.permissionMode).toBe("dontAsk");
    expect(sandboxed.allowDangerouslySkipPermissions).toBeUndefined();
    expect(sandboxed.settings.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: ["*"] },
    });
    expect(sandboxed.settings.sandbox?.filesystem?.denyRead).toContain(
      unreadable[0],
    );
    if (process.platform === "darwin") {
      expect(sandboxed.settings.sandbox?.filesystem?.denyRead).toContain(
        join(userHome, "Library", "Keychains"),
      );
    }
    expect(sandboxed.settings.permissions?.allow).toContain("ToolSearch");
    expect(
      lineOf({
        type: "tool_use",
        name: "ToolSearch",
        input: { query: "select:mcp__rufi__save_changes" },
      }),
    ).toEqual({
      kind: "other",
      title: "ToolSearch",
      detail: "select:mcp__rufi__save_changes",
    });
    expect(sandboxed.settings.permissions?.deny).toEqual(
      expect.arrayContaining([expect.stringContaining("rufi.sqlite")]),
    );

    const full = claudeLockDown(
      { folder, unreadable },
      skills,
      userHome,
      "full",
    );
    expect(full.permissionMode).toBe("bypassPermissions");
    expect(full.allowDangerouslySkipPermissions).toBe(true);
    expect(full.settings.sandbox).toEqual({ enabled: false });
    expect(full.settings.permissions).toBeUndefined();
  });

  it("keeps Rufi isolation intact when opening a Claude session in full mode", () => {
    let captured: Options | undefined;
    const recording = (({ options }: Parameters<typeof query>[0]) => {
      captured = options;
      return { close: () => undefined };
    }) as unknown as typeof query;

    void openClaudeSession({
      claude: { path: "/fictional/claude", version: "2.1.322" },
      sandbox: {
        folder: tmpdir(),
        unreadable: [join(tmpdir(), "rufi.sqlite")],
      },
      env: {},
      instructions: "Be careful.",
      model: "claude-fictional",
      conversation: { start: crypto.randomUUID() },
      plugin: { path: tmpdir(), skills: ["rufi:analysis"] },
      access: "full",
      query: recording,
    }).close();

    expect(captured?.permissionMode).toBe("bypassPermissions");
    expect(captured?.allowDangerouslySkipPermissions).toBe(true);
    expect(captured?.settingSources).toEqual([]);
    expect(captured?.strictMcpConfig).toBe(true);
    expect(captured?.settings).toMatchObject({
      disableClaudeAiConnectors: true,
      disableBundledSkills: true,
      sandbox: { enabled: false },
    });
    expect(
      (captured?.settings as { permissions?: unknown } | undefined)
        ?.permissions,
    ).toBeUndefined();
  });

  it("restarts an idle Claude process with the new access mode on the next turn without losing the conversation", async () => {
    const folder = await mkdtemp(join(tmpdir(), "rufi-claude-access-"));
    const fake = fakeClaude({});
    const seen: { permissionMode?: string; skip?: boolean; resume?: string }[] =
      [];
    const recordingQuery: typeof query = (params) => {
      seen.push({
        ...(params.options?.permissionMode !== undefined && {
          permissionMode: params.options.permissionMode,
        }),
        ...(params.options?.allowDangerouslySkipPermissions !== undefined && {
          skip: params.options.allowDangerouslySkipPermissions,
        }),
        ...(params.options?.resume !== undefined && {
          resume: params.options.resume,
        }),
      });
      return fake.query(params);
    };

    let currentAccess: AgentAccess = "sandboxed";
    const adapter = claudeAdapter({
      claude: () =>
        Promise.resolve({ path: "/fictional/claude", version: "2.1.322" }),
      sandbox: { folder, unreadable: [] },
      env: {},
      plugin: { path: folder, skills: [] },
      access: () => currentAccess,
      query: recordingQuery,
      sessions: fake.sessions,
    });

    const events: ProviderEvent[] = [];
    const conversation = await adapter.open({
      cwd: folder,
      instructions: "Answer briefly.",
      model: "claude-fictional-1",
      effort: "low",
      tools: { url: "http://127.0.0.1:9/mcp", key: "key-1" },
      onEvent: (event) => {
        events.push(event);
      },
    });

    await conversation.startTurn({
      input: { id: "m-1", parts: ["First turn"] },
      model: "claude-fictional-1",
      effort: "low",
    });
    await vi.waitFor(() => {
      expect(events.filter((e) => e.type === "turnEnded")).toHaveLength(1);
    });

    currentAccess = "full";
    await conversation.startTurn({
      input: { id: "m-2", parts: ["Second turn"] },
      model: "claude-fictional-1",
      effort: "low",
    });
    await vi.waitFor(() => {
      expect(events.filter((e) => e.type === "turnEnded")).toHaveLength(2);
    });

    await adapter.close();

    expect(seen).toEqual([
      { permissionMode: "dontAsk" },
      {
        permissionMode: "bypassPermissions",
        skip: true,
        resume: conversation.ref,
      },
    ]);
  });
});
