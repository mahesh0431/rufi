// Claude session guards: privacy-only builtin plugins and orphan termination
// when Rufi's pipes close.
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { query, SDKSystemMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { killGroup } from "../codex/processes.ts";
import {
  openClaudeSession,
  spawnClaude,
  unexpectedAtStart,
} from "./session.ts";

describe("Claude Code's own plugins", () => {
  it("keep only the privacy plugin on: Rufi starts Claude so, and refuses any other at a turn's start", () => {
    let settings: unknown;
    let tools: unknown;
    const recording = (({ options }: Parameters<typeof query>[0]) => {
      settings = options?.settings;
      tools = options?.tools;
      return { close: () => undefined };
    }) as unknown as typeof query;
    void openClaudeSession({
      claude: { path: "/fictional/claude", version: "2.1.322" },
      sandbox: { folder: tmpdir(), unreadable: [] },
      env: {},
      instructions: "",
      model: "claude-fictional",
      conversation: { start: crypto.randomUUID() },
      plugin: { path: tmpdir(), skills: [] },
      query: recording,
    }).close();
    expect(tools).toContain("ToolSearch");
    expect(settings).toMatchObject({
      enabledPlugins: {
        "cc-plugin-privacy@builtin": true,
        "cc-plugin-telemetry@builtin": false,
        "cc-plugin-agents-md@builtin": false,
        "cc-plugin-plugin-authoring@builtin": false,
      },
    });

    const start = {
      tools: ["Read", "ToolSearch", "mcp__rufi__get_overview"],
      mcp_servers: [],
      plugins: ["rufi", "cc-plugin-privacy", "cc-plugin-telemetry"].map(
        (name) => ({ name, path: `/fictional/${name}` }),
      ),
    } as unknown as SDKSystemMessage;
    expect(unexpectedAtStart(start)).toEqual(["plugin cc-plugin-telemetry"]);
  });
});

describe("when Rufi goes away", () => {
  it("Claude stops its turn too", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rufi-claude-cli-"));
    const cli = join(dir, "claude");
    await writeFile(cli, "#!/bin/sh\nsleep 600\n", { mode: 0o755 });
    const claude = spawnClaude({
      command: cli,
      args: [],
      cwd: dir,
      env: { PATH: process.env["PATH"] },
      signal: new AbortController().signal,
    });
    const stopped = new Promise<void>((resolve) =>
      claude.once("exit", () => {
        resolve();
      }),
    );
    try {
      for (const pipe of claude.stdio) pipe?.destroy();
      await stopped;
    } finally {
      killGroup(claude.pid ?? 0);
    }
  });
});
