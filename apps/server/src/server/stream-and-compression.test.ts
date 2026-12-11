import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  transcripts as openTranscripts,
  type ChatRow,
  type Transcripts,
} from "../core/chat/transcript.ts";
import {
  databasePath,
  openWritable,
  type Store,
} from "../core/store/database.ts";
import { shared, type App } from "./http.ts";
import { personRoutes } from "./person-routes.ts";
import { visualCardRoute, visualFrameRoute } from "./visual-frame.ts";

let home: string;
let store: Store;
let tx: Transcripts;
let chatRow: ChatRow;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "rufi-stream-test-"));
  store = openWritable(databasePath(home));
  store.db.exec(`
    INSERT INTO people (id, display_name) VALUES ('asha', 'Asha Fictional');
    INSERT INTO chats (id, person_id, created_at)
      VALUES ('c-asha', 'asha', '2026-10-01T09:00:00Z');
  `);
  tx = openTranscripts(store);
  const row = await tx.chat("asha");
  if (!row) throw new Error("missing chat");
  chatRow = row;
});

afterEach(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

function mountPersonStream(transcripts: Transcripts) {
  const app: App = new Hono();
  const noopSub = () => () => undefined;
  personRoutes(
    app,
    {
      transcripts,
      drafts: {} as never,
      chat: { queue: { subscribe: noopSub } } as never,
      overview: () => Promise.resolve({} as never),
      healthHistory: () => Promise.resolve({} as never),
      record: {} as never,
      profile: {} as never,
      brief: () => Promise.resolve(undefined),
      briefPdf: () => Promise.resolve(undefined),
      documents: {} as never,
      deletions: {} as never,
      readings: { subscribe: noopSub } as never,
      agents: { subscribe: noopSub } as never,
      items: {} as never,
      pages: {} as never,
      doses: { subscribe: noopSub } as never,
      reminders: {} as never,
      log: () => undefined,
    },
    async (_c, next) => {
      await next();
    },
    () => "mac",
  );
  return app;
}

describe("buffered reply flush durability & ordering", () => {
  it("retains a failed timer-flushed middle fragment across reader calls and never silently drops it", async () => {
    await tx.startTurn(
      chatRow,
      "turn-1",
      { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
      [],
      [],
    );
    // Persist initial prefix synchronously via closing fence or waiting for flush.
    await tx.appendReply(
      chatRow,
      "turn-1",
      "item-1",
      "Fictional prefix",
      false,
    );
    await tx.flush(chatRow.id);

    // Fail the next UPDATE on transcript_entries (simulating transient disk/SQLite error).
    store.db.exec(`
      CREATE TEMP TRIGGER fail_middle BEFORE UPDATE ON transcript_entries
      BEGIN
        SELECT RAISE(ABORT, 'simulated transient write failure');
      END;
    `);

    // Queue middle fragment and let the 50 ms background timer attempt & fail.
    await tx.appendReply(chatRow, "turn-1", "item-1", " middle", false);
    await sleep(90);

    // Unrelated reader (page / snapshot) must NOT consume & discard the buffered fragment.
    const duringFailure = await tx.page(chatRow);
    expect(duringFailure.entries.find((e) => e.kind === "reply")?.text).toBe(
      "Fictional prefix",
    );

    // While the trigger is still active, a done suffix MUST throw rather than silently succeed.
    await expect(
      tx.appendReply(chatRow, "turn-1", "item-1", " suffix", true),
    ).rejects.toThrow(/simulated transient write failure/);

    // Once the transient SQLite error clears, retrying preserves the middle fragment intact.
    store.db.exec("DROP TRIGGER temp.fail_middle;");
    await tx.flush(chatRow.id);
    const healed = await tx.page(chatRow);
    const reply = healed.entries.find((e) => e.kind === "reply");
    expect(reply?.text).toBe("Fictional prefix middle suffix");
    expect(reply?.status).toBe("done");
  });

  it("persists concurrent appends for different items in strict FIFO order", async () => {
    await tx.startTurn(
      chatRow,
      "turn-fifo",
      { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
      [],
      [],
    );
    await tx.appendReply(chatRow, "turn-fifo", "item-a", "A", false);
    await Promise.all([
      tx.appendReply(chatRow, "turn-fifo", "item-b", "B", true),
      tx.appendReply(chatRow, "turn-fifo", "item-c", "C", true),
    ]);
    const page = await tx.page(chatRow);
    expect(page.entries.map((e) => e.text)).toEqual(["A", "B", "C"]);
  });

  it("keeps buffered suffix intact if endTurn(..., save_failed) fails to commit, and drops it once save_failed commits", async () => {
    await tx.startTurn(
      chatRow,
      "turn-sf",
      { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
      [],
      [],
    );
    await tx.appendReply(
      chatRow,
      "turn-sf",
      "item-1",
      "Fictional prefix",
      false,
    );
    await tx.flush(chatRow.id);

    // Fault both the reply flush AND the subsequent save_failed turn-end commit.
    store.db.exec(`
      CREATE TEMP TRIGGER fail_reply_update BEFORE UPDATE ON transcript_entries
      BEGIN
        SELECT RAISE(ABORT, 'simulated reply flush failure');
      END;
      CREATE TEMP TRIGGER fail_turn_end BEFORE UPDATE ON turns
      BEGIN
        SELECT RAISE(ABORT, 'simulated save_failed commit failure');
      END;
    `);

    await tx.appendReply(chatRow, "turn-sf", "item-1", " suffix", false);
    await expect(tx.flush(chatRow.id)).rejects.toThrow(
      /simulated reply flush failure/,
    );

    // endTurn(save_failed) fails to commit: it must NOT discard the queued suffix early.
    await expect(
      tx.endTurn(chatRow, "turn-sf", {
        status: "failed",
        reason: "save_failed",
      }),
    ).rejects.toThrow(/simulated save_failed commit failure/);

    // Once both transient faults clear, the buffered suffix is still intact and flushes cleanly.
    store.db.exec(`
      DROP TRIGGER temp.fail_reply_update;
      DROP TRIGGER temp.fail_turn_end;
    `);
    await tx.flush(chatRow.id);
    const healed = await tx.page(chatRow);
    expect(healed.entries.find((e) => e.kind === "reply")?.text).toBe(
      "Fictional prefix suffix",
    );

    // Conversely, when save_failed DOES commit while a broken suffix is pending,
    // the broken suffix is dropped afterward so future flushes succeed cleanly.
    store.db.exec(`
      CREATE TEMP TRIGGER fail_reply_update_2 BEFORE UPDATE ON transcript_entries
      WHEN NEW.text != OLD.text
      BEGIN
        SELECT RAISE(ABORT, 'simulated second reply failure');
      END;
    `);
    await tx.appendReply(chatRow, "turn-sf", "item-1", " lost", false);
    await expect(tx.flush(chatRow.id)).rejects.toThrow(
      /simulated second reply failure/,
    );
    const ended = await tx.endTurn(chatRow, "turn-sf", {
      status: "failed",
      reason: "save_failed",
    });
    expect(ended?.turns[0]?.status).toBe("failed");
    expect(ended?.turns[0]?.endReason).toBe("save_failed");
    store.db.exec("DROP TRIGGER temp.fail_reply_update_2;");
    await tx.flush(chatRow.id);
    const afterCommit = await tx.page(chatRow);
    expect(afterCommit.entries.find((e) => e.kind === "reply")?.text).toBe(
      "Fictional prefix suffix",
    );
  });
});

describe("stream deltas opt-in and turn-end settled steps", () => {
  it("emits full update entries by default (API 2 compatible) and compact deltas only when ?deltas=1", async () => {
    const app = mountPersonStream(tx);
    const server = await new Promise<ServerType>((resolve) => {
      const s = serve(
        { fetch: app.fetch, hostname: "127.0.0.1", port: 0 },
        () => {
          resolve(s);
        },
      );
    });
    const port = (server.address() as { port: number }).port;

    const connect = (path: string) => {
      const lines: Array<Record<string, unknown>> = [];
      let resolveSnap!: () => void;
      const snap = new Promise<void>((r) => (resolveSnap = r));
      const req = httpRequest(
        { host: "127.0.0.1", port, method: "GET", path },
        (res) => {
          let buf = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            buf += chunk;
            let nl: number;
            while ((nl = buf.indexOf("\n")) !== -1) {
              const obj = JSON.parse(buf.slice(0, nl)) as Record<
                string,
                unknown
              >;
              buf = buf.slice(nl + 1);
              lines.push(obj);
              if (obj["type"] === "snapshot") resolveSnap();
            }
          });
        },
      );
      req.on("error", () => undefined);
      req.end();
      return { lines, snap, close: () => req.destroy() };
    };

    const legacy = connect("/api/people/asha/chat/stream");
    const modern = connect("/api/people/asha/chat/stream?deltas=1");
    try {
      await Promise.all([legacy.snap, modern.snap]);
      await tx.startTurn(
        chatRow,
        "turn-d",
        { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
        [],
        [],
      );
      await tx.appendReply(chatRow, "turn-d", "reply-d", "Hello", false);
      await tx.flush(chatRow.id);
      await tx.appendReply(chatRow, "turn-d", "reply-d", " world", true);
      await sleep(30);

      // Legacy stream gets full update with accumulated text, never `delta`.
      expect(legacy.lines.some((l) => l["type"] === "delta")).toBe(false);
      const legacyFinal = legacy.lines.at(-1) as {
        type: string;
        entries: Array<{ text: string; status: string }>;
      };
      expect(legacyFinal.type).toBe("update");
      expect(legacyFinal.entries[0]?.text).toBe("Hello world");
      expect(legacyFinal.entries[0]?.status).toBe("done");

      // Opt-in `?deltas=1` stream gets compact `delta` on the second flush.
      const modernFinal = modern.lines.at(-1) as {
        type: string;
        text: string;
        status: string;
      };
      expect(modernFinal.type).toBe("delta");
      expect(modernFinal.text).toBe(" world");
      expect(modernFinal.status).toBe("done");
    } finally {
      legacy.close();
      modern.close();
      await new Promise<void>((r) => {
        server.close(() => {
          r();
        });
        if ("closeAllConnections" in server) {
          (server as { closeAllConnections: () => void }).closeAllConnections();
        }
      });
    }
  });

  it("includes settled final agent steps atomically in endTurn's revision", async () => {
    store.db.exec(`
      INSERT INTO agent_owners (agent_id, person_id, chat_id, root, created_at)
        VALUES ('agent-root', 'asha', 'c-asha', 1, '2026-10-01T09:00:00Z');
    `);
    tx.readSteps({
      of: (_agent, turns) =>
        new Map(
          turns.map((turn) => [
            turn,
            [
              {
                id: "step-1",
                position: 1,
                type: "step",
                kind: "tool",
                title: "Read labs",
                detail: null,
                status: "running",
                text: null,
                createdAt: "2026-10-01T09:00:01Z",
                updatedAt: "2026-10-01T09:00:02Z",
              },
            ],
          ]),
        ),
      details: () => undefined,
    });

    await tx.startTurn(
      chatRow,
      "turn-steps",
      { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
      [],
      [],
    );
    const ended = await tx.endTurn(chatRow, "turn-steps", {
      status: "completed",
    });
    expect(ended).toBeDefined();
    expect(ended?.turns[0]?.status).toBe("completed");
    // The step that was still running when the turn ended is settled as "stopped" in endTurn's own revision.
    expect(ended?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "activity",
          text: "Read labs",
          status: "stopped",
        }),
      ]),
    );
  });

  it("includes settled final agent steps atomically in durable applyEnd and serves them on ?since reconnect", async () => {
    store.db.exec(`
      INSERT INTO agent_owners (agent_id, person_id, chat_id, root, created_at)
        VALUES ('agent-root', 'asha', 'c-asha', 1, '2026-10-01T09:00:00Z');
    `);
    tx.readSteps({
      of: (_agent, turns) =>
        new Map(
          turns.map((turn) => [
            turn,
            [
              {
                id: "step-apply-1",
                position: 1,
                type: "step",
                kind: "tool",
                title: "Read labs",
                detail: null,
                status: "running",
                text: null,
                createdAt: "2026-10-01T09:00:01Z",
                updatedAt: "2026-10-01T09:00:02Z",
              },
            ],
          ]),
        ),
      details: () => undefined,
    });

    await tx.startTurn(
      chatRow,
      "turn-apply-end",
      { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
      [],
      [],
    );
    const beforeEnd = (await tx.page(chatRow)).revision;

    const ended = await tx.applyEnd(
      chatRow,
      "turn-apply-end",
      { status: "completed" },
      { text: "Done", item: "r-1" },
      () => Promise.resolve(),
    );
    expect(ended).toBeDefined();
    expect(ended?.turns[0]?.status).toBe("completed");
    expect(ended?.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "activity",
          text: "Read labs",
          status: "stopped",
        }),
      ]),
    );

    // Reconnecting from before applyEnd receives the settled step inside the incremental update.
    const missed = await tx.since(chatRow, beforeEnd);
    expect(missed?.kind).toBe("update");
    if (missed?.kind === "update") {
      expect(missed.entries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "activity",
            text: "Read labs",
            status: "stopped",
          }),
        ]),
      );
    }

    // Reconnecting right at applyEnd's revision is cleanly caught up with no stale step.
    const atEnd = await tx.since(chatRow, ended?.revision ?? 0);
    expect(atEnd).toEqual({ kind: "caught_up", revision: ended?.revision });
  });
});

describe("HTTP gzip negotiation and Hono header preservation", () => {
  it("respects gzip;q=0, skips HEAD, merges Vary, and sets accurate compressed Content-Length", async () => {
    const app: App = new Hono();
    shared(app, {
      log: () => undefined,
      guard: async (_c, next) => {
        await next();
      },
    });
    const payload = "A".repeat(1300);
    app.get("/api/big", (c) => {
      c.header("Vary", "Origin");
      c.header("Content-Length", String(Buffer.byteLength(payload)));
      return c.text(payload);
    });
    visualFrameRoute(app, "/* visual kit */");
    visualCardRoute(app);

    // 1. gzip enabled on compressible route with preexisting Vary + Content-Length
    const gzRes = await app.request("/api/big", {
      headers: { "Accept-Encoding": "gzip, br" },
    });
    const gzBytes = new Uint8Array(await gzRes.arrayBuffer());
    expect(gzRes.headers.get("content-encoding")).toBe("gzip");
    expect(Number(gzRes.headers.get("content-length"))).toBe(
      gzBytes.byteLength,
    );
    expect(gzBytes.byteLength).toBeLessThan(200);
    expect(gunzipSync(gzBytes).toString("utf8")).toBe(payload);
    expect(gzRes.headers.get("vary")).toBe("Origin, Accept-Encoding");

    // 2. gzip;q=0 must NOT compress, and still includes Vary: Accept-Encoding
    const q0Res = await app.request("/api/big", {
      headers: { "Accept-Encoding": "gzip;q=0" },
    });
    expect(q0Res.headers.get("content-encoding")).toBeNull();
    expect(await q0Res.text()).toBe(payload);
    expect(q0Res.headers.get("vary")).toBe("Origin, Accept-Encoding");

    // 3. HEAD skips compression on both shared routes and precompressed visual pages
    for (const path of [
      "/api/big",
      "/visual-frame.html",
      "/visual-card.html",
    ]) {
      const headRes = await app.request(path, {
        method: "HEAD",
        headers: { "Accept-Encoding": "gzip" },
      });
      expect(headRes.headers.get("content-encoding")).toBeNull();
    }

    // 4. visual-frame.html and visual-card.html also respect gzip;q=0
    for (const path of ["/visual-frame.html", "/visual-card.html"]) {
      const vfQ0 = await app.request(path, {
        headers: { "Accept-Encoding": "gzip;q=0" },
      });
      expect(vfQ0.headers.get("content-encoding")).toBeNull();
      expect(await vfQ0.text()).toContain("<!doctype html>");
    }
  });
});
