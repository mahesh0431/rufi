// The chat's transcript as the screens hold it: the latest page and the older
// pages loaded since, and how each line of the live stream and each older
// page change it, and what it shows in order. Each entry and turn keeps the
// chat's revision it was read at, so a read that comes late never replaces a
// newer one.
import type {
  Chat,
  Entry,
  Page,
  Queue,
  QueueItem,
  ReplyFlow,
  StreamLine,
  Turn,
} from "@rufi/contracts";
import { dayOf } from "./dates.ts";
import {
  finishedBlocks,
  hasTrailingVisualBlock,
  hasVisibleWords,
} from "./reply-flow.ts";
import { friendlyStep, isInternalPlumbing } from "./step-words.ts";
import { latestHeading } from "./thinking.ts";

export interface Transcript {
  /** Last revision received on the live stream (never advanced by older pages). */
  streamRevision: number;
  chat: Chat | null;
  entries: Readonly<Record<string, Entry>>;
  /** Entry ids in transcript order. */
  order: readonly string[];
  turns: Readonly<Record<string, Turn>>;
  /** The chat's revision each entry and turn was read at, by id. */
  seen: Readonly<Record<string, number>>;
  /** The next older page holds the entries before this seq; null: none. */
  before: number | null;
  /**
   * One more with each snapshot (opening, a reconnect): an older page read
   * for an earlier one is dropped.
   */
  window: number;
}

export const emptyTranscript: Transcript = {
  streamRevision: 0,
  chat: null,
  entries: {},
  order: [],
  turns: {},
  seen: {},
  before: null,
  window: 0,
};

/**
 * A stream line applied to the transcript. A snapshot replaces it with the
 * latest page; an update replaces entries and turns by id; a delta appends
 * streamed reply text to an existing entry. Entries it doesn't change stay
 * the same objects, and the order stays the same array unless an entry was
 * added.
 */
export function apply(state: Transcript, line: StreamLine): Transcript {
  if (line.type === "snapshot") {
    return {
      streamRevision: line.revision,
      chat: line.chat,
      entries: byId(line.entries),
      order: inOrder(line.entries),
      turns: byId(line.turns),
      seen: seenAt([...line.entries, ...line.turns], line.revision),
      before: line.before,
      window: state.window + 1,
    };
  }
  if (line.type === "caught_up") {
    const streamRevision = Math.max(state.streamRevision, line.revision);
    return streamRevision === state.streamRevision
      ? state
      : { ...state, streamRevision };
  }
  if (line.type === "delta") {
    const streamRevision = Math.max(state.streamRevision, line.revision);
    const existing = state.entries[line.entryId];
    if (!existing || (state.seen[line.entryId] ?? -1) >= line.revision) {
      return streamRevision === state.streamRevision
        ? state
        : { ...state, streamRevision };
    }
    const updated: Entry = {
      ...existing,
      text: existing.text + line.text,
      updatedAt: line.updatedAt,
      ...(line.status !== undefined && { status: line.status }),
    };
    return {
      ...state,
      streamRevision,
      entries: { ...state.entries, [line.entryId]: updated },
      seen: { ...state.seen, [line.entryId]: line.revision },
    };
  }
  if (line.type !== "update") return state;
  const merged = merge(state, line.entries, line.turns, line.revision);
  const streamRevision = Math.max(merged.streamRevision, line.revision);
  const next =
    streamRevision === merged.streamRevision
      ? merged
      : { ...merged, streamRevision };
  return line.chat ? { ...next, chat: line.chat } : next;
}

/**
 * An older page, asked for in `window`: what it holds is added, unless a
 * newer read already shows it. Never advances `streamRevision`, so a reconnect
 * still replays live changes newer than the last stream event.
 */
export function addOlder(
  state: Transcript,
  page: Page,
  window: number,
): Transcript {
  if (window !== state.window) return state;
  return {
    ...merge(state, page.entries, page.turns, page.revision),
    before: page.before,
  };
}

function merge(
  state: Transcript,
  entries: readonly Entry[],
  turns: readonly Turn[],
  revision: number,
): Transcript {
  const fresh = <T extends { id: string }>(items: readonly T[]) =>
    items.filter((item) => (state.seen[item.id] ?? -1) <= revision);
  const newEntries = fresh(entries);
  const newTurns = fresh(turns);
  if (newEntries.length === 0 && newTurns.length === 0) return state;
  const all = { ...state.entries, ...byId(newEntries) };
  const added = newEntries.some((entry) => !(entry.id in state.entries));
  return {
    ...state,
    entries: all,
    order: added ? inOrder(Object.values(all)) : state.order,
    turns: { ...state.turns, ...byId(newTurns) },
    seen: { ...state.seen, ...seenAt([...newEntries, ...newTurns], revision) },
  };
}

const byId = <T extends { id: string }>(items: readonly T[]) =>
  Object.fromEntries(items.map((item) => [item.id, item]));
const seenAt = (items: readonly { id: string }[], revision: number) =>
  Object.fromEntries(items.map((item) => [item.id, revision]));
const inOrder = (entries: readonly Entry[]) =>
  [...entries].sort((a, b) => a.seq - b.seq).map((entry) => entry.id);

/** Whether a reply is running in the chat. */
export const isRunning = (state: Transcript) =>
  Object.values(state.turns).some((turn) => turn.status === "running");

/**
 * What the AI is doing for you, from the moment you send until the reply
 * ends: a reply running, or one starting (your send on its way, or a
 * message Rufi is giving to the AI, which isn't held). Null: nothing. A
 * running reply comes first, so a message you queue meanwhile is its.
 */
export type Working =
  | { kind: "turn"; id: string; startedAt: string }
  | { kind: "starting" }
  | null;

export function workingOf(
  state: Pick<Transcript, "turns"> & { queue: Queue },
  sending: boolean,
): Working {
  const turn = Object.values(state.turns).find(
    (one) => one.status === "running",
  );
  if (turn) return { kind: "turn", id: turn.id, startedAt: turn.startedAt };
  return sending || state.queue.items.some((item) => item.held === null)
    ? { kind: "starting" }
    : null;
}

/**
 * Your messages Rufi is giving to the AI now, which show as sent, not as
 * waiting: one being handed over, or, when no reply runs, the first that
 * waits free. Not one the chat shows already.
 */
export function goingNow(
  state: Pick<Transcript, "turns" | "entries"> & { queue: Queue },
): QueueItem[] {
  const idle = !Object.values(state.turns).some(
    (turn) => turn.status === "running",
  );
  const first = state.queue.items.find(
    (item) => item.state === "waiting" && item.held === null,
  );
  return state.queue.items.filter(
    (item) =>
      item.origin === "person" &&
      item.held === null &&
      !(item.id in state.entries) &&
      (item.state === "handing_over" || (idle && item === first)),
  );
}

/** When the working status shown now started: for a reply, or "starting". */
export interface Clock {
  key: string;
  since: string;
}

/**
 * The working status's clock, from the one before: it counts on while the
 * same reply runs; a reply that follows its own start keeps the start's
 * time, so the timer never goes back; a reply or start after another
 * reply counts from its own start. After a reload it starts from what the
 * server says: the reply's start, or now.
 */
export function clockOf(
  before: Clock | null,
  working: Working,
  now: string,
): Clock | null {
  if (working === null) return null;
  const key = working.kind === "turn" ? working.id : "starting";
  if (before?.key === key) return before;
  if (working.kind === "starting") return { key, since: now };
  return {
    key,
    since:
      before?.key === "starting" && before.since < working.startedAt
        ? before.since
        : working.startedAt,
  };
}

/**
 * The reply ran on another model or effort than the reply before it in the
 * chat. A reply from before replies kept their effort says only a new model.
 */
const modelChanged = ({ model, effort, before }: Turn) =>
  before !== null &&
  (before.model !== model ||
    (before.effort !== null && effort !== null && before.effort !== effort));

/** A reply that ended without completing says how. */
const cut = (turn: Turn) =>
  turn.status !== "running" && turn.status !== "completed";

/**
 * Whether an entry is part of its reply's Activity: the AI's thinking, its
 * notes and its steps; not a compaction (a quiet line of its own) or a
 * picture the reply shows.
 */
const inActivity = (entry: Entry) =>
  entry.kind === "reasoning" ||
  (entry.kind === "activity" &&
    entry.activity !== "compaction" &&
    !(
      entry.activity === "picture" &&
      entry.status === "done" &&
      entry.detail !== null
    ));

/**
 * An Activity line shows: thinking with a summary, and any other step except
 * internal read-only tool-schema or skill-file plumbing reads.
 */
const shows = (entry: Entry) =>
  entry.kind === "reasoning"
    ? entry.text.trim() !== ""
    : !isInternalPlumbing(entry);

/**
 * Chronological order for entries within a turn: `createdAt` first (so steps
 * with fractional server `seq` values still sort after the text that preceded
 * them), breaking ties by `seq`.
 */
const compareChrono = (a: Entry, b: Entry): number =>
  a.createdAt < b.createdAt
    ? -1
    : a.createdAt > b.createdAt
      ? 1
      : a.seq - b.seq;

/**
 * Intermediate replies in a turn that fold into its Activity: any `reply`
 * followed chronologically in the same turn by a visible Activity step or
 * another `reply`. Preserves replies immediately preceding a `question` card
 * and ignores hidden plumbing / blank reasoning entries.
 */
export function foldedReplies(
  state: Pick<Transcript, "order" | "entries" | "turns">,
): Set<string> {
  const byTurn = new Map<string, Entry[]>();
  for (const id of state.order) {
    const entry = state.entries[id];
    if (!entry?.turnId || !(entry.turnId in state.turns)) continue;
    const list = byTurn.get(entry.turnId);
    if (list) list.push(entry);
    else byTurn.set(entry.turnId, [entry]);
  }
  const folded = new Set<string>();
  for (const [turnId, entries] of byTurn.entries()) {
    const running = state.turns[turnId]?.status === "running";
    entries.sort(compareChrono);
    let seenLaterReply = false;
    let seenLaterStep = false;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (!entry) continue;
      if (entry.kind === "question") {
        // The server promotes text immediately before a question into a reply
        // so the reader keeps its context while answering the card.
        seenLaterReply = false;
        seenLaterStep = false;
        continue;
      }
      if (entry.kind === "reply") {
        // Never fold the final reply of a completed turn; while running, a
        // reply followed by a visible step folds until either a newer reply
        // arrives or the turn finishes without one.
        if (seenLaterReply || (running && seenLaterStep)) {
          folded.add(entry.id);
        }
        seenLaterReply = true;
      } else if (inActivity(entry) && shows(entry)) {
        seenLaterStep = true;
      }
    }
  }
  return folded;
}

/** Whether an entry belongs inside its turn's Activity (including folded replies). */
function inTurnActivity(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  entry: Entry,
  folded?: ReadonlySet<string>,
): boolean {
  return inActivity(entry) || (folded ?? foldedReplies(state)).has(entry.id);
}

/** Visible Activity entry ids for a turn, in chronological order. */
export function activityIds(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  turnId: string,
): string[] {
  const folded = foldedReplies(state);
  const items: Entry[] = [];
  for (const id of state.order) {
    const entry = state.entries[id];
    if (
      entry?.turnId === turnId &&
      inTurnActivity(state, entry, folded) &&
      shows(entry)
    ) {
      items.push(entry);
    }
  }
  items.sort(compareChrono);
  return items.map((entry) => entry.id);
}

/**
 * What the transcript shows, in order, each as a key: "d:" a day's line
 * before an entry, "m:" the model or effort changed for a turn, "k:" a compaction
 * running, "c:" a compaction completed, "e:" an entry, "s:" a turn's
 * Activity, "x:" how a turn ended. A turn's Activity stays above its reply:
 * at its first step, before its reply while running or when its steps are
 * gone, or after its last entry before it has a step or reply. Keys, so the
 * list draws again only when what it shows changes.
 */
export function lines(state: Transcript): string[] {
  const { order, entries } = state;
  const folded = foldedReplies(state);
  const first = new Map<string, string>();
  const last = new Map<string, string>();
  const firstActivityAnchor = new Map<string, string>();
  const hasStep = new Set<string>();
  for (const id of order) {
    const entry = entries[id];
    if (!entry?.turnId) continue;
    if (!first.has(entry.turnId)) first.set(entry.turnId, id);
    last.set(entry.turnId, id);
    const partOfActivity = inTurnActivity(state, entry, folded);
    if (partOfActivity && shows(entry)) hasStep.add(entry.turnId);
    if (
      (partOfActivity || entry.kind === "reply") &&
      !firstActivityAnchor.has(entry.turnId)
    ) {
      firstActivityAnchor.set(entry.turnId, id);
    }
  }
  /** Lines before an entry, and after one ("": before them all). */
  const before = new Map<string, string[]>();
  const after = new Map<string, string[]>();
  const add = (to: Map<string, string[]>, at: string, line: string) => {
    to.set(at, [...(to.get(at) ?? []), line]);
  };
  const turns = Object.values(state.turns).toSorted((a, b) =>
    a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0,
  );
  for (const turn of turns) {
    const opens = first.get(turn.id);
    const closes = last.get(turn.id);
    if (opens === undefined || closes === undefined) {
      // Nothing of it was stored: its lines go where it started.
      const at =
        order.findLast(
          (id) => (entries[id]?.createdAt ?? "") <= turn.startedAt,
        ) ?? "";
      if (modelChanged(turn)) add(after, at, `m:${turn.id}`);
      if (turn.status === "running") add(after, at, `s:${turn.id}`);
      if (cut(turn)) add(after, at, `x:${turn.id}`);
      continue;
    }
    if (modelChanged(turn)) add(before, opens, `m:${turn.id}`);
    const anchor = firstActivityAnchor.get(turn.id);
    if (anchor !== undefined) {
      if (
        hasStep.has(turn.id) ||
        turn.status === "running" ||
        turn.stepsGone === true
      ) {
        // Keep Activity pinned above the reply while running, when finished,
        // and when its steps went with the agent database.
        add(before, anchor, `s:${turn.id}`);
      }
    } else if (turn.status === "running") {
      add(after, closes, `s:${turn.id}`);
    }
    if (cut(turn)) add(after, closes, `x:${turn.id}`);
  }
  const shown = [...(after.get("") ?? [])];
  let day = "";
  for (const id of order) {
    const entry = entries[id];
    if (!entry) continue;
    shown.push(...(before.get(id) ?? []));
    // A line of a turn's Activity shows in it.
    const stepOf = entry.turnId !== null && Boolean(state.turns[entry.turnId]);
    if (!(stepOf && inTurnActivity(state, entry, folded))) {
      const today = dayOf(entry.createdAt);
      if (today !== day) shown.push(`d:${id}`);
      day = today;
      if (entry.activity === "compaction") {
        // One running shows until it ends; one cut (a Stop, a crash) shows
        // nothing.
        if (entry.status === "running") shown.push(`k:${id}`);
        if (entry.status === "done") shown.push(`c:${id}`);
      } else shown.push(`e:${id}`);
    }
    shown.push(...(after.get(id) ?? []));
  }
  return shown;
}

/** Whether a non-folded reply entry renders visible content outside Activity. */
function isVisibleReply(
  entry: Entry,
  runningTurn: boolean,
  flow: ReplyFlow,
): boolean {
  if (
    entry.kind === "activity" &&
    entry.activity === "picture" &&
    entry.status === "done" &&
    entry.detail !== null
  ) {
    return true;
  }
  if (entry.kind !== "reply") return false;
  const streaming = runningTurn && entry.status !== "done";
  if (!streaming) return entry.text.trim() !== "";
  if (flow === "whole") return false;
  if (flow === "words") return hasVisibleWords(entry.text);
  return (
    finishedBlocks(entry.text) !== "" || hasTrailingVisualBlock(entry.text)
  );
}

/**
 * Calm single-line live status shown at the bottom of a running reply once at
 * least one visible reply block is rendered outside Activity. Returns null
 * before any visible reply renders (never duplicating the top Activity row),
 * in `"whole"` mode while streaming, or once the turn finishes.
 */
export function streamingTailLabel(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  flow: ReplyFlow = "paragraphs",
): string | null {
  const turn = Object.values(state.turns).find(
    (one) => one.status === "running",
  );
  if (!turn) return null;
  const folded = foldedReplies(state);
  let lastVisibleReply: Entry | undefined;
  const steps: Entry[] = [];
  for (const id of state.order) {
    const entry = state.entries[id];
    if (entry?.turnId !== turn.id) continue;
    if (inTurnActivity(state, entry, folded)) {
      if (shows(entry) && entry.kind !== "reply") steps.push(entry);
    } else if (isVisibleReply(entry, true, flow)) {
      if (
        lastVisibleReply === undefined ||
        compareChrono(entry, lastVisibleReply) >= 0
      ) {
        lastVisibleReply = entry;
      }
    }
  }
  if (!lastVisibleReply) return null;
  steps.sort(compareChrono);
  const runningStep = steps.findLast((step) => step.status === "running");
  const latestStep = steps.at(-1);
  const activeStep =
    runningStep ??
    (latestStep && compareChrono(latestStep, lastVisibleReply) > 0
      ? latestStep
      : undefined);
  if (!activeStep) return "Writing…";
  const summary = (
    activeStep.kind === "reasoning"
      ? latestHeading(activeStep.text)
      : friendlyStep(activeStep)
  )
    .replace(/\s+/g, " ")
    .trim();
  return summary === "" ? "Working…" : `Working · ${summary}`;
}
