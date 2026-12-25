// What the screens read from the core, through one query cache. Each read is
// checked against its contract.
import {
  type SaveSettings,
  Backups,
  DataFolder,
  FirstRun,
  People,
  Settings,
  Status,
} from "@rufi/contracts";
import { BriefList, BriefPage } from "@rufi/contracts/briefs";
import {
  DeviceData,
  DeviceDetailSchema,
  DeviceOverviewSchema,
  HealthHistory,
} from "@rufi/contracts/devices";
import { PairedApps } from "@rufi/contracts/remote";
import {
  type InstructionPartId,
  Instructions,
} from "@rufi/contracts/instructions";
import {
  DocumentItems,
  Documents,
  ReadingView,
} from "@rufi/contracts/documents";
import {
  FollowUps,
  LabResults,
  type PageKind,
  Overview,
  Profile,
  type SaveProfile,
  RecordDetail,
  RecordPage,
  Doses,
  type LogDose,
  Reminders,
  type SaveReminders,
  SearchResults,
  TestPage,
  ThreadPage,
  Threads,
  Today,
  Vitals,
} from "@rufi/contracts/record";
import {
  HomeLayoutProposal,
  HomeLayoutState,
  type HomeLayoutV1,
} from "@rufi/contracts/home";
import { Option, Schema } from "effect";
import {
  focusManager,
  QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { ApiError, read, request } from "./api.ts";

export const queries = new QueryClient({
  defaultOptions: {
    // The API answers from this Mac; a failure is shown, not hidden by retries.
    // It is there with or without the internet, so nothing waits for that.
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      networkMode: "always",
    },
    mutations: { networkMode: "always" },
  },
});

/** The people in the record. */
export const usePeople = () =>
  useQuery({
    queryKey: ["people"],
    queryFn: async () => (await read(People, "GET", "/api/people")).people,
  });

export const useSettings = () =>
  useQuery({
    queryKey: ["settings"],
    queryFn: () => read(Settings, "GET", "/api/settings"),
  });

/** The other open pages of this browser or app, told when a setting changes. */
const settingsChanged = new BroadcastChannel("rufi.settings");
settingsChanged.addEventListener("message", () => {
  void queries.invalidateQueries({ queryKey: ["settings"] });
  void queries.invalidateQueries({ queryKey: ["instructions"] });
});

/** Changes settings: this page and every other open one show the change. */
export async function saveSettings(
  changes: typeof SaveSettings.Type,
): Promise<Settings> {
  const saved = await read(Settings, "PUT", "/api/settings", changes);
  // A read sent before this save would answer with older settings: dropped.
  await queries.cancelQueries({ queryKey: ["settings"] });
  queries.setQueryData(["settings"], saved);
  // What Rufi AI is told follows the settings (the reply style, your words).
  void queries.invalidateQueries({ queryKey: ["instructions"] });
  settingsChanged.postMessage("changed");
  return saved;
}

/** What Rufi AI is told, in its parts: Settings › Advanced. */
export const useInstructions = () =>
  useQuery({
    queryKey: ["instructions"],
    queryFn: async () =>
      (await read(Instructions, "GET", "/api/instructions")).parts,
  });

/** Edits one part of what Rufi AI is told; null puts Rufi's own back. */
export async function editInstruction(
  part: InstructionPartId,
  text: string | null,
): Promise<void> {
  const { parts } = await read(Instructions, "PUT", "/api/instructions", {
    part,
    text,
  });
  await queries.cancelQueries({ queryKey: ["instructions"] });
  queries.setQueryData(["instructions"], parts);
  // Your own words are a setting of Settings › Chat too.
  if (part === "words") {
    void queries.invalidateQueries({ queryKey: ["settings"] });
  }
  settingsChanged.postMessage("changed");
}

export const useStatus = () =>
  useQuery({
    queryKey: ["status"],
    queryFn: () => read(Status, "GET", "/api/status"),
  });

/** The first step of the first run not done yet, kept by the core. */
export const useFirstRun = () =>
  useQuery({
    queryKey: ["first-run"],
    queryFn: () => read(FirstRun, "GET", "/api/first-run"),
  });

/**
 * The last good backup and the last failed try. Rufi backs up by itself, so
 * an open page asks again: often while one runs, then now and then.
 */
export const useBackups = () =>
  useQuery({
    queryKey: ["backups"],
    queryFn: () => read(Backups, "GET", "/api/backups"),
    refetchInterval: (query) =>
      query.state.data?.running === true ? 1_000 : 60_000,
  });

/**
 * Each device source and its state. Polls quickly while a retention clean-up
 * runs, then now and then.
 */
export const useDevices = () =>
  useQuery({
    queryKey: ["devices"],
    queryFn: () => read(DeviceData, "GET", "/api/devices"),
    refetchInterval: (query) =>
      query.state.data?.cleaning === true ? 2_000 : 60_000,
  });

/** Where Rufi keeps its data; it changes only while Rufi isn't running. */
/** Settings › iPhone: often while a code waits for a phone, to see it pair. */
export const usePairedApps = () =>
  useQuery({
    queryKey: ["paired-apps"],
    queryFn: () => read(PairedApps, "GET", "/api/paired-apps"),
    refetchInterval: (query) => (query.state.data?.pairing ? 2_000 : 60_000),
  });

export const useDataFolder = () =>
  useQuery({
    queryKey: ["data-folder"],
    queryFn: () => read(DataFolder, "GET", "/api/data-folder"),
    staleTime: Infinity,
  });

const OverviewAnswer = Schema.Struct({ overview: Overview });

/** The person's path in the local API. */
const personPath = (personId: string) =>
  `/api/people/${encodeURIComponent(personId)}`;

// A window that comes back to the front reads again (the queries that ask
// for it: Overview and Follow-ups). TanStack Query hears only that the page
// became visible; a page can stay visible behind another window, so the
// window's focus counts too.
focusManager.setEventListener((handleFocus) => {
  const listener = () => {
    handleFocus();
  };
  window.addEventListener("visibilitychange", listener);
  window.addEventListener("focus", listener);
  return () => {
    window.removeEventListener("visibilitychange", listener);
    window.removeEventListener("focus", listener);
  };
});

/**
 * How often a page that depends on the clock (Needs you, Follow-ups) reads
 * again while it shows, so it crosses midnight within a minute.
 */
const CLOCK_MS = 60_000;

/**
 * The person's Overview: what needs them, their record as tiles, the latest
 * saves. Read again each minute while it shows, and when the window shows
 * again, since Needs you depends on the day.
 */
export const useOverview = (personId: string) =>
  useQuery({
    queryKey: ["overview", personId],
    refetchOnWindowFocus: true,
    refetchInterval: CLOCK_MS,
    queryFn: async () =>
      (await read(OverviewAnswer, "GET", `${personPath(personId)}/overview`))
        .overview,
  });

/**
 * The person's synced daily health history (sleep, resting HR, steps,
 * active energy, workouts) over `[from, to]`, read-only.
 */
export const useHealthHistory = (
  personId: string,
  from?: string,
  to?: string,
) => {
  const params = new URLSearchParams();
  if (from !== undefined) params.set("from", from);
  if (to !== undefined) params.set("to", to);
  const qs = params.toString();
  return useQuery({
    queryKey: ["health-history", personId, from ?? "", to ?? ""],
    refetchOnWindowFocus: true,
    refetchInterval: CLOCK_MS,
    queryFn: () =>
      read(
        HealthHistory,
        "GET",
        `${personPath(personId)}/health-history${qs === "" ? "" : `?${qs}`}`,
      ),
  });
};

/**
 * The person's synced device overview (`GET /api/people/:personId/device-data`),
 * read-only: latest previews and recent workouts across synced sources.
 */
export const useDeviceOverview = (personId: string, enabled = true) =>
  useQuery({
    enabled,
    queryKey: ["device-overview", personId],
    refetchOnWindowFocus: true,
    refetchInterval: CLOCK_MS,
    queryFn: () =>
      read(DeviceOverviewSchema, "GET", `${personPath(personId)}/device-data`),
  });

export interface DeviceDetailParams {
  from?: string;
  to?: string;
  year?: string;
  grain?: "day" | "15m";
  sourceId?: string;
  producer?: string;
}

function deviceDetailQueryString(
  params: DeviceDetailParams,
  after?: string,
): string {
  const qs = new URLSearchParams();
  if (params.from !== undefined) qs.set("from", params.from);
  if (params.to !== undefined) qs.set("to", params.to);
  if (params.year !== undefined) qs.set("year", params.year);
  if (params.grain !== undefined) qs.set("grain", params.grain);
  if (params.sourceId !== undefined) qs.set("sourceId", params.sourceId);
  if (params.producer !== undefined) qs.set("producer", params.producer);
  if (after !== undefined) qs.set("after", after);
  const encoded = qs.toString();
  return encoded === "" ? "" : `?${encoded}`;
}

/**
 * Series detail for a summary or sleep metric (`GET /api/people/:personId/device-data/:metric`).
 */
export const useDeviceDetail = (
  personId: string,
  metric: string,
  params: DeviceDetailParams,
  enabled = true,
) => {
  const qs = deviceDetailQueryString(params);
  return useQuery({
    queryKey: ["device-detail", personId, metric, qs],
    enabled,
    refetchOnWindowFocus: true,
    queryFn: () =>
      read(
        DeviceDetailSchema,
        "GET",
        `${personPath(personId)}/device-data/${encodeURIComponent(metric)}${qs}`,
      ),
  });
};

export type DecodedDeviceOverview = typeof DeviceOverviewSchema.Type;
export type DecodedDeviceDetail = typeof DeviceDetailSchema.Type;

/**
 * Paginated readings or workouts (`GET /api/people/:personId/device-data/:metric` with `after` cursor).
 */
export const useDeviceReadingPages = (
  personId: string,
  metric: string,
  params: Omit<DeviceDetailParams, "grain">,
  enabled = true,
) => {
  const baseQs = deviceDetailQueryString(params);
  return useInfiniteQuery({
    queryKey: ["device-readings", personId, metric, baseQs],
    enabled,
    refetchOnWindowFocus: true,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: DecodedDeviceDetail) => last.next ?? undefined,
    queryFn: ({ pageParam }) =>
      read(
        DeviceDetailSchema,
        "GET",
        `${personPath(personId)}/device-data/${encodeURIComponent(metric)}${deviceDetailQueryString(params, pageParam)}`,
      ),
  });
};

/** Person-scoped search across active health records and live documents. */
export const useSearch = (personId: string, query: string, enabled = true) => {
  const trimmed = query.trim();
  return useQuery({
    queryKey: ["search", personId, trimmed],
    enabled: enabled && trimmed.length > 0,
    queryFn: () =>
      read(
        SearchResults,
        "GET",
        `${personPath(personId)}/search?q=${encodeURIComponent(trimmed)}`,
      ),
  });
};

/** The person's follow-ups by when they are due, read again as Overview is. */
export const useFollowUps = (personId: string) =>
  useQuery({
    queryKey: ["follow-ups", personId],
    refetchOnWindowFocus: true,
    refetchInterval: CLOCK_MS,
    queryFn: () => read(FollowUps, "GET", `${personPath(personId)}/follow-ups`),
  });

export const todayKey = (personId: string) =>
  ["record", personId, "today"] as const;

/**
 * The person's medicine doses today, read again as Follow-ups is, so a past
 * time mutes and a new day starts within a minute; a save reads it again
 * with the record.
 */
export const useToday = (personId: string) =>
  useQuery({
    queryKey: todayKey(personId),
    refetchOnWindowFocus: true,
    refetchInterval: CLOCK_MS,
    queryFn: () => read(Today, "GET", `${personPath(personId)}/today`),
  });

/**
 * The person's dose log on the local days `from` to `to`; read again when
 * the `doses` stream line says it changed, and once `enabled` (the days are
 * known).
 */
export const useDoses = (
  personId: string,
  from: string,
  to: string,
  enabled: boolean,
) =>
  useQuery({
    queryKey: ["doses", personId, from, to],
    enabled,
    queryFn: () =>
      read(Doses, "GET", `${personPath(personId)}/doses?from=${from}&to=${to}`),
  });

/** Logs a dose; the core's answer, or why not (`ApiError`). */
export const logDose = (personId: string, log: LogDose) =>
  request("POST", `${personPath(personId)}/doses`, log);

/**
 * What shows a person's doses reads again: Today, the dose log and the
 * reminder setting.
 */
export const dosesChanged = (personId: string) =>
  Promise.all([
    queries.invalidateQueries({ queryKey: todayKey(personId) }),
    queries.invalidateQueries({ queryKey: ["doses", personId] }),
    queries.invalidateQueries({ queryKey: ["reminders", personId] }),
  ]);

/** The person's reminder setting, as it applies now. */
export const useReminders = (personId: string) =>
  useQuery({
    queryKey: ["reminders", personId],
    refetchOnWindowFocus: true,
    queryFn: () => read(Reminders, "GET", `${personPath(personId)}/reminders`),
  });

/** Keeps the person's two choices; the setting as it applies after. */
export const saveReminders = async (
  personId: string,
  choice: SaveReminders,
) => {
  const saved = await read(
    Reminders,
    "PUT",
    `${personPath(personId)}/reminders`,
    choice,
  );
  queries.setQueryData(["reminders", personId], saved);
  return saved;
};

/** A kind's page of the person's record: groups, newest first, more as asked. */
export const useRecordPages = (personId: string, kind: PageKind) =>
  useInfiniteQuery({
    queryKey: ["record", personId, kind],
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: RecordPage) => last.next ?? undefined,
    queryFn: ({ pageParam }) =>
      read(
        RecordPage,
        "GET",
        `${personPath(personId)}/record/${kind}${pageParam === undefined ? "" : `?after=${encodeURIComponent(pageParam)}`}`,
      ),
  });

/** Lab results: the person's tests by section, each with its latest value. */
export const useLabResults = (personId: string) =>
  useQuery({
    queryKey: ["record", personId, "tests"],
    queryFn: () =>
      read(LabResults, "GET", `${personPath(personId)}/lab-results`),
  });

/** A test's page: the test and its current values, newest first. */
export const useTestPage = (personId: string, testId: string) =>
  useQuery({
    queryKey: ["record", personId, "tests", testId],
    queryFn: () =>
      read(
        TestPage,
        "GET",
        `${personPath(personId)}/tests/${encodeURIComponent(testId)}`,
      ),
  });

/** Vitals: each body measurement, the record's values and the devices'. */
export const useVitals = (personId: string) =>
  useQuery({
    queryKey: ["record", personId, "vitals"],
    refetchOnWindowFocus: true,
    queryFn: () => read(Vitals, "GET", `${personPath(personId)}/vitals`),
  });

/** The person's threads, each at a glance, the latest changed first. */
export const useThreads = (personId: string) =>
  useQuery({
    queryKey: ["record", personId, "threads"],
    queryFn: async () =>
      (await read(Threads, "GET", `${personPath(personId)}/threads`)).threads,
  });

/** A thread with its tests and every record in it. */
export const useThread = (personId: string, threadId: string) =>
  useQuery({
    queryKey: ["record", personId, "threads", threadId],
    queryFn: () =>
      read(
        ThreadPage,
        "GET",
        `${personPath(personId)}/threads/${encodeURIComponent(threadId)}`,
      ),
  });

/** The person's profile, with its history; a save in the chat refreshes it. */
export const useProfile = (personId: string) =>
  useQuery({
    queryKey: ["record", personId, "profile"],
    queryFn: () =>
      read(
        Profile,
        "GET",
        `/api/people/${encodeURIComponent(personId)}/profile`,
      ),
  });

/** The other open pages of this browser or app, told when a profile changes. */
const profileChanged = new BroadcastChannel("rufi.profile");
profileChanged.addEventListener("message", (event: MessageEvent<string>) => {
  void queries.invalidateQueries({ queryKey: ["record", event.data] });
  void queries.invalidateQueries({ queryKey: ["overview", event.data] });
  // The name is the sidebar's too.
  void queries.invalidateQueries({ queryKey: ["people"] });
});

/**
 * Saves what the person entered in the profile's form: this page and every
 * other open one show it, and Overview's latest saves too.
 */
export async function saveProfile(
  personId: string,
  input: typeof SaveProfile.Type,
): Promise<Profile> {
  const saved = await read(
    Profile,
    "PUT",
    `/api/people/${encodeURIComponent(personId)}/profile`,
    input,
  );
  await queries.cancelQueries({ queryKey: ["record", personId, "profile"] });
  queries.setQueryData(["record", personId, "profile"], saved);
  void queries.invalidateQueries({ queryKey: ["overview", personId] });
  void queries.invalidateQueries({ queryKey: ["people"] });
  profileChanged.postMessage(personId);
  return saved;
}

/** One record opened: its sources, its history and its versions. */
export const useRecordDetail = (personId: string, kind: string, id: string) =>
  useQuery({
    queryKey: ["record", personId, kind, id],
    queryFn: () =>
      read(
        RecordDetail,
        "GET",
        `${personPath(personId)}/record/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`,
      ),
  });

/** A person's documents, newest first; looked at again while one is read. */
export const useDocuments = (personId: string) =>
  useQuery({
    queryKey: ["documents", personId],
    refetchInterval: (query) =>
      query.state.data?.some((d) => d.status === "reading") ? 3_000 : false,
    queryFn: async () =>
      (
        await read(
          Documents,
          "GET",
          `/api/people/${encodeURIComponent(personId)}/documents`,
        )
      ).documents,
  });

/**
 * A document's pages and draft items. Let go once nothing shows them, so
 * opened again they never show an earlier state, such as items since saved.
 */
export const useDocumentItems = (personId: string, documentId: string) =>
  useQuery({
    queryKey: ["items", personId, documentId],
    queryFn: () =>
      read(
        DocumentItems,
        "GET",
        `${personPath(personId)}/documents/${encodeURIComponent(documentId)}/items`,
      ),
    gcTime: 0,
  });

/** A document's reading, with the reader's copy of each page. */
export const useReading = (personId: string, documentId: string) =>
  useQuery({
    queryKey: ["reading", personId, documentId],
    queryFn: () =>
      read(
        ReadingView,
        "GET",
        `${personPath(personId)}/documents/${encodeURIComponent(documentId)}/reading`,
      ),
    // Closed, its work is let go: opened again, it never shows an earlier run.
    gcTime: 0,
  });

/** A person's saved visit briefs, newest first. */
export const useBriefs = (personId: string) =>
  useQuery({
    queryKey: ["briefs", personId],
    queryFn: async () =>
      (await read(BriefList, "GET", `${personPath(personId)}/briefs`)).briefs,
  });

/** A visit brief of the person's, with its Sources as Rufi built them. */
export const useBrief = (personId: string, briefId: string) =>
  useQuery({
    queryKey: ["brief", personId, briefId],
    queryFn: async () =>
      (
        await read(
          BriefPage,
          "GET",
          `/api/people/${encodeURIComponent(personId)}/briefs/${encodeURIComponent(briefId)}`,
        )
      ).brief,
  });

const homePath = (personId: string) => `${personPath(personId)}/home-layout`;
const homeKey = (personId: string) => ["home", personId];

export const homeChanged = (personId: string) =>
  queries.invalidateQueries({ queryKey: homeKey(personId) });

type HomeEdit =
  | { baseRevision: number; layout: HomeLayoutV1 }
  | { targetRevision: number }
  | { proposal: string; action: "apply" | "cancel" };

export function useHome(personId: string) {
  const path = homePath(personId);
  const queryKey = homeKey(personId);
  const home = useQuery({
    queryKey,
    queryFn: () => read(HomeLayoutState, "GET", path),
    staleTime: Infinity,
  });
  const accept = (next: HomeLayoutState) => {
    queries.setQueryData<HomeLayoutState>(queryKey, (current) =>
      current && current.revision > next.revision ? current : next,
    );
  };
  const edit = useMutation({
    onMutate: async (change) => {
      if (!("layout" in change)) return;
      await queries.cancelQueries({ queryKey });
      const previous = queries.getQueryData<HomeLayoutState>(queryKey);
      if (previous?.revision !== change.baseRevision) return;
      queries.setQueryData<HomeLayoutState>(queryKey, {
        ...previous,
        layout: change.layout,
      });
      return previous;
    },
    mutationFn: async (change: HomeEdit) => {
      const requestId = crypto.randomUUID();
      if ("layout" in change) {
        return read(HomeLayoutState, "PUT", path, { ...change, requestId });
      }
      if ("proposal" in change) {
        const url = `${path}/proposals/${encodeURIComponent(change.proposal)}/${change.action}`;
        if (change.action === "cancel") {
          await read(HomeLayoutProposal, "POST", url);
          return;
        }
        return read(HomeLayoutState, "POST", url, { requestId });
      }
      return read(HomeLayoutState, "POST", path + "/undo", {
        ...change,
        requestId,
      });
    },
    onSuccess: (next) => {
      if (next) accept(next);
    },
    onError: (error, _change, previous) => {
      if (error instanceof ApiError && error.status === 409) {
        const conflict = Schema.decodeUnknownOption(
          Schema.Struct({ latest: HomeLayoutState }),
        )(error.body);
        if (Option.isSome(conflict)) {
          accept(conflict.value.latest);
          return;
        }
      }
      if (previous) accept(previous);
    },
    onSettled: () => homeChanged(personId),
  });
  return {
    home,
    edit,
    conflict: edit.error instanceof ApiError && edit.error.status === 409,
  };
}
