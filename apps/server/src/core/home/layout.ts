import {
  DEFAULT_HOME_LAYOUT as initial,
  HomeBlock,
  HomeLayoutProposal,
  type HomeLayoutEvent,
  type HomeLayoutState,
  type HomeLayoutV1,
  type SaveHomeLayout,
  type UndoHomeLayout,
} from "@rufi/contracts/home";
import { Result, Schema } from "effect";
import type { Kysely, Transaction } from "kysely";
import { v7 as uuid } from "uuid";
import type { Store } from "../store/database.ts";
import type { Tables } from "../store/tables.ts";

type Db = Kysely<Tables>;
type Save = typeof SaveHomeLayout.Type;
type Undo = typeof UndoHomeLayout.Type;
type Listener = (event: HomeLayoutEvent) => void;
type EditTransaction = <T>(
  personId: string,
  run: (query: Transaction<Tables>) => Promise<T>,
) => Promise<T>;
type HomeStore = Pick<Store, "query"> & {
  edit?: EditTransaction;
  changed?: (personId: string, revision: number) => void;
};

/** One publisher on the writer, shared by the chat and both listeners. */
export function homeLayouts(store: Store, edit?: EditTransaction) {
  const listeners = new Map<string, Set<Listener>>();
  return {
    query: store.query,
    ...(edit && { edit }),
    changed: (personId: string, revision: number) => {
      for (const listener of listeners.get(personId) ?? []) {
        listener({ type: "home_layout", personId, revision });
      }
    },
    subscribe(personId: string, listener: Listener) {
      const set = listeners.get(personId) ?? new Set();
      set.add(listener);
      listeners.set(personId, set);
      return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(personId);
      };
    },
  };
}

export class InvalidLayout extends Error {}
export class MissingProposal extends Error {}
export class LayoutConflict extends Error {
  readonly latest: HomeLayoutState;
  constructor(latest: HomeLayoutState) {
    super("Focus changed. Read it again before making changes.");
    this.latest = latest;
  }
}

const key = (block: HomeBlock) =>
  block.kind === "signal"
    ? `signal:${block.metric}`
    : block.kind === "widget"
      ? `widget:${block.widgetId}`
      : block.kind;
const decodeBlock = Schema.decodeUnknownResult(HomeBlock, {
  onExcessProperty: "error",
});

function validate(layout: Save["layout"]): HomeLayoutV1 {
  const seen = new Set<string>();
  const blocks = layout.blocks.map((input) => {
    const parsed = decodeBlock(input);
    if (Result.isFailure(parsed)) {
      const item =
        input.kind === "signal"
          ? (input.metric ?? "missing metric")
          : input.kind;
      throw new InvalidLayout(
        `Focus doesn't support "${item}" with these settings.`,
      );
    }
    const id = key(parsed.success);
    if (seen.has(id))
      throw new InvalidLayout(`Focus can show "${id}" only once.`);
    seen.add(id);
    return parsed.success;
  });
  return { v: 1, blocks };
}

const size = (block: HomeBlock) =>
  block.kind === "signal" ? (block.size ?? "compact") : undefined;
const when = (block: HomeBlock) =>
  block.kind === "signal" ? (block.when ?? "always") : undefined;
const style = (block: HomeBlock) =>
  block.kind === "widget"
    ? (block.style ?? "visual")
    : block.kind === "signal" || block.kind === "doses"
      ? (block.style ?? "standard")
      : undefined;
function diff(
  before: HomeLayoutV1,
  after: HomeLayoutV1,
): HomeLayoutProposal["diffSummary"] {
  const previous = new Map(before.blocks.map((b) => [key(b), b]));
  const next = new Set(after.blocks.map(key));
  // Adding or hiding a tile alone doesn't reorder the surviving tiles.
  const kept = [...previous.keys()].filter((id) => next.has(id));
  const shared = after.blocks.filter((b) => previous.has(key(b)));
  const changed = (field: (block: HomeBlock) => string | undefined) =>
    shared.filter((b) => {
      const old = previous.get(key(b));
      return old && field(old) !== field(b);
    });
  return {
    added: after.blocks.filter((b) => !previous.has(key(b))),
    removed: before.blocks.filter((b) => !next.has(key(b))),
    moved: shared.filter((b, i) => key(b) !== kept[i]),
    styleChanged: changed(style),
    resized: changed(size),
    visibilityChanged: changed(when),
  };
}

function state(row?: Tables["home_layouts"]): HomeLayoutState {
  const layout = row ? (JSON.parse(row.layout) as HomeLayoutV1) : initial;
  const isDefault =
    layout.blocks.length === initial.blocks.length &&
    layout.blocks.every((block, i) => {
      const other = initial.blocks[i];
      return (
        other &&
        key(block) === key(other) &&
        size(block) === size(other) &&
        style(block) === style(other) &&
        when(block) === when(other)
      );
    });
  return {
    revision: row?.revision ?? 0,
    layout,
    isDefault,
    canUndo: !!row,
    updatedAt: row?.created_at ?? null,
  };
}

const layouts = (db: Db, personId: string) =>
  db.selectFrom("home_layouts").selectAll().where("person_id", "=", personId);
const proposals = (db: Db, personId: string) =>
  db
    .selectFrom("home_layout_proposals")
    .selectAll()
    .where("person_id", "=", personId);

export async function getHomeLayout(store: HomeStore, personId: string) {
  return state(
    await layouts(store.query, personId)
      .orderBy("revision", "desc")
      .limit(1)
      .executeTakeFirst(),
  );
}

export function proposal(row: Tables["home_layout_proposals"]) {
  return Schema.decodeUnknownSync(HomeLayoutProposal)({
    id: row.id,
    baseRevision: row.base_revision,
    layout: JSON.parse(row.layout) as unknown,
    diffSummary: JSON.parse(row.summary) as unknown,
    state: row.state,
    appliedRevision: row.applied_revision,
  });
}

export function readHomeLayout(store: HomeStore, personId: string) {
  return store.query.transaction().execute(async (query) => {
    const current = await getHomeLayout({ query }, personId);
    const pending = await proposals(query, personId)
      .where("state", "=", "pending")
      .executeTakeFirst();
    return { ...current, pendingProposal: pending ? proposal(pending) : null };
  });
}

const supersede = (db: Db, personId: string, at: string) =>
  db
    .updateTable("home_layout_proposals")
    .set({ state: "superseded", resolved_at: at })
    .where("person_id", "=", personId)
    .where("state", "=", "pending")
    .execute();

type Stage = Pick<Save, "baseRevision" | "layout"> & {
  turnId: string;
  callId: string;
  summary?: string;
};
export async function stageHomeProposal(
  store: HomeStore,
  personId: string,
  input: Stage,
) {
  const stage = async (query: Db) => {
    const earlier = await proposals(query, personId)
      .where("call_id", "=", input.callId)
      .executeTakeFirst();
    if (earlier) return proposal(earlier);
    const current = await getHomeLayout({ query }, personId);
    if (input.baseRevision !== current.revision)
      throw new LayoutConflict(current);
    const layout = validate(input.layout);
    const at = new Date().toISOString();
    await supersede(query, personId, at);
    const row = await query
      .insertInto("home_layout_proposals")
      .values({
        id: uuid(),
        person_id: personId,
        turn_id: input.turnId,
        call_id: input.callId,
        base_revision: current.revision,
        layout: JSON.stringify(layout),
        summary: JSON.stringify(diff(current.layout, layout)),
        state: "pending",
        applied_revision: null,
        created_at: at,
        resolved_at: null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return proposal(row);
  };
  // The chat stages inside the transaction that keeps its tool call.
  if (store.query.isTransaction) return stage(store.query);
  const result = await store.query.transaction().execute(stage);
  if (result.state === "pending")
    store.changed?.(personId, result.baseRevision);
  return result;
}

async function owned(db: Db, personId: string, id: string) {
  const row = await proposals(db, personId)
    .where("id", "=", id)
    .executeTakeFirst();
  if (!row) throw new MissingProposal();
  return proposal(row);
}

function transaction<T>(
  store: HomeStore,
  personId: string,
  run: (query: Transaction<Tables>) => Promise<T>,
) {
  return store.edit
    ? store.edit(personId, run)
    : store.query.transaction().execute(run);
}

export async function cancelHomeProposal(
  store: HomeStore,
  personId: string,
  id: string,
) {
  const { result, fresh } = await transaction(
    store,
    personId,
    async (query) => {
      const pending = await owned(query, personId, id);
      if (pending.state === "cancelled")
        return { result: pending, fresh: false };
      const current = await getHomeLayout({ query }, personId);
      if (
        pending.state !== "pending" ||
        pending.baseRevision !== current.revision
      )
        throw new LayoutConflict(current);
      const updated = await query
        .updateTable("home_layout_proposals")
        .set({ state: "cancelled", resolved_at: new Date().toISOString() })
        .where("person_id", "=", personId)
        .where("id", "=", id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return { result: proposal(updated), fresh: true };
    },
  );
  if (fresh) store.changed?.(personId, result.baseRevision);
  return result;
}

type Edit =
  | (Save & { origin: string })
  | Undo
  | { proposalId: string; requestId: string };

async function append(store: HomeStore, personId: string, edit: Edit) {
  const { result, fresh } = await transaction(
    store,
    personId,
    async (query) => {
      const input =
        "proposalId" in edit
          ? await owned(query, personId, edit.proposalId)
          : edit;
      const preview = "state" in input ? input : undefined;
      const base =
        "targetRevision" in input ? input.targetRevision : input.baseRevision;
      const current = await getHomeLayout({ query }, personId);
      const origin =
        "origin" in edit ? edit.origin : preview ? "proposal" : "undo";
      const earlier = await layouts(query, personId)
        .where("request_id", "=", edit.requestId)
        .executeTakeFirst();
      if (earlier) {
        if (
          earlier.revision !== base + 1 ||
          earlier.origin !== origin ||
          (preview && preview.appliedRevision !== earlier.revision) ||
          ("layout" in edit &&
            JSON.stringify(validate(edit.layout)) !== earlier.layout)
        )
          throw new LayoutConflict(current);
        return { result: state(earlier), fresh: false };
      }
      if (base !== current.revision || (preview && preview.state !== "pending"))
        throw new LayoutConflict(current);
      let layout: HomeLayoutV1;
      if ("layout" in edit) layout = validate(edit.layout);
      else if (preview) layout = preview.layout;
      else {
        if (!current.canUndo) throw new LayoutConflict(current);
        layout =
          base === 1
            ? initial
            : state(
                await layouts(query, personId)
                  .where("revision", "=", base - 1)
                  .executeTakeFirstOrThrow(),
              ).layout;
      }
      const at = new Date().toISOString();
      const row = await query
        .insertInto("home_layouts")
        .values({
          person_id: personId,
          revision: base + 1,
          request_id: edit.requestId,
          origin,
          layout: JSON.stringify(layout),
          created_at: at,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      if (preview) {
        await query
          .updateTable("home_layout_proposals")
          .set({
            state: "applied",
            applied_revision: row.revision,
            resolved_at: at,
          })
          .where("person_id", "=", personId)
          .where("id", "=", preview.id)
          .execute();
      } else await supersede(query, personId, at);
      return { result: state(row), fresh: true };
    },
  );
  if (fresh) store.changed?.(personId, result.revision);
  return result;
}

export const commitHomeLayout = (
  store: HomeStore,
  personId: string,
  edit: Save & { origin: string },
) => append(store, personId, edit);
export const undoHomeLayout = (
  store: HomeStore,
  personId: string,
  edit: Undo,
) => append(store, personId, edit);
export const applyHomeProposal = (
  store: HomeStore,
  personId: string,
  proposalId: string,
  { requestId }: { requestId: string },
) => append(store, personId, { proposalId, requestId });
