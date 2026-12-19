// Unified Calm Mac shell: slim 212px sidebar (Focus · Rufi · MY HEALTH with
// My Health, collapsible Health Record shortcuts, and Signals + Settings/Help),
// ⌘K quick search dialog, frosted draggable top header bar with calm
// notifications, and Rufi's floating ChatDock ("chat everywhere") on reading pages.
// Holds the person's live stream on every page so saves show immediately.
import { Popover } from "@base-ui/react/popover";
import {
  Link,
  Outlet,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import {
  Activity,
  Bell,
  CalendarClock,
  ChevronRight,
  CircleHelp,
  ClipboardList,
  FileText,
  FlaskConical,
  HeartPulse,
  LogIn,
  MessageCircle,
  Pill,
  Ruler,
  Search,
  Settings,
  ShieldAlert,
  Stethoscope,
  Sunrise,
  Syringe,
  WifiOff,
} from "lucide-react";
import type { Person } from "@rufi/contracts";
import type { PageKind } from "@rufi/contracts/record";
import { lazy, Suspense, type ReactNode, useEffect, useState } from "react";
import { type Connection, useConnection } from "./api.ts";
import { useAppearance } from "./appearance.tsx";
import { CHAT_TITLE, ChatDock } from "./chat.tsx";
import { Dog } from "./dog.tsx";
import { retain } from "./live.ts";
import { resetPanel } from "./panel.ts";
import { AgentSheet } from "./agents.tsx";
import { QuestionSheet } from "./question.tsx";
import { ReadingSheet } from "./reading.tsx";
import {
  useBriefs,
  useDocuments,
  useFirstRun,
  useOverview,
  usePeople,
  useStatus,
} from "./reads.ts";
import { isPageKind, KIND_TITLES } from "./record-kinds.ts";
import { RemindersMenu } from "./reminders.tsx";
import { SearchDialog } from "./search.tsx";
import { SettingsLink, useSettingsGroup } from "./settings-link.tsx";
import { SidebarDog } from "./sidebar-dog.tsx";
import { buttonLook, ICON, type Icon } from "./ui.tsx";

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

/** Whether the address is a person's My Health page (or legacy Browse). */
const isMyHealthPage = (pathname: string) =>
  /^\/people\/[^/]+\/(health|browse)$/.test(pathname);

/** Whether the address is a person's Signals hub or metric detail page. */
const isSignalsPage = (pathname: string) =>
  /^\/people\/[^/]+\/signals(\/[^/]+)?$/.test(pathname);

/** Whether the address is a person's Visit briefs list page. */
const isBriefsListPage = (pathname: string) =>
  /^\/people\/[^/]+\/briefs$/.test(pathname);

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

/** Whether the address belongs under the Health Record branch. */
const isRecordBranch = (pathname: string) =>
  recordKind(pathname) !== undefined ||
  isFollowUpsPage(pathname) ||
  isDocumentsPage(pathname) ||
  isBriefsListPage(pathname) ||
  isBriefPage(pathname) ||
  isVisitPage(pathname) ||
  isTestPage(pathname);

/**
 * Whether the page has the chat bar: the pages where you read your health.
 * Not the chat's page (it has its own box), Help or Sign in.
 */
const hasBar = (pathname: string) =>
  pathname === "/" ||
  isMyHealthPage(pathname) ||
  isSignalsPage(pathname) ||
  isRecordBranch(pathname);

/** Pages that render their own primary `<h1>`, so the minimal top bar never repeats a title. */
const ownsTitle = (pathname: string) =>
  pathname === "/" ||
  isMyHealthPage(pathname) ||
  isSignalsPage(pathname) ||
  isBriefsListPage(pathname) ||
  isChatPage(pathname) ||
  isHelpPage(pathname);

/** Compact page title for sub-pages that don't render their own `<h1>`. */
function titleOf(pathname: string): string {
  const kind = recordKind(pathname);
  if (isChatPage(pathname)) return CHAT_TITLE;
  if (isMyHealthPage(pathname)) return "My Health";
  if (isSignalsPage(pathname)) return "Signals";
  if (isBriefsListPage(pathname)) return "Visit briefs";
  if (kind !== undefined) return KIND_TITLES[kind];
  if (isFollowUpsPage(pathname)) return "Follow-ups";
  if (isDocumentsPage(pathname)) return "Documents";
  if (isBriefPage(pathname)) return "Visit brief";
  if (isVisitPage(pathname)) return "Visit";
  if (isTestPage(pathname)) return "Test";
  return TITLES[pathname.split("/")[1] ?? ""] ?? "Focus";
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
  const [searchOpen, setSearchOpen] = useState(false);

  const bar =
    person !== undefined && connection !== "ended" && hasBar(pathname);
  const streaming = welcomed && connection !== "ended" ? person?.id : undefined;

  useEffect(
    () => (streaming === undefined ? undefined : retain(streaming)),
    [streaming],
  );

  // Another page, or another person's: the panel closes, and forgets where
  // focus was.
  useEffect(() => {
    resetPanel();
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
  const chat = isChatPage(pathname);
  const offline = connection === "offline";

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
              group="general"
              className={`min-w-0 truncate rounded-md px-1 py-0.5 font-semibold hover:bg-surface/60 ${
                settingsGroup === "general"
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
          <Place to="/" icon={<Sunrise size={15} aria-hidden />}>
            Focus
          </Place>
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

          {person && <MyHealthNav person={person} pathname={pathname} />}
        </nav>

        <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-2">
          <SettingsLink
            group="general"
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

      <div
        data-pane=""
        className="relative flex min-w-0 flex-1 flex-col bg-page"
      >
        <header
          data-toolbar=""
          className="absolute top-0 right-2 left-0 z-10 flex h-[48px] items-center gap-2 border-b border-line/50 pr-3 pl-5"
        >
          {showTopTitle && (
            <h1 className="truncate text-[0.875rem] font-semibold">
              {titleOf(pathname)}
            </h1>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {showReminders && <RemindersMenu personId={pagePerson.id} />}
            {connection !== "ended" && (
              <NotificationsMenu
                connection={connection}
                personId={person?.id}
              />
            )}
          </div>
        </header>
        <Offline shown={offline} inFrame />
        {/* With the bar, the page ends above the room it floats in, so it
            never covers a row or a button. Standard pages pad below the
            frosted header; Chat scrolls right underneath it via its inner
            transcript padding. */}
        <main
          className={`min-h-0 flex-1 overflow-auto ${!chat && !offline ? "scroll-pt-[56px] pt-[48px]" : ""} ${bar ? "pb-[76px]" : ""}`}
        >
          {connection === "ended" ? (
            <Ended alone={false} />
          ) : (
            <Suspense fallback={null}>
              <Outlet />
            </Suspense>
          )}
        </main>
      </div>

      {bar && <ChatDock person={person} />}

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

/** Sidebar order for the collapsible Health Record shortcuts. */
const RECORD_ORDER: readonly PageKind[] = [
  "lab_result",
  "measurement",
  "medicine_use",
  "visit",
  "condition",
  "allergy",
  "symptom",
  "care_event",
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

const HEALTH_RECORD_OPEN_KEY = "rufi.sidebar.healthRecordOpen";

function readHealthRecordOpen(): boolean {
  try {
    return localStorage.getItem(HEALTH_RECORD_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function writeHealthRecordOpen(open: boolean): boolean {
  try {
    localStorage.setItem(HEALTH_RECORD_OPEN_KEY, open ? "1" : "0");
    return true;
  } catch {
    return false;
  }
}

/** MY HEALTH section: clickable My Health hub, collapsible Health Record shortcuts, and Signals. */
function MyHealthNav({
  person,
  pathname,
}: {
  person: Person;
  pathname: string;
}) {
  const [expanded, setExpanded] = useState(readHealthRecordOpen);
  const overview = useOverview(person.id).data;
  const documents = useDocuments(person.id).data;
  const briefs = useBriefs(person.id).data;
  const tiles = overview?.tiles;
  const openFollowUps = overview?.openFollowUps ?? 0;
  const docCount = documents?.length ?? 0;
  const briefCount = briefs?.length ?? 0;
  const onRecordSubpage = isRecordBranch(pathname);

  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      writeHealthRecordOpen(next);
      return next;
    });
  };

  return (
    <>
      <p className="px-2 pt-3 pb-1 text-[0.65rem] font-semibold tracking-[0.05em] text-muted uppercase">
        My Health
      </p>
      <Link
        to="/people/$personId/health"
        params={{ personId: person.id }}
        className="flex items-center gap-2 rounded-[9px] px-2 py-1.5 text-[0.8125rem] font-medium text-muted transition-colors hover:bg-surface/60 hover:text-ink"
        activeProps={{
          className: "bg-accent-soft font-semibold text-accent-ink",
        }}
      >
        <HeartPulse size={15} aria-hidden />
        <span className="truncate">My Health</span>
      </Link>

      <div
        className={`flex items-center rounded-[9px] transition-colors ${
          !expanded && onRecordSubpage
            ? "bg-accent-soft font-semibold text-accent-ink"
            : "text-muted hover:bg-surface/60 hover:text-ink"
        }`}
      >
        <Link
          to="/people/$personId/health"
          params={{ personId: person.id }}
          hash="health-record"
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-1 pl-2 text-[0.8125rem] font-medium"
        >
          <ClipboardList size={15} aria-hidden />
          <span className="truncate">Health Record</span>
        </Link>
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={
            expanded
              ? "Collapse Health Record shortcuts"
              : "Expand Health Record shortcuts"
          }
          onClick={toggleExpanded}
          className="flex size-7 shrink-0 items-center justify-center rounded-[7px] text-muted transition-colors hover:bg-surface/80 hover:text-ink"
        >
          <ChevronRight
            size={14}
            aria-hidden
            className={`transition-transform ${expanded ? "rotate-90" : ""}`}
          />
        </button>
      </div>

      {expanded && (
        <div className="flex flex-col gap-0.5 pl-3">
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
          <Link
            to="/people/$personId/briefs"
            params={{ personId: person.id }}
            className="flex items-center gap-2 rounded-[8px] px-2 py-1 text-[0.8125rem] text-muted transition-colors hover:bg-surface/60 hover:text-ink"
            activeProps={{
              className: "bg-accent-soft font-semibold text-accent-ink",
            }}
          >
            <ClipboardList size={14} aria-hidden />
            <span className="truncate">Visit briefs</span>
            {briefCount > 0 && (
              <span className="ml-auto text-[0.6875rem] text-muted tabular-nums">
                {briefCount}
              </span>
            )}
          </Link>
        </div>
      )}

      <Link
        to="/people/$personId/signals"
        params={{ personId: person.id }}
        className="flex items-center gap-2 rounded-[9px] px-2 py-1.5 text-[0.8125rem] font-medium text-muted transition-colors hover:bg-surface/60 hover:text-ink"
        activeProps={{
          className: "bg-accent-soft font-semibold text-accent-ink",
        }}
      >
        <Activity size={15} aria-hidden />
        <span className="truncate">Signals</span>
      </Link>
    </>
  );
}

/** Calm header notifications: renders nothing at rest, surfaces only actionable items. */
function NotificationsMenu({
  connection,
  personId,
}: {
  connection: Connection;
  personId: string | undefined;
}) {
  if (personId === undefined) {
    return <NotificationsPopover connection={connection} openFollowUps={0} />;
  }
  return <PersonNotifications connection={connection} personId={personId} />;
}

function PersonNotifications({
  connection,
  personId,
}: {
  connection: Connection;
  personId: string;
}) {
  const openFollowUps = useOverview(personId).data?.openFollowUps ?? 0;
  return (
    <NotificationsPopover
      connection={connection}
      personId={personId}
      openFollowUps={openFollowUps}
    />
  );
}

type NotificationItem =
  | {
      id: string;
      label: string;
      icon: Icon;
      to: "/sign-in";
    }
  | {
      id: string;
      label: string;
      icon: Icon;
      to: "/people/$personId/follow-ups";
      params: { personId: string };
    }
  | {
      id: string;
      label: string;
      icon: Icon;
    };

function NotificationsPopover({
  connection,
  personId,
  openFollowUps,
}: {
  connection: Connection;
  personId?: string;
  openFollowUps: number;
}) {
  const status = useStatus().data;
  const items: NotificationItem[] = [];

  if (connection === "offline") {
    items.push({
      id: "offline",
      label: "Can't reach Rufi",
      icon: WifiOff,
    });
  }

  if (status !== undefined) {
    const states = Object.values(status).map((provider) => provider.state);
    if (!states.includes("signed_in")) {
      items.push({
        id: "ai-auth",
        label: states.includes("signed_out")
          ? "AI not signed in"
          : "AI can't start",
        icon: LogIn,
        to: "/sign-in",
      });
    }
  }

  if (personId !== undefined && openFollowUps > 0) {
    items.push({
      id: "follow-ups",
      label:
        openFollowUps === 1
          ? "1 open follow-up"
          : `${String(openFollowUps)} open follow-ups`,
      icon: CalendarClock,
      to: "/people/$personId/follow-ups",
      params: { personId },
    });
  }

  if (items.length === 0) return null;

  return <NotificationsPopoverTrigger items={items} />;
}

function NotificationsPopoverTrigger({ items }: { items: NotificationItem[] }) {
  const [open, setOpen] = useState(false);

  const label =
    items.length === 1
      ? "1 notification"
      : `${String(items.length)} notifications`;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={label}
        className={`${buttonLook({ look: "quiet", shape: "icon" })} relative`}
      >
        <Bell size={ICON} aria-hidden />
        <span
          aria-hidden
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-accent"
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          className="z-30"
        >
          <Popover.Popup className="z-30 w-72 rounded-xl bg-surface/95 p-1.5 shadow-menu backdrop-blur-xl outline-none">
            <Popover.Title className="px-2 pt-1 pb-1 text-xs font-medium text-muted">
              Notifications
            </Popover.Title>
            <ul className="flex flex-col gap-0.5">
              {items.map((item) => {
                const ItemIcon = item.icon;
                const rowClass =
                  "flex items-center gap-2 rounded-lg px-2 py-1.5 text-[0.8125rem] text-ink transition-colors hover:bg-side";
                if ("to" in item) {
                  return (
                    <li key={item.id}>
                      {item.to === "/sign-in" ? (
                        <Link
                          to="/sign-in"
                          onClick={() => {
                            setOpen(false);
                          }}
                          className={rowClass}
                        >
                          <ItemIcon
                            size={15}
                            className="shrink-0 text-muted"
                            aria-hidden
                          />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      ) : (
                        <Link
                          to="/people/$personId/follow-ups"
                          params={item.params}
                          onClick={() => {
                            setOpen(false);
                          }}
                          className={rowClass}
                        >
                          <ItemIcon
                            size={15}
                            className="shrink-0 text-muted"
                            aria-hidden
                          />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      )}
                    </li>
                  );
                }
                return (
                  <li
                    key={item.id}
                    className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[0.8125rem] text-ink"
                  >
                    <ItemIcon
                      size={15}
                      className="shrink-0 text-muted"
                      aria-hidden
                    />
                    <span className="truncate">{item.label}</span>
                  </li>
                );
              })}
            </ul>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Offline({
  shown,
  inFrame = false,
}: {
  shown: boolean;
  inFrame?: boolean;
}) {
  if (!shown) return null;
  return (
    <p
      role="status"
      className={`${inFrame ? "mt-[48px] shrink-0 " : ""}bg-accent-soft px-5 py-2 text-accent-ink`}
    >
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
