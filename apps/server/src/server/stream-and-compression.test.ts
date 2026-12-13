import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatQueue } from "../core/chat/queue.ts";
import {
  transcripts as openTranscripts,
  type Change,
  type ChatRow,
  type Transcripts,
} from "../core/chat/transcript.ts";
import {
  databasePath,
  openWritable,
  type Store,
} from "../core/store/database.ts";
import { chat as openChat } from "./chat.ts";
import { shared, type App } from "./http.ts";
import { mcpKeys } from "./mcp.ts";
import { personRoutes } from "./person-routes.ts";
import type { RufiAi, RufiAiHost } from "./rufi-ai.ts";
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

describe("thinking and note stream coalescing", () => {
  function openHarness(options?: {
    transcripts?: Transcripts;
    onStop?: () => void;
  }) {
    let capturedHost: RufiAiHost | undefined;
    const stubAgent: RufiAi = {
      provider: "codex",
      configure: () => Promise.resolve(),
      hold: (_chat, fn) => fn(),
      reopen: () => Promise.resolve(),
      busy: () => Promise.resolve(false),
      running: () => false,
      activeTurn: () => undefined,
      place: () => Promise.resolve(undefined),
      queue: () => Promise.resolve(),
      input: () => undefined,
      remove: () => undefined,
      steer: () => undefined,
      release: () => undefined,
      signedOut: () => Promise.resolve([]),
      stop: () => {
        options?.onStop?.();
        return Promise.resolve();
      },
      cut: () => Promise.resolve(),
      close: () => Promise.resolve(),
    };
    const c = openChat({
      transcripts: options?.transcripts ?? tx,
      queue: chatQueue(store),
      signIn: () =>
        Promise.resolve({ state: "signed_in", account: null, text: null }),
      agent: (host) => {
        capturedHost = host;
        return stubAgent;
      },
      mcp: { url: () => "http://127.0.0.1:0/mcp", keys: mcpKeys() },
      rules: () => ({ instructions: "", version: "1" }),
      tools: {
        specs: [],
        caller: () => () => Promise.resolve({ ok: true, text: "{}" }),
      },
      log: () => undefined,
    });
    if (!capturedHost) throw new Error("host not captured");
    return { chat: c, host: capturedHost };
  }

  const wireBytes = (change: Change) =>
    Buffer.byteLength(
      `${JSON.stringify({
        type: "update",
        revision: change.revision,
        entries: change.entries,
        turns: change.turns,
      })}\n`,
    );

  it("coalesces 50 rapid thinking deltas while emitting the first chunk immediately and cutting wire bytes by >90%", async () => {
    store.db.exec(`
      UPDATE chats SET thread_id = 'thr-think', model = 'gpt-6-astra' WHERE id = 'c-asha';
    `);
    const { chat, host } = openHarness();
    const emitted: Change[] = [];
    const unsubscribe = tx.subscribe(chatRow.id, (change) => {
      emitted.push(change);
    });
    try {
      host.onEvent({
        threadId: "thr-think",
        type: "turnStarted",
        turnId: "turn-think",
        inputs: [],
      });
      await host.saved();
      emitted.length = 0;

      const chunk = "a".repeat(64);
      // First chunk emits immediately (zero first-thought latency).
      host.onEvent({
        threadId: "thr-think",
        type: "thinking",
        turnId: "turn-think",
        itemId: "think-1",
        position: 1,
        delta: chunk,
      });
      // Wait only for the save chain microtasks, well before the 100 ms coalescing timer.
      await sleep(20);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.entries[0]?.kind).toBe("reasoning");
      expect(emitted[0]?.entries[0]?.text).toBe(chunk);
      expect(emitted[0]?.entries[0]?.status).toBe("running");

      // Send 49 more rapid 64 B deltas for the same (turnId, itemId).
      for (let i = 1; i < 50; i++) {
        host.onEvent({
          threadId: "thr-think",
          type: "thinking",
          turnId: "turn-think",
          itemId: "think-1",
          position: 1,
          delta: chunk,
        });
      }
      // Still coalescing before 100 ms elapses.
      await sleep(25);
      expect(emitted).toHaveLength(1);

      // After the 100 ms trailing window, one coalesced update carries all 50 chunks.
      await sleep(120);
      expect(emitted).toHaveLength(2);
      const finalEntry = emitted[1]?.entries[0];
      expect(finalEntry?.kind).toBe("reasoning");
      expect(finalEntry?.text).toBe(chunk.repeat(50));
      expect(finalEntry?.status).toBe("running");

      // Measure actual emitted wire bytes vs uncoalesced 50 full-prefix updates.
      const coalescedBytes = emitted.reduce(
        (sum, change) => sum + wireBytes(change),
        0,
      );
      const firstChange = emitted[0];
      const sampleEntry = firstChange?.entries[0];
      if (!firstChange || !sampleEntry) {
        throw new Error("missing first thinking emission");
      }
      let uncoalescedBytes = 0;
      for (let i = 1; i <= 50; i++) {
        uncoalescedBytes += Buffer.byteLength(
          `${JSON.stringify({
            type: "update",
            revision: firstChange.revision,
            entries: [{ ...sampleEntry, text: chunk.repeat(i) }],
            turns: [],
          })}\n`,
        );
      }
      const reduction = 1 - coalescedBytes / uncoalescedBytes;
      expect(reduction).toBeGreaterThan(0.9);
    } finally {
      unsubscribe();
      await chat.close();
    }
  });

  it("flushes coalesced thinking and notes immediately before reasoning summary, step, text, note done, and turnEnded", async () => {
    store.db.exec(`
      UPDATE chats SET thread_id = 'thr-order', model = 'gpt-6-astra' WHERE id = 'c-asha';
    `);
    const { chat, host } = openHarness();
    const emitted: Change[] = [];
    const unsubscribe = tx.subscribe(chatRow.id, (change) => {
      emitted.push(change);
    });
    try {
      host.onEvent({
        threadId: "thr-order",
        type: "turnStarted",
        turnId: "turn-order",
        inputs: [],
      });
      await host.saved();
      emitted.length = 0;

      // 1. Rapid thinking chunks followed immediately by reasoning summary.
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-1",
        position: 1,
        delta: "Part 1 ",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-1",
        position: 1,
        delta: "Part 2 ",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-1",
        position: 1,
        delta: "Part 3",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "reasoning",
        turnId: "turn-order",
        itemId: "r-1",
        position: 1,
        summary: "Reviewed labs",
        details: null,
      });

      // 2. Rapid thinking chunks followed immediately by activity step.
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-2",
        position: 2,
        delta: "Check ",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-2",
        position: 2,
        delta: "dosage",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "activity",
        turnId: "turn-order",
        itemId: "step-1",
        position: 3,
        activity: "tool",
        title: "Read medicines",
        status: "running",
      });

      // 3. Rapid note chunks coalesced and completed with done: true (no duplicate line).
      host.onEvent({
        threadId: "thr-order",
        type: "note",
        turnId: "turn-order",
        itemId: "note-1",
        position: 4,
        delta: "Checking ",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "note",
        turnId: "turn-order",
        itemId: "note-1",
        position: 4,
        delta: "your ",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "note",
        turnId: "turn-order",
        itemId: "note-1",
        position: 4,
        delta: "chart.",
        done: true,
      });

      // 4. Rapid thinking chunks followed immediately by reply text, then turnEnded.
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-3",
        position: 5,
        delta: "Draft ",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-3",
        position: 5,
        delta: "reply",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "text",
        turnId: "turn-order",
        itemId: "reply-1",
        delta: "All clear.",
        done: true,
      });

      // 5. Trailing thinking chunks right before turnEnded must flush before the turn ends.
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-4",
        position: 6,
        delta: "Final ",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "thinking",
        turnId: "turn-order",
        itemId: "r-4",
        position: 6,
        delta: "thought",
      });
      host.onEvent({
        threadId: "thr-order",
        type: "turnEnded",
        turnId: "turn-order",
        end: { status: "completed" },
      });

      // Everything flushes synchronously in the save chain without waiting 100 ms.
      await host.saved();

      const sequence = emitted.map((change) => {
        const turn = change.turns[0];
        if (turn) {
          return `turn:${turn.status}`;
        }
        const entry = change.entries[0];
        if (!entry) return "empty";
        return `${entry.kind}:${entry.status ?? "null"}:${entry.text}`;
      });

      expect(sequence).toEqual([
        "reasoning:running:Part 1 ",
        "reasoning:running:Part 1 Part 2 Part 3",
        "reasoning:done:Reviewed labs",
        "reasoning:running:Check ",
        "reasoning:running:Check dosage",
        "activity:running:Read medicines",
        "activity:running:Checking ",
        "activity:done:Checking your chart.",
        "reasoning:running:Draft ",
        "reasoning:running:Draft reply",
        "reply:done:All clear.",
        "reasoning:running:Final ",
        "reasoning:running:Final thought",
        "turn:completed",
      ]);

      // Ensure no stray coalesced timers fire later after turnEnded.
      const countAtEnd = emitted.length;
      await sleep(130);
      expect(emitted).toHaveLength(countAtEnd);
    } finally {
      unsubscribe();
      await chat.close();
    }
  });

  it("stops the agent immediately without waiting behind an unrelated chat save", async () => {
    store.db.exec(`
      INSERT INTO people (id, display_name)
      VALUES ('p-other', 'Rohan Fictional');
      INSERT INTO chats (id, person_id, thread_id, model, created_at)
      VALUES ('c-other', 'p-other', 'thr-other', 'gpt-6-astra', '2026-12-12T00:00:00Z');
      UPDATE chats SET thread_id = 'thr-stop', model = 'gpt-6-astra' WHERE id = 'c-asha';
    `);

    let releaseOtherSave!: () => void;
    const otherSaveGate = new Promise<void>((resolve) => {
      releaseOtherSave = resolve;
    });
    let otherSaveStarted!: () => void;
    const otherSaveStartedPromise = new Promise<void>((resolve) => {
      otherSaveStarted = resolve;
    });

    const gatedTx: Transcripts = {
      ...tx,
      show: async (chat, turn, entry) => {
        if (chat.id === "c-other") {
          otherSaveStarted();
          await otherSaveGate;
        }
        return tx.show(chat, turn, entry);
      },
    };

    let stopCalledAt: number | null = null;
    let releasedAt: number | null = null;
    const { chat, host } = openHarness({
      transcripts: gatedTx,
      onStop: () => {
        stopCalledAt = Date.now();
      },
    });

    try {
      // Block the global save chain on an unrelated chat.
      host.onEvent({
        threadId: "thr-other",
        type: "thinking",
        turnId: "turn-other",
        itemId: "think-other",
        position: 1,
        delta: "Busy in another chat",
      });
      await otherSaveStartedPromise;

      const stopPromise = chat.stop(chatRow);
      // Give the stop call a microtask tick to invoke agent.stop before releasing the other save.
      await sleep(15);
      expect(stopCalledAt).not.toBeNull();
      expect(releasedAt).toBeNull();

      releasedAt = Date.now();
      releaseOtherSave();
      await stopPromise;
      expect(stopCalledAt).toBeLessThanOrEqual(releasedAt);
    } finally {
      releaseOtherSave();
      await chat.close();
    }
  });
});

interface ClientEntry {
  id: string;
  kind: string;
  text: string;
  status: string | null;
  updatedAt: string;
}

interface ClientTranscriptState {
  streamRevision: number;
  entries: Record<string, ClientEntry>;
  seen: Record<string, number>;
}

/**
 * Mirrors both Web (`apps/web/src/transcript-state.ts`) and iOS
 * (`apps/ios/Rufi/Chat.swift`): `update` accepts `seen <= revision` while
 * `delta` strictly requires `seen < revision`.
 */
function applyWireLines(
  lines: ReadonlyArray<Record<string, unknown>>,
  initial?: ClientTranscriptState,
): ClientTranscriptState {
  const state: ClientTranscriptState = initial
    ? {
        streamRevision: initial.streamRevision,
        entries: { ...initial.entries },
        seen: { ...initial.seen },
      }
    : { streamRevision: 0, entries: {}, seen: {} };
  for (const line of lines) {
    const type = line["type"];
    if (type === "snapshot") {
      const revision = line["revision"] as number;
      const entries = line["entries"] as ClientEntry[];
      state.streamRevision = revision;
      state.entries = {};
      state.seen = {};
      for (const entry of entries) {
        state.entries[entry.id] = { ...entry };
        state.seen[entry.id] = revision;
      }
    } else if (type === "update") {
      const revision = line["revision"] as number;
      const entries = line["entries"] as ClientEntry[];
      state.streamRevision = Math.max(state.streamRevision, revision);
      for (const entry of entries) {
        if ((state.seen[entry.id] ?? -1) <= revision) {
          state.entries[entry.id] = { ...entry };
          state.seen[entry.id] = revision;
        }
      }
    } else if (type === "delta") {
      const revision = line["revision"] as number;
      const entryId = line["entryId"] as string;
      const text = line["text"] as string;
      const updatedAt = line["updatedAt"] as string;
      const status = line["status"] as string | null | undefined;
      state.streamRevision = Math.max(state.streamRevision, revision);
      const existing = state.entries[entryId];
      if (existing && (state.seen[entryId] ?? -1) < revision) {
        state.entries[entryId] = {
          ...existing,
          text: existing.text + text,
          updatedAt,
          ...(status !== undefined && { status }),
        };
        state.seen[entryId] = revision;
      }
    } else if (type === "caught_up") {
      const revision = line["revision"] as number;
      state.streamRevision = Math.max(state.streamRevision, revision);
    }
  }
  return state;
}

async function openStreamServer(transcripts: Transcripts) {
  const app = mountPersonStream(transcripts);
  const server = await new Promise<ServerType>((resolve) => {
    const s = serve(
      { fetch: app.fetch, hostname: "127.0.0.1", port: 0 },
      () => {
        resolve(s);
      },
    );
  });
  const port = (server.address() as { port: number }).port;
  const openReqs: Array<() => void> = [];

  const connect = (path: string) => {
    const lines: Array<Record<string, unknown>> = [];
    let resolveFirst!: (line: Record<string, unknown>) => void;
    let firstResolved = false;
    const first = new Promise<Record<string, unknown>>((r) => {
      resolveFirst = r;
    });
    const req = httpRequest(
      { host: "127.0.0.1", port, method: "GET", path },
      (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buf += chunk;
          let nl: number;
          while ((nl = buf.indexOf("\n")) !== -1) {
            const obj = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
            buf = buf.slice(nl + 1);
            lines.push(obj);
            if (!firstResolved) {
              firstResolved = true;
              resolveFirst(obj);
            }
          }
        });
      },
    );
    req.on("error", () => undefined);
    req.end();
    const close = () => {
      req.destroy();
    };
    openReqs.push(close);
    return { lines, first, close };
  };

  const closeAll = async () => {
    for (const close of openReqs) close();
    await new Promise<void>((r) => {
      server.close(() => {
        r();
      });
      if ("closeAllConnections" in server) {
        (server as { closeAllConnections: () => void }).closeAllConnections();
      }
    });
  };

  return { connect, closeAll };
}

describe("streaming checkpoints and reconnect catch-up", () => {
  it("streams live ~50 ms updates while cutting SQLite commits by >=5x and committing exact text on done", async () => {
    const { connect, closeAll } = await openStreamServer(tx);
    const modern = connect("/api/people/asha/chat/stream?deltas=1");
    const legacy = connect("/api/people/asha/chat/stream");
    const dbCommits: number[] = [];
    const ephemeralUpdates: Change[] = [];
    const unsubscribe = tx.subscribe(chatRow.id, (change) => {
      if (change.ephemeral) {
        ephemeralUpdates.push(change);
      } else {
        dbCommits.push(change.revision);
      }
    });
    try {
      await Promise.all([modern.first, legacy.first]);
      await tx.startTurn(
        chatRow,
        "turn-cp",
        { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
        [],
        [],
      );
      const revBeforeReply = (await tx.page(chatRow)).revision;
      dbCommits.length = 0;

      // Stream 26 chunks spaced 40 ms apart (~1.0 s total; ~20 commits under 50 ms flushing).
      const chunks = Array.from(
        { length: 26 },
        (_, i) => `[chunk-${String(i)}] `,
      );
      for (let i = 0; i < chunks.length; i += 1) {
        const isLast = i === chunks.length - 1;
        await tx.appendReply(
          chatRow,
          "turn-cp",
          "reply-cp",
          chunks[i] ?? "",
          isLast,
        );
        if (!isLast) await sleep(40);
      }
      await sleep(40);

      const finalPage = await tx.page(chatRow);
      const expectedText = chunks.join("");
      const replyCommits = finalPage.revision - revBeforeReply;

      // Expect 1 create + ~2 periodic 450 ms checkpoints + 1 done (<= 5 commits vs ~20 at 50 ms).
      expect(replyCommits).toBeGreaterThanOrEqual(2);
      expect(replyCommits).toBeLessThanOrEqual(5);
      expect(dbCommits).toHaveLength(replyCommits);
      // Multiple 50 ms live ephemeral updates arrived between SQLite checkpoints.
      expect(ephemeralUpdates.length).toBeGreaterThanOrEqual(8);

      // Persisted SQLite entry is exact and marked done.
      const dbReply = finalPage.entries.find((e) => e.kind === "reply");
      expect(dbReply?.text).toBe(expectedText);
      expect(dbReply?.status).toBe("done");

      // Both ?deltas=1 (Web/iOS state machine) and legacy clients reconstruct exact text.
      const modernState = applyWireLines(modern.lines);
      const legacyState = applyWireLines(legacy.lines);
      expect(legacy.lines.some((l) => l["type"] === "delta")).toBe(false);
      expect(Object.values(modernState.entries)[0]?.text).toBe(expectedText);
      expect(Object.values(modernState.entries)[0]?.status).toBe("done");
      expect(modernState.streamRevision).toBe(finalPage.revision);
      expect(Object.values(legacyState.entries)[0]?.text).toBe(expectedText);
      expect(Object.values(legacyState.entries)[0]?.status).toBe("done");
      expect(legacyState.streamRevision).toBe(finalPage.revision);
    } finally {
      unsubscribe();
      await closeAll();
    }
  });

  it("delivers exact text with zero duplicates or drops to late-joining and mid-burst ?since clients", async () => {
    const { connect, closeAll } = await openStreamServer(tx);
    const liveModern = connect("/api/people/asha/chat/stream?deltas=1");
    const liveLegacy = connect("/api/people/asha/chat/stream");
    try {
      await Promise.all([liveModern.first, liveLegacy.first]);
      await tx.startTurn(
        chatRow,
        "turn-mid",
        { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
        [],
        [],
      );

      // First chunk commits immediately so the reply exists in SQLite.
      await tx.appendReply(chatRow, "turn-mid", "reply-mid", "Part0:", false);
      const revAfterFirst = (await tx.page(chatRow)).revision;
      await sleep(25);
      const preDisconnectState = applyWireLines(liveModern.lines);
      expect(preDisconnectState.streamRevision).toBe(revAfterFirst);

      // Stream several chunks so multiple 50 ms ephemeral updates fire before the 450 ms checkpoint.
      await tx.appendReply(chatRow, "turn-mid", "reply-mid", "Part1:", false);
      await sleep(65);
      await tx.appendReply(chatRow, "turn-mid", "reply-mid", "Part2:", false);
      await sleep(65);
      await tx.appendReply(chatRow, "turn-mid", "reply-mid", "Part3:", false);

      // Join mid-burst with fresh ?deltas=1, legacy, and incremental ?since reconnect clients.
      const lateModern = connect("/api/people/asha/chat/stream?deltas=1");
      const lateLegacy = connect("/api/people/asha/chat/stream");
      const resumed = connect(
        `/api/people/asha/chat/stream?deltas=1&since=${String(revAfterFirst)}`,
      );
      const [, , resumedFirst] = await Promise.all([
        lateModern.first,
        lateLegacy.first,
        resumed.first,
      ]);
      expect(resumedFirst["type"]).toBe("update");

      // Continue streaming through another ephemeral emit and finish with done: true.
      await tx.appendReply(chatRow, "turn-mid", "reply-mid", "Part4:", false);
      await sleep(65);
      await tx.appendReply(chatRow, "turn-mid", "reply-mid", "Part5:", false);
      await tx.appendReply(chatRow, "turn-mid", "reply-mid", "Part6", true);
      await sleep(40);

      const expected = "Part0:Part1:Part2:Part3:Part4:Part5:Part6";
      const finalRev = (await tx.page(chatRow)).revision;
      for (const state of [
        applyWireLines(liveModern.lines),
        applyWireLines(liveLegacy.lines),
        applyWireLines(lateModern.lines),
        applyWireLines(lateLegacy.lines),
        applyWireLines(resumed.lines, preDisconnectState),
      ]) {
        const reply = Object.values(state.entries).find(
          (e) => e.kind === "reply",
        );
        expect(reply?.text).toBe(expected);
        expect(reply?.status).toBe("done");
        expect(state.streamRevision).toBe(finalRev);
      }
      expect(liveLegacy.lines.some((l) => l["type"] === "delta")).toBe(false);
      expect(lateLegacy.lines.some((l) => l["type"] === "delta")).toBe(false);
    } finally {
      await closeAll();
    }
  });

  it("resumes incrementally via ?since after >100 revisions on one reply and still falls back to snapshot for >60 changed rows", async () => {
    const { connect, closeAll } = await openStreamServer(tx);
    try {
      await tx.startTurn(
        chatRow,
        "turn-since",
        { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
        [],
        [],
      );
      await tx.appendReply(chatRow, "turn-since", "reply-since", "S0", false);
      const revStart = (await tx.page(chatRow)).revision;

      // Commit 150 distinct revisions to the single active reply row (exceeding the old 100-rev cap).
      let expected = "S0";
      for (let i = 1; i <= 150; i += 1) {
        const piece = `-${String(i)}`;
        expected += piece;
        await tx.appendReply(
          chatRow,
          "turn-since",
          "reply-since",
          piece,
          false,
        );
        await tx.flush(chatRow.id);
      }
      const revAfterStream = (await tx.page(chatRow)).revision;
      expect(revAfterStream - revStart).toBeGreaterThanOrEqual(150);

      // transcripts.since() and HTTP ?since= both return an incremental update (not a snapshot).
      const direct = await tx.since(chatRow, revStart);
      expect(direct?.kind).toBe("update");
      if (direct?.kind === "update") {
        expect(direct.entries.find((e) => e.kind === "reply")?.text).toBe(
          expected,
        );
      }
      const resumed = connect(
        `/api/people/asha/chat/stream?deltas=1&since=${String(revStart)}`,
      );
      const firstLine = await resumed.first;
      expect(firstLine["type"]).toBe("update");
      expect(firstLine["revision"]).toBe(revAfterStream);
      const resumedEntries = firstLine["entries"] as ClientEntry[];
      expect(resumedEntries.find((e) => e.kind === "reply")?.text).toBe(
        expected,
      );

      // More than 60 distinct changed entries still cleanly falls back to a full snapshot.
      const revBeforeMany = revAfterStream;
      for (let i = 0; i < 61; i += 1) {
        await tx.addMessage(chatRow, {
          id: `msg-many-${String(i)}`,
          kind: "message",
          text: `Fictional message ${String(i)}`,
        });
      }
      expect(await tx.since(chatRow, revBeforeMany)).toBeUndefined();
      const fallback = connect(
        `/api/people/asha/chat/stream?deltas=1&since=${String(revBeforeMany)}`,
      );
      const fallbackLine = await fallback.first;
      expect(fallbackLine["type"]).toBe("snapshot");
    } finally {
      await closeAll();
    }
  });

  it("converges both live and mid-failure clients cleanly after a transient SQLite checkpoint error heals", async () => {
    const { connect, closeAll } = await openStreamServer(tx);
    const live = connect("/api/people/asha/chat/stream?deltas=1");
    try {
      await live.first;
      await tx.startTurn(
        chatRow,
        "turn-heal",
        { id: "thr-1", model: "gpt-6-astra", effort: "medium" },
        [],
        [],
      );
      await tx.appendReply(
        chatRow,
        "turn-heal",
        "reply-heal",
        "Fictional prefix",
        false,
      );

      store.db.exec(`
        CREATE TEMP TRIGGER fail_checkpoint BEFORE UPDATE ON transcript_entries
        BEGIN
          SELECT RAISE(ABORT, 'simulated checkpoint failure');
        END;
      `);

      // Live client receives the 50 ms ephemeral update before SQLite rejects the checkpoint.
      await tx.appendReply(
        chatRow,
        "turn-heal",
        "reply-heal",
        " middle",
        false,
      );
      await sleep(75);
      expect(
        Object.values(applyWireLines(live.lines).entries).find(
          (e) => e.kind === "reply",
        )?.text,
      ).toBe("Fictional prefix middle");

      // A client connecting while SQLite is failing gets only the committed prefix.
      const duringOutage = connect("/api/people/asha/chat/stream?deltas=1");
      await duringOutage.first;
      expect(
        Object.values(applyWireLines(duringOutage.lines).entries).find(
          (e) => e.kind === "reply",
        )?.text,
      ).toBe("Fictional prefix");

      await expect(
        tx.appendReply(chatRow, "turn-heal", "reply-heal", " suffix", true),
      ).rejects.toThrow(/simulated checkpoint failure/);

      // Once SQLite recovers, flushing sends a full update so BOTH clients converge.
      store.db.exec("DROP TRIGGER temp.fail_checkpoint;");
      await tx.flush(chatRow.id);
      await sleep(40);

      for (const state of [
        applyWireLines(live.lines),
        applyWireLines(duringOutage.lines),
      ]) {
        const reply = Object.values(state.entries).find(
          (e) => e.kind === "reply",
        );
        expect(reply?.text).toBe("Fictional prefix middle suffix");
        expect(reply?.status).toBe("done");
      }
    } finally {
      await closeAll();
    }
  });
});
