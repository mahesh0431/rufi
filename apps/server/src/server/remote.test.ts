// The remote door (ADR 0032): single-use pairing + expiry, immediate revocation
// on unpair, Apple Health person scope + 4 MB limit, door Host/Origin/CSP/404,
// cross-person 404 table, dose replay across re-pairing, Bearer-key-only auth,
// public visual pages, and immediate stream termination on unpair.
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { Effect, Exit, Schema, Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cloudflareApi,
  fakeCloudflared,
  TOKEN,
  type StandInApi,
} from "../../tests/cloudflare-standin.ts";
import type { Scenario } from "../../tests/fake-codex.ts";
import { codexAdapter } from "../agent/codex/adapter.ts";
import { stageHomeProposal } from "../core/home/layout.ts";
import { databasePath, openWritable } from "../core/store/database.ts";
import { PROOF_HEADER } from "./api.ts";
import { agentSetup, startCore, type Core } from "./core.ts";
import type { Reach } from "./remote.ts";
import { StreamLine, type Provider } from "@rufi/contracts";
import { codexSignIn, type ProviderSignIn } from "./signin.ts";
import type { ServeConfig, Tailscale } from "./tailscale.ts";

const FAKE = join(import.meta.dirname, "../../tests/fake-codex.ts");
const NAME = "asha-mbp.tail1234.ts.net";
const MAC = "Asha's MacBook Pro";

let home: string;
let scope: Scope.Closeable | undefined;
let asked: string[];
let config: ServeConfig;
let logged: string[];
let cloudflareStandIn: StandInApi;
let cloudflared: Awaited<ReturnType<typeof fakeCloudflared>>;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-remote-"));
  asked = [];
  config = {};
  logged = [];
  cloudflareStandIn = cloudflareApi({ "example.com": "zone-example" });
  cloudflared = await fakeCloudflared(
    await mkdtemp(join(tmpdir(), "rufi-cloudflared-")),
  );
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
  served: () => Promise.resolve(structuredClone(config)),
  funnel: (publicPort, doorPort) => {
    asked.push(`funnel ${String(publicPort)} ${String(doorPort)}`);
    const at = `${NAME}:${String(publicPort)}`;
    config.Web = {
      ...config.Web,
      [at]: {
        Handlers: { "/": { Proxy: `http://127.0.0.1:${String(doorPort)}` } },
      },
    };
    config.AllowFunnel = { ...config.AllowFunnel, [at]: true };
    return Promise.resolve();
  },
  funnelOff: (publicPort) => {
    asked.push(`funnel off ${String(publicPort)}`);
    const at = `${NAME}:${String(publicPort)}`;
    delete config.Web?.[at];
    delete config.AllowFunnel?.[at];
    return Promise.resolve();
  },
});

const throughServe: Reach = async (url, init) => {
  const { host, hostname, port, pathname } = new URL(url);
  const proxy =
    config.Web?.[port === "" ? `${hostname}:443` : host]?.Handlers?.["/"]
      ?.Proxy;
  const answer = await call(
    proxy === undefined ? Number(port) : Number(new URL(proxy).port),
    init.method ?? "GET",
    pathname,
    { host },
    typeof init.body === "string" ? init.body : undefined,
  );
  return new Response(JSON.stringify(answer.body), { status: answer.status });
};

async function start(
  screens?: string,
  options?: {
    scenario?: Scenario;
    openBrowser?: (link: string) => void;
    codexLog?: string;
    signIns?: Partial<Record<Provider, ProviderSignIn>>;
  },
): Promise<Core> {
  const opened = await Effect.runPromise(Scope.make());
  const codex = codexAdapter({
    home,
    ...agentSetup(home),
    command: { file: process.execPath, args: [FAKE] },
    env: {
      PATH: process.env["PATH"] ?? "",
      FAKE_CODEX: JSON.stringify(options?.scenario ?? {}),
      ...(options?.codexLog !== undefined && {
        FAKE_CODEX_LOG: options.codexLog,
      }),
    },
    version: "0.0.0",
  });
  const signIns: Partial<Record<Provider, ProviderSignIn>> | undefined =
    options?.signIns ??
    (options?.scenario !== undefined
      ? {
          codex: codexSignIn(codex, options.openBrowser ?? (() => undefined)),
        }
      : undefined);
  const core = await Effect.runPromise(
    startCore({
      home,
      adapters: [codex],
      ...(signIns !== undefined && { signIns }),
      log: (event) => logged.push(event),
      tailscale: standIn(),
      reach: throughServe,
      cloudflare: {
        api: cloudflareStandIn.api,
        places: [cloudflared.binary],
      },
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

function stream(
  port: number,
  path: string,
  { key, ...headers }: Record<string, string>,
) {
  const lines: unknown[] = [];
  const ended = Promise.withResolvers<undefined>();
  let status = 0;
  let tag: string | undefined;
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
      tag = res.headers.etag;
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
    tag: () => tag,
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

async function until(
  ready: () => boolean | Promise<boolean>,
  ms = 5_000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ready())) {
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

  it("syncs gzipped device data under key's person, blocks gzip bombs & invalid payloads, retires /api/batches, and clears locally only", async () => {
    const core = await start();
    const api = await settings(core);
    const asha = await paired(api, "asha");
    const ravi = await paired(api, "ravi");

    const dayStart = Date.parse("2026-10-07T18:30:00.000Z");
    const dayEnd = Date.parse("2026-10-08T18:30:00.000Z");
    const payload = {
      syncId: "sync-remote-1",
      reportingZone: "Asia/Kolkata",
      policyVersion: 1,
      summaries: [
        {
          metric: "steps",
          grain: "day",
          rangeStartMs: dayStart,
          rangeEndMs: dayEnd,
          rows: [
            {
              startMs: dayStart,
              endMs: dayEnd,
              localDate: "2026-10-08",
              utcOffset: 330,
              sum: 8420,
            },
          ],
        },
      ],
      readings: [
        {
          metric: "weight",
          upsert: [
            {
              externalId: "wt-1",
              startMs: dayStart + 3_600_000,
              endMs: dayStart + 3_600_000,
              value: 64.5,
              producerId: "com.apple.health",
              producerName: "Apple Health",
            },
          ],
          delete: [],
        },
      ],
    };

    const postRaw = (
      path: string,
      key: string,
      bytes: Buffer,
      extraHeaders: Record<string, string> = {},
    ) =>
      new Promise<{ status: number; body: Record<string, unknown> }>(
        (resolve, reject) => {
          const req = httpRequest(
            {
              host: "127.0.0.1",
              port: asha.port,
              method: "POST",
              path,
              headers: {
                host: `${NAME}:${String(asha.port)}`,
                authorization: `Bearer ${key}`,
                "content-type": "application/json",
                "content-length": String(bytes.byteLength),
                ...extraHeaders,
              },
            },
            (res) => {
              let text = "";
              res.setEncoding("utf8");
              res.on("data", (chunk: string) => (text += chunk));
              res.on("end", () => {
                resolve({
                  status: res.statusCode ?? 0,
                  body: text
                    ? (JSON.parse(text) as Record<string, unknown>)
                    : {},
                });
              });
            },
          );
          req.on("error", reject);
          req.end(bytes);
        },
      );

    // Retired POST /api/batches returns 404.
    expect(
      (await door(asha.port, "POST", "/api/batches", { key: asha.key }, "{}"))
        .status,
    ).toBe(404);

    // Wire payload > 1 MB returns 413.
    expect(
      (
        await tooLarge(asha.port, {
          path: "/api/device/sync",
          bytes: 1024 * 1024,
          key: asha.key,
        })
      ).status,
    ).toBe(413);

    // Gzip bomb (small on wire, > 8 MB uncompressed) returns 413.
    const bomb = gzipSync(Buffer.alloc(9 * 1024 * 1024, 0x20));
    expect(bomb.byteLength).toBeLessThan(100_000);
    expect(
      (
        await postRaw("/api/device/sync", asha.key, bomb, {
          "content-encoding": "gzip",
        })
      ).status,
    ).toBe(413);

    // Invalid schema (e.g. attempting to pass personId) returns 422 and writes nothing.
    const bad = await door(
      asha.port,
      "POST",
      "/api/device/sync",
      { key: asha.key },
      JSON.stringify({ ...payload, personId: "ravi" }),
    );
    expect(bad.status).toBe(422);

    // Gzipped sync works for both Asha and Ravi under their own keys, idempotently.
    const gzipped = gzipSync(Buffer.from(JSON.stringify(payload), "utf8"));
    for (const key of [asha.key, asha.key, ravi.key]) {
      const sent = await postRaw("/api/device/sync", key, gzipped, {
        "content-encoding": "gzip",
      });
      expect(sent.status).toBe(200);
      expect(sent.body).toMatchObject({
        ok: true,
        counts: { summaries: 1, readings: 1, workouts: 0, deleted: 0 },
        guarded: [],
      });
    }

    const sources = (await api("GET", "/api/devices")).body["sources"] as {
      id: string;
      person: { id: string };
      summaries: number;
      readings: number;
      workouts: number;
      reportingZone: string | null;
    }[];
    expect(
      sources.map(
        ({ person, summaries, readings, workouts, reportingZone }) => ({
          person: person.id,
          summaries,
          readings,
          workouts,
          reportingZone,
        }),
      ),
    ).toEqual([
      {
        person: "asha",
        summaries: 1,
        readings: 1,
        workouts: 0,
        reportingZone: "Asia/Kolkata",
      },
      {
        person: "ravi",
        summaries: 1,
        readings: 1,
        workouts: 0,
        reportingZone: "Asia/Kolkata",
      },
    ]);

    // Clear route is Mac-only (404 on remote door) and wipes only the chosen source locally.
    const ashaSourceId = sources.find((s) => s.person.id === "asha")?.id ?? "";
    expect(
      (
        await door(
          asha.port,
          "DELETE",
          `/api/devices/sources/${ashaSourceId}/data`,
          { key: asha.key },
        )
      ).status,
    ).toBe(404);
    expect(
      (await api("DELETE", `/api/devices/sources/${ashaSourceId}/data`)).status,
    ).toBe(200);
    const afterClear = (await api("GET", "/api/devices")).body["sources"] as {
      person: { id: string };
      summaries: number;
      readings: number;
    }[];
    expect(
      afterClear.map(({ person, summaries, readings }) => ({
        person: person.id,
        summaries,
        readings,
      })),
    ).toEqual([
      { person: "asha", summaries: 0, readings: 0 },
      { person: "ravi", summaries: 1, readings: 1 },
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
    expect(me.body["api"]).toBe(4);
    expect(me.headers["content-security-policy"]).toContain(
      "default-src 'self'",
    );
    expect(me.headers["cache-control"]).toBe("no-store");
    for (const [path, csp] of [
      ["/visual-card.html", "default-src 'none'"],
      ["/visual-frame.html", "sandbox allow-scripts; default-src 'none'"],
    ] as const) {
      const visual = await door(port, "GET", path, {});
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
      ["POST", "/api/open"],
      ["POST", "/api/session"],
      ["GET", "/"],
      ["GET", "/help"],
    ] as const) {
      expect((await door(port, method, path, { key })).status).toBe(404);
    }
  });

  it("shares Focus across the Mac and paired phone, keeping previews and edits person-scoped", async () => {
    const store = openWritable(databasePath(home));
    const layout = {
      v: 1,
      blocks: [
        { kind: "signal", metric: "weight", size: "wide" },
        { kind: "doses", size: "large", style: "visual" },
      ],
    } as const;
    const stage = (personId: string, callId: string, baseRevision = 0) =>
      stageHomeProposal(store, personId, {
        turnId: personId,
        callId,
        layout,
        baseRevision,
      });
    store.db.exec(`
      INSERT INTO turns (id, person_id, chat_id, model, status, started_at) VALUES
      ('asha','asha','c-asha','test','completed','2026-11-01'),
      ('ravi','ravi','c-ravi','test','completed','2026-11-01');
    `);
    const own = await stage("asha", "same");
    const other = await stage("ravi", "same");
    const api = await settings(await start());
    const { port, key } = await paired(api);
    const path = "/api/people/asha/home-layout";
    const phone = (method: string, suffix = "", body?: unknown) =>
      door(port, method, path + suffix, { key }, body);
    const edit = { baseRevision: 0, requestId: "save", layout };
    const apply = { requestId: "apply" };
    const undo = { targetRevision: 1, requestId: "undo" };
    const foreign = "/api/people/ravi/home-layout";
    for (const [method, suffix, body] of [
      ["GET", "", undefined],
      ["PUT", "", edit],
      ["POST", "/undo", undo],
      ["POST", `/proposals/${other.id}/apply`, apply],
      ["POST", `/proposals/${other.id}/cancel`, undefined],
    ] as const) {
      expect(
        (await door(port, method, foreign + suffix, { key }, body)).status,
      ).toBe(404);
    }
    for (const action of ["apply", "cancel"]) {
      expect(
        (await phone("POST", `/proposals/${other.id}/${action}`, apply)).status,
      ).toBe(404);
    }
    expect((await api("GET", foreign)).body).toMatchObject({
      revision: 0,
      pendingProposal: other,
    });
    expect((await phone("GET")).body).toMatchObject({
      revision: 0,
      pendingProposal: own,
    });
    const live = stream(port, "/api/people/asha/chat/stream", { key });
    try {
      await until(() => live.lines.length > 0);
      expect(live.tag()).toBeUndefined();
      const saved = await phone("POST", `/proposals/${own.id}/apply`, apply);
      expect(saved.body).toMatchObject({ revision: 1, layout });
      await until(() => live.lines.length > 1);
      const event: unknown = JSON.parse(String(live.lines[1]));
      expect(event).toEqual({
        type: "home_layout",
        personId: "asha",
        revision: 1,
      });
      expect(Schema.decodeUnknownSync(StreamLine)(event)).toMatchObject({
        type: "home_layout",
        revision: 1,
      });
      expect((await api("GET", path)).body).toEqual({
        ...saved.body,
        pendingProposal: null,
      });
      expect(await phone("PUT", "", edit)).toMatchObject({
        status: 409,
        body: { latest: saved.body },
      });
      const reset = await api("POST", path + "/undo", undo);
      expect(reset.body).toMatchObject({ revision: 2, isDefault: true });
      const pending = await stage("asha", "next", 2);
      expect(
        (await phone("POST", `/proposals/${pending.id}/cancel`)).body,
      ).toMatchObject({ state: "cancelled" });
      expect(
        (await phone("PUT", "", { ...edit, baseRevision: 2 })).body,
      ).toMatchObject({ revision: 3, layout });
    } finally {
      live.hangUp();
      store.close();
    }
  });

  // Never delete: a paired app reaches only its own person.
  it("refuses another person's routes, briefs, and streams with 404 by key, writing nothing", async () => {
    const store = openWritable(databasePath(home));
    store.db.exec(`
      INSERT INTO threads(id,person_id,name) VALUES ('th-a','asha','A'),('th-r','ravi','R');
      INSERT INTO medicine_uses (id, person_id, name, status, times, remind)
        VALUES ('med-r1', 'ravi', 'Atorvastatin', 'current', '["21:00"]', 1);
      INSERT INTO device_sources (id, person_id, system, name, created_at, last_sync_at, reporting_zone)
        VALUES ('ravi-src', 'ravi', 'apple_health', 'Ravi''s iPhone', '2026-10-01T00:00:00Z', '2026-10-04T09:00:00Z', 'UTC');
      INSERT INTO device_readings (person_id, source_id, system, external_id, metric, start_ms, end_ms, value, value2, producer_id, producer_name)
        VALUES ('ravi', 'ravi-src', 'apple_health', 'ravi-bp-1', 'blood_pressure', 1791000000000, 1791000000000, 138, 88, 'omron', 'Omron Cuff');
      INSERT INTO device_workouts (person_id, source_id, system, external_id, activity, start_ms, end_ms, duration_s, producer_id, producer_name)
        VALUES ('ravi', 'ravi-src', 'apple_health', 'ravi-wk-1', 'running', 1791000000000, 1791001800000, 1800, 'watch', 'Apple Watch');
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

    const ownBriefs = await door(port, "GET", "/api/people/asha/briefs", {
      key,
    });
    expect(ownBriefs.status).toBe(200);
    expect(
      (await door(port, "GET", "/api/people/asha/threads/th-a", { key }))
        .status,
    ).toBe(200);
    for (const path of ["asha/threads/th-r", "ravi/threads/th-r"])
      expect(
        (await door(port, "GET", "/api/people/" + path, { key })).status,
      ).toBe(404);
    for (const route of [
      "briefs?include=body",
      "lab-results?include=values",
      "threads",
      "vitals",
    ]) {
      const own = "/api/people/asha/" + route;
      const reply = await door(port, "GET", own, { key });
      expect(reply.status).toBe(200);
      const conditional = { "if-none-match": reply.headers.etag ?? "" };
      expect(
        (await door(port, "GET", own, { key, ...conditional })).status,
      ).toBe(304);
      expect((await door(port, "GET", own, conditional)).status).toBe(401);
      const other = await door(port, "GET", "/api/people/ravi/" + route, {
        key,
        "if-none-match": "*",
      });
      expect(other.status).toBe(404);
      expect(other.headers.etag).toBeUndefined();
    }
    expect(ownBriefs.body["briefs"]).toHaveLength(1);
    expect(
      (
        await door(port, "GET", "/api/people/asha/briefs/brief-asha/pdf", {
          key,
        })
      ).status,
    ).toBe(200);
    for (const path of [
      "/api/people/asha/device-data",
      "/api/people/asha/device-data/steps",
      "/api/people/asha/device-data/workout",
    ]) {
      expect((await door(port, "GET", path, { key })).status).toBe(200);
      expect((await door(port, "GET", path, {})).status).toBe(401);
    }
    // Paired request with another person's sourceId narrows to empty and never leaks rows or coverage.
    for (const metric of ["blood_pressure", "workout"]) {
      const foreignSource = await door(
        port,
        "GET",
        `/api/people/asha/device-data/${metric}?source=ravi-src`,
        { key },
      );
      expect(foreignSource.status).toBe(200);
      expect(foreignSource.body["items"]).toEqual([]);
      expect(foreignSource.body["coverage"]).toEqual([]);
    }
    for (const [method, path, body] of [
      ["GET", "/api/people/ravi/device-data", undefined],
      ["GET", "/api/people/ravi/device-data/steps", undefined],
      ["GET", "/api/people/ravi/device-data/workout", undefined],
      ["GET", "/api/people/ravi/device-data/blood_pressure", undefined],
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
      ["GET", "/api/people/ravi/briefs", undefined],
      ["GET", "/api/people/ravi/briefs/brief-ravi/pdf", undefined],
      ["GET", "/api/people/asha/briefs/brief-ravi/pdf", undefined],
    ] as const) {
      expect((await door(port, method, path, { key }, body)).status).toBe(404);
    }
    const watched = stream(port, "/api/people/ravi/chat/stream", { key });
    await watched.ended;
    expect(watched.status()).toBe(404);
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
  it("stores dose logs idempotently by key, even when replayed after unpair and re-pair", async () => {
    const store = openWritable(databasePath(home));
    store.db.exec(
      `INSERT INTO medicine_uses (id, person_id, name, status, times, remind) VALUES ('med-a1', 'asha', 'Metformin', 'current', '["08:00","21:00"]', 1)`,
    );
    store.close();
    const core = await start();
    const api = await settings(core);
    const { port, key, id } = await paired(api);
    const dose = (doseId: string, doseAt: string) => ({
      id: doseId,
      medicineUseId: "med-a1",
      doseAt,
      state: "taken",
      loggedAt: "2026-11-02T15:32:00.000Z",
    });

    expect(
      (
        await door(
          port,
          "POST",
          "/api/people/asha/doses",
          { key },
          dose("d-key", "2026-11-02T08:00"),
        )
      ).status,
    ).toBe(201);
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

    // The app shows these from midnight, before it can read again.
    const today = await door(again.port, "GET", "/api/people/asha/today", {
      key: again.key,
    });
    const { tomorrow } = today.body as {
      tomorrow: { doses: { at: string; medicine: { id: string } }[] };
    };
    expect(tomorrow.doses.map(({ at, medicine }) => [at, medicine.id])).toEqual(
      [
        ["08:00", "med-a1"],
        ["21:00", "med-a1"],
      ],
    );

    await stop();
    const db = new DatabaseSync(databasePath(home), { readOnly: true });
    try {
      expect(
        db.prepare("SELECT id, logged_by FROM dose_log ORDER BY id").all(),
      ).toEqual([{ id: "d-key", logged_by: `app:${id}` }]);
    } finally {
      db.close();
    }
  });

  it("retires SPA screens and launch/session routes while keeping public visual pages available", async () => {
    const screens = join(home, "..", `${String(Date.now())}-dist`);
    await mkdir(join(screens, "frame"), { recursive: true });
    await writeFile(join(screens, "index.html"), "<!doctype html><p>Rufi");
    await writeFile(join(screens, "frame", "visual.js"), "void 0;");
    const core = await start(screens);
    const { port, key } = await paired(await settings(core));

    for (const [method, path, headers] of [
      ["GET", "/", {}],
      ["GET", "/help", {}],
      ["POST", "/api/open", { key }],
      ["POST", "/api/session", { key }],
    ] as const) {
      expect((await door(port, method, path, headers)).status).toBe(404);
    }
    expect((await door(port, "POST", "/api/session", {})).status).toBe(401);
    expect((await door(port, "GET", "/visual-card.html", {})).status).toBe(200);
    expect((await door(port, "GET", "/visual-frame.html", {})).status).toBe(
      200,
    );
  });

  // Never delete: unpair ends the app's open streams at once.
  it("unpairing terminates that app's open streams immediately and rejects reconnects (401) while other apps continue", async () => {
    const core = await start();
    const api = await settings(core);
    const asha = await paired(api, "asha");
    const ravi = await paired(api, "ravi");
    const { port } = asha;
    const ashas = stream(port, "/api/people/asha/chat/stream", {
      key: asha.key,
    });
    const ravis = stream(port, "/api/people/ravi/chat/stream", {
      key: ravi.key,
    });
    await until(() => ashas.lines.length > 0 && ravis.lines.length > 0);

    await api("POST", `/api/paired-apps/${asha.id}/unpair`);

    expect(await within(ashas.ended, 2_000)).toBe(true);
    const again = stream(port, "/api/people/asha/chat/stream", {
      key: asha.key,
    });
    await again.ended;
    expect(again.status()).toBe(401);
    expect(await within(ravis.ended, 300)).toBe(false);
    expect(
      (await door(port, "GET", "/api/people/ravi/overview", { key: ravi.key }))
        .status,
    ).toBe(200);
    ravis.hangUp();
  });

  it("refuses route switch (409) while a code is live or an app is paired, and switches once none are", async () => {
    const core = await start();
    const api = await settings(core);

    const { port, code } = await pairingLink(api);
    const before = [...asked];
    expect(
      (await api("PUT", "/api/remote/route", { kind: "funnel" })).status,
    ).toBe(409);
    expect(asked).toEqual(before);

    const answer = await pair(port, code);
    expect(answer.status).toBe(200);
    const appId = (answer.body["app"] as { id: string }).id;
    expect(
      (await api("PUT", "/api/remote/route", { kind: "funnel" })).status,
    ).toBe(409);

    await api("POST", `/api/paired-apps/${appId}/unpair`);
    const chosen = await api("PUT", "/api/remote/route", { kind: "funnel" });
    expect(chosen.status).toBe(200);
    expect(chosen.body["route"]).toMatchObject({ kind: "funnel" });
  });

  it("Funnel reuses its saved port, refuses to steal another app's port, and last unpair turns off only Rufi's port", async () => {
    const throughFunnel = (
      address: string,
      method: string,
      path: string,
      key?: string,
      body?: unknown,
    ) => {
      const at = address.includes(":") ? address : `${address}:443`;
      const proxy = config.Web?.[at]?.Handlers?.["/"]?.Proxy;
      if (proxy === undefined) throw new Error(`No Funnel at ${address}`);
      return call(
        Number(new URL(proxy).port),
        method,
        path,
        {
          host: address,
          ...(key !== undefined && { authorization: `Bearer ${key}` }),
        },
        body,
      );
    };
    const pairFunnel = async (api: Awaited<ReturnType<typeof settings>>) => {
      const made = await api("POST", "/api/paired-apps/pairing", {
        personId: "asha",
      });
      expect(made.status).toBe(200);
      const link = new URL((made.body["pairing"] as { link: string }).link);
      const code = new URLSearchParams(link.hash.slice(1)).get("code") ?? "";
      const answer = await throughFunnel(
        link.host,
        "POST",
        "/api/pair",
        undefined,
        {
          code,
          name: "Asha's iPhone",
        },
      );
      expect(answer.status).toBe(200);
      return {
        address: link.host,
        key: String(answer.body["key"]),
        id: (answer.body["app"] as { id: string }).id,
      };
    };

    // Another app holds 8443 and a foreground command holds 10000: Funnel takes 443.
    config = {
      Web: {
        [`${NAME}:8443`]: {
          Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } },
        },
      },
      Foreground: { "session-1": { TCP: { "10000": {} } } },
    };
    const api = await settings(await start());
    await api("PUT", "/api/remote/route", { kind: "funnel" });

    const first = await pairFunnel(api);
    const second = await pairFunnel(api);
    expect(first.address).toBe(NAME);
    expect(second.address).toBe(NAME);

    // Restart keeps the saved port and paired apps working.
    await stop();
    const again = await settings(await start());
    expect(
      (await throughFunnel(first.address, "GET", "/api/me", first.key)).status,
    ).toBe(200);

    // If something else takes Rufi's saved port while paired, Rufi refuses to move or steal it.
    const rufiHandler = config.Web?.[`${NAME}:443`];
    config.Web = {
      ...config.Web,
      [`${NAME}:443`]: {
        Handlers: { "/": { Proxy: "http://127.0.0.1:4000" } },
      },
    };
    expect(
      (await again("POST", "/api/paired-apps/pairing", { personId: "asha" }))
        .status,
    ).toBe(409);

    // Restore Rufi's handler; unpairing the last app turns off only 443, leaving 8443 intact.
    if (rufiHandler) config.Web[`${NAME}:443`] = rufiHandler;
    await again("POST", `/api/paired-apps/${first.id}/unpair`);
    expect(asked.filter((step) => step.startsWith("funnel off"))).toEqual([]);
    await again("POST", `/api/paired-apps/${second.id}/unpair`);
    expect(asked.filter((step) => step.startsWith("funnel off"))).toEqual([
      "funnel off 443",
    ]);
    expect(config.Web[`${NAME}:8443`]).toBeDefined();
  });

  it("refuses Cloudflare setup (409) while a code is live or an app is paired, and allows it once none are", async () => {
    const core = await start();
    const api = await settings(core);

    const { port, code } = await pairingLink(api);
    expect(
      (
        await api("POST", "/api/remote/cloudflare/setup", {
          address: "rufi.example.com",
          token: TOKEN,
        })
      ).status,
    ).toBe(409);
    expect(cloudflareStandIn.asked).toEqual([]);

    const answer = await pair(port, code);
    expect(answer.status).toBe(200);
    const appId = (answer.body["app"] as { id: string }).id;
    expect(
      (
        await api("POST", "/api/remote/cloudflare/setup", {
          address: "rufi.example.com",
          token: TOKEN,
        })
      ).status,
    ).toBe(409);

    await api("POST", `/api/paired-apps/${appId}/unpair`);
    const setUp = await api("POST", "/api/remote/cloudflare/setup", {
      address: "rufi.example.com",
      token: TOKEN,
    });
    expect(setUp.status).toBe(200);
    expect(setUp.body["route"]).toMatchObject({
      cloudflare: { installed: true, address: "rufi.example.com" },
    });
  });

  it("gates door /api/signin behind app key only, refuses signed-in Codex and non-Codex providers, and redacts Mac browser logins", async () => {
    // Signed-in Codex: unauthenticated requests are 401, already-signed-in and non-Codex are 409.
    const core = await start(undefined, { scenario: {} });
    const api = await settings(core);
    const { port, key } = await paired(api);

    for (const [method, path, body] of [
      ["GET", "/api/signin", undefined],
      ["POST", "/api/signin", { provider: "codex" }],
      ["POST", "/api/signin/cancel", undefined],
    ] as const) {
      expect((await door(port, method, path, {}, body)).status).toBe(401);
    }

    const already = await door(
      port,
      "POST",
      "/api/signin",
      { key },
      { provider: "codex" },
    );
    expect(already.status).toBe(409);
    expect(already.body["error"]).toBe("Already signed in.");

    const claude = await door(
      port,
      "POST",
      "/api/signin",
      { key },
      { provider: "claude" },
    );
    expect(claude.status).toBe(409);
    expect(claude.body["error"]).toBe("Sign in to Claude on your Mac.");

    const antigravity = await door(
      port,
      "POST",
      "/api/signin",
      { key },
      { provider: "antigravity" },
    );
    expect(antigravity.status).toBe(409);
    expect(antigravity.body["error"]).toBe(
      "Sign in to Antigravity on your Mac.",
    );

    // Signed-out Codex with a Mac browser login waiting: door sees idle, refuses 409, and cannot cancel the Mac login.
    await stop();
    const openBrowser = vi.fn();
    const macCore = await start(undefined, {
      scenario: { signedIn: false, login: { hold: true } },
      openBrowser,
    });
    const macApi = await settings(macCore);
    const app2 = await paired(macApi);
    await macApi("POST", "/api/signin", { provider: "codex" });
    await until(() => openBrowser.mock.calls.length === 1);

    const peek = await door(app2.port, "GET", "/api/signin", { key: app2.key });
    expect(peek.status).toBe(200);
    expect(peek.body).toEqual({
      provider: null,
      state: "idle",
      link: null,
      code: null,
      error: null,
    });
    const conflict = await door(
      app2.port,
      "POST",
      "/api/signin",
      { key: app2.key },
      { provider: "codex" },
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body["error"]).toBe(
      "A sign-in is already waiting on your Mac.",
    );

    const cancelAttempt = await door(app2.port, "POST", "/api/signin/cancel", {
      key: app2.key,
    });
    expect(cancelAttempt.status).toBe(200);
    expect(cancelAttempt.body).toEqual({
      provider: null,
      state: "idle",
      link: null,
      code: null,
      error: null,
    });
    // Mac browser sign-in must still be waiting untouched.
    const macStillWaiting = await macApi("GET", "/api/signin");
    expect(macStillWaiting.body["state"]).toBe("waiting");
    expect(macStillWaiting.body["link"]).toContain("auth.openai.com");

    // Mac-started failed login (e.g. Claude raw CLI output) must never leak over the door.
    await stop();
    const rawMacError =
      "Visit http://127.0.0.1:41234/callback?code=RAW_MAC_SECRET_LINE";
    const failedMacCore = await start(undefined, {
      signIns: {
        codex: {
          status: () =>
            Promise.resolve({ state: "signed_out", account: null, text: null }),
          start: () => Promise.resolve(),
        },
        claude: {
          status: () =>
            Promise.resolve({ state: "signed_out", account: null, text: null }),
          start: () => Promise.reject(new Error(rawMacError)),
        },
      },
    });
    const failedMacApi = await settings(failedMacCore);
    const app3 = await paired(failedMacApi);
    await failedMacApi("POST", "/api/signin", { provider: "claude" });
    await until(
      async () =>
        (await failedMacApi("GET", "/api/signin")).body["state"] === "failed",
    );
    const doorAfterMacFail = await door(app3.port, "GET", "/api/signin", {
      key: app3.key,
    });
    expect(doorAfterMacFail.status).toBe(200);
    expect(doorAfterMacFail.body).toEqual({
      provider: null,
      state: "idle",
      link: null,
      code: null,
      error: null,
    });
    expect(JSON.stringify(doorAfterMacFail.body)).not.toContain(
      "RAW_MAC_SECRET_LINE",
    );

    // A direct chat send refused as signed out carries structured heldProvider
    // alongside the existing human-readable error message.
    const blockedSend = await door(
      app3.port,
      "POST",
      "/api/people/asha/chat/messages",
      { key: app3.key },
      { id: randomUUID(), text: "Hello", refs: [] },
    );
    expect(blockedSend.status).toBe(409);
    expect(blockedSend.body).toEqual({
      heldProvider: "codex",
      error: "You're signed out. Sign in with ChatGPT to chat.",
    });
  });

  it("requires a fresh affirmative signed_out probe on POST /api/signin (409 on stale signed_out, 503 on unavailable)", async () => {
    // Stale cached signed_out snapshot, but fresh probe returns signed_in -> 409.
    let freshSignedIn = false;
    let statusCalls = 0;
    const startDevice = vi.fn(() => Promise.resolve());
    const staleCore = await start(undefined, {
      signIns: {
        codex: {
          status: () => {
            statusCalls += 1;
            return Promise.resolve(
              freshSignedIn
                ? {
                    state: "signed_in",
                    account: "asha@example.com",
                    text: null,
                  }
                : { state: "signed_out", account: null, text: null },
            );
          },
          start: () => Promise.resolve(),
          startDevice,
        },
      },
    });
    const staleApi = await settings(staleCore);
    const app1 = await paired(staleApi);
    // Confirm cached status is signed_out, and let its background refresh settle while still signed_out.
    const cached = await door(app1.port, "GET", "/api/status", {
      key: app1.key,
    });
    expect(cached.body["codex"]).toMatchObject({ state: "signed_out" });
    await sleep(20);

    // Codex signs in externally; cache still holds signed_out until refreshed.
    freshSignedIn = true;
    const callsBefore = statusCalls;
    const refused = await door(
      app1.port,
      "POST",
      "/api/signin",
      { key: app1.key },
      { provider: "codex" },
    );
    expect(statusCalls).toBeGreaterThan(callsBefore);
    expect(refused.status).toBe(409);
    expect(refused.body["error"]).toBe("Already signed in.");
    expect(startDevice).not.toHaveBeenCalled();

    // Unavailable probe -> 503.
    await stop();
    const unavailStart = vi.fn(() => Promise.resolve());
    const unavailCore = await start(undefined, {
      signIns: {
        codex: {
          status: () =>
            Promise.resolve({
              state: "unavailable",
              account: null,
              text: "Codex not ready",
            }),
          start: () => Promise.resolve(),
          startDevice: unavailStart,
        },
      },
    });
    const unavailApi = await settings(unavailCore);
    const app2 = await paired(unavailApi);
    const unavailableAnswer = await door(
      app2.port,
      "POST",
      "/api/signin",
      { key: app2.key },
      { provider: "codex" },
    );
    expect(unavailableAnswer.status).toBe(503);
    expect(unavailableAnswer.body["error"]).toBe(
      "Can't check ChatGPT sign-in right now. Try again.",
    );
    expect(unavailStart).not.toHaveBeenCalled();
  });

  it("isolates device sign-in per paired app and cancels pending sign-in on Mac or phone unpair", async () => {
    const codexLog = join(home, "fake-codex-remote.jsonl");
    const receivedMethods = async (): Promise<string[]> => {
      const text = await readFile(codexLog, "utf8").catch(() => "");
      return text
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            (JSON.parse(line) as { received?: { method?: string } }).received
              ?.method,
        )
        .filter((method): method is string => method !== undefined);
    };

    const core = await start(undefined, {
      scenario: { signedIn: false, login: { hold: true } },
      codexLog,
    });
    const api = await settings(core);
    const first = await paired(api, "asha");
    const second = await paired(api, "ravi");

    // First paired app starts Codex device-code sign-in.
    const started = await door(
      first.port,
      "POST",
      "/api/signin",
      { key: first.key },
      { provider: "codex" },
    );
    expect(started.status).toBe(200);
    expect(started.body).toEqual({
      provider: "codex",
      state: "waiting",
      link: "https://auth.openai.com/codex/device",
      code: "FICT-1234",
      error: null,
    });

    // Idempotent retry by the same app returns its own waiting state.
    const retry = await door(
      first.port,
      "POST",
      "/api/signin",
      { key: first.key },
      { provider: "codex" },
    );
    expect(retry.status).toBe(200);
    expect(retry.body["code"]).toBe("FICT-1234");

    // Second paired app cannot read first app's code, cannot start another, and cannot cancel first app's sign-in.
    const otherPeek = await door(second.port, "GET", "/api/signin", {
      key: second.key,
    });
    expect(otherPeek.status).toBe(200);
    expect(otherPeek.body).toEqual({
      provider: null,
      state: "idle",
      link: null,
      code: null,
      error: null,
    });
    const otherStart = await door(
      second.port,
      "POST",
      "/api/signin",
      { key: second.key },
      { provider: "codex" },
    );
    expect(otherStart.status).toBe(409);
    expect(otherStart.body["error"]).toBe(
      "Another device is already signing in.",
    );
    const otherCancel = await door(second.port, "POST", "/api/signin/cancel", {
      key: second.key,
    });
    expect(otherCancel.status).toBe(200);
    expect(otherCancel.body["state"]).toBe("idle");

    // First app's sign-in is still waiting with its code intact.
    const stillFirst = await door(first.port, "GET", "/api/signin", {
      key: first.key,
    });
    expect(stillFirst.body["state"]).toBe("waiting");
    expect(stillFirst.body["code"]).toBe("FICT-1234");

    // Mac-side unpair of the first app immediately cancels its pending Codex sign-in.
    const macUnpair = await api("POST", `/api/paired-apps/${first.id}/unpair`);
    expect(macUnpair.status).toBe(200);
    await until(async () =>
      (await receivedMethods()).includes("account/login/cancel"),
    );
    expect((await api("GET", "/api/signin")).body["state"]).toBe("idle");

    // Phone-side POST /api/unpair also cancels that phone's pending Codex sign-in.
    const secondStarted = await door(
      second.port,
      "POST",
      "/api/signin",
      { key: second.key },
      { provider: "codex" },
    );
    expect(secondStarted.status).toBe(200);
    expect(secondStarted.body["code"]).toBe("FICT-1234");
    const cancelsBefore = (await receivedMethods()).filter(
      (m) => m === "account/login/cancel",
    ).length;

    const phoneUnpair = await door(
      second.port,
      "POST",
      "/api/unpair",
      { key: second.key },
      {},
    );
    expect(phoneUnpair.status).toBe(200);
    await until(
      async () =>
        (await receivedMethods()).filter((m) => m === "account/login/cancel")
          .length > cancelsBefore,
    );
    expect((await api("GET", "/api/signin")).body["state"]).toBe("idle");
  });

  it("redacts Codex device-code completion errors on the door", async () => {
    const core = await start(undefined, {
      scenario: {
        signedIn: false,
        login: {
          completeFail: "raw protocol diagnostic: HTTP 500 internal_auth_fault",
          delayMs: 60,
        },
      },
    });
    const api = await settings(core);
    const { port, key } = await paired(api);

    const started = await door(
      port,
      "POST",
      "/api/signin",
      { key },
      { provider: "codex" },
    );
    expect(started.status).toBe(200);

    let latest: Record<string, unknown> = {};
    await until(async () => {
      latest = (await door(port, "GET", "/api/signin", { key })).body;
      return latest["state"] === "failed";
    });
    expect(latest).toEqual({
      provider: "codex",
      state: "failed",
      link: null,
      code: null,
      error: "ChatGPT sign-in didn't finish. Try again.",
    });
    expect(String(latest["error"])).not.toContain("internal_auth_fault");
  });

  it("runs signed-out Codex device-code sign-in over the door without opening a Mac browser", async () => {
    const openBrowser = vi.fn();
    const core = await start(undefined, {
      scenario: { signedIn: false, login: { delayMs: 120 } },
      openBrowser,
    });
    const api = await settings(core);
    const { port, key } = await paired(api);

    const started = await door(
      port,
      "POST",
      "/api/signin",
      { key },
      { provider: "codex" },
    );
    expect(started.status).toBe(200);
    expect(started.body).toEqual({
      provider: "codex",
      state: "waiting",
      link: "https://auth.openai.com/codex/device",
      code: "FICT-1234",
      error: null,
    });
    expect(openBrowser).not.toHaveBeenCalled();

    let latest: Record<string, unknown> = {};
    await until(async () => {
      latest = (await door(port, "GET", "/api/signin", { key })).body;
      return latest["state"] === "done";
    });
    expect(latest).toEqual({
      provider: "codex",
      state: "done",
      link: null,
      code: null,
      error: null,
    });

    const status = await door(port, "GET", "/api/status", { key });
    expect(status.body["codex"]).toMatchObject({ state: "signed_in" });
    expect(
      (await door(port, "POST", "/api/signin", { key }, { provider: "codex" }))
        .status,
    ).toBe(409);
  });

  it("serves person-scoped search over the door and refuses another person with 404", async () => {
    const store = openWritable(databasePath(home));
    store.db.exec(`
      INSERT INTO medicine_uses (id, person_id, name, strength, status) VALUES
        ('med-a1', 'asha', 'Metformin', '500 mg', 'current'),
        ('med-r1', 'ravi', 'Atorvastatin', '10 mg', 'current');
    `);
    store.close();

    const core = await start();
    const api = await settings(core);
    const { port, key } = await paired(api, "asha");

    const empty = await door(port, "GET", "/api/people/asha/search?q=", {
      key,
    });
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ items: [] });

    const matched = await door(
      port,
      "GET",
      "/api/people/asha/search?q=Metformin",
      { key },
    );
    expect(matched.status).toBe(200);
    expect(matched.body["items"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "med-a1",
          kind: "medicine_use",
          path: "/people/asha/record/medicine_use?open=med-a1",
        }),
      ]),
    );

    const isolated = await door(
      port,
      "GET",
      "/api/people/asha/search?q=Atorvastatin",
      { key },
    );
    expect(isolated.status).toBe(200);
    expect(isolated.body).toEqual({ items: [] });

    const forbidden = await door(
      port,
      "GET",
      "/api/people/ravi/search?q=Atorvastatin",
      { key },
    );
    expect(forbidden.status).toBe(404);
  });

  it("infers mobile device on remote door messages and desktop on local messages when omitted", async () => {
    const core = await start(undefined, { scenario: {} });
    const api = await settings(core);
    const { port, key } = await paired(api, "asha");

    const remoteId = randomUUID();
    const remoteRes = await door(
      port,
      "POST",
      "/api/people/asha/chat/messages",
      { key },
      { id: remoteId, text: "From phone" },
    );
    expect(remoteRes.status).toBe(202);

    const localId = randomUUID();
    const localRes = await api("POST", "/api/people/asha/chat/messages", {
      id: localId,
      text: "From Mac",
    });
    expect(localRes.status).toBe(202);

    const db = new DatabaseSync(databasePath(home), { readOnly: true });
    try {
      const rows = db
        .prepare("SELECT id, device FROM chat_queue WHERE id IN (?, ?)")
        .all(remoteId, localId) as { id: string; device: string | null }[];
      expect(new Map(rows.map((r) => [r.id, r.device]))).toEqual(
        new Map([
          [remoteId, "mobile"],
          [localId, "desktop"],
        ]),
      );
    } finally {
      db.close();
    }
  });
});
