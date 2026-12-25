// Focus follows the person’s layout. A signal only shows the reporting day’s data.
import type { Person } from "@rufi/contracts";
import type { HomeBlock } from "@rufi/contracts/home";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileUp, MessageCircle, Pencil, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { describe } from "./documents.tsx";
import { useDoseLogs } from "./dose-log.ts";
import { upcoming, visitTitle } from "./due.ts";
import {
  DosesCard,
  focusReading,
  FocusSignal,
  FocusWidget,
  NewerWidget,
} from "./focus-cards.tsx";
import { FocusGallery } from "./focus-gallery.tsx";
import { ComingUp, NeedsYou, RecentSaves, summaryOf } from "./focus-lists.tsx";
import { blockName, isOwnCard, richWidget, withLook } from "./focus-look.ts";
import { blockKey, moveFocus } from "./focus-order.ts";
import { FocusGrid } from "./focus.tsx";
import { askRufi, chatPage, openPanel } from "./panel.ts";
import {
  useDeviceOverview,
  useDocuments,
  useHome,
  useOverview,
  useToday,
} from "./reads.ts";
import { formatDayShort, localIsoDate } from "./signals.tsx";
import { DoseTroubles } from "./today.tsx";
import { buttonLook, ICON, Problem } from "./ui.tsx";
import { focusProviders } from "./widgets/focus-providers.ts";
import type { WidgetPlace } from "./widgets/routes.ts";

export function OverviewPage({ person }: { person: Person }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => {
      setNow(new Date());
    };
    const timer = setInterval(tick, 60_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const navigate = useNavigate();
  const { home, edit, conflict } = useHome(person.id);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<ReturnType<typeof blockKey>>();
  useEffect(() => {
    if (!added) return;
    const timeout = setTimeout(() => {
      setAdded(undefined);
    }, 1000);
    return () => {
      clearTimeout(timeout);
    };
  }, [added]);
  // Add to Focus closes on a choice, and every button waits for the save:
  // then the keyboard goes to the card, or to Add when it isn't there.
  const page = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const chosen = useRef<string>(undefined);
  useEffect(() => {
    if (edit.isPending || chosen.current === undefined) return;
    const card = edit.isError
      ? null
      : page.current?.querySelector<HTMLElement>(
          `[data-card=${JSON.stringify(chosen.current)}] > button`,
        );
    chosen.current = undefined;
    // Someone who moved on meanwhile stays where they are.
    if (document.activeElement !== document.body) return;
    (card ?? addButton.current)?.focus({ preventScroll: true });
  }, [edit.isPending, edit.isError]);
  const askToChange = (draft: string) => {
    setAdding(false);
    setEditing(false);
    edit.reset();
    if (askRufi(person.id, [], draft)) void navigate(chatPage(person.id));
  };
  const devices = useDeviceOverview(person.id);
  const overview = useOverview(person.id);
  const todayDoses = useToday(person.id);
  const data = overview.data;
  const todayStr = devices.data?.today ?? localIsoDate(now);
  const synced = devices.data?.lastSyncAt
    ? new Date(devices.data.lastSyncAt).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;

  // A read that failed leaves the one before, whose doses may be logged by
  // now: none show until it is read again.
  const dosesDay = todayDoses.isError ? undefined : todayDoses.data;
  const logs = useDoseLogs(person.id, dosesDay);
  const focusData = {
    now,
    today: dosesDay,
    overview: data,
    devices: devices.data,
    pending: logs.pending,
    held: logs.held,
  };
  const read =
    !todayDoses.isPending && !overview.isPending && !devices.isPending;
  const providers = read ? focusProviders(focusData) : undefined;
  const openPlace = (place: WidgetPlace) => {
    const params = { personId: person.id };
    switch (place.page) {
      case "focus":
        return;
      case "medicines":
        return void navigate({
          to: "/people/$personId/record/$kind",
          params: { ...params, kind: "medicine_use" },
        });
      case "follow-ups":
        return void navigate({ to: "/people/$personId/follow-ups", params });
      case "signals":
        return void navigate({ to: "/people/$personId/signals", params });
      case "signal":
        return void navigate({
          to: "/people/$personId/signals/$metric",
          params: { ...params, metric: place.metric },
        });
      case "chat":
        if (place.prompt === "" || askRufi(person.id, [], place.prompt)) {
          void navigate(chatPage(person.id));
        }
    }
  };

  // By their titles, as everywhere; the file's name until the list is read.
  const documents = useDocuments(person.id).data;
  const pendingDocuments = (data?.needsYou.documents ?? []).map((waiting) => {
    const document = documents?.find(({ id }) => id === waiting.id);
    return document ? { ...waiting, name: describe(document).name } : waiting;
  });
  const allFollowUps = data?.needsYou.followUps ?? [];
  const dueFollowUps = allFollowUps.filter(
    (item) => item.state !== "coming_up",
  );
  const coming = upcoming(data?.needsYou);
  const first = coming[0];
  const hasNeedsYou = pendingDocuments.length > 0 || dueFollowUps.length > 0;
  const hasComingUp = coming.length > 0;
  const hasRecent = (data?.recent.length ?? 0) > 0;
  const hasClinicalRecords =
    (data?.tiles.some(
      (tile) => tile.count > 0 || tile.noneKnown !== undefined,
    ) ??
      false) ||
    (data?.openFollowUps ?? 0) > 0 ||
    (dosesDay?.upcoming ?? false);

  // Only said once everything is read, and true whatever Focus shows.
  const nothingWaiting =
    data !== undefined &&
    dosesDay !== undefined &&
    !devices.isPending &&
    !hasNeedsYou &&
    dosesDay.doses.every((dose) => dose.logged !== undefined);

  const state = home.data;
  // Rufi's own first layout fills the Mac's row with its two signals.
  const blocks = (state?.layout.blocks ?? []).map((block) =>
    state?.isDefault === true && block.kind === "signal"
      ? { size: "wide" as const, ...block }
      : block,
  );
  const save = (next: readonly HomeBlock[]) => {
    if (!state || edit.isPending) return;
    edit.mutate(
      {
        baseRevision: state.revision,
        layout: { ...state.layout, blocks: next },
      },
      {
        onError: () => {
          setAdded(undefined);
        },
      },
    );
  };
  const listed = { personId: person.id, now: new Date(overview.dataUpdatedAt) };
  const lists = {
    needs: hasNeedsYou && (
      <NeedsYou
        {...listed}
        documents={pendingDocuments}
        followUps={dueFollowUps}
      />
    ),
    upcoming: hasComingUp && <ComingUp {...listed} items={coming} />,
    recent: hasRecent && data && (
      <RecentSaves changes={data.recent} now={now} />
    ),
  };
  const shown = (block: HomeBlock) => {
    switch (block.kind) {
      case "widget":
        return true;
      case "doses":
        return (dosesDay?.doses.length ?? 0) > 0;
      case "signal":
        return (
          block.when !== "available" ||
          focusReading(devices.data, block.metric) !== undefined
        );
      case "needs":
      case "upcoming":
      case "recent":
        return Boolean(lists[block.kind]);
    }
  };
  const visible = blocks.filter(shown);
  const card = (block: HomeBlock) => {
    const widget = isOwnCard(block) ? undefined : richWidget(block);
    if (widget) {
      return (
        <FocusWidget
          block={block}
          widget={widget}
          providers={providers}
          onDose={logs.onDose}
          open={openPlace}
        />
      );
    }
    switch (block.kind) {
      case "needs":
      case "upcoming":
      case "recent":
        return lists[block.kind];
      case "signal":
        return (
          <Link
            to="/people/$personId/signals/$metric"
            params={{ personId: person.id, metric: block.metric }}
            className="block rounded-xl transition-opacity hover:opacity-90"
          >
            <FocusSignal
              data={devices.data}
              block={block}
              empty={
                devices.error
                  ? "Unavailable"
                  : devices.isPending
                    ? "Loading…"
                    : "No data today"
              }
            />
          </Link>
        );
      case "doses":
        return (
          dosesDay && (
            <DosesCard
              personId={person.id}
              today={dosesDay}
              pending={logs.pending}
              held={logs.held}
              press={logs.press}
            />
          )
        );
      case "widget":
        return <NewerWidget block={block} />;
    }
  };
  return (
    <div
      ref={page}
      className="mx-auto max-w-[1160px] px-gutter pt-[26px] pb-24"
    >
      <div className="@container">
        <div
          data-page-head=""
          className={`mb-4 flex min-h-[48px] items-center justify-between gap-2 pr-11 ${editing ? "sticky top-0 z-20 bg-page/90 py-1 backdrop-blur-md" : ""}`}
        >
          {editing ? (
            <>
              <button
                ref={addButton}
                className="flex items-center gap-1 rounded-full border border-line bg-surface px-4 py-2 font-semibold text-accent-ink shadow-sm transition-colors hover:bg-side"
                disabled={edit.isPending}
                onClick={() => {
                  setAdding(true);
                }}
              >
                <Plus size={ICON} aria-hidden /> Add
              </button>
              <button
                className="rounded-full bg-accent px-4 py-2 font-semibold text-on-accent shadow-sm transition-colors hover:bg-accent-hover"
                disabled={edit.isPending}
                onClick={() => {
                  setAdded(undefined);
                  setEditing(false);
                  edit.reset();
                }}
              >
                Done
              </button>
            </>
          ) : (
            <>
              <div>
                <h1 className="text-2xl leading-[30px] font-bold tracking-tight">
                  Focus
                </h1>
                <p className="mt-0.5 text-muted">
                  {formatDayShort(todayStr)}
                  {synced && ` · Last synced ${synced}`}
                </p>
              </div>
              {state && (
                <button
                  aria-label="Edit Focus"
                  className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted opacity-45 transition-opacity hover:opacity-100 focus-visible:opacity-100"
                  onClick={() => {
                    setEditing(true);
                  }}
                >
                  <Pencil size={18} aria-hidden />
                </button>
              )}
            </>
          )}
        </div>
        {adding && (
          <FocusGallery
            blocks={blocks}
            data={focusData}
            rows={{
              needs:
                pendingDocuments[0]?.name ?? dueFollowUps[0]?.followUp.title,
              upcoming:
                first &&
                ("followUp" in first
                  ? first.followUp.title
                  : visitTitle(first)),
              recent: data?.recent[0] && summaryOf(data.recent[0].receipt),
            }}
            disabled={edit.isPending}
            close={() => {
              setAdding(false);
            }}
            put={(block) => {
              const key = blockKey(block);
              setAdding(false);
              setAdded(key);
              chosen.current = key;
              save(
                blocks.some((item) => blockKey(item) === key)
                  ? blocks.map((item) =>
                      blockKey(item) === key ? block : item,
                    )
                  : [...blocks, block],
              );
            }}
          />
        )}
        {!todayDoses.isPending && <DoseTroubles logs={logs.logs} />}
        {edit.error && (
          <p role="status" className="mb-3 text-muted">
            {conflict ? "Focus updated elsewhere" : "Couldn’t update Focus"}
          </p>
        )}
        {home.error && (
          <Problem error={home.error} retry={() => void home.refetch()} />
        )}
        {overview.error && (
          <Problem
            error={overview.error}
            retry={() => void overview.refetch()}
          />
        )}
        {todayDoses.error && (
          <div className="mb-3">
            <Problem
              error={todayDoses.error}
              retry={() => void todayDoses.refetch()}
            />
          </div>
        )}
        {state &&
          (visible.length === 0 &&
          (editing || !state.isDefault || synced || hasClinicalRecords) ? (
            nothingWaiting && (
              <p className="text-muted">Nothing waiting today</p>
            )
          ) : visible.length === 0 ? (
            nothingWaiting && (
              <section
                aria-label="Get started"
                className="rounded-[14px] border border-line bg-surface px-5 py-5"
              >
                <h2 className="text-[0.9375rem] font-semibold text-ink">
                  Nothing waiting today
                </h2>
                <p className="mt-1 max-w-md text-xs text-muted">
                  Tell Rufi something or add a document to start your health
                  record.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      openPanel();
                    }}
                    className={buttonLook({ look: "main" })}
                  >
                    <MessageCircle size={ICON} aria-hidden />
                    Tell Rufi something
                  </button>
                  <Link
                    to="/people/$personId/documents"
                    params={{ personId: person.id }}
                    className={buttonLook({ look: "plain" })}
                  >
                    <FileUp size={ICON} aria-hidden />
                    Add a document
                  </Link>
                  <Link
                    to="/people/$personId/health"
                    params={{ personId: person.id }}
                    className={buttonLook({ look: "quiet" })}
                  >
                    Open My Health
                  </Link>
                </div>
              </section>
            )
          ) : (
            <FocusGrid
              visible={visible}
              added={added}
              editing={editing}
              disabled={edit.isPending}
              reorder={() => {
                setEditing(true);
              }}
              ask={(block) => {
                askToChange(`Change ${blockName(block)} on my Focus`);
              }}
              remove={(block) => {
                save(
                  blocks.filter((item) => blockKey(item) !== blockKey(block)),
                );
              }}
              change={(block, look) => {
                const next = withLook(block, look);
                save(blocks.map((item) => (item === block ? next : item)));
              }}
              move={(from, to) => {
                const ordered = moveFocus(blocks, visible, from, to);
                if (ordered) save(ordered);
              }}
            >
              {card}
            </FocusGrid>
          ))}
      </div>
    </div>
  );
}
