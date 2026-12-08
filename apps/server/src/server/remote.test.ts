// The remote door (ADR 0032): single-use pairing + expiry, immediate revocation
// on unpair, Apple Health person scope + 4 MB limit, door Host/Origin/CSP/404,
// cross-person 404 table, dose replay across re-pairing, app-bound sessions,
// cookie-jar isolation, and immediate SSE stream termination on unpair.
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { Effect, Exit, Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codexAdapter } from "../agent/codex/adapter.ts";
import { databasePath, openWritable } from "../core/store/database.ts";
import { PROOF_HEADER } from "./api.ts";
import { agentSetup, startCore, type Core } from "./core.ts";
import type { Reach } from "./remote.ts";
import type { Tailscale } from "./tailscale.ts";

const FAKE = join(import.meta.dirname, "../../tests/fake-codex.ts");
const PHONE_BATCH = join(
  import.meta.dirname,
  "../../tests/fixtures/device/phone-batch.json",
);
const NAME = "asha-mbp.tail1234.ts.net";
const MAC = "Asha's MacBook Pro";

let home: string;
let scope: Scope.Closeable | undefined;
let asked: string[];
let logged: string[];

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-remote-"));
  asked = [];
  logged = [];
  const store = openWritable(databasePath(home));
  store.db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional'), ('ravi', 'Ravi Fictional');
    INSERT INTO chats (id, person_id, created_at) VALUES
      ('c-asha', 'asha', '2026-10-04T09:00:00Z'), ('c-ravi', 'ravi', '2026-10-04T09:00:00Z');
  `);
  store.close();
});
afterEach(async () => {
  vi.useRealTimers();
  await stop();
});

interface Reply {
  status: number;
  headers: IncomingMessage["headers"];
  body: Record<string, unknown>;
}

function call(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: "127.0.0.1", port, method, path, headers, agent: false },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: text.startsWith("{")
              ? (JSON.parse(text) as Record<string, unknown>)
              : {},
          });
        });
      },
    );
    req.on("error", reject);
    if (body !== undefined) {
      req.setHeader("content-type", "application/json");
      req.end(typeof body === "string" ? body : JSON.stringify(body));
    } else req.end();
  });
}

const standIn = (): Tailscale => ({
  name: () => Promise.resolve(NAME),
  serve: (port) => {
    asked.push(`serve ${String(port)}`);
    return Promise.resolve();
  },
  off: (port) => {
    asked.push(`off ${String(port)}`);
    return Promise.resolve();
  },
});

const throughServe: Reach = async (url, init) => {
  const { host, port, pathname } = new URL(url);
  const answer = await call(
    Number(port),
    init.method ?? "GET",
    pathname,
    { host },
    typeof init.body === "string" ? init.body : undefined,
  );
  return new Response(JSON.stringify(answer.body), { status: answer.status });
};

async function start(screens?: string): Promise<Core> {
  const opened = await Effect.runPromise(Scope.make());
  const core = await Effect.runPromise(
    startCore({
      home,
      adapters: [
        codexAdapter({
          home,
          ...agentSetup(home),
          command: { file: process.execPath, args: [FAKE] },
          env: { PATH: process.env["PATH"] ?? "", FAKE_CODEX: "{}" },
          version: "0.0.0",
        }),
      ],
      log: (event) => logged.push(event),
      tailscale: standIn(),
      reach: throughServe,
      macName: () => Promise.resolve(MAC),
      ...(screens !== undefined && { screens }),
    }).pipe(Scope.provide(opened)),
  );
  scope = opened;
  return core;
}

async function stop(): Promise<void> {
  const open = scope;
  scope = undefined;
  if (open) await Effect.runPromise(Scope.close(open, Exit.void));
}

async function settings(core: Core) {
  const launch =
    new URLSearchParams(new URL(core.launchUrl()).hash.slice(1)).get(
      "launch",
    ) ?? "";
  const origin = `http://127.0.0.1:${String(core.port)}`;
  const host = `127.0.0.1:${String(core.port)}`;
  const swapped = await call(
    core.port,
    "POST",
    "/api/session",
    { host, origin },
    { launch },
  );
  const headers = {
    host,
    origin,
    cookie: String(swapped.headers["set-cookie"]?.[0]).split(";")[0] ?? "",
    [PROOF_HEADER]: String(swapped.body["proof"]),
  };
  return (method: string, path: string, body?: unknown) =>
    call(core.port, method, path, headers, body);
}

async function pairingLink(
  api: Awaited<ReturnType<typeof settings>>,
  personId = "asha",
) {
  const made = await api("POST", "/api/paired-apps/pairing", { personId });
  expect(made.status).toBe(200);
  const link = new URL((made.body["pairing"] as { link: string }).link);
  return {
    port: Number(link.port),
    code: new URLSearchParams(link.hash.slice(1)).get("code") ?? "",
  };
}

const door = (
  port: number,
  method: string,
  path: string,
  { key, ...headers }: Record<string, string> = {},
  body?: unknown,
) =>
  call(
    port,
    method,
    path,
    {
      host: `${NAME}:${String(port)}`,
      ...(key !== undefined && { authorization: `Bearer ${key}` }),
      ...headers,
    },
    body,
  );

const pair = (port: number, code: string) =>
  door(port, "POST", "/api/pair", {}, { code, name: "Asha's iPhone" });

async function paired(
  api: Awaited<ReturnType<typeof settings>>,
  personId = "asha",
) {
  const { port, code } = await pairingLink(api, personId);
  const answer = (await pair(port, code)).body;
  return {
    port,
    key: String(answer["key"]),
    id: (answer["app"] as { id: string }).id,
  };
}

async function launchOf(port: number, key: string, path = "/") {
  const opened = await door(port, "POST", "/api/open", { key }, { path });
  expect(opened.status).toBe(200);
  const url = new URL(String(opened.body["url"]));
  return new URLSearchParams(url.hash.slice(1)).get("launch") ?? "";
}

async function webView(port: number, launch: string, cookie?: string) {
  const origin = `https://${NAME}:${String(port)}`;
  const swapped = await door(
    port,
    "POST",
    "/api/session",
    { origin, ...(cookie !== undefined && { cookie }) },
    { launch },
  );
  const set = swapped.headers["set-cookie"]?.[0] ?? "";
  return {
    status: swapped.status,
    set,
    headers: {
      origin,
      cookie: set.split(";")[0] ?? "",
      [PROOF_HEADER]: String(swapped.body["proof"]),
    },
  };
}

function stream(
  port: number,
  path: string,
  { key, ...headers }: Record<string, string>,
) {
  const lines: unknown[] = [];
  const ended = Promise.withResolvers<undefined>();
  let status = 0;
  const done = () => {
    ended.resolve(undefined);
  };
  const req = httpRequest(
    {
      host: "127.0.0.1",
      port,
      path,
      headers: {
        host: `${NAME}:${String(port)}`,
        ...(key !== undefined && { authorization: `Bearer ${key}` }),
        ...headers,
      },
    },
    (res) => {
      status = res.statusCode ?? 0;
      createInterface({ input: res })
        .on("line", (line) => lines.push(line))
        .on("error", done);
      res.on("close", done);
      res.on("error", done);
    },
  );
  req.on("error", done);
  req.end();
  return {
    lines,
    ended: ended.promise,
    status: () => status,
    hangUp: () => {
      req.destroy();
    },
  };
}

function tooLarge(
  port: number,
  { path = "/api/pair", bytes = 1024 * 1024, key = "" } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path,
        headers: {
          host: `${NAME}:${String(port)}`,
          "content-type": "application/json",
          ...(key !== "" && { authorization: `Bearer ${key}` }),
        },
        agent: false,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (text += chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: text.startsWith("{")
              ? (JSON.parse(text) as Record<string, unknown>)
              : {},
          });
          req.destroy();
        });
      },
    );
    req.on("error", reject);
    req.write(`{"code":"${"x".repeat(bytes + 1)}`);
  });
}

const within = (promise: Promise<unknown>, ms: number) =>
  Promise.race([promise.then(() => true), sleep(ms).then(() => false)]);

async function until(ready: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ready()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(20);
  }
}

describe("remote door", () => {
  it("pairing code is single-use (including concurrent race), expires after 10 min, and cancel closes Serve", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const core = await start();
    const api = await settings(core);

    // Expired code fails 410 and cancel closes Serve.
    const expired = await pairingLink(api);
    vi.setSystemTime(Date.now() + 10 * 60 * 1000);
    expect((await pair(expired.port, expired.code)).status).toBe(410);
    await api("POST", "/api/paired-apps/pairing/cancel");
    expect(asked).toEqual([
      `serve ${String(expired.port)}`,
      `off ${String(expired.port)}`,
    ]);

    // Concurrent pair on a fresh code succeeds once, fails 410 once; replay also 410.
    const fresh = await pairingLink(api);
    const both = await Promise.all([
      pair(fresh.port, fresh.code),
      pair(fresh.port, fresh.code),
    ]);
    expect(both.map(({ status }) => status).sort((a, b) => a - b)).toEqual([
      200, 410,
    ]);
    const winner = both.find((r) => r.status === 200);
    const key = String(winner?.body["key"]);
    expect(
      (await door(fresh.port, "GET", "/api/me", { key })).body,
    ).toMatchObject({ person: { id: "asha" }, place: "phone" });
    expect((await pair(fresh.port, fresh.code)).status).toBe(410);
  });

  it("unpairing from phone or Mac revokes key immediately and closes door after last app", async () => {
    const core = await start();
    const api = await settings(core);
    const first = await paired(api);
    const second = await paired(api);

    expect(
      (await door(first.port, "POST", "/api/unpair", { key: first.key }))
        .status,
    ).toBe(200);
    expect(
      (await door(first.port, "GET", "/api/me", { key: first.key })).status,
    ).toBe(401);
    expect(
      (await door(second.port, "GET", "/api/me", { key: second.key })).status,
    ).toBe(200);

    await api("POST", `/api/paired-apps/${second.id}/unpair`);
    expect(asked.at(-1)).toBe(`off ${String(second.port)}`);
    await expect(
      door(second.port, "GET", "/api/me", { key: second.key }),
    ).rejects.toThrow();
  });

  it("stores Apple Health batches under key's person, deduplicates retries, and rejects >4 MB with 413", async () => {
    const core = await start();
    const api = await settings(core);
    const asha = await paired(api, "asha");
    const ravi = await paired(api, "ravi");
    const batch = await readFile(PHONE_BATCH, "utf8");

    expect(
      (
        await tooLarge(asha.port, {
          path: "/api/batches",
          bytes: 4 * 1024 * 1024,
          key: asha.key,
        })
      ).status,
    ).toBe(413);

    for (const [key, answer] of [
      [asha.key, "got_it"],
      [asha.key, "already_got"],
      [ravi.key, "got_it"],
    ] as const) {
      const sent = await door(
        asha.port,
        "POST",
        "/api/batches",
        { key },
        batch,
      );
      expect(sent.status).toBe(200);
      expect(sent.body).toEqual({ answer });
    }

    const sources = async () =>
      (await api("GET", "/api/devices")).body["sources"] as {
        person: { id: string };
        values: number;
        waiting: number;
      }[];
    const end = Date.now() + 5_000;
    while ((await sources()).some((one) => one.waiting > 0)) {
      if (Date.now() > end) throw new Error("not converted");
      await sleep(50);
    }
    expect(
      (await sources()).map(({ person, values, waiting }) => ({
        person: person.id,
        values,
        waiting,
      })),
    ).toEqual([
      { person: "asha", values: 3, waiting: 0 },
      { person: "ravi", values: 3, waiting: 0 },
    ]);
  });

  it("enforces tailnet Host, Origin, CSP, no-store, 1 MB limit, and 404 on Mac-only routes", async () => {
    const core = await start();
    const { port, key } = await paired(await settings(core));

    expect(
      (
        await call(port, "GET", "/api/me", {
          host: `127.0.0.1:${String(port)}`,
          authorization: `Bearer ${key}`,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await door(port, "GET", "/api/me", {
          key,
          origin: "https://elsewhere.example",
        })
      ).status,
    ).toBe(403);

    const me = await door(port, "GET", "/api/me", { key });
    expect(me.headers["content-security-policy"]).toContain(
      "default-src 'self'",
    );
    expect(me.headers["cache-control"]).toBe("no-store");
    for (const [path, csp] of [
      ["/visual-card.html", "default-src 'none'"],
      ["/visual-frame.html", "sandbox allow-scripts; default-src 'none'"],
    ] as const) {
      const visual = await door(port, "GET", path, { key });
      expect(visual.status).toBe(200);
      expect(visual.headers["content-security-policy"]).toContain(csp);
      if (path === "/visual-frame.html") {
        expect(visual.headers["content-security-policy"]).toContain(
          ", script-src 'unsafe-inline'",
        );
      }
      expect(visual.headers["x-dns-prefetch-control"]).toBe("off");
      expect(visual.headers["cache-control"]).toBe("no-store");
    }
    expect((await tooLarge(port)).status).toBe(413);

    for (const [method, path] of [
      ["GET", "/api/people"],
      ["PUT", "/api/settings"],
      ["GET", "/api/paired-apps"],
      ["POST", "/api/paired-apps/pairing"],
      ["GET", "/api/backups"],
      ["GET", "/api/devices"],
      ["GET", "/api/export"],
      ["GET", "/api/files?path=a.png"],
      ["POST", "/api/launch"],
    ] as const) {
      expect((await door(port, method, path, { key })).status).toBe(404);
    }
  });

  // Never delete: a paired app reaches only its own person.
  it("refuses another person's routes, briefs, and streams with 404 by key or session, writing nothing", async () => {
    const store = openWritable(databasePath(home));
    store.db.exec(`
      INSERT INTO medicine_uses (id, person_id, name, status, times, remind)
        VALUES ('med-r1', 'ravi', 'Atorvastatin', 'current', '["21:00"]', 1);
    `);
    for (const who of ["asha", "ravi"]) {
      store.db.exec(`
        INSERT INTO transcript_entries (id, person_id, chat_id, seq, kind, text, revision, created_at, updated_at)
          VALUES ('brief-${who}', '${who}', 'c-${who}', 1, 'brief', 'Visit brief', 1, '2026-10-04T09:00:00Z', '2026-10-04T09:00:00Z');
        INSERT INTO briefs (id, person_id, chat_id, call_id, markdown, record_version, cited, created_at)
          VALUES ('brief-${who}', '${who}', 'c-${who}', 'call-1', '## For the visit', 0, '[]', '2026-10-04T09:00:00Z');
      `);
    }
    store.close();
    const core = await start();
    const { port, key } = await paired(await settings(core));
    const page = await webView(port, await launchOf(port, key));

    expect(
      (
        await door(port, "GET", "/api/people/asha/briefs/brief-asha/pdf", {
          key,
        })
      ).status,
    ).toBe(200);
    for (const by of [{ key }, page.headers]) {
      for (const [method, path, body] of [
        ["GET", "/api/people/ravi/overview", undefined],
        ["GET", "/api/people/ravi/chat", undefined],
        [
          "POST",
          "/api/people/ravi/chat/messages",
          { id: randomUUID(), text: "What does my report say?" },
        ],
        ["POST", "/api/people/ravi/documents", {}],
        [
          "POST",
          "/api/people/ravi/doses",
          {
            id: randomUUID(),
            medicineUseId: "med-r1",
            doseAt: "2026-11-02T21:00",
            state: "taken",
            loggedAt: "2026-11-02T15:32:00.000Z",
          },
        ],
        ["PUT", "/api/people/ravi/reminders", { show: "names", ring: "mac" }],
        ["GET", "/api/people/ravi/briefs/brief-ravi/pdf", undefined],
        ["GET", "/api/people/asha/briefs/brief-ravi/pdf", undefined],
      ] as const) {
        expect((await door(port, method, path, by, body)).status).toBe(404);
      }
      const watched = stream(port, "/api/people/ravi/chat/stream", by);
      await watched.ended;
      expect(watched.status()).toBe(404);
    }
    await stop();
    const db = new DatabaseSync(databasePath(home), { readOnly: true });
    try {
      for (const table of ["chat_queue", "turns", "documents", "dose_log"]) {
        expect(
          db
            .prepare(
              `SELECT count(*) AS n FROM ${table} WHERE person_id = 'ravi'`,
            )
            .get(),
        ).toEqual({ n: 0 });
      }
    } finally {
      db.close();
    }
  });

  // Never delete: dose log replay across re-pairing.
  it("stores dose logs idempotently by key or session, even when replayed after unpair and re-pair", async () => {
    const store = openWritable(databasePath(home));
    store.db.exec(
      `INSERT INTO medicine_uses (id, person_id, name, status, times, remind) VALUES ('med-a1', 'asha', 'Metformin', 'current', '["08:00","21:00"]', 1)`,
    );
    store.close();
    const core = await start();
    const api = await settings(core);
    const { port, key, id } = await paired(api);
    const page = await webView(port, await launchOf(port, key));
    const dose = (doseId: string, doseAt: string) => ({
      id: doseId,
      medicineUseId: "med-a1",
      doseAt,
      state: "taken",
      loggedAt: "2026-11-02T15:32:00.000Z",
    });

    for (const [by, log] of [
      [{ key }, dose("d-key", "2026-11-02T08:00")],
      [page.headers, dose("d-page", "2026-11-02T21:00")],
    ] as const) {
      expect(
        (await door(port, "POST", "/api/people/asha/doses", by, log)).status,
      ).toBe(201);
    }
    await api("POST", `/api/paired-apps/${id}/unpair`);
    const again = await paired(api);
    expect(
      (
        await door(
          again.port,
          "POST",
          "/api/people/asha/doses",
          { key: again.key },
          dose("d-key", "2026-11-02T08:00"),
        )
      ).status,
    ).toBe(200);

    await stop();
    const db = new DatabaseSync(databasePath(home), { readOnly: true });
    try {
      expect(
        db.prepare("SELECT id, logged_by FROM dose_log ORDER BY id").all(),
      ).toEqual([
        { id: "d-key", logged_by: `app:${id}` },
        { id: "d-page", logged_by: `app:${id}` },
      ]);
    } finally {
      db.close();
    }
  });

  // Never delete: a launch and a session belong to one app.
  it("mints Secure/HttpOnly/SameSite=Strict app sessions, enforces Origin CSRF, blocks key-only /api/open and open redirects", async () => {
    const screens = join(home, "..", `${String(Date.now())}-dist`);
    await mkdir(join(screens, "frame"), { recursive: true });
    await writeFile(join(screens, "index.html"), "<!doctype html><p>Rufi");
    await writeFile(join(screens, "frame", "visual.js"), "void 0;");
    const core = await start(screens);
    const { port, key } = await paired(await settings(core));

    const launch = await launchOf(port, key, "/chat");
    const page = await webView(port, launch);
    expect(page.status).toBe(200);
    expect(page.set).toContain("Secure");
    expect(page.set).toContain("HttpOnly");
    expect(page.set).toContain("SameSite=Strict");
    expect(
      (await door(port, "GET", "/api/people/asha/overview", page.headers))
        .status,
    ).toBe(200);

    const { origin: _origin, ...noOrigin } = page.headers;
    expect(
      (
        await door(port, "PUT", "/api/people/asha/chat/draft", noOrigin, {
          text: "Hello",
        })
      ).status,
    ).toBe(403);
    expect(
      (await door(port, "POST", "/api/open", page.headers, { path: "/" }))
        .status,
    ).toBe(404);
    expect(
      (
        await door(
          port,
          "POST",
          "/api/open",
          { key },
          { path: "//elsewhere.example/" },
        )
      ).status,
    ).toBe(400);
  });

  it("launch tokens are single-use, expire after 60 s, and are revoked immediately on unpair", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const core = await start();
    const api = await settings(core);
    const { port, key, id } = await paired(api);

    const launch = await launchOf(port, key);
    expect((await webView(port, launch)).status).toBe(200);
    expect((await webView(port, launch)).status).toBe(401);

    const late = await launchOf(port, key);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await webView(port, late)).status).toBe(401);

    const before = await launchOf(port, key);
    await paired(api, "ravi");
    await api("POST", `/api/paired-apps/${id}/unpair`);
    expect((await webView(port, before)).status).toBe(401);
  });

  it("isolates two apps in one cookie jar and ends an app's old session and stream when it opens a new one", async () => {
    const core = await start();
    const api = await settings(core);
    const asha = await paired(api, "asha");
    const ravi = await paired(api, "ravi");
    const { port } = asha;

    const first = await webView(port, await launchOf(port, asha.key));
    const second = await webView(
      port,
      await launchOf(port, ravi.key),
      first.headers.cookie,
    );
    expect(second.headers.cookie).not.toBe(first.headers.cookie);
    expect(
      (await door(port, "GET", "/api/people/ravi/overview", second.headers))
        .status,
    ).toBe(200);
    expect(
      (await door(port, "GET", "/api/people/asha/overview", second.headers))
        .status,
    ).toBe(404);
    expect(
      (
        await door(port, "GET", "/api/people/asha/overview", {
          ...first.headers,
          cookie: second.headers.cookie,
        })
      ).status,
    ).toBe(401);

    // Opening a new session for the same app terminates its old session & stream.
    const watched = stream(port, "/api/people/asha/chat/stream", first.headers);
    await until(() => watched.lines.length > 0);
    const fresh = await webView(port, await launchOf(port, asha.key));
    expect(await within(watched.ended, 2_000)).toBe(true);
    expect(
      (await door(port, "GET", "/api/people/asha/overview", first.headers))
        .status,
    ).toBe(401);
    expect(
      (await door(port, "GET", "/api/people/asha/overview", fresh.headers))
        .status,
    ).toBe(200);
  });

  // Never delete: unpair ends the app's sessions and streams at once.
  it("unpairing terminates that app's open streams immediately and rejects reconnects (401) while other apps continue", async () => {
    const core = await start();
    const api = await settings(core);
    const asha = await paired(api, "asha");
    const ravi = await paired(api, "ravi");
    const { port } = asha;
    const ashaPage = await webView(port, await launchOf(port, asha.key));
    const raviPage = await webView(port, await launchOf(port, ravi.key));
    const ashas = stream(
      port,
      "/api/people/asha/chat/stream",
      ashaPage.headers,
    );
    const ravis = stream(
      port,
      "/api/people/ravi/chat/stream",
      raviPage.headers,
    );
    await until(() => ashas.lines.length > 0 && ravis.lines.length > 0);

    await api("POST", `/api/paired-apps/${asha.id}/unpair`);

    expect(await within(ashas.ended, 2_000)).toBe(true);
    const again = stream(
      port,
      "/api/people/asha/chat/stream",
      ashaPage.headers,
    );
    await again.ended;
    expect(again.status()).toBe(401);
    expect(await within(ravis.ended, 300)).toBe(false);
    expect(
      (await door(port, "GET", "/api/people/ravi/overview", raviPage.headers))
        .status,
    ).toBe(200);
    ravis.hangUp();
  });
});
