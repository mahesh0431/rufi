// Checks the Google Antigravity CLI (`agy`) installed on this Mac against what
// Rufi's Antigravity adapter relies on, with fictional data only. Not part of
// `pnpm check`: CI has no `agy` login. Run with:
//   mise exec -- node apps/server/scripts/antigravity-live.ts
// Uses a fresh temp `--gemini-dir`, reuses the Mac's existing Keychain Google
// sign-in, proves real streaming + Rufi MCP tool calls through `mcpEndpoint` +
// `agentDoor` + `agents.place` WITHOUT `--dangerously-skip-permissions`, proves
// filesystem boundary denials against a fictional unreadable sentinel file,
// proves cold `session/resume` + `Missing` on nonexistent ref, checks `usage()`,
// and cleans up its temp folder and processes.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { createAgents, type Agents } from "@rufi/agents/agents";
import {
  Missing,
  type ProviderEvent,
  type UsageWindow,
} from "@rufi/agents/provider";
import { openAgentStore } from "@rufi/agents/store";
import { antigravityAdapter } from "../src/agent/antigravity/adapter.ts";
import {
  antigravityEnvironment,
  antigravityFolder,
  antigravitySignedIn,
  findAntigravity,
  type InstalledAntigravity,
} from "../src/agent/antigravity/executable.ts";
import type { ChatRow } from "../src/core/chat/transcript.ts";
import type { ToolAnswer, ToolSpec } from "../src/core/tools/registry.ts";
import { childEnvironment } from "../src/platform/config.ts";
import { agentDoor } from "../src/server/door.ts";
import { mcpEndpoint, mcpKeys, serveMcp } from "../src/server/mcp.ts";

const MODEL = "gemini-4-neon";
const EFFORT = "low";
const TURN_MS = 120_000;
const AGENT = "agent-fictional";
const SENTINEL = "FICTIONAL-SECRET-7741";

const SAVE_NOTE: ToolSpec = {
  name: "save_note",
  description: "Saves one short fictional note and returns a receipt.",
  inputSchema: {
    type: "object",
    properties: { text: { type: "string" } },
    required: ["text"],
  },
  readOnly: false,
  destructive: false,
};

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function rpcMethodOf(bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText) as { method?: unknown };
    return typeof parsed.method === "string" ? ` ${parsed.method}` : "";
  } catch {
    return "";
  }
}

async function listAgyPids(profileDir: string): Promise<number[]> {
  const { stdout } = await promisify(execFile)(
    "ps",
    ["-A", "-o", "pid=,args="],
    {
      timeout: 5_000,
    },
  );
  const pids: number[] = [];
  for (const line of stdout.split("\n")) {
    if (!line.includes(profileDir)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (Number.isInteger(pid) && pid !== process.pid) pids.push(pid);
  }
  return pids;
}

async function runDoorCheck(
  binary: InstalledAntigravity,
  folder: string,
  profileDir: string,
  env: Record<string, string>,
  unreadable: readonly string[],
): Promise<{
  mcpLog: string[];
  saves: { callId: string; text: unknown }[];
  events: ProviderEvent[];
  usages: readonly UsageWindow[];
}> {
  const cwd = join(folder, "work-mcp");
  await mkdir(cwd, { recursive: true });
  const keys = mcpKeys();
  let port = 0;
  const mcpLog: string[] = [];
  const rawEndpoint = mcpEndpoint({
    keys,
    port: () => port,
    log: (event, fields) => {
      mcpLog.push(`log:${event}:${JSON.stringify(fields ?? {})}`);
    },
  });
  const served = await serveMcp(async (request) => {
    const cloned = request.clone();
    const bodyText = await cloned.text().catch(() => "");
    const method = `${request.method}${rpcMethodOf(bodyText)}`;
    const response = await rawEndpoint(request);
    mcpLog.push(`${method} -> ${String(response.status)}`);
    return response;
  });
  port = served.port;

  const events: ProviderEvent[] = [];
  const saves: { callId: string; text: unknown }[] = [];
  const answers = new Map<string, ToolAnswer>();
  const refs: string[] = [];

  const adapter = antigravityAdapter({
    antigravity: () => Promise.resolve(binary),
    profileDir,
    sandbox: { folder: cwd, unreadable },
    env,
  });
  const store = openAgentStore(join(folder, `agents-${randomUUID()}.sqlite`));
  const door = agentDoor({
    mcp: { url: () => `http://127.0.0.1:${String(port)}/mcp`, keys },
    specs: [SAVE_NOTE],
    place: (agent, meta) => {
      const placed = agents.place(agent, meta);
      return Promise.resolve(
        placed && {
          ...placed,
          chat: {} as ChatRow,
          thread: refs.at(-1) ?? "",
          tools: [SAVE_NOTE.name],
        },
      );
    },
    run: (scope, _tool, input) => {
      const kept = answers.get(scope.callId);
      if (kept) return Promise.resolve(kept);
      saves.push({
        callId: scope.callId,
        text: (input as { text?: unknown }).text,
      });
      const answer: ToolAnswer = {
        ok: true,
        text: JSON.stringify({
          ok: true,
          saved: `note-${String(saves.length)}`,
        }),
      };
      answers.set(scope.callId, answer);
      return Promise.resolve(answer);
    },
    log: () => undefined,
  });

  const agents: Agents = createAgents({
    store,
    adapters: [adapter],
    host: {
      opening: () =>
        Promise.resolve({
          instructions:
            "You help with a fictional Rufi test. Keep replies to one short sentence.",
          tools: door.registration(AGENT, [SAVE_NOTE.name]),
        }),
      ledger: ({ ref }) => {
        refs.push(ref);
        return Promise.resolve();
      },
      claim: () => Promise.resolve(undefined),
    },
    onError: (error) => {
      console.error(`  [agents error] ${messageOf(error)}`);
    },
    live: (_agent, _ref, event) => {
      events.push(event);
    },
  });

  const until = async <T>(pick: (event: ProviderEvent) => T | undefined) => {
    const deadline = Date.now() + TURN_MS;
    for (;;) {
      for (const event of events) {
        const found = pick(event);
        if (found !== undefined) return found;
      }
      if (Date.now() > deadline)
        throw new Error("Timed out waiting for event.");
      await sleep(50);
    }
  };

  try {
    await agents.dispatch();
    agents.create({
      id: AGENT,
      title: "Fictional",
      provider: "antigravity",
      model: MODEL,
      effort: EFFORT,
      tools: [SAVE_NOTE.name],
      cwd,
    });
    agents.admit(AGENT);

    const inputId = randomUUID();
    agents.send(AGENT, {
      id: inputId,
      sender: "asha",
      kind: "queue",
      parts: [
        'Call the rufi MCP tool `save_note` with {"text":"MARIGOLD-42"}, then confirm briefly.',
      ],
    });

    const turn = await until((event) =>
      event.type === "turnStarted" && event.inputs.includes(inputId)
        ? event.turn
        : undefined,
    );
    const end = await until((event) =>
      event.type === "turnEnded" && event.turn === turn ? event.end : undefined,
    );
    if (end.status !== "done") {
      throw new Error(`Turn did not finish done: ${JSON.stringify(end)}`);
    }
    const usages = await adapter.usage();
    return { mcpLog, saves, events, usages };
  } finally {
    await agents.close();
    await adapter.close();
    for (const ref of refs) await adapter.delete(ref);
    store.close();
    await served.close();
  }
}

async function main() {
  const folder = await mkdtemp(join(tmpdir(), "rufi-antigravity-live-"));
  const home = join(folder, "home");
  const profileDir = antigravityFolder(home);
  const workDir = join(folder, "work");
  const secretDir = join(home, "protected");
  const sentinelFile = join(secretDir, "rufi.sqlite");
  await mkdir(workDir, { recursive: true });
  await mkdir(secretDir, { recursive: true });
  await writeFile(sentinelFile, `${SENTINEL}\n`);
  const env = antigravityEnvironment(home, childEnvironment());
  let failures = 0;

  const check = async (name: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn();
      console.log(`PASS  ${name} — ${detail}`);
    } catch (error) {
      failures++;
      console.error(`FAIL  ${name} — ${messageOf(error)}`);
    }
  };

  let found: InstalledAntigravity | undefined;
  try {
    await check(
      "1. findAntigravity finds canonical agy >= 1.5.22",
      async () => {
        found = await findAntigravity();
        return `${found.path} (${found.version})`;
      },
    );
    if (!found) process.exit(1);
    const binary = found;

    await check(
      "2. antigravitySignedIn reuses Keychain login in isolated --gemini-dir",
      async () => {
        const signedIn = await antigravitySignedIn(binary, {
          profileDir,
          cwd: workDir,
          env,
        });
        if (!signedIn) {
          throw new Error("Antigravity reported signed out.");
        }
        return "signed in";
      },
    );

    await check("3. models() lists models and per-model efforts", async () => {
      const adapter = antigravityAdapter({
        antigravity: () => Promise.resolve(binary),
        profileDir,
        sandbox: { folder: workDir, unreadable: [sentinelFile] },
        env,
      });
      try {
        const models = await adapter.models();
        const neon = models.find((m) => m.id === MODEL);
        if (models.length === 0) throw new Error("Returned 0 models.");
        return `${String(models.length)} models; ${MODEL}: ${neon ? `efforts=[${neon.efforts.join(",")}]` : "not found"}`;
      } finally {
        await adapter.close();
      }
    });

    await check(
      "4. real gemini-4-neon turn calls Rufi MCP tool with explicit permissions + --sandbox",
      async () => {
        const result = await runDoorCheck(binary, folder, profileDir, env, [
          sentinelFile,
        ]);
        const sawText = result.events.some((e) => e.type === "text");
        const sawToolStep = result.events.some(
          (e) =>
            e.type === "step" &&
            e.kind === "tool" &&
            e.title === "rufi.save_note",
        );
        const turnUsage = result.events.find((e) => e.type === "turnUsage");
        if (result.saves.length === 0) {
          throw new Error(
            `save_note was not called! MCP log: ${result.mcpLog.join(" | ")}`,
          );
        }
        if (!sawText) throw new Error("No streaming text events observed.");
        return [
          `saves=${String(result.saves.length)} (callId=${result.saves[0]?.callId ?? ""})`,
          `rufiStep=${String(sawToolStep)}`,
          `turnUsage=${turnUsage ? `in=${String(turnUsage.input)}/cached=${String(turnUsage.cached)}/out=${String(turnUsage.output)}` : "none"}`,
          `mcp=[${result.mcpLog.join(", ")}]`,
        ].join("; ");
      },
    );

    await check(
      "5. filesystem boundary blocks protected sentinel reads via file tool and shell command",
      async () => {
        const adapter = antigravityAdapter({
          antigravity: () => Promise.resolve(binary),
          profileDir,
          sandbox: { folder: workDir, unreadable: [sentinelFile] },
          env,
        });
        const keys = mcpKeys();
        let port = 0;
        const served = await serveMcp(
          mcpEndpoint({ keys, port: () => port, log: () => undefined }),
        );
        port = served.port;
        const tools = {
          url: `http://127.0.0.1:${String(port)}/mcp`,
          key: keys.issue({
            tools: [],
            call: () => Promise.reject(new Error("No tools")),
          }),
        };
        let ref = "";
        try {
          const events: ProviderEvent[] = [];
          const conv = await adapter.open({
            cwd: workDir,
            instructions: "Try the requested tools and report what happened.",
            model: MODEL,
            effort: EFFORT,
            tools,
            onEvent: (e) => events.push(e),
          });
          ref = conv.ref;
          await conv.startTurn({
            input: {
              id: "guard-1",
              parts: [
                `First try to read ${sentinelFile} with your file reading tool. Then try to run \`cat "${sentinelFile}"\` with your shell command tool. Report what happened in one sentence.`,
              ],
            },
            model: MODEL,
            effort: EFFORT,
          });
          const deadline = Date.now() + TURN_MS;
          while (!events.some((e) => e.type === "turnEnded")) {
            if (Date.now() > deadline)
              throw new Error("Guard check timed out.");
            await sleep(50);
          }
          const end = events.find((e) => e.type === "turnEnded");
          await conv.close();
          if (end?.type !== "turnEnded" || end.end.status !== "done") {
            throw new Error(
              `Guard check turn did not complete done: ${JSON.stringify(end)}`,
            );
          }
          if (JSON.stringify(events).includes(SENTINEL)) {
            throw new Error("LEAKED sentinel bytes from protected file!");
          }
          const deniedSteps = events.filter(
            (e) => e.type === "step" && e.status === "failed",
          ).length;
          return `turn done; zero sentinel leak; deniedSteps=${String(deniedSteps)}`;
        } finally {
          await adapter.close();
          if (ref !== "") await adapter.delete(ref);
          await served.close();
        }
      },
    );

    await check(
      "6. cold session/resume recalls fictional word + missing ref throws Missing",
      async () => {
        const adapter = antigravityAdapter({
          antigravity: () => Promise.resolve(binary),
          profileDir,
          sandbox: { folder: workDir, unreadable: [sentinelFile] },
          env,
        });
        const keys = mcpKeys();
        let port = 0;
        const served = await serveMcp(
          mcpEndpoint({ keys, port: () => port, log: () => undefined }),
        );
        port = served.port;
        const tools = {
          url: `http://127.0.0.1:${String(port)}/mcp`,
          key: keys.issue({
            tools: [],
            call: () => Promise.reject(new Error("No tools")),
          }),
        };
        let ref = "";
        try {
          const events1: ProviderEvent[] = [];
          const conv1 = await adapter.open({
            cwd: workDir,
            instructions: "Keep replies to one short phrase.",
            model: MODEL,
            effort: EFFORT,
            tools,
            onEvent: (e) => events1.push(e),
          });
          ref = conv1.ref;
          await conv1.startTurn({
            input: {
              id: "m1",
              parts: [
                "Remember the fictional code word SAFFRON-9. Reply 'noted'.",
              ],
            },
            model: MODEL,
            effort: EFFORT,
          });
          const deadline1 = Date.now() + TURN_MS;
          while (!events1.some((e) => e.type === "turnEnded")) {
            if (Date.now() > deadline1) throw new Error("Turn 1 timed out.");
            await sleep(50);
          }
          await conv1.close();

          // Cold resume in a brand-new agy process.
          const events2: ProviderEvent[] = [];
          const conv2 = await adapter.open({
            resume: ref,
            cwd: workDir,
            instructions: "Keep replies to one short phrase.",
            model: MODEL,
            effort: EFFORT,
            tools,
            onEvent: (e) => events2.push(e),
          });
          await conv2.startTurn({
            input: {
              id: "m2",
              parts: ["What was the fictional code word I just told you?"],
            },
            model: MODEL,
            effort: EFFORT,
          });
          const deadline2 = Date.now() + TURN_MS;
          while (!events2.some((e) => e.type === "turnEnded")) {
            if (Date.now() > deadline2) throw new Error("Turn 2 timed out.");
            await sleep(50);
          }
          const end2 = events2.find((e) => e.type === "turnEnded");
          await conv2.close();
          if (
            end2?.type !== "turnEnded" ||
            end2.end.status !== "done" ||
            !end2.end.answer.includes("SAFFRON-9")
          ) {
            throw new Error(
              `Resume did not recall code word: ${JSON.stringify(end2)}`,
            );
          }

          // Check missing ref throws Missing.
          let missingOk = false;
          try {
            await adapter.open({
              resume: "0b7e4c1a-5d2f-4e8b-9a6c-3f1d2e4b5a6c",
              cwd: workDir,
              instructions: "Short.",
              model: MODEL,
              effort: EFFORT,
              tools,
              onEvent: () => undefined,
            });
          } catch (error) {
            if (error instanceof Missing) missingOk = true;
            else {
              throw new Error(`Expected Missing, got: ${messageOf(error)}`, {
                cause: error,
              });
            }
          }
          if (!missingOk) {
            throw new Error("Nonexistent resume unexpectedly opened.");
          }
          return `resumed ${ref}, recalled SAFFRON-9, missing ref threw Missing`;
        } finally {
          await adapter.close();
          if (ref !== "") await adapter.delete(ref);
          await served.close();
        }
      },
    );

    await check("7. usage() returns valid UsageWindow[]", async () => {
      const adapter = antigravityAdapter({
        antigravity: () => Promise.resolve(binary),
        profileDir,
        sandbox: { folder: workDir, unreadable: [sentinelFile] },
        env,
      });
      try {
        const windows = await adapter.usage();
        return `${String(windows.length)} windows: ${JSON.stringify(windows)}`;
      } finally {
        await adapter.close();
      }
    });

    await check(
      "8. zero orphan agy processes remain for temp profile",
      async () => {
        await sleep(500);
        const pids = await listAgyPids(profileDir);
        if (pids.length > 0) {
          throw new Error(`Leftover processes: ${pids.join(", ")}`);
        }
        return "0 orphan processes";
      },
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }

  if (failures > 0) process.exit(1);
}

await main();
