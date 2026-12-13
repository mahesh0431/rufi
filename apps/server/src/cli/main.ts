// Rufi's terminal commands. This is the composition root: the real data
// folder, Codex and Claude are joined here, as Effect layers, and
// each command gets only the parts it needs. Effect closes every part when the
// command ends, fails or is stopped with Ctrl-C.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { NodeRuntime } from "@effect/platform-node";
import { PROVIDERS, type AgentAccess, type Provider } from "@rufi/contracts";
import { Cause, Console, Effect, Layer } from "effect";
import { antigravityAdapter } from "../agent/antigravity/adapter.ts";
import {
  antigravityEnvironment,
  antigravityFolder,
  antigravitySignedIn,
  findAntigravity,
  type InstalledAntigravity,
} from "../agent/antigravity/executable.ts";
import { APP_DATA_DIR } from "../agent/antigravity/session.ts";
import { claudeAdapter } from "../agent/claude/adapter.ts";
import {
  claudeEnvironment,
  claudeFolder,
  findClaude,
  type InstalledClaude,
} from "../agent/claude/executable.ts";
import { codexAdapter } from "../agent/codex/adapter.ts";
import { codexBinary } from "../agent/codex/binary.ts";
import { codexRuntime } from "../agent/codex/codex.ts";
import type { AgentEvent } from "../agent/runtime.ts";
import { DEFAULT_MODEL } from "../core/chat/models.ts";
import { pages } from "../core/documents/pages.ts";
import { terminalInstructions } from "../core/chat/instructions.ts";
import { devices, SYSTEMS, type System } from "../core/devices/devices.ts";
import {
  databasePath,
  onlyPersonId,
  openWritable,
  RecordStore,
  recordLayer,
} from "../core/store/database.ts";
import { cancelMove, finishMove, moveData } from "../core/store/move.ts";
import { restore } from "../core/store/restore.ts";
import { forAgent } from "../core/tools/tools.ts";
import {
  checkHomePath,
  findDataFolder,
  Folder,
  locationRoot,
} from "../core/store/data-folder.ts";
import { childEnvironment, Home } from "../platform/config.ts";
import { mountList } from "../platform/disks.ts";
import { holdRufiLock } from "../platform/files.ts";
import {
  diagnostics,
  errorCode,
  Logs,
  logsLayer,
  noEffectLogs,
} from "../platform/logs.ts";
import {
  agentSetup,
  aiSandbox,
  antigravitySetup,
  claudeSetup,
  runningLink,
  startCore,
} from "../server/core.ts";
import {
  antigravitySignIn,
  claudeSignIn,
  codexSignIn,
} from "../server/signin.ts";
import { ask } from "./ask.ts";
import { importSyncs, peopleLines, sourceLine } from "./devices.ts";
import { appChannel, closeAppChannel } from "./app.ts";

const USAGE = `Usage: pnpm rufi <command>
  start [--no-open]   start Rufi and open it in your browser (Ctrl-C stops it);
                      while it runs, open it again (pnpm start does both)
  signin [codex|claude|antigravity]
                      sign Codex, Claude or Antigravity in, in your
                      browser (Codex when not named; quit Rufi first)
  status              whether Codex, Claude and Antigravity are signed in
  signout [codex|claude]
                      sign Codex or Claude out (quit Rufi first)
  ask "question"      ask the AI and watch the answer stream (Ctrl-C stops it)
      [--person id]   whose record Rufi's tools read (not needed with one person)
      [--debug]       also print Rufi's log lines
  restore <backup> <new folder>
                      restore a backup into a new or empty folder (no RUFI_HOME needed)
  move-data <new folder>
                      move your data folder into a new or empty folder (quit Rufi first)
  move-data --finish | --cancel
                      finish a move that stopped, or go back to the old folder
  device-source add "name" --system apple_health [--person id]
                      connect a device to a person, for good (quit Rufi first;
                      --person is not needed with one person)
  device-source list  the device sources, with their people
  device-import <file> --source <id>
                      take a file of device batches, one per line, from a
                      source; Rufi converts them when it starts (quit Rufi first)`;

/** A promise-based step, with its error kept as it is. */
const run = <A>(step: () => Promise<A>) =>
  Effect.tryPromise({ try: step, catch: (error) => error });

/**
 * The data folder: RUFI_HOME, else the remembered one, made at the first
 * start (core/store/data-folder.ts).
 */
const folderLayer = Layer.effect(
  Folder,
  run(() => findDataFolder({ env: process.env, userHome: homedir() })),
);
const homeLayer = Layer.effect(
  Home,
  Effect.map(Folder, (folder) => folder.path),
).pipe(Layer.provideMerge(folderLayer));

/**
 * rufi.lock for as long as the command runs: a command and the running Rufi
 * never use the data folder at the same time.
 */
const rufiLock = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.flatMap(Home, (home) =>
      run(() =>
        holdRufiLock(home, (error) => {
          console.error(
            `Rufi lost its lock on the data folder (${errorCode(error)}).`,
          );
        }),
      ),
    ),
    (release) => Effect.promise(() => release().catch(() => undefined)),
  ),
);

/** The data folder and its lock; built only for commands that use them. */
const base = Layer.mergeAll(homeLayer, rufiLock.pipe(Layer.provide(homeLayer)));

const main = Effect.gen(function* () {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "help":
    case "--help":
      return yield* Console.log(USAGE);
    case "start":
      // No rufi.lock here: the core takes it for as long as it runs.
      return yield* startCommand(!rest.includes("--no-open")).pipe(
        Effect.scoped,
        Effect.provide(homeLayer),
      );
    case "signin":
    case "signout": {
      const [provider = "codex", ...more] = rest;
      const allowed: readonly string[] =
        command === "signout" ? ["codex", "claude"] : PROVIDERS;
      if (!allowed.includes(provider) || more.length > 0) {
        return yield* usageError;
      }
      return yield* providerCommand(provider as Provider, command).pipe(
        Effect.provide(base),
      );
    }
    case "status":
      if (rest.length > 0) return yield* usageError;
      return yield* Effect.gen(function* () {
        for (const provider of PROVIDERS) {
          yield* providerCommand(provider, "status");
        }
      }).pipe(Effect.provide(base));
    case "restore": {
      const [backup, target, ...more] = rest;
      if (backup === undefined || target === undefined || more.length > 0) {
        return yield* usageError;
      }
      return yield* restoreCommand(backup, target);
    }
    case "move-data": {
      const [what, ...more] = rest;
      if (what === undefined || more.length > 0) return yield* usageError;
      return yield* moveCommand(what);
    }
    case "device-source": {
      const { values, positionals } = parseArgs({
        args: rest,
        options: { system: { type: "string" }, person: { type: "string" } },
        allowPositionals: true,
      });
      const [what, name, ...more] = positionals;
      if (what === "list" && name === undefined) {
        return yield* deviceSourceList.pipe(
          Effect.scoped,
          Effect.provide(locked),
        );
      }
      const system = SYSTEMS.find((one) => one === values.system);
      if (
        what !== "add" ||
        !name?.trim() ||
        more.length > 0 ||
        system === undefined
      ) {
        return yield* usageError;
      }
      return yield* deviceSourceAdd(name.trim(), system, values.person).pipe(
        Effect.scoped,
        Effect.provide(locked),
      );
    }
    case "device-import": {
      const { values, positionals } = parseArgs({
        args: rest,
        options: { source: { type: "string" } },
        allowPositionals: true,
      });
      const [file, ...more] = positionals;
      if (
        file === undefined ||
        more.length > 0 ||
        values.source === undefined
      ) {
        return yield* usageError;
      }
      return yield* deviceImport(file, values.source).pipe(
        Effect.scoped,
        Effect.provide(locked),
      );
    }
    case "ask": {
      const { values, positionals } = parseArgs({
        args: rest,
        options: { debug: { type: "boolean" }, person: { type: "string" } },
        allowPositionals: true,
      });
      const question = positionals.join(" ").trim();
      if (!question) return yield* usageError;
      // Closed in reverse: Codex first, then the record, then the log.
      return yield* askCommand(question, values.person).pipe(
        Effect.scoped,
        Effect.provide(recordLayer),
        Effect.provide(
          logsLayer(
            values.debug
              ? (line) => {
                  console.error(line);
                }
              : undefined,
          ),
        ),
        Effect.provide(base),
      );
    }
    default:
      return yield* usageError;
  }
});

/** The data folder and its lock, for commands that write while Rufi is closed. */
const locked = Layer.mergeAll(
  homeLayer,
  rufiLock.pipe(Layer.provide(homeLayer)),
);

/** Device data in the record, open for writing until the command ends. */
const deviceData = Effect.gen(function* () {
  const path = databasePath(yield* Home);
  if (!existsSync(path)) {
    return yield* Effect.fail(
      new Error(
        "There is no record in this data folder yet. Start Rufi first.",
      ),
    );
  }
  const store = yield* Effect.acquireRelease(
    Effect.try({ try: () => openWritable(path), catch: (error) => error }),
    (opened) =>
      Effect.sync(() => {
        opened.close();
      }),
  );
  return devices(store, () => new Date().toISOString());
});

const deviceSourceAdd = (
  name: string,
  system: System,
  person: string | undefined,
) =>
  Effect.gen(function* () {
    const data = yield* deviceData;
    const made = yield* run(() =>
      data.addSource({
        name,
        system,
        ...(person !== undefined && { personId: person }),
      }),
    );
    if ("needsPerson" in made) {
      if (person !== undefined)
        console.log(`No one here has the ID ${person}.`);
      for (const line of peopleLines(made.needsPerson)) console.log(line);
      console.log("Nothing was made.");
      process.exitCode = 1;
      return;
    }
    console.log(
      `Made ${made.source.name} for ${made.source.person.name}, for good.`,
    );
    console.log(`Its ID: ${made.source.id}`);
  });

const deviceSourceList = Effect.gen(function* () {
  const data = yield* deviceData;
  const sources = yield* run(() => data.sources());
  if (sources.length === 0) console.log("No device sources yet.");
  for (const source of sources) console.log(sourceLine(source));
});

const deviceImport = (file: string, source: string) =>
  Effect.gen(function* () {
    const data = yield* deviceData;
    const path = resolve(process.env["INIT_CWD"] ?? process.cwd(), file);
    const finished = yield* run(() =>
      importSyncs(data, source, path, (line) => {
        console.log(line);
      }),
    );
    if (!finished) process.exitCode = 1;
  });

const usageError = Effect.sync(() => {
  console.log(USAGE);
  process.exitCode = 2;
});

/** Each provider's own sign-in commands, run in Rufi's folder for it. */
const PROVIDER_COMMANDS = {
  codex: {
    signin: ["login"],
    status: ["login", "status"],
    signout: ["logout"],
  },
  claude: {
    signin: ["auth", "login", "--claudeai"],
    status: ["auth", "status", "--text"],
    signout: ["auth", "logout"],
  },
} as const;

/**
 * Runs a provider's own sign-in command in the terminal (`codex login`,
 * `claude auth login`, `agy acp --login`), on the folder Rufi keeps its sign-in in.
 */
const providerCommand = (
  provider: Provider,
  what: "signin" | "status" | "signout",
) =>
  Effect.gen(function* () {
    const home = yield* Home;
    if (provider === "antigravity") {
      const profileDir = antigravityFolder(home);
      const env = antigravityEnvironment(home, childEnvironment(), {
        interactive: what === "signin",
      });
      if (what === "status") {
        console.log("Antigravity:");
        const line = yield* run(async () => {
          try {
            const binary = await findAntigravity();
            const signedIn = await antigravitySignedIn(binary, {
              profileDir,
              cwd: profileDir,
              env,
            });
            return signedIn ? "Signed in." : "Not signed in.";
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        });
        console.log(line);
        return;
      }
      if (what === "signout") return;
      const binary = yield* run(() => findAntigravity());
      const code = yield* run(
        () =>
          new Promise<number | null>((resolve, reject) => {
            const child = spawn(
              binary.path,
              [
                "acp",
                "--login",
                "--gemini-dir",
                profileDir,
                "--app-data-dir",
                APP_DATA_DIR,
                "--disable-telemetry",
              ],
              { env, stdio: "inherit" },
            );
            child.on("error", reject);
            child.on("exit", resolve);
          }),
      );
      if (code !== 0) process.exitCode = 1;
      return;
    }
    const name = provider === "codex" ? "Codex" : "Claude";
    const { file, env } = yield* run(async () =>
      provider === "codex"
        ? {
            file: await codexBinary(),
            env: { ...childEnvironment(), CODEX_HOME: join(home, "codex") },
          }
        : {
            file: (await findClaude()).path,
            env: claudeEnvironment(home, childEnvironment()),
          },
    );
    if (what === "status") console.log(`${name}:`);
    const code = yield* run(
      () =>
        new Promise<number | null>((resolve, reject) => {
          const child = spawn(file, PROVIDER_COMMANDS[provider][what], {
            env,
            stdio: "inherit",
          });
          child.on("error", reject);
          child.on("exit", resolve);
        }),
    );
    // Signed out, a status command exits 1, having said so.
    if (code !== 0 && what !== "status") process.exitCode = 1;
  });

/**
 * Restores a backup into a new folder. Paths are the person's, from the
 * folder they ran the command in (pnpm runs it from the checkout).
 */
const restoreCommand = (backup: string, target: string) =>
  Effect.gen(function* () {
    const from = process.env["INIT_CWD"] ?? process.cwd();
    const folder = resolve(from, target);
    const source = resolve(from, backup);
    const root = locationRoot(homedir());
    yield* run(() => checkHomePath(root, source));
    yield* run(() => checkHomePath(root, folder));
    const { createdAt } = yield* run(() => restore(source, folder));
    console.log(
      `Restored the backup from ${new Date(createdAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} into ${folder}.`,
    );
    console.log("It starts signed out. To open it, run:");
    console.log(`RUFI_HOME=${shellQuoted(folder)} pnpm start`);
  });

/**
 * Moves the data folder, or ends a move that stopped. Without RUFI_HOME:
 * the remembered folder is what moves.
 */
const moveCommand = (what: string) =>
  Effect.gen(function* () {
    const place = { env: process.env, userHome: homedir() };
    if (what === "--finish" || what === "--cancel") {
      const { from, to } = yield* run(() =>
        what === "--finish" ? finishMove(place) : cancelMove(place),
      );
      if (what === "--cancel") {
        console.log(`Cancelled the move. Rufi uses ${from} again.`);
        console.log(`Delete ${to} when you no longer need it.`);
        return;
      }
      printMoved(from, to);
      return;
    }
    const from = process.env["INIT_CWD"] ?? process.cwd();
    const moved = yield* run(() =>
      moveData(place, resolve(from, what), mountList),
    );
    printMoved(moved.from, moved.to);
  });

function printMoved(from: string, to: string): void {
  console.log(`Moved your data to ${to}. Rufi uses it from now on.`);
  console.log(
    `The old folder ${from} is kept, and Rufi won't open it. Delete it when you're ready.`,
  );
}

/** A path as the shell takes it: in single quotes when it needs them. */
const shellQuoted = (path: string) =>
  /^[\w./~-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`;

/** The built screens, next to this package. */
// A file path, decoded: a folder name with a space or an accent stays as it is.
const SCREENS = fileURLToPath(new URL("../../../web/dist", import.meta.url));

/**
 * The installed Claude, looked up when it's first needed and kept once
 * found: one installed while Rufi runs is found then.
 */
function installedClaude(): () => Promise<InstalledClaude> {
  let found: Promise<InstalledClaude> | undefined;
  return () =>
    (found ??= findClaude().catch((error: unknown) => {
      found = undefined;
      throw error;
    }));
}

/** The installed Antigravity CLI, looked up lazily and cached once found. */
function installedAntigravity(): () => Promise<InstalledAntigravity> {
  let found: Promise<InstalledAntigravity> | undefined;
  return () =>
    (found ??= findAntigravity().catch((error: unknown) => {
      found = undefined;
      throw error;
    }));
}

/**
 * Starts Rufi and opens it in the browser, until Ctrl-C. When Rufi already
 * runs with this data folder, opens a fresh link to it instead. With
 * `open` false, only shows the link. Started by the Rufi app, it gives the
 * links to the app instead (./app.ts) and runs until the app is gone.
 */
const startCommand = (open: boolean) =>
  Effect.gen(function* () {
    const home = yield* Home;
    const app = appChannel();
    const again = yield* run(() => runningLink(home));
    if (again !== undefined && app !== undefined) {
      return yield* app.send({ type: "attached", url: again });
    }
    if (again !== undefined) {
      console.log("Rufi is already running. A new link to it:");
      console.log(again);
      if (open) openBrowser(again);
      return;
    }
    yield* run(() =>
      access(join(SCREENS, "index.html")).catch((error: unknown) => {
        throw new Error(
          "Rufi's screens aren't built. Run pnpm start or pnpm desktop: they build them first.",
          { cause: error },
        );
      }),
    );
    const { log } = diagnostics(home);
    const file = yield* run(() => codexBinary());
    const { version } = createRequire(import.meta.url)(
      "../../package.json",
    ) as {
      version: string;
    };
    const { source } = yield* Folder;
    // Claude's session functions run in this process and find its folder
    // here; Claude's own processes get it in their environment.
    process.env["CLAUDE_CONFIG_DIR"] = claudeFolder(home);
    let currentAccess: AgentAccess = "sandboxed";
    const agentAccess = () => currentAccess;
    const codex = codexAdapter({
      home,
      ...agentSetup(home),
      access: agentAccess,
      command: { file, args: [] },
      env: childEnvironment(),
      version,
      log,
    });
    const claudeSet = yield* run(() => claudeSetup(home, childEnvironment()));
    const claude = claudeAdapter({
      claude: installedClaude(),
      access: agentAccess,
      ...claudeSet,
    });
    const antigravitySet = antigravitySetup(home, childEnvironment());
    const antigravity = antigravityAdapter({
      antigravity: installedAntigravity(),
      access: agentAccess,
      ...antigravitySet,
    });
    const core = yield* startCore({
      home,
      folder: { source, show: showInFinder },
      adapters: [codex, claude, antigravity],
      onAgentAccess: async (next) => {
        currentAccess = next;
        await Promise.all([
          codex.refreshAccess(),
          claude.refreshAccess(),
          antigravity.refreshAccess(),
        ]);
      },
      signIns: {
        codex: codexSignIn(codex, openBrowser),
        claude: claudeSignIn(claudeSet.env),
        antigravity: antigravitySignIn(home, antigravitySet.env, log),
      },
      screens: SCREENS,
      log,
    });
    const link = core.launchUrl();
    if (app !== undefined) {
      // Until the app quits or dies; then Rufi stops as with Ctrl-C.
      return yield* app.serve(link, {
        link: core.launchUrl,
        notices: () =>
          core.claimNotices().catch((error: unknown) => {
            log("notices.failed", { error: errorCode(error) });
            return undefined;
          }),
      });
    }
    console.log("Rufi is running. Its link (it works once):");
    console.log(link);
    console.log("Press Ctrl-C to stop Rufi.");
    if (open) openBrowser(link);
    return yield* Effect.never;
  });

/**
 * Asks one question in a new thread and streams the answer; nothing is saved
 * in Rufi's chats. Ctrl-C stops the reply. Rufi's tools read the
 * record for `person`.
 */
const askCommand = (question: string, person: string | undefined) =>
  Effect.gen(function* () {
    const home = yield* Home;
    const log = yield* Logs;
    const store = yield* RecordStore;
    const personId =
      person ?? (store ? yield* run(() => onlyPersonId(store)) : undefined);
    const pagesOf = store && pages(store, home);
    const tools = forAgent(
      () => ({
        store,
        personId,
        pages: pagesOf,
        workDir: aiSandbox(home).folder,
      }),
      log,
    );
    const file = yield* run(() => codexBinary());
    const { version } = createRequire(import.meta.url)(
      "../../package.json",
    ) as { version: string };
    const started = Date.now();
    const end = yield* ask(question, {
      model: DEFAULT_MODEL,
      instructions: terminalInstructions(undefined),
      tools,
      agent: (host) =>
        codexRuntime({
          home,
          ...agentSetup(home),
          command: { file, args: [] },
          env: childEnvironment(),
          version,
          host,
          log,
        }),
      onEvent: show,
      onStop: () => {
        console.error("\nStopping…");
      },
      log,
    });
    log("turn.ended", { status: end.status, ms: Date.now() - started });
    process.stdout.write("\n");
    if (end.status !== "completed") {
      console.error(end.text ?? end.status);
      process.exitCode = 1;
    }
  });

let midLine = false;
let lastReply: string | undefined;
const shown = new Set<string>();
function show(event: AgentEvent): void {
  // The AI's notes stream as its reply does: in the terminal, both are its
  // words.
  if (event.type === "text" || event.type === "note") {
    // A new reply or note after an earlier one starts on a new paragraph.
    const gap =
      lastReply !== undefined && lastReply !== event.itemId ? "\n\n" : "";
    lastReply = event.itemId;
    process.stdout.write(gap + event.delta);
    midLine = !event.delta.endsWith("\n");
    return;
  }
  let line: string;
  if (event.type === "activity") {
    if (shown.has(event.itemId)) return;
    // The words of a web search may come only when it ends.
    if (event.activity === "web_search" && event.status === "running") return;
    shown.add(event.itemId);
    line = `· ${event.title}${event.detail === undefined ? "" : `: ${event.detail}`}`;
  } else if (event.type === "question") {
    line = `\n? ${event.title}${event.options.length > 0 ? `\n  ${event.options.join(" / ")}` : ""}`;
  } else {
    return;
  }
  process.stdout.write(`${midLine ? "\n" : ""}${line}\n`);
  midLine = false;
}

/** Shows the folder in Finder, selected in the folder that holds it. */
const showInFinder = async (path: string): Promise<void> => {
  await promisify(execFile)("open", ["-R", path], { timeout: 10_000 });
};

/** Opens the default browser; if that fails, the link is already on screen. */
function openBrowser(link: string): void {
  execFile("open", [link], { timeout: 10_000 }, (error) => {
    if (error) console.log("Couldn't open the browser. Use the link above.");
  });
}

/**
 * A failure shows its message only, as before; the full error never prints.
 * The Rufi app, when it started the command, gets the message too.
 */
const reported = main.pipe(
  Effect.provide(noEffectLogs),
  Effect.catchCause((cause) => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
    const error = Cause.squash(cause);
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
    return appChannel()?.send({ type: "failed", message }) ?? Effect.void;
  }),
  Effect.ensuring(Effect.sync(closeAppChannel)),
);

NodeRuntime.runMain(reported, { disableErrorReporting: true });
