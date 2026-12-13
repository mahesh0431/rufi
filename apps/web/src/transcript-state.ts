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
 * Activity line key for a turn's chronological segment: segment 0 keeps the
 * bare `turnId` for full compatibility with normal turns; segments after a
 * mid-turn `steer` (or later `message`) use `${turnId}#${segment}`.
 */
const activitySegmentKey = (turnId: string, segment: number): string =>
  segment === 0 ? turnId : `${turnId}#${String(segment)}`;

/** The underlying turn id of an Activity segment key (`turnId` or `${turnId}#k`). */
export function activityTurnId(key: string): string {
  const hash = key.indexOf("#");
  return hash === -1 ? key : key.slice(0, hash);
}

/** The 0-based segment index of an Activity segment key (`turnId` -> 0). */
export function activitySegmentIndex(key: string): number {
  const hash = key.indexOf("#");
  if (hash === -1) return 0;
  const parsed = Number(key.slice(hash + 1));
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

interface TurnSegment {
  readonly index: number;
  readonly key: string;
  /** The mid-turn `steer` (or non-opening `message`) entry that started segment `k >= 1`. */
  readonly splitEntryId: string | null;
  readonly entries: Entry[];
  readonly steps: Entry[];
}

interface TurnSummary {
  readonly segments: TurnSegment[];
  readonly folded: Set<string>;
}

/**
 * Partitions one turn's chronologically ordered entries into segments split by
 * mid-turn `steer` (or non-opening `message`) entries, computes folded
 * intermediate replies per segment (never crossing a `question`, `steer`, or
 * `message` boundary), and collects each segment's visible Activity steps.
 */
function summarizeTurn(
  turnId: string,
  entries: Entry[],
  turn: Turn,
): TurnSummary {
  entries.sort(compareChrono);
  const segments: TurnSegment[] = [
    {
      index: 0,
      key: activitySegmentKey(turnId, 0),
      splitEntryId: null,
      entries: [],
      steps: [],
    },
  ];
  let seenWork = false;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry) continue;
    if (
      i > 0 &&
      (entry.kind === "steer" || (entry.kind === "message" && seenWork))
    ) {
      const index = segments.length;
      segments.push({
        index,
        key: activitySegmentKey(turnId, index),
        splitEntryId: entry.id,
        entries: [entry],
        steps: [],
      });
    } else {
      segments[segments.length - 1]?.entries.push(entry);
    }
    if (entry.kind !== "message" && entry.kind !== "steer") {
      seenWork = true;
    }
  }
  const folded = new Set<string>();
  const lastIndex = segments.length - 1;
  for (const segment of segments) {
    const segRunning = turn.status === "running" && segment.index === lastIndex;
    let seenLaterReply = false;
    let seenLaterStep = false;
    for (let i = segment.entries.length - 1; i >= 0; i -= 1) {
      const entry = segment.entries[i];
      if (!entry) continue;
      if (
        entry.kind === "question" ||
        entry.kind === "steer" ||
        entry.kind === "message"
      ) {
        // Never fold a reply across a question card or a user steer/message boundary.
        seenLaterReply = false;
        seenLaterStep = false;
        continue;
      }
      if (entry.kind === "reply") {
        // Never fold the final reply of a completed or settled segment; while
        // the latest segment is running, a reply followed by a visible step
        // folds until either a newer reply arrives or the segment settles.
        if (seenLaterReply || (segRunning && seenLaterStep)) {
          folded.add(entry.id);
        }
        seenLaterReply = true;
      } else if (inActivity(entry) && shows(entry)) {
        seenLaterStep = true;
      }
    }
    for (const entry of segment.entries) {
      if ((inActivity(entry) || folded.has(entry.id)) && shows(entry)) {
        segment.steps.push(entry);
      }
    }
  }
  return { segments, folded };
}

function summarizeAllTurns(
  state: Pick<Transcript, "order" | "entries" | "turns">,
): {
  byTurn: Map<string, TurnSummary>;
  folded: Set<string>;
} {
  const entriesByTurn = new Map<string, Entry[]>();
  for (const id of state.order) {
    const entry = state.entries[id];
    if (!entry?.turnId || !(entry.turnId in state.turns)) continue;
    const list = entriesByTurn.get(entry.turnId);
    if (list) list.push(entry);
    else entriesByTurn.set(entry.turnId, [entry]);
  }
  const byTurn = new Map<string, TurnSummary>();
  const folded = new Set<string>();
  for (const [turnId, entries] of entriesByTurn.entries()) {
    const turn = state.turns[turnId];
    if (!turn) continue;
    const summary = summarizeTurn(turnId, entries, turn);
    byTurn.set(turnId, summary);
    for (const id of summary.folded) folded.add(id);
  }
  return { byTurn, folded };
}

function summaryOfTurn(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  turnId: string,
): TurnSummary | null {
  const turn = state.turns[turnId];
  if (!turn) return null;
  const entries: Entry[] = [];
  for (const id of state.order) {
    const entry = state.entries[id];
    if (entry?.turnId === turnId) entries.push(entry);
  }
  return summarizeTurn(turnId, entries, turn);
}

/**
 * Intermediate replies in a turn that fold into its Activity: any `reply`
 * followed chronologically in the same segment by a visible Activity step or
 * another `reply`. Preserves replies immediately preceding a `question` card
 * or a user `steer` / `message`, and ignores hidden plumbing / blank reasoning
 * entries.
 */
export function foldedReplies(
  state: Pick<Transcript, "order" | "entries" | "turns">,
): Set<string> {
  return summarizeAllTurns(state).folded;
}

/** Whether an entry belongs inside its turn's Activity (including folded replies). */
function inTurnActivity(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  entry: Entry,
  folded?: ReadonlySet<string>,
): boolean {
  return inActivity(entry) || (folded ?? foldedReplies(state)).has(entry.id);
}

/**
 * Visible Activity entry ids for a turn or turn segment (`turnId` for segment
 * 0, `${turnId}#${k}` for segment `k >= 1`), in chronological order.
 */
export function activityIds(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  key: string,
): string[] {
  const turnId = activityTurnId(key);
  const segIndex = activitySegmentIndex(key);
  const summary = summaryOfTurn(state, turnId);
  if (!summary) return [];
  const segment = summary.segments[segIndex];
  return segment ? segment.steps.map((entry) => entry.id) : [];
}

/**
 * Whether an Activity segment (`turnId` or `${turnId}#k`) is currently the
 * active running segment of its turn. Earlier segments before a mid-turn steer
 * settle immediately even while the turn continues running.
 */
export function isActivitySegmentRunning(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  key: string,
): boolean {
  const turnId = activityTurnId(key);
  const turn = state.turns[turnId];
  if (turn?.status !== "running") return false;
  const summary = summaryOfTurn(state, turnId);
  const lastIndex = summary ? summary.segments.length - 1 : 0;
  return activitySegmentIndex(key) === lastIndex;
}

/** Whether a turn was split into multiple Activity segments by a mid-turn steer. */
export function isSegmentedTurn(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  turnId: string,
): boolean {
  const summary = summaryOfTurn(state, turnId);
  return (summary?.segments.length ?? 0) > 1;
}

/**
 * What the transcript shows, in order, each as a key: "d:" a day's line
 * before an entry, "m:" the model or effort changed for a turn, "k:" a compaction
 * running, "c:" a compaction completed, "e:" an entry, "s:" a turn's (or
 * turn segment's) Activity, "x:" how a turn ended. Segment 0's Activity stays
 * above its reply; segments after a mid-turn steer anchor right below their
 * steer bubble so post-steer steps never jump above it. Keys, so the list draws
 * again only when what it shows changes.
 */
export function lines(state: Transcript): string[] {
  const { order, entries } = state;
  const { byTurn, folded } = summarizeAllTurns(state);
  const first = new Map<string, string>();
  const last = new Map<string, string>();
  const seg0IdsByTurn = new Map<string, Set<string>>();
  for (const [turnId, summary] of byTurn.entries()) {
    const seg0 = summary.segments[0];
    if (seg0) {
      seg0IdsByTurn.set(turnId, new Set(seg0.entries.map((entry) => entry.id)));
    }
  }
  const firstSeg0Anchor = new Map<string, string>();
  for (const id of order) {
    const entry = entries[id];
    if (!entry?.turnId) continue;
    if (!first.has(entry.turnId)) first.set(entry.turnId, id);
    last.set(entry.turnId, id);
    if (
      !firstSeg0Anchor.has(entry.turnId) &&
      seg0IdsByTurn.get(entry.turnId)?.has(id)
    ) {
      const partOfActivity = inTurnActivity(state, entry, folded);
      if (partOfActivity || entry.kind === "reply") {
        firstSeg0Anchor.set(entry.turnId, id);
      }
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
    const segments = byTurn.get(turn.id)?.segments ?? [];
    const lastSegmentIndex = Math.max(0, segments.length - 1);
    for (const segment of segments) {
      const isFirst = segment.index === 0;
      const isLatest = segment.index === lastSegmentIndex;
      const segRunning = turn.status === "running" && isLatest;
      const segStepsGone = isFirst && turn.stepsGone === true;
      if (segment.steps.length === 0 && !segRunning && !segStepsGone) {
        continue;
      }
      if (isFirst) {
        const anchor = firstSeg0Anchor.get(turn.id);
        if (anchor !== undefined) {
          // Keep segment 0 Activity pinned above its reply while running, when
          // finished, and when its steps went with the agent database.
          add(before, anchor, `s:${segment.key}`);
        } else if (segRunning) {
          add(after, closes, `s:${segment.key}`);
        } else if (segStepsGone) {
          const fallback = segment.entries.at(-1)?.id ?? opens;
          add(after, fallback, `s:${segment.key}`);
        }
      } else if (segment.splitEntryId !== null) {
        // Anchor post-steer segment Activity strictly below its steer bubble
        // even when server steps carry fractional seq values anchored to turn start.
        add(after, segment.splitEntryId, `s:${segment.key}`);
      }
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
 * least one visible reply block is rendered outside Activity in the turn's
 * latest segment. Returns null before any visible reply renders in that
 * segment (never duplicating the active Activity row), in `"whole"` mode while
 * streaming, or once the turn finishes.
 */
export function streamingTailLabel(
  state: Pick<Transcript, "order" | "entries" | "turns">,
  flow: ReplyFlow = "paragraphs",
): string | null {
  const turn = Object.values(state.turns).find(
    (one) => one.status === "running",
  );
  if (!turn) return null;
  const summary = summaryOfTurn(state, turn.id);
  const latestSegment = summary?.segments.at(-1);
  if (!summary || !latestSegment) return null;
  const { folded } = summary;
  let lastVisibleReply: Entry | undefined;
  const steps: Entry[] = [];
  for (const entry of latestSegment.entries) {
    if (inActivity(entry) || folded.has(entry.id)) {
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
  const runningStep = steps.findLast((step) => step.status === "running");
  const latestStep = steps.at(-1);
  const activeStep =
    runningStep ??
    (latestStep && compareChrono(latestStep, lastVisibleReply) > 0
      ? latestStep
      : undefined);
  if (!activeStep) return "Writing…";
  const summaryText = (
    activeStep.kind === "reasoning"
      ? latestHeading(activeStep.text)
      : friendlyStep(activeStep)
  )
    .replace(/\s+/g, " ")
    .trim();
  return summaryText === "" ? "Working…" : `Working · ${summaryText}`;
}
