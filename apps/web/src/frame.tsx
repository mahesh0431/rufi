// The shell of the Mac and web app: the sidebar (Focus, Rufi, My Health with
// its nine pages on a rail, then Documents, Visit briefs and Follow-ups,
// Settings and Help), ⌘K quick search, calm notifications at the page's top
// right, and Rufi's floating ChatDock ("chat everywhere") on reading pages.
// Each page has its own title. While the chat shows a document beside it the
// sidebar tucks away, so there are two panes. Holds the person's live stream
// on every page so saves show immediately.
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
  CircleHelp,
  ClipboardList,
  FileText,
  FlaskConical,
  FolderHeart,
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
  Thermometer,
  WifiOff,
} from "lucide-react";
import type { Person } from "@rufi/contracts";
import type { PageKind } from "@rufi/contracts/record";
import { lazy, Suspense, type ReactNode, useEffect, useState } from "react";
import { type Connection, useConnection } from "./api.ts";
import { useAppearance } from "./appearance.tsx";
import { CHAT_TITLE, ChatDock } from "./chat.tsx";
import { useSource } from "./source.ts";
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
  useVitals,
} from "./reads.ts";
import { isPageKind, KIND_TITLES } from "./record-kinds.ts";
import { SearchDialog } from "./search.tsx";
import { SettingsLink, useSettingsGroup } from "./settings-link.tsx";
import { buttonLook, ICON, type Icon } from "./ui.tsx";

const FirstRun = lazy(() =>
  import("./first-run.tsx").then((m) => ({ default: m.FirstRun })),
);
const SettingsDialog = lazy(() =>
  import("./settings.tsx").then((m) => ({ default: m.SettingsDialog })),
);

/** Whether the address is a person's chat page. */
const isChatPage = (pathname: string) =>
  /^\/people\/[^/]+\/chat$/.test(pathname);

/** Whether the address is a person's My Health page (or legacy Browse), or a thread's. */
const isMyHealthPage = (pathname: string) =>
  /^\/people\/[^/]+\/(health|browse|threads\/[^/]+)$/.test(pathname);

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
  const tucked =
    useSource((state) => state.source !== null) && isChatPage(pathname);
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

  const offline = connection === "offline";

  return (
    <div data-frame="" className="flex h-full">
      {/* Beside an open document the sidebar tucks away; it slides back. */}
      <div
        inert={tucked}
        data-tucked={tucked ? "" : undefined}
        className={`shrink-0 overflow-hidden transition-[width] duration-300 ease-out motion-reduce:transition-none ${tucked ? "w-0" : "w-[232px] max-[900px]:w-[208px]"}`}
      >
        <aside
          data-sidebar=""
          className="flex h-full w-[232px] flex-col border-r border-line bg-side px-2.5 pt-3 pb-3 max-[900px]:w-[208px]"
        >
          <div className="flex items-center pb-2">
            {person ? (
              <SettingsLink
                group="general"
                className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1 text-sm font-semibold hover:bg-hover ${
                  settingsGroup === "general" ? "bg-chosen" : ""
                }`}
              >
                <span
                  aria-hidden
                  className="grid size-[26px] shrink-0 place-items-center rounded-full bg-chosen text-[0.6875rem]"
                >
                  {initials(person.displayName)}
                </span>
                <span title="Profile" className="truncate">
                  {person.displayName}
                </span>
              </SettingsLink>
            ) : (
              <p className="truncate px-2 font-semibold">Rufi</p>
            )}
          </div>

          {person && connection !== "ended" && (
            <button
              type="button"
              onClick={() => {
                setSearchOpen(true);
              }}
              className="mb-2 flex h-8 shrink-0 items-center justify-between gap-2 rounded-lg border border-line bg-surface px-2.5 text-muted transition-colors hover:text-ink"
            >
              <span className="flex items-center gap-2 truncate">
                <Search size={15} aria-hidden />
                <span>Search…</span>
              </span>
              <kbd aria-hidden className="font-sans text-[0.6875rem]">
                ⌘K
              </kbd>
            </button>
          )}

          <nav
            aria-label="Pages"
            className="-mx-0.5 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-0.5 py-0.5"
          >
            <Place to="/" icon={<Sunrise size={16} aria-hidden />}>
              Focus
            </Place>
            {person && (
              <Link
                to="/people/$personId/chat"
                params={{ personId: person.id }}
                className={NAV_ROW}
                activeProps={{ className: NAV_CHOSEN }}
              >
                <MessageCircle size={16} aria-hidden />
                {CHAT_TITLE}
              </Link>
            )}

            {person && <MyHealthNav person={person} pathname={pathname} />}
          </nav>

          <div className="mt-auto flex flex-col gap-px pt-2">
            <SettingsLink
              group="general"
              className={`${NAV_ROW} ${settingsOpen ? NAV_CHOSEN : ""}`}
            >
              <Settings size={16} aria-hidden />
              Settings
            </SettingsLink>
            <Place to="/help" icon={<CircleHelp size={16} aria-hidden />}>
              Help
            </Place>
            <Account />
          </div>
        </aside>
      </div>

      <div
        data-pane=""
        className="@container/pane relative flex min-w-0 flex-1 flex-col bg-page"
      >
        {connection !== "ended" && (
          <div
            data-floating-notifications=""
            className="pointer-events-none absolute top-6 right-3.5 z-20 flex items-center"
          >
            <div className="pointer-events-auto">
              <NotificationsMenu
                connection={connection}
                personId={person?.id}
              />
            </div>
          </div>
        )}
        {/* The chat's page says it over the message box instead. */}
        <Offline shown={offline && !isChatPage(pathname)} />
        {/* With the bar, the page ends above the room it floats in, so it
            never covers a row or a button. */}
        <main
          className={`relative min-h-0 flex-1 overflow-auto ${bar ? "pb-[76px]" : ""}`}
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

/** The record's pages in the sidebar, in order; Signals follows them. */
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
  symptom: Thermometer,
  care_event: Syringe,
};

const NAV_ROW =
  "flex h-8 shrink-0 items-center gap-2.5 rounded-[7px] px-2.5 text-[0.84375rem] font-medium text-ink transition-colors hover:bg-hover focus-visible:outline-offset-[-2px] [&>svg]:shrink-0 [&>svg]:text-muted";
/** The page you are on: grey, so teal stays for what you can do. */
const NAV_CHOSEN = "bg-chosen hover:bg-chosen font-semibold [&>svg]:text-ink";

/** "AN" for Asha Nair. */
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase())
    .filter((_, index, all) => index === 0 || index === all.length - 1)
    .join("");

function Count({ of: count }: { of: number }) {
  if (count === 0) return null;
  return (
    <span className="ml-auto text-xs font-normal text-muted tabular-nums">
      {count}
    </span>
  );
}

/**
 * My Health and its nine pages, on a quiet rail under it, the open one with
 * a bar on the rail; then Documents, Visit briefs and Follow-ups.
 */
function MyHealthNav({
  person,
  pathname,
}: {
  person: Person;
  pathname: string;
}) {
  const overview = useOverview(person.id).data;
  const documents = useDocuments(person.id).data;
  const briefs = useBriefs(person.id).data;
  const vitals = useVitals(person.id).data?.vitals.length;
  const params = { personId: person.id };
  const countOf = (kind: PageKind) =>
    // Vitals has each measurement once, however many times it was taken.
    kind === "measurement" && vitals !== undefined
      ? vitals
      : (overview?.tiles.find((tile) => tile.kind === kind)?.count ?? 0);

  const look = (chosen: boolean) => ({
    "aria-current": chosen ? ("page" as const) : undefined,
    className: `${NAV_ROW} ${chosen ? NAV_CHOSEN : ""}`,
  });
  const child = (chosen: boolean) => ({
    "aria-current": chosen ? ("page" as const) : undefined,
    className: `relative flex h-[29px] shrink-0 items-center gap-[9px] rounded-[7px] px-2.5 transition-colors focus-visible:outline-offset-[-2px] [&>svg]:shrink-0 ${
      chosen
        ? "bg-chosen font-semibold text-ink before:absolute before:inset-y-[5px] before:-left-[13px] before:w-[3px] before:rounded-full before:bg-ink"
        : "text-muted hover:bg-hover hover:text-ink"
    }`,
  });

  return (
    <>
      <Link
        to="/people/$personId/health"
        params={params}
        {...look(isMyHealthPage(pathname))}
      >
        <FolderHeart size={16} aria-hidden />
        My Health
      </Link>
      <div
        role="group"
        aria-label="My Health pages"
        className="my-0.5 ml-[17px] flex shrink-0 flex-col gap-px border-l border-mark pl-[11px]"
      >
        {RECORD_ORDER.map((kind) => {
          const KindIcon = KIND_ICONS[kind];
          return (
            <Link
              key={kind}
              to="/people/$personId/record/$kind"
              params={{ ...params, kind }}
              {...child(
                recordKind(pathname) === kind ||
                  (kind === "lab_result" && isTestPage(pathname)) ||
                  (kind === "visit" && isVisitPage(pathname)),
              )}
            >
              <KindIcon size={14} aria-hidden />
              <span className="truncate">{KIND_TITLES[kind]}</span>
              <Count of={countOf(kind)} />
            </Link>
          );
        })}
        <Link
          to="/people/$personId/signals"
          params={params}
          {...child(isSignalsPage(pathname))}
        >
          <Activity size={14} aria-hidden />
          <span className="truncate">Signals</span>
        </Link>
      </div>

      <hr className="mx-2.5 my-2 border-line" />

      <Link
        to="/people/$personId/documents"
        params={params}
        {...look(isDocumentsPage(pathname))}
      >
        <FileText size={16} aria-hidden />
        <span className="truncate">Documents</span>
        <Count of={documents?.length ?? 0} />
      </Link>
      <Link
        to="/people/$personId/briefs"
        params={params}
        {...look(isBriefsListPage(pathname) || isBriefPage(pathname))}
      >
        <ClipboardList size={16} aria-hidden />
        <span className="truncate">Visit briefs</span>
        <Count of={briefs?.length ?? 0} />
      </Link>
      <Link
        to="/people/$personId/follow-ups"
        params={params}
        {...look(isFollowUpsPage(pathname))}
      >
        <CalendarClock size={16} aria-hidden />
        <span className="truncate">Follow-ups</span>
        <Count of={overview?.openFollowUps ?? 0} />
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

function Offline({ shown }: { shown: boolean }) {
  if (!shown) return null;
  return (
    <p
      role="status"
      className="shrink-0 bg-accent-soft py-2 pr-14 pl-5 text-accent-ink"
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
      className={NAV_ROW}
      activeProps={{ className: NAV_CHOSEN }}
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
