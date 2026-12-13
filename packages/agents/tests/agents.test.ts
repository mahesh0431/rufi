// The package runs agents, their turns and their one queue, through its own
// API, on the fake provider and a real agent database.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAgents,
  type Agents,
  type Claim,
  type Host,
  type NewAgent,
  type Sent,
} from "../src/agents.ts";
import {
  NotOpened,
  type Conversation,
  type OpenOptions,
  type ProviderAdapter,
  type ProviderEvent,
} from "../src/provider.ts";
import { openAgentStore, type AgentStore } from "../src/store.ts";
import { ANSWER } from "./contract.ts";
import { fakeProvider, type FakeProvider } from "./fake-provider.ts";

let folder: string;
let store: AgentStore;
let fake: FakeProvider;
let agents: Agents;
let ledger: { conversation: number; ref: string; received: number }[];
let openings: string[];
let chat: Map<string, { state: string; parts: readonly string[] }>;
let claims: { input: string; status: string }[];
let errors: unknown[];

function claim({ input }: Parameters<Host["claim"]>[0]): Promise<Claim> {
  const row = chat.get(input);
  let answer: Claim = { status: "gone" };
  if (row?.state === "waiting") {
    row.state = "handing_over";
    answer = { status: "claimed", parts: row.parts };
  }
  claims.push({ input, status: answer.status });
  return Promise.resolve(answer);
}

const host = (): Host => ({
  opening: (_agent, kind) => {
    openings.push(kind);
    return Promise.resolve({
      instructions: "Fictional rules.",
      tools: { url: "http://127.0.0.1:9/mcp", key: "fictional-key" },
      ...(kind === "new" && { seed: "Asha asked about her TSH." }),
    });
  },
  ledger: ({ conversation, ref }) => {
    ledger.push({ conversation, ref, received: fake.received(ref).length });
    return Promise.resolve();
  },
  claim,
});

const run = async (adapter: ProviderAdapter, on: Host = host()) => {
  const made = createAgents({
    store,
    adapters: [adapter],
    host: on,
    onError: (error) => errors.push(error),
  });
  await made.dispatch();
  return made;
};

const changed = (
  change: (conversation: Conversation) => Partial<Conversation>,
): ProviderAdapter => ({
  ...fake.adapter,
  open: async (options) => {
    const conversation = await fake.adapter.open(options);
    return { ...conversation, ...change(conversation) };
  },
});

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "rufi-agents-"));
  store = openAgentStore(join(folder, "agents.sqlite"));
  fake = fakeProvider({ answer: ANSWER });
  ledger = [];
  openings = [];
  chat = new Map();
  claims = [];
  errors = [];
  agents = await run(fake.adapter);
});

afterEach(async () => {
  await agents.close();
  store.close();
  await rm(folder, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

const ASHA: NewAgent = {
  id: "agent-asha",
  title: "Rufi AI",
  provider: "fake",
  model: "fake-model",
  effort: "medium",
  tools: ["get_records", "save_changes"],
  cwd: "/fictional/ai",
};

const READER: NewAgent = {
  ...ASHA,
  id: "agent-reader",
  parent: ASHA.id,
  title: "Reading report.pdf",
  tools: ["get_records"],
};

const asha = () => {
  agents.create(ASHA);
  agents.admit(ASHA.id);
};

function person(id: string, words = "What was my last TSH?"): Sent {
  chat.set(id, { state: "waiting", parts: [words] });
  return { id, sender: "person", kind: "steer" };
}

const note = (id: string, kind: "steer" | "queue" = "queue"): Sent => ({
  id,
  sender: "agent-reader",
  kind,
  parts: [`Reading report.pdf: ${id}`],
});

const rows = (sql: string, ...params: string[]) =>
  store.db
    .prepare(sql)
    .all(...params)
    .map((row) => ({ ...row }));

const states = (): Record<string, string> =>
  Object.fromEntries(
    rows("SELECT id, state FROM queue").map(({ id, state }) => [
      String(id),
      String(state),
    ]),
  );

const until = (check: () => void) => vi.waitFor(check, { timeout: 2_000 });

const latestTurn = (agent: string) =>
  store.db
    .prepare(
      "SELECT id, provider_turn AS ref FROM turns WHERE agent_id = ? ORDER BY rowid DESC LIMIT 1",
    )
    .get(agent) as { id: string; ref: string };

const running = () =>
  until(() => {
    expect(
      rows("SELECT status FROM turns WHERE status = 'running'"),
    ).toHaveLength(1);
  });

const received = () =>
  fake.received(ledger[0]?.ref ?? "").map((input) => input.id);

const meta = (call: string) => ({ "fake/call": call });

describe("an agent", () => {
  it("runs only once the host has admitted it, recording the ledger before any input", async () => {
    agents.create(ASHA);
    agents.send(ASHA.id, person("msg-1"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(openings).toEqual([]);
    expect(states()).toEqual({ "msg-1": "waiting" });

    fake.script.picture = "ZmljdGlvbmFs";
    agents.admit(ASHA.id);

    await until(() => {
      expect(agents.get(ASHA.id)).toMatchObject({
        status: "done",
        result: ANSWER,
      });
    });
    expect(ledger).toEqual([
      { conversation: 1, ref: expect.any(String) as string, received: 0 },
    ]);
    expect(chat.get("msg-1")?.state).toBe("handing_over");
    expect(fake.received(ledger[0]?.ref ?? "")).toEqual([
      { id: "msg-1", parts: ["What was my last TSH?"] },
    ]);
    const turn = latestTurn(ASHA.id);
    expect(rows("SELECT id, state, turn_id FROM queue")).toEqual([
      { id: "msg-1", state: "delivered", turn_id: turn.id },
    ]);
    expect(store.eventsAfter(0).at(-1)).toMatchObject({
      type: "turn.ended",
      agent: ASHA.id,
      payload: { turn: turn.id, status: "done", answer: ANSWER },
    });
  });
});

describe("the queue", () => {
  it("delivers steers into the running turn, holds queued inputs, and honours remove and reorder", async () => {
    asha();
    fake.script.turn = "runs";
    agents.send(ASHA.id, note("note-1"));
    await running();
    for (const id of ["note-2", "note-3", "note-4", "note-5"]) {
      agents.send(ASHA.id, note(id, "queue"));
    }
    agents.remove(["note-3"]);
    agents.reorder(ASHA.id, ["note-4", "note-2"]);
    agents.steer("note-5");
    await until(() => {
      expect(states()["note-5"]).toBe("delivered");
    });
    expect(states()["note-4"]).toBe("waiting");

    const ref = ledger[0]?.ref ?? "";
    for (const next of ["note-4", "note-2"]) {
      fake.end(ref);
      await until(() => {
        expect(states()[next]).toBe("delivered");
      });
    }
    expect(received()).toEqual(["note-1", "note-5", "note-4", "note-2"]);
    expect(states()["note-3"]).toBe("removed");
  });

  it("holds while signed out and resumes when signed in; a stopped tree stays stopped", async () => {
    asha();
    agents.create(READER);
    agents.admit(READER.id);
    fake.script.signedIn = false;
    agents.send(ASHA.id, note("note-1"));
    agents.send(READER.id, {
      id: "task",
      sender: ASHA.id,
      kind: "queue",
      parts: ["Read report.pdf."],
    });
    await until(() => {
      expect(states()["note-1"]).toBe("waiting");
      expect(agents.get(READER.id)?.waiting).toBe("signed_out");
    });

    await agents.stop(READER.id, "person", { children: true });
    expect(agents.get(READER.id)?.status).toBe("stopped");

    fake.script.signedIn = true;
    agents.signedIn();
    await until(() => {
      expect(states()["note-1"]).toBe("delivered");
    });
    expect(received()).toContain("note-1");
    expect(agents.get(READER.id)?.status).toBe("stopped");
    expect(rows("SELECT state, held FROM queue WHERE id = 'task'")).toEqual([
      { state: "waiting", held: "stopped" },
    ]);
    expect(rows("SELECT id FROM turns WHERE agent_id = ?", READER.id)).toEqual(
      [],
    );
  });
});

describe("a hand-over", () => {
  it("drops what Rufi says is gone; one a crash cut off counts as sent, its turn stopped by the restart", async () => {
    let crashed = true;
    const adapter = changed((conversation) => ({
      startTurn: (start) =>
        crashed
          ? new Promise<never>(() => undefined)
          : conversation.startTurn(start),
    }));
    agents = await run(adapter);
    asha();
    agents.send(ASHA.id, person("msg-1"));
    agents.send(ASHA.id, person("msg-2", "And my last HbA1c?"));
    chat.set("msg-1", { state: "removed", parts: ["What was my last TSH?"] });
    await until(() => {
      expect(states()).toEqual({ "msg-1": "removed", "msg-2": "handing_over" });
    });

    await agents.close();
    crashed = false;
    agents = await run(adapter);

    expect(states()).toEqual({ "msg-1": "removed", "msg-2": "delivered" });
    expect(rows("SELECT status, reason FROM turns")).toEqual([
      { status: "stopped", reason: "restart" },
    ]);
    agents.send(ASHA.id, person("msg-3", "Thanks."));
    await until(() => {
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });
    expect(received()).toEqual(["msg-3"]);
    expect(claims.map(({ input }) => input)).toEqual([
      "msg-1",
      "msg-2",
      "msg-3",
    ]);
  });

  it("counts a lost start or steer as sent and never sends it again", async () => {
    // Lost steer answer: delivered once, never resent as a new turn.
    asha();
    fake.script.turn = "runs";
    agents.send(ASHA.id, note("note-1"));
    await running();
    fake.script.steer = "loses_reply";
    agents.send(ASHA.id, note("note-2", "steer"));
    await until(() => {
      expect(states()["note-2"]).toBe("delivered");
    });
    fake.end(ledger[0]?.ref ?? "");
    await until(() => {
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });
    expect(received()).toEqual(["note-1", "note-2"]);
    expect(rows("SELECT id FROM turns")).toHaveLength(1);

    // Lost start answer: delivered once, turn fails with the error.
    await agents.close();
    agents = await run(
      changed(() => ({
        startTurn: () => Promise.reject(new Error("Codex didn't answer.")),
      })),
    );
    agents.send(ASHA.id, note("note-3"));
    await until(() => {
      expect(agents.get(ASHA.id)).toMatchObject({
        status: "failed",
        result: "Codex didn't answer.",
      });
    });
    expect(states()["note-3"]).toBe("delivered");
  });
});

describe("a call to the host's tools", () => {
  it("goes under its agent's running turn, until a Stop closes it; what waits goes on after", async () => {
    const stopping = Promise.withResolvers<undefined>();
    agents = await run(
      changed((conversation) => ({
        stop: async (turn) => {
          await stopping.promise;
          await conversation.stop(turn);
        },
      })),
    );
    asha();
    fake.script.turn = "runs";
    agents.send(ASHA.id, note("note-1"));
    await running();
    const first = latestTurn(ASHA.id);
    expect(agents.place(ASHA.id, meta("call-1"))).toEqual({
      agent: ASHA.id,
      turn: first.id,
      ref: first.ref,
      conversation: 1,
      call: "call-1",
    });
    expect(agents.place(ASHA.id, {})).toBeUndefined();

    agents.send(ASHA.id, note("note-2", "queue"));
    const stopped = agents.stop(ASHA.id, "person");
    expect(agents.place(ASHA.id, meta("call-2"))).toBeUndefined();
    stopping.resolve(undefined);
    await stopped;
    expect(
      rows("SELECT status, reason FROM turns WHERE id = ?", first.id),
    ).toEqual([{ status: "stopped", reason: "person" }]);

    await running();
    expect(agents.place(ASHA.id, meta("call-3"))).toMatchObject({
      turn: latestTurn(ASHA.id).id,
    });
    expect(received()).toEqual(["note-1", "note-2"]);
  });
});

describe("a turn the provider began by itself", () => {
  it("is admitted once, with the steer it took, and its calls are placed in it", async () => {
    asha();
    fake.script.turn = "runs";
    agents.send(ASHA.id, note("note-1"));
    await running();
    const first = latestTurn(ASHA.id);

    fake.script.steer = "starts_next";
    agents.send(ASHA.id, note("note-2", "steer"));
    await until(() => {
      expect(states()["note-2"]).toBe("delivered");
    });

    const next = latestTurn(ASHA.id);
    expect(rows("SELECT id, status FROM turns ORDER BY rowid")).toEqual([
      { id: first.id, status: "done" },
      { id: next.id, status: "running" },
    ]);
    expect(rows("SELECT id, turn_id FROM queue ORDER BY position")).toEqual([
      { id: "note-1", turn_id: first.id },
      { id: "note-2", turn_id: next.id },
    ]);
    expect(agents.place(ASHA.id, meta("call-1"))).toMatchObject({
      turn: next.id,
    });
  });
});

describe("children and forget", () => {
  it("keeps a child within its parent's tools, and forget removes the subtree and closes conversations", async () => {
    const closed: string[] = [];
    agents = await run(
      changed((conversation) => ({
        close: async () => {
          closed.push(conversation.ref);
          await conversation.close();
        },
      })),
    );
    asha();
    expect(() =>
      agents.create({ ...READER, tools: ["get_records", "send_email"] }),
    ).toThrow("A child's tools are among its parent's.");
    agents.create(READER);
    agents.admit(READER.id);
    fake.script.picture = "ZmljdGlvbmFs";
    agents.send(READER.id, note("note-1"));
    await until(() => {
      expect(agents.get(READER.id)?.status).toBe("done");
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });

    await agents.forget([ASHA.id]);

    for (const table of ["agents", "turns", "items", "queue", "receipts"]) {
      expect(rows(`SELECT * FROM ${table}`)).toEqual([]);
    }
    expect(store.eventsAfter(0).map((event) => event.type)).toEqual([
      "agents.forgotten",
    ]);
    expect(closed.toSorted()).toEqual(
      ledger.map((entry) => entry.ref).toSorted(),
    );
    await agents.forget([ASHA.id]);
    expect(store.eventsAfter(0)).toHaveLength(1);
  });
});

describe("rulesVersion persistence and restart gate", () => {
  it("skips duplicate injection on unchanged restart, injects on A->B->A, does not confirm failed opens, and clears on compaction", async () => {
    let version = "vA:sandboxed";
    let failNextOpen = false;
    let emitEvent: ((event: ProviderEvent) => void) | undefined;
    const opens: {
      resume: string | undefined;
      injectInstructions: boolean | undefined;
    }[] = [];

    const trackingAdapter = (): ProviderAdapter => ({
      ...fake.adapter,
      open: async (options: OpenOptions) => {
        opens.push({
          resume: options.resume,
          injectInstructions: options.injectInstructions,
        });
        if (failNextOpen) {
          failNextOpen = false;
          throw new NotOpened("Temporary restart failure.");
        }
        emitEvent = options.onEvent;
        return fake.adapter.open(options);
      },
    });

    const versionedHost = (): Host => ({
      ...host(),
      opening: (_agent, kind) => {
        openings.push(kind);
        return Promise.resolve({
          instructions: `Rules ${version}`,
          rulesVersion: version,
          tools: { url: "http://127.0.0.1:9/mcp", key: "fictional-key" },
          ...(kind === "new" && { seed: "Seed." }),
        });
      },
    });

    // 1. Fresh conversation starts with vA and persists rules_version = vA.
    await agents.close();
    agents = await run(trackingAdapter(), versionedHost());
    asha();
    agents.send(ASHA.id, note("m-1"));
    await until(() => {
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });
    expect(opens).toEqual([
      { resume: undefined, injectInstructions: undefined },
    ]);
    expect(
      rows("SELECT rules_version FROM agents WHERE id = 'agent-asha'"),
    ).toEqual([{ rules_version: "vA:sandboxed" }]);

    // 2. Unchanged restart: resumes with injectInstructions: false.
    await agents.close();
    agents = await run(trackingAdapter(), versionedHost());
    agents.send(ASHA.id, note("m-2"));
    await until(() => {
      expect(agents.history(ASHA.id, { limit: 10 }).turns).toHaveLength(2);
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });
    expect(opens.at(-1)).toEqual({
      resume: expect.any(String) as string,
      injectInstructions: false,
    });

    // 3. Restart with rule change (A -> B), first open fails (e.g. lost ack
    // after provider appended B): rules_version clears to NULL before open so
    // an immediate revert back to A still re-injects A instead of trusting stale A.
    await agents.close();
    version = "vB:full";
    failNextOpen = true;
    agents = await run(trackingAdapter(), versionedHost());
    agents.send(ASHA.id, note("m-3"));
    await until(() => {
      expect(agents.input("m-3")?.held).toBe("open_failed");
    });
    expect(opens.at(-1)).toEqual({
      resume: expect.any(String) as string,
      injectInstructions: true,
    });
    // Prior confirmation was cleared durably before the attempted replacement.
    expect(
      rows("SELECT rules_version FROM agents WHERE id = 'agent-asha'"),
    ).toEqual([{ rules_version: null }]);

    // Reverting immediately to A after the failed B open must still inject A.
    version = "vA:sandboxed";
    agents.release(["m-3"]);
    await until(() => {
      expect(agents.history(ASHA.id, { limit: 10 }).turns).toHaveLength(3);
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });
    expect(opens.at(-1)).toEqual({
      resume: expect.any(String) as string,
      injectInstructions: true,
    });
    expect(
      rows("SELECT rules_version FROM agents WHERE id = 'agent-asha'"),
    ).toEqual([{ rules_version: "vA:sandboxed" }]);

    // 3b. Restart with rule change (A -> B) succeeding confirms vB.
    await agents.close();
    version = "vB:full";
    agents = await run(trackingAdapter(), versionedHost());
    agents.send(ASHA.id, note("m-3b"));
    await until(() => {
      expect(agents.history(ASHA.id, { limit: 10 }).turns).toHaveLength(4);
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });
    expect(opens.at(-1)).toEqual({
      resume: expect.any(String) as string,
      injectInstructions: true,
    });
    expect(
      rows("SELECT rules_version FROM agents WHERE id = 'agent-asha'"),
    ).toEqual([{ rules_version: "vB:full" }]);

    // 4. Restart reverting back to A (A -> B -> A): confirmed is vB !== vA, so injects vA.
    await agents.close();
    version = "vA:sandboxed";
    agents = await run(trackingAdapter(), versionedHost());
    agents.send(ASHA.id, note("m-4"));
    await until(() => {
      expect(agents.history(ASHA.id, { limit: 10 }).turns).toHaveLength(5);
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });
    expect(opens.at(-1)).toEqual({
      resume: expect.any(String) as string,
      injectInstructions: true,
    });
    expect(
      rows("SELECT rules_version FROM agents WHERE id = 'agent-asha'"),
    ).toEqual([{ rules_version: "vA:sandboxed" }]);

    // 5. Completed compaction step clears rules_version = NULL so next resume re-injects even when unchanged.
    fake.script.turn = "runs";
    agents.send(ASHA.id, note("m-5"));
    await until(() => {
      expect(agents.current(ASHA.id)?.status).toBe("running");
    });
    const runningTurn = agents.current(ASHA.id);
    const turnRef =
      runningTurn?.status === "running" ? runningTurn.ref : "turn-missing";
    emitEvent?.({
      type: "step",
      turn: turnRef,
      item: "compact-1",
      kind: "compaction",
      title: "Compacting",
      status: "done",
    });
    expect(
      rows("SELECT rules_version FROM agents WHERE id = 'agent-asha'"),
    ).toEqual([{ rules_version: null }]);
    const ref = rows(
      "SELECT provider_ref FROM agents WHERE id = 'agent-asha'",
    )[0]?.provider_ref as string;
    fake.end(ref);
    await until(() => {
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });

    // Next restart with unchanged vA sees NULL and re-injects.
    fake.script.turn = "answers";
    await agents.close();
    agents = await run(trackingAdapter(), versionedHost());
    agents.send(ASHA.id, note("m-6"));
    await until(() => {
      expect(agents.history(ASHA.id, { limit: 10 }).turns).toHaveLength(7);
      expect(agents.get(ASHA.id)?.status).toBe("done");
    });
    expect(opens.at(-1)).toEqual({
      resume: expect.any(String) as string,
      injectInstructions: true,
    });
    expect(
      rows("SELECT rules_version FROM agents WHERE id = 'agent-asha'"),
    ).toEqual([{ rules_version: "vA:sandboxed" }]);
  });
});
