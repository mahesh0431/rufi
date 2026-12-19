// The core as the screens meet it: started on a fictional data folder with
// scripted Codex, covering security boundaries, person isolation, file serving,
// atomic first-run, dose idempotency, and backup/export integrity.
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AgentAccess, Entry } from "@rufi/contracts";
import { Effect, Exit, Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codexAdapter, type CodexAdapter } from "../agent/codex/adapter.ts";
import {
  databasePath,
  openReadOnly,
  openWritable,
} from "../core/store/database.ts";
import { holdRufiLock } from "../platform/files.ts";
import { diagnostics } from "../platform/logs.ts";
import { LAUNCHER_HEADER, PROOF_HEADER } from "./api.ts";
import {
  agentSetup,
  coreFile,
  runningLink,
  startCore,
  type Core,
  type CoreOptions,
} from "./core.ts";
import { codexSignIn } from "./signin.ts";

const FAKE = join(import.meta.dirname, "../../tests/fake-codex.ts");
const FAMILY_SQL = join(
  import.meta.dirname,
  "../../tests/fixtures/fictional-family.sql",
);
const FIXTURES = join(import.meta.dirname, "../../tests/fixtures/documents");

let home: string;
let scope: Scope.Closeable | undefined;
let logged: string[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-core-"));
  logged = [];
});
afterEach(async () => {
  await stop();
  await rm(home, { recursive: true, force: true });
});

async function start(
  options: Omit<Partial<CoreOptions>, "adapters"> & {
    adapters?: CodexAdapter[];
  } = {},
): Promise<Core> {
  const opened = await Effect.runPromise(Scope.make());
  const adapters = options.adapters ?? scripted({});
  const core = await Effect.runPromise(
    startCore({
      home,
      adapters,
      log: (event) => logged.push(event),
      signIns: {
        codex: codexSignIn(adapters[0] as CodexAdapter, () => undefined),
      },
      ...options,
    }).pipe(Scope.provide(opened)),
  ).catch(async (error: unknown) => {
    await Effect.runPromise(Scope.close(opened, Exit.void));
    throw error;
  });
  scope = opened;
  return core;
}

async function stop(): Promise<void> {
  const open = scope;
  scope = undefined;
  if (open) await Effect.runPromise(Scope.close(open, Exit.void));
}

interface Reply {
  status: number;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
  text: string;
}

/** One HTTP request with every header as given. */
function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: { host: `127.0.0.1:${String(port)}`, ...headers },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => {
          const json =
            text !== "" &&
            res.headers["content-type"]?.startsWith("application/json");
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: json ? (JSON.parse(text) as Record<string, unknown>) : {},
            text,
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) {
      req.setHeader("content-type", "application/json");
      req.end(JSON.stringify(body));
    } else req.end();
  });
}

function addRavi(): { id: string } {
  const store = openWritable(databasePath(home));
  try {
    store.db.exec(`
      INSERT INTO people (id, display_name) VALUES ('ravi', 'Ravi Fictional');
      INSERT INTO chats (id, person_id, created_at)
        VALUES ('c-ravi', 'ravi', '2026-10-04T09:00:00Z');
    `);
  } finally {
    store.close();
  }
  return { id: "ravi" };
}

async function loadFamily(extraSql = ""): Promise<void> {
  const store = openWritable(databasePath(home));
  try {
    store.db.exec(await readFile(FAMILY_SQL, "utf8"));
    if (extraSql) store.db.exec(extraSql);
  } finally {
    store.close();
  }
}

async function session(core: Pick<Core, "port" | "launchUrl">) {
  const launch =
    new URLSearchParams(new URL(core.launchUrl()).hash.slice(1)).get(
      "launch",
    ) ?? "";
  const origin = `http://127.0.0.1:${String(core.port)}`;
  const swapped = await call(
    core.port,
    "POST",
    "/api/session",
    { origin },
    { launch },
  );
  const cookie = String(swapped.headers["set-cookie"]?.[0]).split(";")[0] ?? "";
  const proof = String(swapped.body["proof"]);
  const headers = { origin, cookie, [PROOF_HEADER]: proof };
  return {
    launch,
    cookie,
    proof,
    headers,
    api: (method: string, path: string, body?: unknown) =>
      call(core.port, method, path, headers, body),
    say: (
      path: string,
      text: string,
      id: string = randomUUID(),
      kind?: "steer" | "queue",
    ) =>
      call(core.port, "POST", `${path}/messages`, headers, {
        id,
        text,
        ...(kind && { kind }),
      }),
  };
}

const scripted = (scenario: object) => [
  codexAdapter({
    home,
    ...agentSetup(home),
    command: { file: process.execPath, args: [FAKE] },
    env: {
      PATH: process.env["PATH"] ?? "",
      FAKE_CODEX: JSON.stringify(scenario),
    },
    version: "0.0.0",
  }),
];

async function until(
  ready: () => boolean | Promise<boolean>,
  ms = 10_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ready())) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(20);
  }
}

const aboutYou = (displayName: string) => ({
  displayName,
  profile: {
    birth_date: { date: "1990-03", words: "March 1990" },
    sex_for_ranges: "female",
  },
});

async function chat(page: Awaited<ReturnType<typeof session>>) {
  const person = (
    await page.api("POST", "/api/people", aboutYou("Asha Fictional"))
  ).body["person"] as { id: string };
  const path = `/api/people/${person.id}/chat`;
  return { person: person.id, path, draft: `${path}/draft` };
}

describe("the core", () => {
  it("creates the database for this user only, and holds rufi.lock while it runs", async () => {
    await start();
    expect(openReadOnly(databasePath(home))).toBeDefined();
    for (const file of ["rufi.sqlite", "rufi.sqlite-wal", "rufi.sqlite-shm"]) {
      expect((await stat(join(home, file))).mode & 0o777).toBe(0o600);
    }
    await expect(start()).rejects.toThrow(
      "Rufi is already running with this data folder",
    );
    await expect(holdRufiLock(home, () => undefined)).rejects.toThrow(
      "already running",
    );
    await stop();
    const release = await holdRufiLock(home, () => undefined);
    await release();
  });
});

describe("the local API", () => {
  it("requires cookie and tab proof, refuses wrong Host/Origin/Forwarded, and sends strict CSP + no-store", async () => {
    const core = await start();
    const page = await session(core);
    const ok = await page.api("GET", "/api/people");
    expect(ok.status).toBe(200);
    expect(ok.headers["content-security-policy"]).toContain(
      "default-src 'self'",
    );
    expect(ok.headers["content-security-policy"]).toContain(
      "frame-ancestors 'none'",
    );
    expect(ok.headers["cache-control"]).toBe("no-store");

    // Cookie + tab proof are both required, and launch links are single-use.
    const { origin } = page.headers;
    expect((await call(core.port, "GET", "/api/people")).status).toBe(401);
    expect(
      (await call(core.port, "GET", "/api/people", { cookie: page.cookie }))
        .status,
    ).toBe(401);
    expect(
      (
        await call(core.port, "GET", "/api/people", {
          [PROOF_HEADER]: page.proof,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call(
          core.port,
          "POST",
          "/api/session",
          { origin },
          { launch: page.launch },
        )
      ).status,
    ).toBe(401);

    // Wrong Host, cross-origin, and forwarded requests are refused.
    expect(
      (
        await call(core.port, "GET", "/api/people", {
          ...page.headers,
          host: "localhost",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          core.port,
          "POST",
          "/api/people",
          { ...page.headers, origin: "http://evil.example" },
          { displayName: "X" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(core.port, "GET", "/api/people", {
          ...page.headers,
          "x-forwarded-for": "1.2.3.4",
        })
      ).status,
    ).toBe(400);
  });

  // Never delete: person scope across chat, brief PDF, activity details, sub-agent stop, draft chips, and GET-only record routes.
  it("isolates chat, brief PDF, activity details, sub-agent stop, draft chips, and GET-only record routes by person", async () => {
    await loadFamily(`
      INSERT INTO transcript_entries (id, person_id, chat_id, seq, kind, text, revision, created_at, updated_at)
        VALUES ('brief-ravi', 'ravi', 'c-ravi', 1, 'brief', 'Visit brief', 1, '2026-10-04T09:00:00Z', '2026-10-04T09:00:00Z');
      INSERT INTO briefs (id, person_id, chat_id, call_id, markdown, record_version, cited, created_at)
        VALUES ('brief-ravi', 'ravi', 'c-ravi', 'call-1', '## For the visit', 0, '[]', '2026-10-04T09:00:00Z');
    `);
    const core = await start({
      adapters: scripted({
        callsByText: {
          "Ask a helper": [
            {
              tool: "start_agent",
              arguments: { title: "Helper", task: "helper: hang on" },
            },
          ],
        },
      }),
    });
    const page = await session(core);
    const asha = "/api/people/asha";
    const ravi = "/api/people/ravi";

    // Chat and unknown person isolation.
    await page.say(`${asha}/chat`, "Hello");
    let entries: Entry[] = [];
    await until(async () => {
      entries = (await page.api("GET", `${asha}/chat`)).body[
        "entries"
      ] as Entry[];
      return entries.some((e) => e.activity === "command");
    });
    const ravisEntries = (await page.api("GET", `${ravi}/chat`)).body[
      "entries"
    ] as Entry[];
    expect(ravisEntries.some((e) => e.kind === "message")).toBe(false);
    expect((await page.api("GET", `${ravi}/chat/draft`)).body).toMatchObject({
      text: "",
    });
    expect((await page.api("GET", "/api/people/nobody/chat")).status).toBe(404);
    expect(
      (
        await page.api("POST", "/api/people/nobody/chat/messages", {
          text: "Hi",
        })
      ).status,
    ).toBe(404);

    // Brief list & PDF are health data: served only on their own person's path.
    const raviList = await page.api("GET", `${ravi}/briefs`);
    expect(raviList.status).toBe(200);
    expect(raviList.body["briefs"]).toEqual([
      {
        id: "brief-ravi",
        title: "For the visit",
        createdAt: "2026-10-04T09:00:00Z",
        recordVersion: 0,
        changedSince: false,
        citedCount: 0,
        chartCount: 0,
      },
    ]);
    const ashaList = await page.api("GET", `${asha}/briefs`);
    expect(ashaList.status).toBe(200);
    expect(ashaList.body["briefs"]).toEqual([]);
    expect((await page.api("GET", "/api/people/nobody/briefs")).status).toBe(
      404,
    );
    const ownPdf = await page.api("GET", `${ravi}/briefs/brief-ravi/pdf`);
    expect(ownPdf.status).toBe(200);
    expect(ownPdf.headers.etag).toBeUndefined();
    expect(ownPdf.headers["content-type"]).toBe("application/pdf");
    expect(ownPdf.headers["cache-control"]).toBe("no-store");
    expect(
      (await page.api("GET", `${asha}/briefs/brief-ravi/pdf`)).status,
    ).toBe(404);

    // Activity details stay out of the main chat and are person-scoped.
    expect(JSON.stringify(entries)).not.toContain("notes.txt");
    const command = entries.find((e) => e.activity === "command");
    expect(
      (await page.api("GET", `${asha}/chat/entries/${command?.id ?? ""}`))
        .status,
    ).toBe(200);
    expect(
      (await page.api("GET", `${ravi}/chat/entries/${command?.id ?? ""}`))
        .status,
    ).toBe(404);

    // Draft chips reject another person's record item without clobbering the draft.
    await page.api("PUT", `${asha}/chat/draft`, {
      text: "Is this high?",
      refs: [{ type: "record", kind: "result", id: "res-a1" }],
    });
    expect(
      (
        await page.api("PUT", `${asha}/chat/draft`, {
          text: "And this?",
          refs: [{ type: "record", kind: "result", id: "res-r1" }],
        })
      ).status,
    ).toBe(400);
    expect((await page.api("GET", `${asha}/chat/draft`)).body).toMatchObject({
      text: "Is this high?",
    });

    // Sub-agent stop is person-scoped.
    await page.say(`${asha}/chat`, "Ask a helper");
    const agents = async () =>
      (await page.api("GET", `${asha}/chat/agents`)).body["agents"] as {
        id: string;
        status: string;
      }[];
    await until(async () => {
      const now = await agents();
      return now.length === 1 && now[0]?.status === "running";
    });
    const helperId = (await agents())[0]?.id ?? "";
    expect(
      (
        await page.api(
          "POST",
          `${ravi}/chat/agents/stop?agent=${encodeURIComponent(helperId)}`,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await page.api(
          "POST",
          `${asha}/chat/agents/stop?agent=${encodeURIComponent(helperId)}`,
        )
      ).status,
    ).toBe(200);
    await until(async () =>
      (await agents()).every((one) => one.status === "stopped"),
    );

    // Record routes isolate people and accept GET only.
    expect(
      (await page.api("GET", `${asha}/record/result/res-a1`)).body,
    ).toMatchObject({ row: { kind: "result", id: "res-a1", test: "HbA1c" } });
    for (const path of [
      `${asha}/record/result/res-r1`,
      `${asha}/record/result/nothing`,
      `${asha}/record/no_kind`,
      `${asha}/tests/tst-ldl`,
      "/api/people/nobody/record/lab_result",
      "/api/people/nobody/overview",
    ]) {
      expect((await page.api("GET", path)).status, path).toBe(404);
    }
    expect((await page.api("POST", `${asha}/record/result`, {})).status).toBe(
      404,
    );
    expect(
      (await page.api("PUT", `${asha}/record/result/res-a1`, {})).status,
    ).toBe(404);
  });

  it("changes a profile only for the person in the path, once for one sending, and rejects invalid dates", async () => {
    await loadFamily();
    const core = await start();
    const page = await session(core);
    const saveCount = () => {
      const db = openWritable(databasePath(home));
      try {
        return (
          db.db.prepare("SELECT COUNT(*) AS n FROM operations").get() as {
            n: number;
          }
        ).n;
      } finally {
        db.close();
      }
    };
    const sent = {
      sending: "s-1",
      in: "settings",
      changes: { blood_group: "B+", sex_for_ranges: "female" },
    };
    expect(
      (await page.api("PUT", "/api/people/ravi/profile", sent)).body,
    ).toMatchObject({
      values: { blood_group: "B+", sex_for_ranges: "female", height: null },
      history: [{ madeIn: "settings" }],
    });
    // Same sending again: idempotent, still one operation.
    expect(
      (await page.api("PUT", "/api/people/ravi/profile", sent)).status,
    ).toBe(200);
    expect(saveCount()).toBe(1);
    // Asha's profile was untouched.
    expect(
      (await page.api("GET", "/api/people/asha/profile")).body,
    ).toMatchObject({ values: { blood_group: null } });
    expect(
      (
        await page.api("PUT", "/api/people/nobody/profile", {
          ...sent,
          sending: "s-2",
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await page.api("PUT", "/api/people/asha/profile", {
          sending: "s-3",
          in: "settings",
          changes: { birth_date: { date: "1990-13", words: "Smarch 1990" } },
        })
      ).status,
    ).toBe(400);
  });

  it("refuses one person's send of an id another person's send is using", async () => {
    const core = await start();
    const page = await session(core);
    const a = await chat(page);
    addRavi();
    const b = { path: "/api/people/ravi/chat" };

    const id = randomUUID();
    expect(
      (await page.say(a.path, "Fictional A private text", id)).status,
    ).toBe(202);
    expect(
      await page.say(b.path, "Fictional B private text", id),
    ).toMatchObject({
      status: 409,
      body: { error: "That message id is already used." },
    });
    const entriesOf = async (path: string) =>
      (
        (await page.api("GET", path)).body["entries"] as {
          id: string;
          text: string;
        }[]
      ).filter((entry) => entry.id === id);
    await until(async () => (await entriesOf(a.path)).length > 0);
    expect(await entriesOf(a.path)).toMatchObject([
      { text: "Fictional A private text" },
    ]);
    expect(await entriesOf(b.path)).toEqual([]);
  });
});

describe("doses over the API", () => {
  const familyWithTimes = () =>
    loadFamily(
      `UPDATE medicine_uses SET times = '["08:00","21:00"]', remind = 1 WHERE id = 'med-a1'`,
    );

  const taken = {
    id: "d-1",
    medicineUseId: "med-a1",
    doseAt: "2026-11-02T21:00",
    state: "taken",
    loggedAt: "2026-11-02T15:32:00.000Z",
  };

  // Never delete: dose log's replay idempotency and person-scope tests.
  it("keeps one dose log per id; refuses conflicts and another person's medicine; survives medicine removal", async () => {
    await familyWithTimes();
    const core = await start();
    const page = await session(core);
    const asha = "/api/people/asha/doses";
    const ravi = "/api/people/ravi/doses";

    expect((await page.api("POST", asha, taken)).status).toBe(201);
    expect((await page.api("POST", asha, taken)).status).toBe(200);
    for (const [path, log] of [
      [asha, { ...taken, state: "skipped" }],
      [asha, { ...taken, takenAt: "2026-11-02T15:45:00.000Z" }],
      [ravi, taken],
      [ravi, { ...taken, medicineUseId: "med-r1" }],
    ] as const) {
      expect((await page.api("POST", path, log)).status).toBe(409);
    }
    for (const [path, log] of [
      [asha, { ...taken, id: "d-2", medicineUseId: "med-r1" }],
      ["/api/people/nobody/doses", { ...taken, id: "d-3" }],
    ] as const) {
      expect((await page.api("POST", path, log)).status).toBe(404);
    }
    for (const log of [
      { ...taken, id: "d-4", doseAt: "2026-11-02" },
      { ...taken, id: "d-5", state: "missed" },
      { ...taken, id: "d-6", loggedAt: "yesterday" },
      { ...taken, id: "d-7", state: "skipped", takenAt: taken.loggedAt },
    ]) {
      expect((await page.api("POST", asha, log)).status).toBe(400);
    }

    const day = "?from=2026-11-02&to=2026-11-02";
    const read = async (path: string) =>
      (await page.api("GET", path)).body["doses"];
    expect(await read(`${asha}${day}`)).toEqual([
      {
        id: "d-1",
        medicine: { id: "med-a1", name: "Metformin", strength: "500 mg" },
        doseAt: "2026-11-02T21:00",
        state: "taken",
        loggedAt: "2026-11-02T15:32:00.000Z",
        receivedAt: expect.stringMatching(/Z$/) as unknown,
        by: "mac",
      },
    ]);
    expect(await read(`${ravi}${day}`)).toEqual([]);

    // Historical log survives medicine time change, stop, and removal.
    const store = openWritable(databasePath(home));
    try {
      store.db.exec(
        `UPDATE medicine_uses SET times = '["09:00"]', status = 'stopped', removed = 1 WHERE id = 'med-a1'`,
      );
    } finally {
      store.close();
    }
    expect(await read(`${asha}${day}&medicine=med-a1`)).toMatchObject([
      { id: "d-1", medicine: { name: "Metformin" }, doseAt: taken.doseAt },
    ]);
    expect(await read(`${asha}${day}&medicine=med-a2`)).toEqual([]);
  });

  it("shows on Today each dose's latest log by loggedAt, including out-of-order arrivals; undo clears", async () => {
    await familyWithTimes();
    const core = await start({
      now: () => new Date(2026, 10, 2, 12).toISOString(),
    });
    const page = await session(core);
    const asha = "/api/people/asha";
    const today = async () =>
      (
        (await page.api("GET", `${asha}/today`)).body["doses"] as {
          at: string;
          logged?: unknown;
        }[]
      ).map(({ at, logged }) => [at, logged]);
    const morning = "2026-11-02T08:00";

    await page.api("POST", `${asha}/doses`, {
      id: "d-taken",
      medicineUseId: "med-a1",
      doseAt: morning,
      state: "taken",
      loggedAt: "2026-11-02T03:10:00.000Z",
      takenAt: "2026-11-02T02:45:00.000Z",
    });
    // Earlier offline skip arriving later does not overwrite the newer taken log.
    await page.api("POST", `${asha}/doses`, {
      id: "d-skipped",
      medicineUseId: "med-a1",
      doseAt: morning,
      state: "skipped",
      loggedAt: "2026-11-02T03:05:00.000Z",
    });
    expect(await today()).toEqual([
      [
        "08:00",
        {
          state: "taken",
          takenAt: "2026-11-02T02:45:00.000Z",
          loggedAt: "2026-11-02T03:10:00.000Z",
          by: "mac",
        },
      ],
      ["21:00", undefined],
    ]);

    // Append-only undo clears Today while preserving history in loggedAt order.
    await page.api("POST", `${asha}/doses`, {
      id: "d-undo",
      medicineUseId: "med-a1",
      doseAt: morning,
      state: "cleared",
      loggedAt: "2026-11-02T03:20:00.000Z",
    });
    expect(await today()).toEqual([
      ["08:00", undefined],
      ["21:00", undefined],
    ]);
    expect(
      (
        (await page.api("GET", `${asha}/doses?from=2026-11-02&to=2026-11-02`))
          .body["doses"] as { id: string }[]
      ).map((d) => d.id),
    ).toEqual(["d-skipped", "d-taken", "d-undo"]);
  });
});

describe("opening Rufi again", () => {
  it("keeps core.json 0o600 while running, and /api/launch requires the folder's secret and same-origin", async () => {
    const core = await start();
    const file = coreFile(home);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const kept = JSON.parse(await readFile(file, "utf8")) as {
      port: number;
      launcher: string;
    };
    expect(kept.port).toBe(core.port);
    expect(typeof kept.launcher).toBe("string");

    const origin = `http://127.0.0.1:${String(core.port)}`;
    const link = await runningLink(home);
    expect(link).toMatch(new RegExp(`^${origin}/#launch=[\\w-]{43}$`));
    const launch = new URLSearchParams(new URL(link ?? "").hash.slice(1)).get(
      "launch",
    );
    expect(
      (await call(core.port, "POST", "/api/session", { origin }, { launch }))
        .status,
    ).toBe(200);

    expect(
      (await call(core.port, "POST", "/api/launch", { origin })).status,
    ).toBe(403);
    expect(
      (
        await call(core.port, "POST", "/api/launch", {
          origin,
          [LAUNCHER_HEADER]: "guess",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(core.port, "POST", "/api/launch", {
          origin: "http://evil.example",
          [LAUNCHER_HEADER]: kept.launcher,
        })
      ).status,
    ).toBe(403);

    await stop();
    await expect(stat(file)).rejects.toThrow("ENOENT");
  });
});

describe("the screens", () => {
  let folder: string;
  let screens: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "rufi screens-"));
    screens = join(folder, "dist");
    await mkdir(join(screens, "assets"), { recursive: true });
    await writeFile(
      join(screens, "index.html"),
      '<!doctype html><html lang="en"><p>Rufi',
    );
    await writeFile(join(screens, "assets", "app-1a2b.js"), "export {};");
    await mkdir(join(screens, "frame"));
    await writeFile(join(screens, "frame", "visual.js"), "void 0;");
    await writeFile(join(folder, "secret.txt"), "not a screen");
    await symlink(
      join(folder, "secret.txt"),
      join(screens, "assets", "out.txt"),
    );
    await symlink(folder, join(screens, "assets", "up"));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  // Never delete: static screens file-serving traversal and symlink escape guards.
  it("static screens file-serving refuses path traversal and symlinks escaping dist/", async () => {
    const core = await start({ screens });
    const get = (path: string) => call(core.port, "GET", path);

    const page = await get("/help/glossary");
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.headers["cache-control"]).toBe("no-store");
    expect(page.headers["content-security-policy"]).toContain(
      "script-src 'self'",
    );
    expect(
      (await get("/assets/app-1a2b.js")).headers["cache-control"],
    ).toContain("immutable");

    for (const path of [
      "/assets/gone.js",
      "/..%2Fsecret.txt",
      "/assets/..%2F..%2Fsecret.txt",
      "/%E0%A4%A",
      "/assets/out.txt",
      "/assets/up/secret.txt",
      "/assets/app-1a2b.js/x.js",
    ]) {
      expect((await get(path)).status, path).toBe(404);
    }

    // Swapping index.html for a symlink escaping dist/ is also refused.
    await rm(join(screens, "index.html"));
    await symlink(join(folder, "secret.txt"), join(screens, "index.html"));
    for (const path of ["/", "/help/glossary", "/index.html"]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });
});

describe("the files a reply shows", () => {
  const PNG = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000",
    "hex",
  );
  let outside: string;

  beforeEach(async () => {
    const ai = join(home, "ai");
    await mkdir(join(ai, "analysis"), { recursive: true });
    await writeFile(join(ai, "analysis", "sugar-vs-sleep.png"), PNG);
    await writeFile(
      join(ai, "results.html"),
      "<!doctype html><title>Fictional results</title><p>HbA1c",
    );
    await writeFile(join(ai, "notes.md"), "# Fictional notes");
    await writeFile(join(ai, "drawing.svg"), "<svg/>");
    const generated = join(home, "codex", "generated_images", "thread-1");
    await mkdir(generated, { recursive: true });
    await writeFile(join(generated, "call-1.png"), PNG);
    outside = await mkdtemp(join(tmpdir(), "rufi-outside-"));
    await writeFile(join(outside, "elsewhere.png"), PNG);
    await mkdir(join(home, "codex", "sessions"), { recursive: true });
    await writeFile(join(home, "codex", "sessions", "other.png"), PNG);
    await symlink(join(outside, "elsewhere.png"), join(ai, "escape.png"));
    await symlink(outside, join(ai, "up"));
    await mkdir(join(ai, "folder.png"));
  });
  afterEach(async () => {
    await rm(outside, { recursive: true, force: true });
  });

  const fileOf = (page: Awaited<ReturnType<typeof session>>, path: string) =>
    page.api("GET", `/api/files?path=${encodeURIComponent(path)}`);

  // Never delete: AI file-serving auth, headers, and token expiry.
  it("AI file-serving uses short-lived session-authenticated tokens with nosniff/no-store and 10-minute expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const core = await start();
      const page = await session(core);

      const chart = await fileOf(page, "analysis/sugar-vs-sleep.png");
      expect(chart.status).toBe(200);
      const url = String(chart.body["url"]);
      expect(url).toMatch(/^\/files\/[\w-]{43}\/sugar-vs-sleep\.png$/);
      const picture = await call(core.port, "GET", url);
      expect(picture.status).toBe(200);
      expect(picture.headers["content-type"]).toBe("image/png");
      expect(picture.headers["x-content-type-options"]).toBe("nosniff");
      expect(picture.headers["cache-control"]).toBe("no-store");
      expect(picture.headers["access-control-allow-origin"]).toBeUndefined();
      expect((await call(core.port, "HEAD", url)).status).toBe(200);

      const generated = await fileOf(
        page,
        join(home, "codex", "generated_images", "thread-1", "call-1.png"),
      );
      expect(
        (await call(core.port, "GET", String(generated.body["url"]))).status,
      ).toBe(200);

      // Unauthenticated minting and forged tokens are rejected.
      expect(
        (
          await call(
            core.port,
            "GET",
            `/api/files?path=${encodeURIComponent("analysis/sugar-vs-sleep.png")}`,
          )
        ).status,
      ).toBe(401);
      const token = url.split("/")[2] ?? "";
      for (const path of [
        `/files/${"a".repeat(43)}/sugar-vs-sleep.png`,
        `/files/${token}`,
        "/files/",
      ]) {
        expect((await call(core.port, "GET", path)).status).toBe(404);
      }
      expect(
        (await call(core.port, "GET", `/files/${token}/results.html`)).headers[
          "content-type"
        ],
      ).toBe("image/png");

      // Token expires after 10 minutes.
      vi.setSystemTime(Date.now() + 10 * 60_000 + 1);
      expect((await call(core.port, "GET", url)).status).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });

  // Never delete: AI file-serving traversal, disallowed types, and TOCTOU symlink swap.
  it("AI file-serving refuses traversal, outside roots, disallowed types, and post-issuance symlink swap", async () => {
    const core = await start();
    const page = await session(core);
    for (const path of [
      join(outside, "elsewhere.png"),
      "../codex/sessions/other.png",
      join(home, "codex", "sessions", "other.png"),
      join(home, "rufi.sqlite"),
      "escape.png",
      "up/elsewhere.png",
      "folder.png",
      "notes.md",
      "drawing.svg",
      "results.html",
      "https://example.com/chart.png",
      "data:image/png;base64,AAAA",
      "",
    ]) {
      const refused = await fileOf(page, path);
      expect(refused.status, path).toBe(403);
      expect(refused.body["url"], path).toBeUndefined();
    }

    // Re-validates on every GET so a post-issuance TOCTOU symlink swap is refused.
    const chart = await fileOf(page, "analysis/sugar-vs-sleep.png");
    const target = join(home, "ai", "analysis", "sugar-vs-sleep.png");
    await rm(target);
    await symlink(join(outside, "elsewhere.png"), target);
    expect(
      (await call(core.port, "GET", String(chart.body["url"]))).status,
    ).toBe(404);
  });
});

describe("Rufi's log", () => {
  // Never delete: private diagnostic log must not leak health chat text.
  it("holds the core's events and none of the chat", async () => {
    const core = await start({ log: diagnostics(home).log });
    const page = await session(core);
    const c = await chat(page);
    await page.say(c.path, "A fictional private worry");
    await until(
      async () =>
        (
          (await page.api("GET", c.path)).body["turns"] as { status: string }[]
        )[0]?.status === "completed",
    );
    const file = await readFile(join(home, "logs", "rufi.log"), "utf8");
    expect(file).toContain('"event":"core.started"');
    expect(file).not.toContain("private worry");
  });
});

describe("never starting over", () => {
  // Never delete: refuses creating a blank DB over a marked folder or unfinished restore.
  it("refuses missing DB on a marked folder and unfinished restoring/ folder", async () => {
    await start();
    await stop();
    for (const name of ["rufi.sqlite", "rufi.sqlite-wal", "rufi.sqlite-shm"]) {
      await rm(join(home, name), { force: true });
    }
    await expect(start()).rejects.toThrow("Rufi's record is missing from");
    await expect(stat(databasePath(home))).rejects.toThrow();

    await mkdir(join(home, "restoring"));
    await expect(start()).rejects.toThrow("didn't finish");
    await expect(stat(databasePath(home))).rejects.toThrow();
  });
});

describe("first run", () => {
  it("saves About you whole: when a value can't be kept, nobody is left behind", async () => {
    const page = await session(await start());
    await page.api("POST", "/api/first-run", { step: "welcome" });
    const refused = await page.api("POST", "/api/people", {
      displayName: "Asha Fictional",
      profile: {
        birth_date: { date: "1990-02-31", words: "31 February 1990" },
        sex_for_ranges: "female",
      },
    });
    expect(refused.status).toBe(400);
    expect((await page.api("GET", "/api/people")).body["people"]).toEqual([]);
    expect((await page.api("GET", "/api/first-run")).body["step"]).toBe("name");

    const added = await page.api("POST", "/api/people", {
      ...aboutYou("Asha Fictional"),
      profile: { ...aboutYou("").profile, blood_group: null },
    });
    expect(added.status).toBe(201);
    const id = (added.body["person"] as { id: string }).id;
    expect(
      (await page.api("GET", `/api/people/${id}/profile`)).body,
    ).toMatchObject({
      values: {
        name: "Asha Fictional",
        birth_date: { date: "1990-03", words: "March 1990" },
        sex_for_ranges: "female",
        blood_group: null,
        height: null,
      },
    });
  });
});

describe("documents over the API", () => {
  const fixture = async (name: string) =>
    new File([await readFile(join(FIXTURES, name))], name);

  const add = async (
    core: Core,
    page: Awaited<ReturnType<typeof session>>,
    person: string,
    files: File[],
  ) => {
    const form = new FormData();
    for (const file of files) form.append("file", file);
    form.append("together", "yes");
    const answer = await fetch(
      `http://127.0.0.1:${String(core.port)}/api/people/${person}/documents`,
      { method: "POST", headers: page.headers, body: form },
    );
    return { status: answer.status, body: (await answer.json()) as unknown };
  };

  it("documents, files, pages, and draft items are person-scoped; stale-version item fix is 409", async () => {
    const core = await start();
    const page = await session(core);
    const { person } = await chat(page);
    const ravi = addRavi();

    const documents = `/api/people/${person}/documents`;
    const before = (await page.api("GET", documents)).headers.etag ?? "";
    expect(before).toMatch(/^W\//);
    const added = await add(core, page, person, [
      await fixture("sunrise-labs-august.pdf"),
      await fixture("thyroid-recheck.jpg"),
      await fixture("sideways.heic"),
    ]);
    expect(added).toEqual({
      status: 201,
      body: { added: [expect.any(String), expect.any(String)], already: [] },
    });
    const addedIds = (added.body as { added: string[] }).added;
    await page.api("POST", `/api/people/${person}/chat/messages`, {
      id: randomUUID(),
      text: "",
      refs: addedIds.map((id) => ({ type: "document", id })),
    });

    const changed = await call(core.port, "GET", documents, {
      ...page.headers,
      "if-none-match": before,
    });
    expect(changed.status).toBe(200);
    expect(changed.headers.etag).toBeDefined();
    expect(changed.headers.etag).not.toBe(before);
    const listed = changed.body["documents"] as {
      id: string;
      files: { id: string }[];
    }[];
    const pdf = listed.find((d) => d.files.length === 1);
    const photos = listed.find((d) => d.files.length === 2);
    const pdfId = pdf?.id ?? "";
    const fileUrl = (who: string) =>
      `/api/people/${who}/documents/${pdfId}/files/${pdf?.files[0]?.id ?? ""}`;

    const shown = await fetch(
      `http://127.0.0.1:${String(core.port)}${fileUrl(person)}`,
      { headers: page.headers },
    );
    expect(shown.headers.get("etag")).toBeNull();
    expect(shown.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await shown.arrayBuffer())).toEqual(
      await readFile(join(FIXTURES, "sunrise-labs-august.pdf")),
    );
    const heic = `/api/people/${person}/documents/${photos?.id ?? ""}/files/${photos?.files[1]?.id ?? ""}/display`;
    expect((await page.api("GET", heic)).headers["content-type"]).toBe(
      "image/jpeg",
    );

    // Originals, lists, rendered pages, and draft items are strictly person-scoped.
    expect(
      (await page.api("GET", `/api/people/${ravi.id}/documents`)).body,
    ).toEqual({ documents: [] });
    expect((await page.api("GET", fileUrl(ravi.id))).status).toBe(404);
    expect((await page.api("GET", fileUrl("nobody"))).status).toBe(404);

    const store = openWritable(databasePath(home));
    try {
      store.db.exec(`
        INSERT INTO jobs (id, person_id, kind, document_id, state, targets, created_at)
          VALUES ('j1', '${person}', 'document_read', '${pdfId}', 'done', '[1]', '2026-10-10T09:00:00Z');
        INSERT INTO draft_items (id, person_id, document_id, page, seq, job_id, kind, fields, original, created_at)
          VALUES ('i1', '${person}', '${pdfId}', 1, 1, 'j1', 'lab_result',
            '{"test_name":"Haemoglobin","value_text":"13.2"}', '{"test_name":"Haemoglobin","value_text":"13.2"}', '2026-10-10T09:00:00Z');
      `);
    } finally {
      store.close();
    }

    const at = (who: string) => `/api/people/${who}/documents/${pdfId}`;
    const rendered = await page.api("GET", `${at(person)}/pages/1`);
    expect(rendered.status).toBe(200);
    expect(rendered.headers["content-type"]).toBe("image/png");
    expect(
      (await page.api("GET", `${at(person)}/items`)).body["items"],
    ).toMatchObject([{ id: "i1", version: 1 }]);

    const fix = (version: number) =>
      page.api("POST", `${at(person)}/items/i1/fix`, {
        version,
        fields: { value_text: "13.4" },
      });
    expect((await fix(1)).body).toMatchObject({
      version: 2,
      fields: { value_text: "13.4" },
      original: { value_text: "13.2" },
    });
    expect(await fix(1)).toMatchObject({
      status: 409,
      body: { current: { version: 2, fields: { value_text: "13.4" } } },
    });

    expect((await page.api("GET", `${at(ravi.id)}/items`)).status).toBe(404);
    expect((await page.api("GET", `${at(ravi.id)}/pages/1`)).status).toBe(404);
    expect(
      (
        await page.api("POST", `${at(ravi.id)}/items/i1/fix`, {
          version: 2,
          fields: { value_text: "1" },
        })
      ).status,
    ).toBe(404);
  });
});

describe("backups and export over the API", () => {
  // Never delete: HTTP backup/export zip stream and .export-* temp cleanup.
  it("makes a backup at start, another on Back up now, and gives the export as a zip", async () => {
    const page = await session(await start());
    const backups = async () => (await page.api("GET", "/api/backups")).body;
    await until(async () => (await backups())["running"] === false);
    const first = (await backups())["last"] as { name: string };
    const now = (await page.api("POST", "/api/backups")).body;
    expect(now).toMatchObject({ failed: null, running: false });
    expect((now["last"] as { name: string }).name).not.toBe(first.name);

    const exported = await page.api("GET", "/api/export");
    expect(exported.status).toBe(200);
    expect(exported.headers["content-type"]).toBe("application/zip");
    expect(exported.headers["content-disposition"]).toMatch(
      /^attachment; filename="rufi-export-\d{4}-\d{2}-\d{2}\.zip"$/,
    );
    await until(
      async () =>
        (await readdir(home)).filter((n) => n.startsWith(".export-")).length ===
        0,
    );
  });
});

describe("AI access setting over the API", () => {
  it("defaults to sandboxed, persists changes across restarts, and notifies providers live", async () => {
    const seenAccess: AgentAccess[] = [];
    let currentAccess: AgentAccess = "sandboxed";
    const logPath = join(home, "codex-access.jsonl");
    const makeAdapters = () => [
      codexAdapter({
        home,
        ...agentSetup(home),
        access: () => currentAccess,
        command: { file: process.execPath, args: [FAKE] },
        env: {
          PATH: process.env["PATH"] ?? "",
          FAKE_CODEX: JSON.stringify({}),
          FAKE_CODEX_LOG: logPath,
        },
        version: "0.0.0",
      }),
    ];

    const first = await start({
      adapters: makeAdapters(),
      onAgentAccess: (next) => {
        currentAccess = next;
        seenAccess.push(next);
      },
    });
    const page = await session(first);
    expect((await page.api("GET", "/api/settings")).body["agentAccess"]).toBe(
      "sandboxed",
    );
    expect(seenAccess).toEqual(["sandboxed"]);

    // Run one turn in sandboxed mode, then switch to full and run another turn in the same chat.
    const { path } = await chat(page);
    await page.say(path, "First message");
    await until(
      async () =>
        ((await page.api("GET", path)).body["turns"] as { status: string }[])
          .length === 1 &&
        ((await page.api("GET", path)).body["turns"] as { status: string }[])[0]
          ?.status === "completed",
    );

    const updated = await page.api("PUT", "/api/settings", {
      agentAccess: "full",
    });
    expect(updated.status).toBe(200);
    expect(updated.body["agentAccess"]).toBe("full");
    expect(seenAccess).toEqual(["sandboxed", "full"]);

    await page.say(path, "Second message");
    await until(async () => {
      const turns = (await page.api("GET", path)).body["turns"] as {
        status: string;
      }[];
      return turns.length === 2 && turns[1]?.status === "completed";
    });

    const codexLog = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as {
            received?: { method?: string; params?: Record<string, unknown> };
          },
      );
    const threadStarts = codexLog
      .filter((entry) => entry.received?.method === "thread/start")
      .map((entry) => entry.received?.params);
    const threadResumes = codexLog
      .filter((entry) => entry.received?.method === "thread/resume")
      .map((entry) => entry.received?.params);
    expect(threadStarts[0]).toMatchObject({ permissions: "rufi-ai" });
    expect(threadResumes.at(-1)).toMatchObject({
      sandbox: "danger-full-access",
    });

    // Restarting core loads the persisted "full" setting and notifies providers.
    await stop();
    const restarted = await start({
      adapters: makeAdapters(),
      onAgentAccess: (next) => {
        currentAccess = next;
        seenAccess.push(next);
      },
    });
    const page2 = await session(restarted);
    expect((await page2.api("GET", "/api/settings")).body["agentAccess"]).toBe(
      "full",
    );
    expect(seenAccess).toEqual(["sandboxed", "full", "full"]);

    // Toggling back to sandboxed works cleanly.
    const back = await page2.api("PUT", "/api/settings", {
      agentAccess: "sandboxed",
    });
    expect(back.status).toBe(200);
    expect(back.body["agentAccess"]).toBe("sandboxed");
    expect(seenAccess).toEqual(["sandboxed", "full", "full", "sandboxed"]);
  });

  it("showContext defaults to false and persists true/false via PUT /api/settings", async () => {
    const first = await start();
    const page = await session(first);
    expect((await page.api("GET", "/api/settings")).body["showContext"]).toBe(
      false,
    );

    const enabled = await page.api("PUT", "/api/settings", {
      showContext: true,
    });
    expect(enabled.status).toBe(200);
    expect(enabled.body["showContext"]).toBe(true);
    expect((await page.api("GET", "/api/settings")).body["showContext"]).toBe(
      true,
    );

    const disabled = await page.api("PUT", "/api/settings", {
      showContext: false,
    });
    expect(disabled.status).toBe(200);
    expect(disabled.body["showContext"]).toBe(false);
    expect((await page.api("GET", "/api/settings")).body["showContext"]).toBe(
      false,
    );
  });
});
