// The agent database on a real SQLite file: a change and its events commit
// together, and a newer file isn't touched.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  NewerAgentStore,
  openAgentStore,
  type AgentStore,
  type Change,
} from "../src/store.ts";

let folder: string;
let path: string;
const opened: AgentStore[] = [];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "rufi-agents-"));
  path = join(folder, "agents.sqlite");
});

afterEach(async () => {
  for (const store of opened.splice(0)) store.close();
  await rm(folder, { recursive: true, force: true });
});

const open = () => {
  const store = openAgentStore(path);
  opened.push(store);
  return store;
};

const NOW = "2026-10-30T09:00:00.000Z";

function addRoot({ db, event }: Change, id: string): void {
  db.prepare(
    `INSERT INTO agents (id, root_id, title, provider, model, effort, tools, cwd, created_at, updated_at)
     VALUES (?, ?, 'Rufi AI', 'fake', 'fake-model', 'medium', '[]', '/fictional/ai', ?, ?)`,
  ).run(id, id, NOW, NOW);
  event("agent.created", id, { title: "Rufi AI" });
}

const agents = (store: AgentStore) =>
  store.db
    .prepare("SELECT id FROM agents ORDER BY id")
    .all()
    .map((row) => row["id"]);

describe("a change", () => {
  it("commits with its events, or none of it does", () => {
    const store = open();

    store.change((change) => {
      addRoot(change, "agent-asha");
    });
    expect(() =>
      store.change((change) => {
        addRoot(change, "agent-ravi");
        throw new Error("The provider said no.");
      }),
    ).toThrow("The provider said no.");
    expect(() => {
      store.change(({ db }) => {
        db.exec(
          "UPDATE agents SET title = 'Reading report.pdf' WHERE id = 'agent-asha'",
        );
      });
    }).toThrow("A change must record its event.");

    expect(agents(store)).toEqual(["agent-asha"]);
    expect(store.eventsAfter(0)).toEqual([
      {
        number: 1,
        type: "agent.created",
        agent: "agent-asha",
        payload: { title: "Rufi AI" },
        at: expect.any(String) as string,
      },
    ]);
    expect(store.db.prepare("SELECT title FROM agents").get()?.["title"]).toBe(
      "Rufi AI",
    );
  });

  it("tells listeners once it has committed, never for one that rolled back", async () => {
    const store = open();
    const heard: { number: number; agents: unknown[] }[] = [];
    store.onCommit((number) => {
      heard.push({ number, agents: agents(store) });
    });

    store.change((change) => {
      addRoot(change, "agent-asha");
      addRoot(change, "agent-ravi");
    });
    expect(heard).toEqual([]);
    expect(() =>
      store.change((change) => {
        addRoot(change, "agent-meena");
        throw new Error("Stopped.");
      }),
    ).toThrow("Stopped.");
    await Promise.resolve();

    expect(heard).toEqual([
      { number: 2, agents: ["agent-asha", "agent-ravi"] },
    ]);
  });
});

describe("the file", () => {
  it("from a newer version isn't opened, and is left as it was", () => {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA user_version = 99");
    db.close();

    expect(() => open()).toThrow(NewerAgentStore);

    const after = new DatabaseSync(path, { readOnly: true });
    expect(after.prepare("PRAGMA user_version").get()).toEqual({
      user_version: 99,
    });
    expect(
      after.prepare("SELECT count(*) AS n FROM sqlite_schema").get(),
    ).toEqual({ n: 0 });
    after.close();
  });
});
