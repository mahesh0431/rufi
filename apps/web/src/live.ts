// One live store per open chat: the stream's latest page, then each update
// applied by id, the older pages loaded as the person scrolls up, and the
// queue read again when it changes. Entries are kept by id, so a
// streaming reply re-renders only itself. The stream closes when nothing
// shows the chat; when it drops, it connects again and starts from the
// latest page. It never sends anything to the Mac; in Rufi's iPhone app it
// tells the app when doses, medicines or the reminder setting may have
// changed, so the app refreshes its reminders.
import { Page, Queue, StreamLine } from "@rufi/contracts";
import { Schema } from "effect";
import { createStore, type StoreApi } from "zustand/vanilla";
import { ApiError, read, stream } from "./api.ts";
import { dosesChanged, homeChanged, queries } from "./reads.ts";
import {
  addOlder,
  apply,
  emptyTranscript,
  type Transcript,
} from "./transcript-state.ts";

export interface Live extends Transcript {
  /** loading: before the first snapshot; missing: no such person. */
  status: "loading" | "open" | "missing";
  /** Loading an older page, or why it couldn't be loaded. */
  older: "idle" | "loading" | "failed";
  /** What waits to go to the AI. */
  queue: Queue;
  /** Why the queue couldn't be read, in the core's words. */
  queueError: string | null;
}

/** The person's chat in the local API. */
export const chatPath = (personId: string) =>
  `/api/people/${encodeURIComponent(personId)}/chat`;

/** How long a store stays open after the last view leaves (bar to page). */
const LINGER_MS = 1_000;
const RETRY_MS = 500;
const RETRY_MAX_MS = 10_000;

interface Opened {
  store: StoreApi<Live>;
  views: number;
  /** Starts the stream, once. */
  start: () => void;
  close: () => void;
  loadOlder: () => Promise<void>;
  linger?: ReturnType<typeof setTimeout>;
}
const opened = new Map<string, Opened>();

/**
 * The live store of a person's chat. A view that shows it holds its stream
 * open from an effect: `useEffect(() => retain(personId), [personId])`.
 */
export function liveStore(personId: string) {
  return open(personId).store;
}

/** Holds the chat's stream open; the returned function lets it go. */
export function retain(personId: string): () => void {
  const entry = open(personId);
  entry.views += 1;
  clearTimeout(entry.linger);
  entry.start();
  return () => {
    entry.views -= 1;
    if (entry.views > 0) return;
    entry.linger = setTimeout(() => {
      if (entry.views > 0) return;
      entry.close();
      opened.delete(personId);
    }, LINGER_MS);
  };
}

/** Loads the page before what the chat shows, unless one is on its way. */
export const loadOlder = (personId: string) => open(personId).loadOlder();

function open(personId: string): Opened {
  const found = opened.get(personId);
  if (found) return found;
  const store = createStore<Live>(() => ({
    ...emptyTranscript,
    status: "loading",
    older: "idle",
    queue: { items: [] },
    queueError: null,
  }));
  const stop = new AbortController();
  const path = chatPath(personId);
  /**
   * The person's documents and readings changed: what shows them reads
   * again, and Overview's Needs you.
   */
  const documentsChanged = () => {
    for (const key of [
      "readings",
      "documents",
      "reading",
      "items",
      "overview",
    ]) {
      void queries.invalidateQueries({ queryKey: [key, personId] });
    }
  };
  /**
   * A save, an undo or a dismissal landed (its receipt came): every screen
   * that shows saved data reads again, whichever size of the chat is open.
   * A kind's pages read again from the first, so their cursors are new.
   */
  const recordChanged = () => {
    documentsChanged();
    for (const key of ["record", "follow-ups", "brief", "briefs"]) {
      void queries.invalidateQueries({ queryKey: [key, personId] });
    }
    // A profile change can change the name, which the sidebar shows.
    void queries.invalidateQueries({ queryKey: ["people"] });
  };

  // Each change starts a read; only the last one started is shown, so an
  // older answer that comes late never replaces a newer one.
  let reads = 0;
  const readQueue = async () => {
    const mine = (reads += 1);
    try {
      const queue = await read(Queue, "GET", `${path}/queue`);
      if (mine === reads) store.setState({ queue, queueError: null });
    } catch (error) {
      if (mine === reads) store.setState({ queueError: messageOf(error) });
    }
  };

  /** True until the first non-ping line of the current stream connection arrives. */
  let awaitingFirstLine = true;

  /** Out-of-band notifications aren't tracked by chat revision: refresh on every new connection. */
  const refreshOutOfBand = () => {
    void readQueue();
    void homeChanged(personId);
    documentsChanged();
    void dosesChanged(personId);
    void queries.invalidateQueries({ queryKey: ["agents", personId] });
  };

  const onLine = (raw: unknown) => {
    const line = Schema.decodeUnknownSync(StreamLine)(raw);
    if (line.type === "ping") return;
    if (line.type === "queue") {
      void readQueue();
      return;
    }
    if (line.type === "documents") {
      documentsChanged();
      return;
    }
    if (line.type === "agents") {
      void queries.invalidateQueries({ queryKey: ["agents", personId] });
      return;
    }
    if (line.type === "home_layout") {
      if (line.personId === personId) void homeChanged(personId);
      return;
    }
    if (line.type === "doses") {
      void dosesChanged(personId);
      return;
    }
    const isFirstLine = awaitingFirstLine;
    awaitingFirstLine = false;
    const next = apply(store.getState(), line);
    if (line.type === "caught_up") {
      store.setState({ ...next, status: "open" });
      refreshOutOfBand();
      return;
    }
    if (line.type === "snapshot") {
      // A reconnect: the latest page only; an older page on its way is dropped.
      store.setState({ ...next, status: "open", older: "idle" });
      // A save may have landed while the stream was down, its receipt maybe
      // not on the latest page: everything that shows saved data reads again,
      // along with queue, doses and sub-agents.
      recordChanged();
      refreshOutOfBand();
    } else if (line.type === "delta") {
      store.setState({ ...next, status: "open" });
    } else {
      store.setState({ ...next, status: "open" });
      if (isFirstLine) refreshOutOfBand();
      if (
        line.entries.some(
          (entry) => entry.kind === "receipt" || entry.kind === "brief",
        )
      ) {
        recordChanged();
      }
    }
    // A reply that ended for the sign-in: the sidebar says so.
    if (
      line.type !== "delta" &&
      line.turns.some((turn) => turn.endReason === "sign_in")
    ) {
      void queries.invalidateQueries({ queryKey: ["status"] });
    }
  };

  const loadOlder = async () => {
    const { before, older, window } = store.getState();
    if (before === null || older === "loading") return;
    store.setState({ older: "loading" });
    try {
      const page = await read(Page, "GET", `${path}?before=${String(before)}`);
      if (store.getState().window !== window) return;
      store.setState({
        ...addOlder(store.getState(), page, window),
        older: "idle",
      });
    } catch {
      if (store.getState().window === window) {
        store.setState({ older: "failed" });
      }
    }
  };

  const stopped = () => stop.signal.aborted;
  const run = async () => {
    let wait = RETRY_MS;
    while (!stopped()) {
      try {
        awaitingFirstLine = true;
        const current = store.getState();
        const streamPath =
          current.status === "open" && current.streamRevision > 0
            ? `${path}/stream?deltas=1&since=${String(current.streamRevision)}`
            : `${path}/stream?deltas=1`;
        await stream(streamPath, onLine, stop.signal);
        wait = RETRY_MS;
      } catch (error) {
        if (stopped()) return;
        if (error instanceof ApiError && error.status === 404) {
          store.setState({ status: "missing" });
          return;
        }
        if (error instanceof ApiError && error.status === 401) return;
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
      wait = Math.min(wait * 2, RETRY_MAX_MS);
    }
  };
  let started = false;
  const entry: Opened = {
    store,
    views: 0,
    start: () => {
      if (started) return;
      started = true;
      void run();
    },
    close: () => {
      stop.abort();
    },
    loadOlder,
  };
  opened.set(personId, entry);
  return entry;
}

/** A failure in words for the person: the core's own, or a plain one. */
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : "Rufi had a problem with that.";
