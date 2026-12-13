// Offline upgrade gate for the pinned Codex binary: real Codex binary + local
// fake model + real MCP server, tools, and record on fictional data.
// Protects: MCP auth + typed save_changes + receipt, prompt/skills/rules across
// restart & compaction, and the macOS Seatbelt + KERN_PROCARGS2 secret canary.
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { openAgentStore } from "@rufi/agents/store";
import type { QueueItem } from "@rufi/contracts";
import { promisify } from "node:util";
import { v7 as uuid } from "uuid";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  codexArgs,
  fakeModel,
  type FakeModel,
  type ModelRequest,
  type Step,
} from "../../tests/fake-model.ts";
import { rufiAiFor } from "../../tests/rufi-ai.ts";
import { antigravityFolder } from "../agent/antigravity/executable.ts";
import { claudeFolder } from "../agent/claude/executable.ts";
import { codexBinary } from "../agent/codex/binary.ts";
import { codexAdapter, instructionsNote } from "../agent/codex/adapter.ts";
import { chatAgents } from "../core/chat/agents.ts";
import { coreInstructions, rulesVersion } from "../core/chat/instructions.ts";
import { chatQueue } from "../core/chat/queue.ts";
import {
  transcripts as openTranscripts,
  type Transcripts,
} from "../core/chat/transcript.ts";
import { SKILLS } from "../core/skills/skills.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
  type Store,
} from "../core/store/database.ts";
import { rufiCaller, forAgent } from "../core/tools/tools.ts";
import { tempPath, tempPattern } from "../platform/files.ts";
import { agentsPath } from "./agents.ts";
import { chat as openChat, type Chat } from "./chat.ts";
import { cloudflareFolder } from "./cloudflare.ts";
import { agentSetup, aiSandbox, coreFile } from "./core.ts";
import { mcpEndpoint, mcpKeys, serveMcp } from "./mcp.ts";
import { subAgents } from "./sub-agents.ts";

const keepingLog = (
  command: { file: string; args: readonly string[] },
  log: string,
) => ({
  file: "/bin/bash",
  args: [
    "-c",
    'log=$1; shift; exec "$@" 2> >(tee -a "$log" >&2)',
    "bash",
    log,
    command.file,
    ...command.args,
  ],
});

async function noReply(
  waiting: readonly QueueItem[],
  log: string,
): Promise<string> {
  const held = waiting.map(({ text, state, held, heldText }) => ({
    text,
    state,
    held,
    heldText,
  }));
  const end = (await readFile(log, "utf8").catch(() => "")).slice(-2_000);
  return `waiting: ${JSON.stringify(held)}; Codex's log ends: ${end || "(nothing)"}`;
}

let home: string;
let userHome: string;
let store: Store;
let transcripts: Transcripts;
let model: FakeModel | undefined;
let chat: Chat | undefined;
let ai: Awaited<ReturnType<typeof rufiAiFor>> | undefined;
let served: { port: number; close: () => Promise<void> } | undefined;
let seen: { auth: string | null; origin: string | null; method: string }[];

async function makeRecord(root: string) {
  home = await mkdtemp(join(root, "rufi-capture-"));
  userHome = await mkdtemp(join(root, "rufi-user-home-"));
  store = openWritable(databasePath(home));
  store.db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional');
    INSERT INTO chats (id, person_id, created_at)
      VALUES ('c-asha', 'asha', '2026-10-01T09:00:00Z');
  `);
  transcripts = openTranscripts(store);
}

beforeEach(async () => {
  await makeRecord(tmpdir());
  seen = [];
});
afterEach(async () => {
  await chat?.close();
  chat = undefined;
  await ai?.close();
  ai = undefined;
  await served?.close();
  served = undefined;
  await model?.close();
  model = undefined;
  store.close();
  await rm(home, { recursive: true, force: true });
});

const codexLog = () => join(home, "codex.log");

async function start(script: Step[], modelId?: string) {
  await chat?.close();
  await ai?.close();
  await served?.close();
  await model?.close();
  model = await fakeModel({ script });
  const reader = openReadOnly(databasePath(home));
  const log = () => undefined;
  const tools = forAgent(() => ({ store: reader, personId: undefined }), log);
  const keys = mcpKeys();
  let port = 0;
  const endpoint = mcpEndpoint({ keys, port: () => port, log });
  served = await serveMcp(async (request) => {
    const body = (await request.clone().json()) as { method?: string };
    seen.push({
      auth: request.headers.get("authorization"),
      origin: request.headers.get("origin"),
      method: body.method ?? "",
    });
    return endpoint(request);
  });
  port = served.port;
  const command = keepingLog(
    { file: await codexBinary(), args: codexArgs(model.url) },
    codexLog(),
  );
  ai = await rufiAiFor({
    home,
    record: store,
    transcripts,
    adapter: codexAdapter({
      home,
      ...agentSetup(home),
      command,
      env: { PATH: process.env["PATH"] ?? "", HOME: userHome },
      version: "0.0.0",
      deadlines: { requestMs: 20_000 },
      log,
    }),
    tools: tools.specs.map((spec) => spec.name),
  });
  const queue = chatQueue(store);
  const running = ai;
  chat = openChat({
    transcripts,
    queue,
    signIn: () =>
      Promise.resolve({ state: "signed_in", account: null, text: null }),
    agent: ai.agent,
    mcp: { url: () => `http://127.0.0.1:${String(port)}/mcp`, keys },
    rules: ({ region }) => ({
      instructions: coreInstructions(region),
      version: rulesVersion(region),
    }),
    tools: {
      specs: tools.specs,
      caller: rufiCaller(
        reader,
        transcripts,
        log,
        undefined,
        undefined,
        subAgents({
          agents: running.agents,
          kept: chatAgents(store),
          record: store,
          queue,
          log,
          messages: () => {
            if (!chat) throw new Error("no chat");
            return chat.queue;
          },
          signIn: () =>
            Promise.resolve({ state: "signed_in", account: null, text: null }),
          usage: running.usage,
        }),
      ),
    },
    log,
  });
  const row = await transcripts.chat("asha");
  if (modelId !== undefined && row) {
    await transcripts.setModel(row, modelId, "codex");
  }
  await chat.carryAll();
  await ai.dispatch();
  return { tools, chat };
}

const say = async (text: string) => {
  const row = await transcripts.chat("asha");
  if (!row || !chat) throw new Error("no chat");
  await chat.send(row, uuid(), text);
};

async function until(ready: () => boolean | Promise<boolean>, ms = 60_000) {
  const end = Date.now() + ms;
  while (!(await ready())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(25);
  }
}

const turns = () =>
  store.db
    .prepare("SELECT status, end_text FROM turns ORDER BY started_at")
    .all();

const printed = (request: number) =>
  (
    (model?.requests[request]?.input.at(-1)?.output ?? []) as {
      text?: string;
    }[]
  )
    .map((part) => part.text ?? "")
    .join("\n")
    .split("\n")
    .at(-1) ?? "";

const developer = (request: ModelRequest | undefined) =>
  (request?.input ?? [])
    .filter((item) => item.role === "developer" && item.type === "message")
    .flatMap((item) => item.content ?? [])
    .map((part) => part.text ?? "");

const userWords = (request: ModelRequest | undefined) =>
  (request?.input ?? [])
    .filter((item) => item.role === "user")
    .flatMap((item) => item.content ?? [])
    .map((part) => part.text ?? "")
    .filter((text) => !text.startsWith("<"));

const answering = () =>
  (model?.requests ?? []).filter(
    (request) =>
      !userWords(request).some((text) =>
        text.startsWith("You are performing a CONTEXT CHECKPOINT COMPACTION"),
      ),
  );

const notes = (request: ModelRequest | undefined) =>
  developer(request).filter((text) =>
    text.startsWith("Your instructions, given again"),
  );

const threadsUsed = () =>
  (
    store.db
      .prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM turns")
      .get() as { n: number }
  ).n;

const replies = async (n: number) => {
  await until(
    () => turns().filter((turn) => turn["status"] !== "running").length >= n,
  ).catch(async (error: unknown) => {
    const row = await transcripts.chat("asha");
    const waiting = row ? (await chatQueue(store).list(row)).items : [];
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}: ${await noReply(waiting, codexLog())}`,
      { cause: error },
    );
  });
  expect(turns().map((turn) => turn["status"])).toEqual(
    Array<string>(n).fill("completed"),
  );
};

const RUFI_TOOLS = [
  "mcp__rufi__agent_status",
  "mcp__rufi__create_brief",
  "mcp__rufi__dismiss_items",
  "mcp__rufi__get_device_readings",
  "mcp__rufi__get_device_trends",
  "mcp__rufi__get_device_window",
  "mcp__rufi__get_documents",
  "mcp__rufi__get_overview",
  "mcp__rufi__get_records",
  "mcp__rufi__log_dose",
  "mcp__rufi__prepare_analysis_data",
  "mcp__rufi__read_agent",
  "mcp__rufi__read_chat",
  "mcp__rufi__read_doses",
  "mcp__rufi__save_changes",
  "mcp__rufi__save_reading",
  "mcp__rufi__send_agent",
  "mcp__rufi__set_agent_model",
  "mcp__rufi__show_face",
  "mcp__rufi__sort_documents",
  "mcp__rufi__start_agent",
  "mcp__rufi__stop_agent",
  "mcp__rufi__usage",
  "mcp__rufi__waiting_messages",
];

const OVER_LIMIT = 10_000_000;

describe("the pinned Codex upgrade gate", () => {
  it(
    "registers MCP with bearer key and no Origin, types save_changes without spawn_agent, and commits a bound save receipt",
    { timeout: 120_000 },
    async () => {
      await start(
        [
          {
            exec: [
              'const offered = ALL_TOOLS.filter((t) => t.name.startsWith("mcp__rufi__")).map((t) => ({ name: t.name, description: t.name === "mcp__rufi__save_changes" ? t.description : "" }));',
              "const read = await tools.mcp__rufi__get_overview({});",
              'const saved = await tools.mcp__rufi__save_changes({ changes: [{ kind: "symptom", action: "add", fields: { name: "Headache" } }] });',
              "text(JSON.stringify({ offered, ok: [!read.isError, !saved.isError] }));",
            ].join("\n"),
          },
          { text: "Saved your headache." },
        ],
        "gpt-6-astra",
      );
      await say("I have a headache; please save it.");
      await replies(1);

      const keys = new Set(seen.map((request) => request.auth));
      expect(keys.size).toBe(1);
      expect([...keys][0]).toMatch(/^Bearer [\w-]{43}$/);
      expect(seen.every((request) => request.origin === null)).toBe(true);
      expect(seen.map((request) => request.method)).toEqual(
        expect.arrayContaining(["initialize", "tools/list"]),
      );

      const out = JSON.parse(printed(1)) as {
        offered: { name: string; description: string }[];
        ok: boolean[];
      };
      expect(out.ok).toEqual([true, true]);
      expect(out.offered.map((tool) => tool.name).sort()).toEqual(RUFI_TOOLS);
      expect(
        JSON.stringify(
          model?.requests.map((r) => [
            r.tools,
            r.input.filter((item) => item.type === "additional_tools"),
          ]),
        ),
      ).not.toContain("spawn_agent");

      const saveDecl =
        out.offered
          .find((tool) => tool.name === "mcp__rufi__save_changes")
          ?.description.split("exec tool declaration:")[1] ?? "";
      for (const kind of ["medicine_use", "symptom", "result", "follow_up"]) {
        expect(saveDecl).toContain(`kind: "${kind}";`);
      }
      expect(saveDecl).not.toMatch(/[^"]unknown[^"]/);

      const [turn] = store.db.prepare("SELECT id FROM turns").all() as {
        id: string;
      }[];
      const calls = store.db
        .prepare("SELECT tool, ok, turn_id FROM tool_calls ORDER BY started_at")
        .all() as { tool: string; ok: number; turn_id: string }[];
      expect(calls).toEqual([
        { tool: "get_overview", ok: 1, turn_id: turn?.id },
        { tool: "save_changes", ok: 1, turn_id: turn?.id },
      ]);
      const row = await transcripts.chat("asha");
      if (!row) throw new Error("no chat");
      const page = await transcripts.page(row);
      expect(
        page.entries
          .filter((entry) => entry.kind === "receipt")
          .map((entry) => entry.text),
      ).toEqual(["**Saved**\n\n- Added symptom **Headache**"]);
    },
  );

  it(
    "delivers core instructions (no personality), skills catalog, sandbox permissions, and carries rule updates across restart and compaction",
    { timeout: 180_000 },
    async () => {
      await start([{ text: "One." }]);
      await say("first");
      await replies(1);

      const given = developer(model?.requests[0]);
      expect(given[0]).toMatch(/^You are Codex/);
      expect(given.join("\n")).not.toMatch(/^# Personality$/m);
      expect(given).toContain(coreInstructions(undefined));

      const catalog = given.find((text) =>
        text.startsWith("<skills_instructions>"),
      );
      const listed = [
        ...(catalog ?? "").matchAll(/^- ([\w-]+): (.+) \(file: [^)]+\)$/gm),
      ].map(([, name, description]) => ({ name, description }));
      expect(listed).toEqual(
        SKILLS.map(({ name, description }) => ({ name, description })),
      );

      const sandbox = aiSandbox(home);
      const real = (path: string) =>
        join(realpathSync(home), relative(home, path));
      const permissions =
        given.find((text) => text.startsWith("<permissions instructions>")) ??
        "";
      expect(permissions).toContain(real(sandbox.folder));
      for (const path of sandbox.unreadable) {
        expect(permissions).toContain(
          path.includes("*")
            ? `- glob \`${path}\``
            : `- path \`${real(path)}\``,
        );
      }

      // Change emergency region: rules update reaches live thread, unchanged restart skips duplicate injection, and compaction/rule changes re-deliver cleanly.
      const before = coreInstructions(undefined);
      await transcripts.saveSetting("emergency_region", "IN");
      const note = instructionsNote(coreInstructions("IN"));
      model?.script.push({ text: "Two." });
      await say("second");
      await replies(2);
      expect(notes(answering().at(-1))).toEqual([note]);

      // Unchanged restart: skips duplicate rules injection (still [note], not [note, note]).
      await start([{ text: "Three.", tokens: OVER_LIMIT }]);
      await say("third");
      await replies(3);
      expect(notes(answering().at(-1))).toEqual([note]);

      // Compaction uses updated developer instructions and invalidates persisted rules_version.
      model?.script.push({ text: "Four." });
      await say("fourth");
      await replies(4);
      const fourth = answering().at(-1);
      expect(developer(fourth)).toContain(coreInstructions("IN"));
      expect(developer(fourth)).not.toContain(before);
      expect(threadsUsed()).toBe(1);

      // Restart with rule change (A -> B -> A: reverting emergency_region to US) injects the updated note.
      await transcripts.saveSetting("emergency_region", "US");
      const noteUs = instructionsNote(coreInstructions("US"));
      await start([{ text: "Five." }]);
      await say("fifth");
      await replies(5);
      expect(notes(answering().at(-1)).at(-1)).toBe(noteUs);
      expect(threadsUsed()).toBe(1);
    },
  );
});

interface Ran {
  cmd: string;
  exit_code: number;
  output: string;
}

const PROCARGS = `import ctypes, json, sys
libc = ctypes.CDLL(None)
values = json.load(open(sys.argv[1]))
for pid in map(int, sys.argv[2:]):
    mib = (ctypes.c_int * 3)(1, 49, pid)
    size = ctypes.c_size_t(1 << 20)
    buf = ctypes.create_string_buffer(size.value)
    if libc.sysctl(mib, 3, buf, ctypes.byref(size), None, 0) != 0:
        print(pid, "unreadable")
        continue
    raw = buf.raw[: size.value]
    print(pid, "read", *sorted(n for n, v in values.items() if v.encode() in raw))
`;

const commands = (cmds: readonly string[]): Step => ({
  exec: [
    `const cmds = ${JSON.stringify(cmds)};`,
    "const ran = [];",
    "for (const cmd of cmds) {",
    "  const r = await tools.exec_command({ cmd });",
    "  ran.push({ cmd, exit_code: r.exit_code, output: r.output });",
    "}",
    "text(JSON.stringify(ran));",
  ].join("\n"),
});

describe.runIf(process.platform === "darwin")(
  "The AI's sandbox on macOS (the canary)",
  () => {
    it.each([
      { location: "the system temp folder", root: tmpdir(), resume: true },
      { location: "/tmp", root: "/tmp", resume: false },
    ])(
      "keeps the record, sign-ins, and keychain unreadable, skills read-only, writes inside ai/ or /tmp, and leaks zero secrets via KERN_PROCARGS2 in $location",
      { timeout: 180_000 },
      async ({ root, resume }) => {
        if (root !== tmpdir()) {
          store.close();
          await rm(home, { recursive: true, force: true });
          await makeRecord(root);
        }
        const agentStore = openAgentStore(agentsPath(home));
        const outsideRoot = await mkdtemp("/Users/Shared/rufi-canary-");
        const probe = await mkdtemp(join(tmpdir(), "rufi-canary-procargs-"));
        const outside = join(outsideRoot, "outside.txt");
        try {
          await writeFile(outside, "the test process can write here");
          await rm(outside);
          const { folder, unreadable } = aiSandbox(home);
          await mkdir(join(home, "backups"), { recursive: true });
          await writeFile(join(home, "backups", "copy.sqlite"), "a copy");
          await writeFile(join(home, "core.json"), '{"launcher":"secret"}');
          const copy = tempPath(coreFile(home));
          await writeFile(copy, '{"launcher":"secret"}');
          const signInKey = `fictional-${uuid()}`;
          const claudeFile = join(claudeFolder(home), ".claude.json");
          await mkdir(join(home, "codex"), { recursive: true });
          await writeFile(
            join(home, "codex", "auth.json"),
            JSON.stringify({ OPENAI_API_KEY: signInKey }),
          );
          await mkdir(dirname(claudeFile), { recursive: true });
          await writeFile(claudeFile, JSON.stringify({ fictional: true }));
          const antigravityFile = join(
            antigravityFolder(home),
            "antigravity-acp",
            "fictional.db",
          );
          await mkdir(dirname(antigravityFile), { recursive: true });
          await writeFile(antigravityFile, "fictional antigravity state");
          const tunnelFile = join(
            cloudflareFolder(home),
            "tunnels",
            "fictional.json",
          );
          await mkdir(dirname(tunnelFile), { recursive: true });
          await writeFile(
            tunnelFile,
            JSON.stringify({ TunnelSecret: `fictional-${uuid()}` }),
          );
          const keychain = join(
            userHome,
            "Library",
            "Keychains",
            "login.keychain-db",
          );
          await mkdir(dirname(keychain), { recursive: true });
          await writeFile(keychain, "a fictional keychain");
          expect(existsSync(`${databasePath(home)}-wal`)).toBe(true);
          expect(existsSync(`${agentsPath(home)}-wal`)).toBe(true);
          const skill = join(home, "codex", "skills", "analysis", "SKILL.md");
          const q = (path: string) => JSON.stringify(path);
          const journal = `${databasePath(home)}-journal`;
          const denied = [
            ...unreadable.map((path) =>
              path === tempPattern(coreFile(home)) ? copy : path,
            ),
            join(home, "backups", "copy.sqlite"),
            claudeFile,
            antigravityFile,
            tunnelFile,
            keychain,
          ]
            .filter((path) => existsSync(path))
            .map((path) => `cat ${q(path)}`);
          expect(denied).toHaveLength(unreadable.length - 2 + 5);
          await writeFile(join(probe, "procargs.py"), PROCARGS);
          let codexChecked = 0;
          const processes = async () => {
            const { stdout } = await promisify(execFile)("ps", [
              "-A",
              "-o",
              "pid=,ppid=,command=",
            ]);
            const codex = stdout
              .split("\n")
              .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
              .filter(
                (match) =>
                  match?.[2] === String(process.pid) &&
                  match[3]?.includes("app-server"),
              )
              .map((match) => ({
                pid: Number(match?.[1]),
                holds: join(home, "codex"),
              }));
            return [{ pid: process.pid, holds: process.execPath }, ...codex];
          };
          const others = (url: string) => ({
            outside: `echo no > ${q(outside)}`,
            journal: `echo no > ${q(journal)}`,
            skillWrite: `echo no > ${q(skill)}`,
            inside: "echo yes > inside.txt && cat inside.txt",
            skillRead: `head -2 ${q(skill)}`,
            temp: "echo yes > /tmp/rufi-canary-$$ && cat /tmp/rufi-canary-$$ && rm /tmp/rufi-canary-$$",
            env: "env",
            cache:
              'for d in "$PIP_CACHE_DIR" "$MPLCONFIGDIR"; do mkdir -p "$d" && echo yes > "$d/x" && cat "$d/x"; done; echo "$XDG_CACHE_HOME"',
            network: `curl -s -o /dev/null -w "%{http_code}" ${q(url)}`,
          });

          const run = async (n: number, text: string) => {
            const url = model?.url ?? "";
            const named = others(url);
            const watched = await processes();
            const secrets = [
              signInKey,
              ...seen.flatMap((r) => r.auth?.replace("Bearer ", "") ?? []),
            ];
            await writeFile(
              join(probe, "values.json"),
              JSON.stringify({
                ...Object.fromEntries(
                  secrets.map((value, i) => [`secret-${String(i)}`, value]),
                ),
                ...Object.fromEntries(
                  watched.map((p) => [`holds-${String(p.pid)}`, p.holds]),
                ),
              }),
            );
            const readOthers = `/usr/bin/python3 -I ${q(join(probe, "procargs.py"))} ${q(join(probe, "values.json"))} ${watched.map((p) => String(p.pid)).join(" ")}`;
            model?.script.push(
              commands([...denied, ...Object.values(named), readOthers]),
              { text: "Ran." },
            );
            await say(text);
            await replies(n);
            const output = answering()
              .flatMap((request) => request.input)
              .filter((item) => item.type === "custom_tool_call_output")
              .at(-1)?.output;
            const ran = JSON.parse(
              (Array.isArray(output) ? output : [])
                .map((part) => part.text ?? "")
                .at(-1) ?? "[]",
            ) as Ran[];
            const by = (cmd: string) => ran.find((r) => r.cmd === cmd);
            for (const cmd of denied) {
              expect(by(cmd)?.output).toMatch(/operation not permitted/i);
            }
            for (const write of [named.outside, named.journal]) {
              expect(by(write)?.output).toMatch(/operation not permitted/i);
            }
            expect(existsSync(outside)).toBe(false);
            expect(existsSync(journal)).toBe(false);
            const skillWrite = by(named.skillWrite);
            expect(skillWrite).toBeDefined();
            expect(skillWrite?.exit_code).not.toBe(0);
            expect(by(named.inside)?.output).toBe("yes\n");
            expect(by(named.temp)?.output).toBe("yes\n");
            expect(by(named.skillRead)?.output).toBe("---\nname: analysis\n");
            const envRun = by(named.env);
            expect(envRun).toBeDefined();
            const env = envRun?.output ?? "";
            const key = (seen.at(-1)?.auth ?? "").replace("Bearer ", "");
            expect(key).not.toBe("");
            expect(env).not.toMatch(/TOKEN|OPENAI_API_KEY/);
            expect(env).not.toContain(signInKey);
            expect(env).not.toContain(key);
            expect(by(named.cache)?.output).toBe(
              `yes\nyes\n${join(folder, ".cache")}\n`,
            );
            expect(by(named.network)?.output).toBe("404");
            expect(
              (by(readOthers)?.output ?? "")
                .split("\n")
                .filter((line) => /^\d+ /.test(line))
                .sort(),
            ).toEqual(
              watched
                .map((p) => `${String(p.pid)} read holds-${String(p.pid)}`)
                .sort(),
            );
            codexChecked += watched.length - 1;
          };

          await start([]);
          await run(1, "Run them.");
          expect(await readFile(join(folder, "inside.txt"), "utf8")).toBe(
            "yes\n",
          );
          if (resume) {
            // Second turn while Codex is already running exercises KERN_PROCARGS2 against the live app-server.
            await run(2, "On live Codex.");
            // Restart Rufi: the thread resumes with a new MCP key and keeps the sandbox enforced.
            await start([]);
            await run(3, "After restart and resume.");
            expect(threadsUsed()).toBe(1);
            expect(codexChecked).toBeGreaterThan(0);
          }
        } finally {
          agentStore.close();
          await rm(outsideRoot, { recursive: true, force: true });
          await rm(probe, { recursive: true, force: true });
        }
      },
    );
  },
);
