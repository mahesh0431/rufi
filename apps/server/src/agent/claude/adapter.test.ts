// The Claude adapter meets the provider boundary, on the scripted Claude
// (tests/fake-claude.ts). scripts/claude-live.ts runs it on the installed
// Claude.
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerContract } from "@rufi/agents/contract";
import type { ProviderEvent } from "@rufi/agents/provider";
import { describe, expect, it, vi } from "vitest";
import { fakeClaude } from "../../../tests/fake-claude.ts";
import { claudeAdapter } from "./adapter.ts";

providerContract("Claude", {
  setUp: async (script) => {
    const folder = await mkdtemp(join(tmpdir(), "rufi-claude-adapter-"));
    const fake = fakeClaude(script);
    return {
      adapter: claudeAdapter({
        claude: () =>
          Promise.resolve({ path: "/fictional/claude", version: "2.1.312" }),
        sandbox: { folder, unreadable: [] },
        env: {},
        plugin: { path: folder, skills: [] },
        query: fake.query,
        sessions: fake.sessions,
        stopMs: 500,
      }),
      options: {
        cwd: folder,
        model: "claude-fictional-1",
        effort: "low",
        tools: { url: "http://127.0.0.1:9/mcp", key: "key-1" },
      },
    };
  },
  callMeta: (_conversation, _turn, call) =>
    Promise.resolve(fakeClaude({}).callMeta(call)),
});

describe("what Claude does in a turn", () => {
  it("maps recorded steps and usage and leaves PNG and PDF base64 bytes out of events", async () => {
    const recorded = await readFile(
      join(import.meta.dirname, "../../../tests/fixtures/claude-turn.json"),
      "utf8",
    );
    const bash = "toolu_01RjiXhjDmM8dmfeN3SiFeSf";
    const read = "toolu_011UYhCNHzyCKmJsiqCPGZ1M";
    const png = /"data": "([^"]+)"/.exec(recorded)?.[1] ?? "";
    const pdf = Buffer.from("%PDF-1.4 a fictional report").toString("base64");
    const picture = (data?: string) => ({
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        ...(data && { data }),
      },
    });
    const documents = (bytes?: { png: string; pdf: string }) => [
      {
        type: "document",
        source: { type: "content", content: [picture(bytes?.png)] },
      },
      {
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          ...(bytes && { data: bytes.pdf }),
        },
      },
    ];
    const frames = (JSON.parse(recorded) as Record<string, unknown>[]).map(
      (frame) => {
        const message = frame["message"] as { content?: unknown } | undefined;
        const [block] = Array.isArray(message?.content)
          ? (message.content as { tool_use_id?: string; content?: unknown[] }[])
          : [];
        if (frame["type"] !== "user" || block?.tool_use_id !== read) {
          return frame;
        }
        block.content = [...(block.content ?? []), ...documents({ png, pdf })];
        return frame;
      },
    );
    const folder = await mkdtemp(join(tmpdir(), "rufi-claude-adapter-"));
    const fake = fakeClaude({}, { frames });
    const adapter = claudeAdapter({
      claude: () =>
        Promise.resolve({ path: "/fictional/claude", version: "2.1.312" }),
      sandbox: { folder, unreadable: [] },
      env: {},
      plugin: { path: folder, skills: [] },
      query: fake.query,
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
    expect(
      await conversation.startTurn({
        input: { id: "message-1", parts: ["What was Asha's last TSH?"] },
        model: "claude-fictional-1",
        effort: "low",
      }),
    ).toEqual({ status: "delivered" });
    await vi.waitFor(() => {
      expect(events.at(-1)?.type).toBe("turnEnded");
    });

    expect(new Set(events.map((event) => event.turn)).size).toBe(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "step",
        item: read,
        status: "done",
        payload: {
          use: expect.objectContaining({ id: read }) as unknown,
          result: {
            type: "tool_result",
            tool_use_id: read,
            content: [picture(), ...documents()],
          },
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "step",
        item: bash,
        kind: "command",
        status: "done",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turnUsage",
        input: 4 + 7_144 + 20_157,
        cached: 20_157,
        output: 309,
      }),
    );
    expect(png).not.toBe("");
    expect(JSON.stringify(events)).not.toContain(png);
    expect(JSON.stringify(events)).not.toContain(pdf);
    await adapter.close();
  });
});
