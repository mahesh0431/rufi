// Unified Calm Mac shell: slim 212px sidebar mirroring iPhone (Chat · Today ·
// Browse + compact Health Record + Settings/Help), ⌘K quick search dialog,
// sleek minimal top action strip (no redundant double-title toolbar), and a
// toggleable right-hand Chat Split pane (⌘J) replacing the floating dock.
// Holds the person's live stream on every page so saves show immediately.
import {
  Link,
  Outlet,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import {
  Activity,
  CalendarClock,
  CalendarDays,
  CircleHelp,
  FileText,
  FlaskConical,
  HeartPulse,
  LayoutGrid,
  MessageCircle,
  PanelRight,
  Pill,
  Ruler,
  Search,
  Settings,
  ShieldAlert,
  Stethoscope,
  Syringe,
} from "lucide-react";
import type { Person } from "@rufi/contracts";
import type { PageKind } from "@rufi/contracts/record";
import { lazy, Suspense, type ReactNode, useEffect, useState } from "react";
import { useConnection } from "./api.ts";
import { useAppearance } from "./appearance.tsx";
import { CHAT_TITLE, ChatSplitPane } from "./chat.tsx";
import { Dog } from "./dog.tsx";
import { retain } from "./live.ts";
import {
  chatPage,
  closePanel,
  isSmall,
  openPanel,
  syncPanelRoute,
  usePanel,
} from "./panel.ts";
import { AgentSheet } from "./agents.tsx";
import { QuestionSheet } from "./question.tsx";
import { ReadingSheet } from "./reading.tsx";
import {
  useDocuments,
  useFirstRun,
  useHealthHistory,
  useOverview,
  usePeople,
  useStatus,
} from "./reads.ts";
import { isPageKind, KIND_TITLES } from "./record-kinds.ts";
import { RemindersMenu } from "./reminders.tsx";
import { SearchDialog } from "./search.tsx";
import { SettingsLink, useSettingsGroup } from "./settings-link.tsx";
import { SidebarDog } from "./sidebar-dog.tsx";
import { type Icon } from "./ui.tsx";

const FirstRun = lazy(() =>
  import("./first-run.tsx").then((m) => ({ default: m.FirstRun })),
);
const SettingsDialog = lazy(() =>
  import("./settings.tsx").then((m) => ({ default: m.SettingsDialog })),
);

const TITLES: Record<string, string> = {
  help: "Help",
  "sign-in": "Sign in",
};

/** Whether the address is a person's chat page. */
const isChatPage = (pathname: string) =>
  /^\/people\/[^/]+\/chat$/.test(pathname);

/** Whether the address is a person's Browse page. */
const isBrowsePage = (pathname: string) =>
  /^\/people\/[^/]+\/browse$/.test(pathname);

/** Whether the address is one of a person's visit briefs. */
const isBriefPage = (pathname: string) =>
  /^\/people\/[^/]+\/briefs\/[^/]+$/.test(pathname);

/** Whether the address is one of a person's visits. */
const isVisitPage = (pathname: string) =>
  /^\/people\/[^/]+\/visits\/[^/]+$/.test(pathname);

/** Whether the address is one of a person's tests. */
const isTestPage = (pathname: string) =>
  /^\/people\/[^/]+\/tests\/[^/]+$/.test(pathname);

/** Whether the address is a Help page. */
const isHelpPage = (pathname: string) =>
  pathname === "/help" || pathname.startsWith("/help/");

/** The kind of a person's record page at the address, if it is one. */
const recordKind = (pathname: string) => {
  const kind = /^\/people\/[^/]+\/record\/([^/]+)$/.exec(pathname)?.[1];
  return kind !== undefined && isPageKind(kind) ? kind : undefined;
};

/** The person whose page the address is, if it is one. */
const personAt = (pathname: string) => {
  const id = /^\/people\/([^/]+)/.exec(pathname)?.[1];
  return id === undefined ? undefined : decodeURIComponent(id);
};

/** Whether the address is a person's Follow-ups. */
const isFollowUpsPage = (pathname: string) =>
  /^\/people\/[^/]+\/follow-ups$/.test(pathname);

/** Whether the address is a person's Documents page, or one document's. */
const isDocumentsPage = (pathname: string) =>
  /^\/people\/[^/]+\/documents(\/[^/]+)?$/.test(pathname);

/**
 * Whether the page supports the toggleable right Chat Split pane: every
 * reading page (Today, Browse, Record kinds, Follow-ups, Documents, Briefs,
 * Visits, Tests). Not the full Chat page, Help, or Sign in.
 */
const hasSplit = (pathname: string) =>
  pathname === "/" ||
  isBrowsePage(pathname) ||
  recordKind(pathname) !== undefined ||
  isFollowUpsPage(pathname) ||
  isDocumentsPage(pathname) ||
  isBriefPage(pathname) ||
  isVisitPage(pathname) ||
  isTestPage(pathname);

/** Pages that render their own primary `<h1>`, so the minimal top bar never repeats a title. */
const ownsTitle = (pathname: string) =>
  pathname === "/" ||
  isBrowsePage(pathname) ||
  isChatPage(pathname) ||
  isHelpPage(pathname);

/** Compact page title for sub-pages that don't render their own `<h1>`. */
function titleOf(pathname: string): string {
  const kind = recordKind(pathname);
  if (isChatPage(pathname)) return CHAT_TITLE;
  if (isBrowsePage(pathname)) return "Browse";
  if (kind !== undefined) return KIND_TITLES[kind];
  if (isFollowUpsPage(pathname)) return "Follow-ups";
  if (isDocumentsPage(pathname)) return "Documents";
  if (isBriefPage(pathname)) return "Visit brief";
  if (isVisitPage(pathname)) return "Visit";
  if (isTestPage(pathname)) return "Test";
  return TITLES[pathname.split("/")[1] ?? ""] ?? "Today";
}

export function Frame() {
  useAppearance();
  const connection = useConnection();
  const step = useFirstRun().data?.step;
  const welcomed = step === "done";
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const people = usePeople().data;
  const pagePerson = people?.find((p) => p.id === personAt(pathname));
  const person = pagePerson ?? people?.[0];
  const kind = recordKind(pathname);
  const settingsGroup = useSettingsGroup();
  const settingsOpen = settingsGroup !== undefined;
  const splitOpen = usePanel((state) => state.open);
  const [searchOpen, setSearchOpen] = useState(false);

  const splitAvailable =
    person !== undefined && connection !== "ended" && hasSplit(pathname);
  const streaming = welcomed && connection !== "ended" ? person?.id : undefined;

  useEffect(
    () => (streaming === undefined ? undefined : retain(streaming)),
    [streaming],
  );

  // Sync split pane state when changing pages (closes on full Chat, honours openNext).
  useEffect(() => {
    syncPanelRoute(isChatPage(pathname));
  }, [pathname]);

  // Global ⌘K / Ctrl+K toggles the quick Search dialog.
  useEffect(() => {
    if (!welcomed || person === undefined || connection === "ended") return;
    const onKey = (event: KeyboardEvent) => {
      if (
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k"
      ) {
        return;
      }
      event.preventDefault();
      setSearchOpen((prev) => !prev);
    };
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("keydown", onKey);
    };
  }, [welcomed, person, connection]);

  const navigate = useNavigate();
  const elsewhere = step !== undefined && !welcomed && pathname !== "/";
  useEffect(() => {
    if (elsewhere) void navigate({ to: "/", replace: true });
  }, [elsewhere, navigate]);

  const toggleSplit = () => {
    if (!person) return;
    if (usePanel.getState().open) {
      closePanel();
      return;
    }
    if (isSmall()) {
      void navigate(chatPage(person.id));
      return;
    }
    openPanel();
  };

  if (!welcomed) {
    return (
      <div className="flex h-full flex-col bg-page">
        <Offline shown={connection === "offline"} />
        <main className="flex-1 overflow-auto">
          {connection === "ended" ? (
            <Ended alone />
          ) : (
            <Suspense fallback={null}>
              <FirstRun />
            </Suspense>
          )}
        </main>
      </div>
    );
  }

  const showTopTitle = !ownsTitle(pathname);
  const showReminders =
    kind === "medicine_use" && pagePerson && connection !== "ended";

  return (
    <div data-frame="" className="flex h-full">
      <aside
        data-sidebar=""
        className="flex w-[212px] shrink-0 flex-col gap-0.5 border-r border-line bg-side px-2 py-2.5"
      >
        <div className="flex items-center gap-2 px-1.5 py-1">
          {person ? (
            <SidebarDog key={person.id} person={person} />
          ) : (
            <Dog size={36} />
          )}
          {person ? (
            <SettingsLink
              group="profile"
              className={`min-w-0 truncate rounded-md px-1 py-0.5 font-semibold hover:bg-surface/60 ${
                settingsGroup === "profile"
                  ? "bg-accent-soft text-accent-ink"
                  : ""
              }`}
            >
              <span title="Profile">{person.displayName}</span>
            </SettingsLink>
          ) : (
            <p className="truncate font-semibold">Rufi</p>
          )}
        </div>

        {person && connection !== "ended" && (
          <button
            type="button"
            onClick={() => {
              setSearchOpen(true);
            }}
            className="mx-0.5 mt-1.5 mb-1 flex items-center justify-between gap-2 rounded-[9px] border border-line bg-surface px-2.5 py-1.5 text-xs text-muted transition-colors hover:text-ink"
          >
            <span className="flex items-center gap-1.5 truncate">
              <Search size={13} aria-hidden />
              <span>Search…</span>
            </span>
            <kbd
              aria-hidden
              className="rounded bg-side px-1 py-0.5 text-[0.625rem] font-semibold text-muted"
            >
              ⌘K
            </kbd>
          </button>
        )}

        <nav
          aria-label="Pages"
          className="-mx-0.5 mt-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-0.5 pb-1"
        >
          {person && (
            <Link
              to="/people/$personId/chat"
              params={{ personId: person.id }}
              className="flex items-center gap-2 rounded-[9px] px-2 py-1.5 text-[0.8125rem] font-medium text-muted transition-colors hover:bg-surface/60 hover:text-ink"
              activeProps={{
                className: "bg-accent-soft font-semibold text-accent-ink",
              }}
            >
              <MessageCircle size={15} aria-hidden />
              {CHAT_TITLE}
            </Link>
          )}
          <Place to="/" icon={<CalendarDays size={15} aria-hidden />}>
            Today
          </Place>
          {person && (
            <Link
              to="/people/$personId/browse"
              params={{ personId: person.id }}
              className="flex items-center gap-2 rounded-[9px] px-2 py-1.5 text-[0.8125rem] font-medium text-muted transition-colors hover:bg-surface/60 hover:text-ink"
              activeProps={{
                className: "bg-accent-soft font-semibold text-accent-ink",
              }}
            >
              <LayoutGrid size={15} aria-hidden />
              Browse
            </Link>
          )}

          {person && <HealthRecordNav person={person} />}
        </nav>

        <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-2">
          {person && connection !== "ended" && (
            <SyncStatus personId={person.id} />
          )}
          <SettingsLink
            group="sign-in"
            className={`flex items-center gap-2 rounded-[9px] px-2 py-1.5 text-[0.8125rem] font-medium text-muted transition-colors hover:bg-surface/60 hover:text-ink ${
              settingsOpen ? "bg-accent-soft font-semibold text-accent-ink" : ""
            }`}
          >
            <Settings size={15} aria-hidden />
            Settings
          </SettingsLink>
          <Place to="/help" icon={<CircleHelp size={15} aria-hidden />}>
            Help
          </Place>
          <Account />
        </div>
      </aside>

      <div data-pane="" className="flex min-w-0 flex-1 flex-col bg-page">
        <header
          data-toolbar=""
          className={`flex h-10 shrink-0 items-center gap-2 px-5 ${
            showTopTitle ? "border-b border-line bg-page/85 backdrop-blur" : ""
          }`}
        >
          {showTopTitle && (
            <h1 className="truncate text-[0.875rem] font-semibold">
              {titleOf(pathname)}
            </h1>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {showReminders && <RemindersMenu personId={pagePerson.id} />}
            {splitAvailable && (
              <button
                type="button"
                aria-pressed={splitOpen}
                onClick={toggleSplit}
                title="Toggle right Chat pane (⌘J)"
                className={`inline-flex items-center gap-1.5 rounded-[8px] border px-2.5 py-1 text-[0.75rem] font-semibold transition-colors ${
                  splitOpen
                    ? "border-transparent bg-accent-soft text-accent-ink"
                    : "border-line bg-surface text-muted hover:text-ink"
                }`}
              >
                <PanelRight size={13} aria-hidden />
                <span>⌘J Chat Split</span>
              </button>
            )}
          </div>
        </header>
        <Offline shown={connection === "offline"} />
        <main className="min-h-0 flex-1 overflow-auto">
          {connection === "ended" ? (
            <Ended alone={false} />
          ) : (
            <Suspense fallback={null}>
              <Outlet />
            </Suspense>
          )}
        </main>
      </div>

      {splitAvailable && <ChatSplitPane person={person} />}

      {person && connection !== "ended" && (
        <SearchDialog
          personId={person.id}
          open={searchOpen}
          onOpenChange={setSearchOpen}
        />
      )}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsDialog />
        </Suspense>
      )}
      <ReadingSheet />
      <AgentSheet />
      <QuestionSheet />
    </div>
  );
}

/** Sidebar order for the compact Health Record section. */
const RECORD_ORDER: readonly PageKind[] = [
  "lab_result",
  "medicine_use",
  "condition",
  "allergy",
  "symptom",
  "measurement",
  "care_event",
  "visit",
];

/** Each record page's icon in the sidebar. */
const KIND_ICONS: Record<PageKind, Icon> = {
  lab_result: FlaskConical,
  measurement: Ruler,
  medicine_use: Pill,
  visit: Stethoscope,
  condition: HeartPulse,
  allergy: ShieldAlert,
  symptom: Activity,
  care_event: Syringe,
};

/** Compact Health Record links with muted item counts. */
function HealthRecordNav({ person }: { person: Person }) {
  const overview = useOverview(person.id).data;
  const documents = useDocuments(person.id).data;
  const tiles = overview?.tiles;
  const openFollowUps = overview?.openFollowUps ?? 0;
  const docCount = documents?.length ?? 0;

  return (
    <>
      <p className="px-2 pt-3 pb-1 text-[0.65rem] font-semibold tracking-[0.05em] text-muted uppercase">
        Health Record
      </p>
      {RECORD_ORDER.map((kind) => {
        const count = tiles?.find((tile) => tile.kind === kind)?.count ?? 0;
        const KindIcon = KIND_ICONS[kind];
        return (
          <Link
            key={kind}
            to="/people/$personId/record/$kind"
            params={{ personId: person.id, kind }}
            className="flex items-center gap-2 rounded-[8px] px-2 py-1 text-[0.8125rem] text-muted transition-colors hover:bg-surface/60 hover:text-ink"
            activeProps={{
              className: "bg-accent-soft font-semibold text-accent-ink",
            }}
          >
            <KindIcon size={14} aria-hidden />
            <span className="truncate">{KIND_TITLES[kind]}</span>
            {count > 0 && (
              <span className="ml-auto text-[0.6875rem] text-muted tabular-nums">
                {count}
              </span>
            )}
          </Link>
        );
      })}
      <Link
        to="/people/$personId/follow-ups"
        params={{ personId: person.id }}
        className="flex items-center gap-2 rounded-[8px] px-2 py-1 text-[0.8125rem] text-muted transition-colors hover:bg-surface/60 hover:text-ink"
        activeProps={{
          className: "bg-accent-soft font-semibold text-accent-ink",
        }}
      >
        <CalendarClock size={14} aria-hidden />
        <span className="truncate">Follow-ups</span>
        {openFollowUps > 0 && (
          <span className="ml-auto text-[0.6875rem] text-muted tabular-nums">
            {openFollowUps}
          </span>
        )}
      </Link>
      <Link
        to="/people/$personId/documents"
        params={{ personId: person.id }}
        className="flex items-center gap-2 rounded-[8px] px-2 py-1 text-[0.8125rem] text-muted transition-colors hover:bg-surface/60 hover:text-ink"
        activeProps={{
          className: "bg-accent-soft font-semibold text-accent-ink",
        }}
      >
        <FileText size={14} aria-hidden />
        <span className="truncate">Documents</span>
        {docCount > 0 && (
          <span className="ml-auto text-[0.6875rem] text-muted tabular-nums">
            {docCount}
          </span>
        )}
      </Link>
    </>
  );
}

/** Formats how recently Apple Health synced, e.g. "2m", "3h", "2d". */
function relativeSyncAge(iso: string): string {
  const diffMs = Math.max(0, Date.now() - Date.parse(iso));
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${String(mins)}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${String(hours)}h`;
  const days = Math.floor(hours / 24);
  return `${String(days)}d`;
}

/** Subtle green sync status indicator pinned above Settings when iPhone has synced. */
function SyncStatus({ personId }: { personId: string }) {
  const history = useHealthHistory(personId).data;
  if (!history?.hasSource || history.lastSyncAt === null) return null;
  return (
    <div className="flex items-center gap-1.5 px-2 py-1 text-[0.6875rem] text-muted">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-chart-4" />
      <span className="truncate">
        iPhone synced · {relativeSyncAge(history.lastSyncAt)}
      </span>
    </div>
  );
}

function Offline({ shown }: { shown: boolean }) {
  if (!shown) return null;
  return (
    <p role="status" className="bg-accent-soft px-5 py-2 text-accent-ink">
      Rufi can't be reached. If you stopped it, run{" "}
      <code className="font-mono">pnpm start</code> and use its new link.
    </p>
  );
}

/** The session is over; `alone`: no toolbar above it, so its title leads. */
function Ended({ alone }: { alone: boolean }) {
  const Title = alone ? "h1" : "h2";
  return (
    <div role="alert" className="mx-auto mt-24 max-w-sm">
      <Title className="text-xl font-semibold">This session has ended</Title>
      <p className="mt-2 text-muted">
        Open Rufi again from the terminal: run{" "}
        <code className="font-mono">pnpm start</code>.
      </p>
    </div>
  );
}

function Place({
  to,
  icon,
  children,
}: {
  to: "/" | "/help";
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <Link
      to={to}
      activeOptions={{ exact: to === "/" }}
      className="flex items-center gap-2 rounded-[9px] px-2 py-1.5 text-[0.8125rem] font-medium text-muted transition-colors hover:bg-surface/60 hover:text-ink"
      activeProps={{
        className: "bg-accent-soft font-semibold text-accent-ink",
      }}
    >
      {icon}
      {children}
    </Link>
  );
}

/** Sign-in reminder at the bottom of the sidebar only when no provider is signed in. */
function Account() {
  const status = useStatus().data;
  if (status === undefined) return null;
  const states = Object.values(status).map((provider) => provider.state);
  if (states.includes("signed_in")) return null;
  return (
    <Link
      to="/sign-in"
      className="px-2 pt-1 text-xs text-accent-ink hover:underline"
    >
      {states.includes("signed_out") ? "Not signed in" : "AI can't start"}
    </Link>
  );
}
