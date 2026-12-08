// The Codex adapter meets the provider boundary, on the scripted Codex
// (tests/fake-codex.ts) as the pinned protocol has it.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSWER, providerContract, type Script } from "@rufi/agents/contract";
import type { Conversation, ProviderEvent } from "@rufi/agents/provider";
import { afterEach, expect, it } from "vitest";
import type { Scenario } from "../../../tests/fake-codex.ts";
import { codexMeta } from "../../../tests/mcp-client.ts";
import { codexAdapter } from "./adapter.ts";

const FAKE = join(import.meta.dirname, "../../../tests/fake-codex.ts");

async function mcpServer(): Promise<{
  tools: { url: string; key: string };
  close: () => Promise<void>;
}> {
  const server: Server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    tools: { url: `http://127.0.0.1:${String(port)}/mcp`, key: "key-1" },
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

const WORDS: Record<NonNullable<Script["turn"]>, string | undefined> = {
  answers: undefined,
  runs: "hang",
  fails: "fail",
  usage_limit: "fail",
  dies: "crash",
  renews: undefined,
  renewal_fails: "sign-in ended",
};

function scenarioOf(script: Script): Scenario {
  const words = WORDS[script.turn ?? "answers"];
  return {
    unstreamed: { text: ANSWER },
    ...(words !== undefined && { words }),
    ...(script.turn === "fails" && {
      failInfo: null,
      failMessage: "The fictional model couldn't answer.",
    }),
    ...(script.signedIn === false && { signedIn: false }),
    ...(script.ignoresInterrupt && { ignoreInterrupt: true }),
    ...(script.picture !== undefined && {
      picture: { savedPath: null, bytes: script.picture },
    }),
  };
}

async function setUp(script: Script, scenario = scenarioOf(script)) {
  const home = await mkdtemp(join(tmpdir(), "rufi-adapter-"));
  const mcp = await mcpServer();
  const adapter = codexAdapter({
    home,
    sandbox: { folder: join(home, "ai"), unreadable: [] },
    skills: [],
    command: { file: process.execPath, args: [FAKE] },
    env: {
      PATH: process.env["PATH"] ?? "",
      FAKE_CODEX: JSON.stringify(scenario),
      FAKE_CODEX_LOG: join(home, "fake.jsonl"),
    },
    version: "9.9.9",
    deadlines: {
      startMs: 10_000,
      requestMs: 1_000,
      ...(script.ignoresInterrupt
        ? { interruptAckMs: 300, interruptEndMs: 300 }
        : { interruptAckMs: 1_000, interruptEndMs: 1_000 }),
      answerMs: 500,
      toolMs: 200,
    },
  });
  return {
    adapter,
    options: {
      cwd: join(home, "ai"),
      model: "gpt-6.1-sol",
      effort: "medium",
      tools: mcp.tools,
    },
    close: mcp.close,
    told: async () =>
      (await readFile(join(home, "fake.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { turn?: string; told?: unknown })
        .filter((entry) => entry.turn !== undefined)
        .map((entry) => entry.told),
  };
}

providerContract("Codex", {
  setUp: (script) => setUp(script),
  callMeta: (conversation, turn, call) =>
    Promise.resolve(
      codexMeta({ callId: call, threadId: conversation.ref, turnId: turn }),
    ),
});

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

it("gives a resumed conversation the instructions it is opened with, in place of the earlier ones", async () => {
  const { adapter, options, close, told } = await setUp({});
  closing.push(close, () => adapter.close());
  let ended = 0;
  const onEvent = (event: ProviderEvent) => {
    if (event.type === "turnEnded") ended += 1;
  };
  const answer = async (conversation: Conversation, id: string) => {
    const before = ended;
    await conversation.startTurn({
      input: { id, parts: ["What was Asha's last TSH?"] },
      model: options.model,
      effort: options.effort,
    });
    await expect.poll(() => ended).toBe(before + 1);
  };
  const first = await adapter.open({
    ...options,
    instructions: "Use the old reading rules.",
    onEvent,
  });
  await answer(first, "message-1");
  await first.close();
  const again = await adapter.open({
    ...options,
    resume: first.ref,
    instructions: "Use the new reading rules.",
    onEvent,
  });
  await answer(again, "message-2");
  const [before, after] = await told();
  expect(before).toBe("Use the old reading rules.");
  expect(after).toMatch(/replace[\s\S]*Use the new reading rules\.$/);
});
