import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, it } from "vitest";
import { turnScope } from "../../../tests/scope.ts";
import { readBrief } from "../briefs/briefs.ts";
import { transcripts } from "../chat/transcript.ts";
import { recordVersion } from "../record/read.ts";
import { databasePath, openWritable, type Store } from "../store/database.ts";
import { migrate, MIGRATIONS } from "../store/migrations.ts";
import { forAgent, rufiCaller } from "../tools/tools.ts";
import {
  applyHomeProposal,
  cancelHomeProposal,
  commitHomeLayout,
  getHomeLayout,
  homeLayouts,
  InvalidLayout,
  LayoutConflict,
  readHomeLayout,
  stageHomeProposal,
  undoHomeLayout,
} from "./layout.ts";

let store: Store;
const person = "asha";
const people =
  "INSERT INTO people (id, display_name) VALUES ('asha','Asha Fictional'), ('ravi','Ravi Fictional')";
const empty = { v: 1, blocks: [] } as const;
const save = {
  baseRevision: 0,
  requestId: "save",
  layout: empty,
  origin: "mac",
};
const stage = {
  turnId: "turn",
  callId: "first",
  baseRevision: 0,
  layout: empty,
};

beforeEach(async () => {
  store = openWritable(
    databasePath(await mkdtemp(join(tmpdir(), "rufi-focus-"))),
  );
  store.db.exec(`
    ${people};
    INSERT INTO chats (id, person_id, created_at) VALUES ('chat', 'asha', '2026-11-01');
    INSERT INTO turns (id, person_id, chat_id, agent_turn_id, model, status, started_at)
      VALUES ('turn', 'asha', 'chat', 'ref', 'test', 'running', '2026-11-01');
  `);
  return () => {
    store.close();
  };
});

it("upgrades an existing record from version 41 with no saved Focus choices", async () => {
  const path = databasePath(await mkdtemp(join(tmpdir(), "rufi-old-focus-")));
  const old = new DatabaseSync(path);
  for (const migration of MIGRATIONS.slice(0, 41)) old.exec(migration);
  old.exec(`${people}; PRAGMA user_version = 41`);
  old.close();
  migrate(path);
  const upgraded = openWritable(path);
  try {
    expect(await readHomeLayout(upgraded, person)).toMatchObject({
      revision: 0,
      pendingProposal: null,
    });
    expect(await commitHomeLayout(upgraded, person, save)).toMatchObject({
      revision: 1,
    });
  } finally {
    upgraded.close();
  }
});

it("orders edits, replays the original result and undoes only the current revision", async () => {
  const focus = homeLayouts(store);
  const events: unknown[] = [];
  focus.subscribe(person, (e) => events.push(e));
  focus.subscribe("ravi", () => events.push("wrong person"));
  const original = await getHomeLayout(focus, person);
  expect(original).toEqual({
    revision: 0,
    isDefault: true,
    canUndo: false,
    updatedAt: null,
    layout: {
      v: 1,
      blocks: [
        { kind: "doses" },
        { kind: "needs" },
        { kind: "upcoming" },
        { kind: "signal", metric: "sleep", when: "available" },
        { kind: "signal", metric: "steps", when: "available" },
      ],
    },
  });
  const first = await commitHomeLayout(focus, person, save);
  expect(first).toMatchObject({
    revision: 1,
    canUndo: true,
    isDefault: false,
    layout: empty,
  });
  await expect(
    commitHomeLayout(focus, person, { ...save, requestId: "stale" }),
  ).rejects.toMatchObject({ latest: first });
  const undo = { targetRevision: 1, requestId: "undo" };
  const second = await undoHomeLayout(focus, person, undo);
  expect(second).toMatchObject({
    revision: 2,
    isDefault: true,
    layout: original.layout,
  });
  expect(await commitHomeLayout(focus, person, save)).toEqual(first);
  expect(await undoHomeLayout(focus, person, undo)).toEqual(second);
  await expect(
    undoHomeLayout(focus, person, { ...undo, requestId: "late" }),
  ).rejects.toMatchObject({ latest: second });
  expect(events).toEqual(
    [1, 2].map((revision) => ({
      type: "home_layout",
      personId: person,
      revision,
    })),
  );
  expect(await getHomeLayout(store, "ravi")).toEqual(original);
});

it("stages a supported full preview from the main chat and supersedes it only on a valid correction", async () => {
  const tx = transcripts(store);
  const chat = await tx.chat(person);
  if (!chat) throw new Error("Missing chat");
  const log = () => undefined;
  const terminal = forAgent(() => ({ store, personId: person }), log);
  expect(terminal.specs.map((t) => t.name)).not.toContain("get_home");
  expect(terminal.specs.map((t) => t.name)).not.toContain("propose_home");
  const call = rufiCaller(store, tx, log)(turnScope(chat, "ref"));
  const read = await call("get_home", {}, "read");
  expect(JSON.parse(read.text)).toMatchObject({
    result: {
      revision: 0,
      catalog: { metrics: expect.arrayContaining(["steps"]) as unknown },
    },
  });
  const first = await call(
    "propose_home",
    { base_revision: 0, blocks: [] },
    "first",
  );
  expect(first.kept).toBe(true);
  const unsupported = await call(
    "propose_home",
    { base_revision: 0, blocks: [{ kind: "signal", metric: "water" }] },
    "bad",
  );
  expect(unsupported.ok).toBe(false);
  expect(JSON.parse(unsupported.text)).toMatchObject({
    error: expect.stringContaining("water") as unknown,
  });
  const earlier = await stageHomeProposal(store, person, stage);
  expect(earlier.state).toBe("pending");
  const steps = {
    kind: "signal",
    metric: "steps",
    size: "wide",
    when: "available",
  };
  const blocks = [
    steps,
    { kind: "doses" },
    { kind: "signal", metric: "weight" },
  ];
  const next = await call(
    "propose_home",
    { base_revision: 0, blocks, summary: "Reorder Focus" },
    "next",
  );
  const view = await readHomeLayout(store, person);
  const cards = async () =>
    (await tx.page(chat)).entries
      .filter((e) => e.kind === "home_proposal")
      .map((e) => e.proposal);
  expect(await cards()).toMatchObject([
    { state: "superseded" },
    view.pendingProposal,
  ]);
  const live = homeLayouts(store, tx.editHome);
  if (!view.pendingProposal) throw new Error("Missing preview");
  const id = view.pendingProposal.id;
  const changes: unknown[] = [];
  const stop = tx.subscribe(chat.id, (change) =>
    changes.push(...change.entries),
  );
  await applyHomeProposal(live, person, id, { requestId: "accept" });
  stop();
  expect(changes).toMatchObject([
    {
      kind: "home_proposal",
      proposal: { id, state: "applied", appliedRevision: 1 },
    },
  ]);
  expect((await cards()).at(-1)?.state).toBe("applied");
  expect(view.revision).toBe(0);
  expect(view.pendingProposal.diffSummary).toMatchObject({
    added: [blocks[2]],
    removed: expect.arrayContaining([
      { kind: "needs" },
      { kind: "upcoming" },
      { kind: "signal", metric: "sleep", when: "available" },
    ]) as unknown,
    moved: [steps, { kind: "doses" }],
    resized: [steps],
  });
  expect(JSON.parse(next.text)).toMatchObject({
    result: {
      proposal_id: view.pendingProposal.id,
      base_revision: 0,
      blocks,
      diff_summary: view.pendingProposal.diffSummary,
    },
  });
  expect((await stageHomeProposal(store, person, stage)).state).toBe(
    "superseded",
  );
  await expect(
    applyHomeProposal(store, person, earlier.id, { requestId: "old" }),
  ).rejects.toThrow(LayoutConflict);
});

it("applies exactly the stored preview atomically and keeps the visit brief current", async () => {
  store.db.exec(`
    INSERT INTO transcript_entries (id, person_id, chat_id, seq, kind, text, revision, created_at, updated_at)
      VALUES ('brief','asha','chat',1,'brief','Visit brief',1,'2026-11-01','2026-11-01');
    INSERT INTO briefs (id, person_id, chat_id, call_id, markdown, record_version, cited, created_at)
      VALUES ('brief','asha','chat','brief-call','Visit brief',0,'[]','2026-11-01');
  `);
  const pending = await stageHomeProposal(store, person, stage);
  const apply = () =>
    applyHomeProposal(store, person, pending.id, { requestId: "apply" });
  store.db.exec(
    "CREATE TEMP TRIGGER fail_apply BEFORE UPDATE ON home_layout_proposals BEGIN SELECT RAISE(ABORT, 'failed apply'); END;",
  );
  await expect(apply()).rejects.toThrow("failed apply");
  expect(await readHomeLayout(store, person)).toMatchObject({
    revision: 0,
    pendingProposal: pending,
  });
  store.db.exec("DROP TRIGGER fail_apply");
  const applied = await apply();
  expect(applied).toMatchObject({ revision: 1, layout: pending.layout });
  expect(await apply()).toEqual(applied);
  expect(await stageHomeProposal(store, person, stage)).toMatchObject({
    state: "applied",
    appliedRevision: 1,
  });
  await expect(
    applyHomeProposal(store, person, pending.id, { requestId: "another" }),
  ).rejects.toThrow(LayoutConflict);
  await undoHomeLayout(store, person, { targetRevision: 1, requestId: "undo" });
  expect(await recordVersion(store.query, person)).toBe(0);
  expect(await readBrief(store.query, person, "brief")).toMatchObject({
    changedSince: false,
  });
});

it("rejects duplicate tiles and never applies a cancelled or out-of-date preview", async () => {
  const signal = { kind: "signal", metric: "sleep" };
  await expect(
    commitHomeLayout(store, person, {
      ...save,
      layout: { v: 1, blocks: [signal, { ...signal, size: "wide" }] },
    }),
  ).rejects.toThrow(InvalidLayout);
  const first = await stageHomeProposal(store, person, stage);
  await cancelHomeProposal(store, person, first.id);
  const apply = (id: string) =>
    applyHomeProposal(store, person, id, { requestId: "apply" });
  await expect(apply(first.id)).rejects.toThrow(LayoutConflict);
  const second = await stageHomeProposal(store, person, {
    ...stage,
    callId: "second",
  });
  await commitHomeLayout(store, person, save);
  await expect(apply(second.id)).rejects.toThrow(LayoutConflict);
  expect((await readHomeLayout(store, person)).pendingProposal).toBeNull();
});

it("keeps custom widgets and hidden signal settings through proposals and undo", async () => {
  const layout = {
    v: 1,
    blocks: [
      { kind: "widget", widgetId: "morning-brief", style: "visual" },
      {
        kind: "signal",
        metric: "sleep",
        when: "available",
        size: "wide",
        style: "minimal",
      },
      {
        kind: "widget",
        widgetId: "person-specific:42",
        size: "large",
        style: "minimal",
      },
      { kind: "doses", size: "large", style: "visual" },
    ],
  } as const;
  await commitHomeLayout(store, person, { ...save, layout });
  const changed = {
    ...layout,
    blocks: layout.blocks.map((b) => ({
      ...b,
      style: "minimal" as const,
      ...(b.kind === "doses" && { size: "wide" as const }),
    })),
  };
  const preview = await stageHomeProposal(store, person, {
    ...stage,
    baseRevision: 1,
    layout: changed,
  });
  expect(preview.diffSummary.resized).toEqual([changed.blocks[3]]);
  expect(preview.diffSummary.styleChanged).toEqual([
    changed.blocks[0],
    changed.blocks[3],
  ]);
  expect(preview.diffSummary.moved).toEqual([]);
  await applyHomeProposal(store, person, preview.id, { requestId: "apply" });
  expect((await readHomeLayout(store, person)).layout).toEqual(changed);
  expect(
    (
      await undoHomeLayout(store, person, {
        requestId: "undo",
        targetRevision: 2,
      })
    ).layout,
  ).toEqual(layout);
  await expect(
    commitHomeLayout(store, person, {
      ...save,
      baseRevision: 3,
      requestId: "duplicate",
      layout: {
        v: 1,
        blocks: [...layout.blocks, { ...layout.blocks[2], style: "visual" }],
      },
    }),
  ).rejects.toThrow(InvalidLayout);
});

it("rejects unsupported Focus sizes before saving", async () => {
  for (const block of [
    { kind: "signal", metric: "sleep", size: "large" },
    { kind: "widget", widgetId: "signals", size: "compact" },
    { kind: "doses", size: "compact" },
    { kind: "needs", size: "wide" },
  ] as const) {
    await expect(
      commitHomeLayout(store, person, {
        ...save,
        layout: { v: 1, blocks: [block] },
      }),
    ).rejects.toThrow(InvalidLayout);
  }
});
