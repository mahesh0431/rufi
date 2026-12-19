// My Health at `/people/$personId/health`: unites Health Record (4 calm groups
// using one generic responsive tile primitive) and Signals (synced metric
// previews + link to `/people/$personId/signals`) with instant search across
// records, documents, visit briefs, and signals.
import type { Person } from "@rufi/contracts";
import type { PageKind, Tile } from "@rufi/contracts/record";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  ArrowUpRight,
  CalendarClock,
  ClipboardList,
  Dumbbell,
  FileText,
  Flame,
  FlaskConical,
  Footprints,
  HeartPulse,
  Moon,
  Pill,
  Ruler,
  Search,
  ShieldAlert,
  Stethoscope,
  Syringe,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import { printedDate } from "./dates.ts";
import {
  useBriefs,
  useDeviceOverview,
  useDocuments,
  useOverview,
  useSearch,
  useToday,
} from "./reads.ts";
import {
  catalogMatchesFor,
  CatalogResultRow,
  SearchResultRow,
  useDebouncedValue,
} from "./search.tsx";
import { formatPreviewDisplay, signalCatalogFor } from "./signal-catalog.ts";
import { formatSleep, formatWorkoutLabel, plural } from "./signals.tsx";
import { ICON, type Icon, IconButton, Problem } from "./ui.tsx";

interface HealthTileItem {
  id: string;
  title: string;
  value?: string;
  context: string;
  dot: string;
  icon: Icon;
  href: string;
}

/** One generic responsive tile primitive shared across Health Record & Signals. */
function HealthTile({ item }: { item: HealthTileItem }) {
  const TileIcon = item.icon;
  return (
    <Link
      to={item.href}
      className="flex h-full flex-col gap-1.5 rounded-xl border border-line bg-surface px-3.5 py-3 transition-colors hover:bg-side"
    >
      <span className="flex items-center gap-2">
        <span
          aria-hidden
          className={`size-2 shrink-0 rounded-[3px] ${item.dot}`}
        />
        <TileIcon size={15} className="shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-semibold text-ink">
          {item.title}
        </span>
        {item.value !== undefined && (
          <span className="shrink-0 text-xs font-semibold text-ink tabular-nums">
            {item.value}
          </span>
        )}
      </span>
      <span className="truncate text-xs text-muted">{item.context}</span>
    </Link>
  );
}

function contextForTile(tile: Tile | undefined, fallbackEmpty: string): string {
  if (!tile) return fallbackEmpty;
  if (tile.noneKnown !== undefined) {
    return tile.noneKnown === ""
      ? "None known"
      : `None known · ${printedDate(tile.noneKnown)}`;
  }
  if (tile.count === 0) return fallbackEmpty;
  const latest = tile.latest;
  switch (tile.kind) {
    case "lab_result":
      return [
        plural(tile.count, "test", "tests"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
    case "medicine_use": {
      const active = tile.now ?? 0;
      return active > 0
        ? `${String(active)} active`
        : `${String(tile.count)} in history`;
    }
    case "condition":
      return tile.now
        ? `${String(tile.now)} ongoing`
        : `${String(tile.count)} recorded`;
    case "allergy":
      return tile.now
        ? `${String(tile.now)} active`
        : `${String(tile.count)} recorded`;
    case "visit":
      return [
        plural(tile.count, "visit", "visits"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
    case "measurement":
      return latest
        ? [latest.label, latest.date && printedDate(latest.date)]
            .filter(Boolean)
            .join(" · ")
        : plural(tile.count, "reading", "readings");
    case "symptom":
    case "care_event":
      return [
        plural(tile.count, "entry", "entries"),
        latest?.date && printedDate(latest.date),
      ]
        .filter(Boolean)
        .join(" · ");
  }
}

export function MyHealthPage({ person }: { person: Person }) {
  const [query, setQuery] = useState("");
  const debounced = useDebouncedValue(query, 120);
  const overview = useOverview(person.id);
  const documents = useDocuments(person.id);
  const briefs = useBriefs(person.id);
  const today = useToday(person.id);
  const deviceOverview = useDeviceOverview(person.id);
  const search = useSearch(person.id, debounced);
  const navigate = useNavigate();

  const base = `/people/${encodeURIComponent(person.id)}`;
  const tiles = overview.data?.tiles ?? [];
  const tileOf = (kind: PageKind) => tiles.find((t) => t.kind === kind);
  const docCount = documents.data?.length ?? 0;
  const briefList = briefs.data ?? [];
  const briefCount = briefList.length;
  const latestBrief = briefList[0];
  const openFollowUps = overview.data?.openFollowUps ?? 0;

  const doses = today.data?.doses ?? [];
  const takenToday = doses.filter((d) => d.logged?.state === "taken").length;
  const medTile = tileOf("medicine_use");
  const medContext = [
    contextForTile(medTile, "No medicines yet"),
    doses.length > 0 && `${String(takenToday)}/${String(doses.length)} today`,
  ]
    .filter(Boolean)
    .join(" · ");

  const countVal = (n: number) => (n > 0 ? String(n) : undefined);

  const recordGroups: { id: string; title: string; items: HealthTileItem[] }[] =
    [
      {
        id: "results",
        title: "Results",
        items: [
          {
            id: "lab_result",
            title: "Labs",
            value: countVal(tileOf("lab_result")?.count ?? 0),
            context: contextForTile(tileOf("lab_result"), "No lab results yet"),
            dot: "bg-chart-2",
            icon: FlaskConical,
            href: `${base}/record/lab_result`,
          },
          {
            id: "measurement",
            title: "Vitals",
            value: countVal(tileOf("measurement")?.count ?? 0),
            context: contextForTile(tileOf("measurement"), "No vitals yet"),
            dot: "bg-chart-1",
            icon: Ruler,
            href: `${base}/record/measurement`,
          },
        ],
      },
      {
        id: "care",
        title: "Care",
        items: [
          {
            id: "medicine_use",
            title: "Medicines",
            value: countVal(medTile?.count ?? 0),
            context: medContext,
            dot: "bg-chart-4",
            icon: Pill,
            href: `${base}/record/medicine_use`,
          },
          {
            id: "visit",
            title: "Visits",
            value: countVal(tileOf("visit")?.count ?? 0),
            context: contextForTile(tileOf("visit"), "No visits yet"),
            dot: "bg-chart-5",
            icon: Stethoscope,
            href: `${base}/record/visit`,
          },
          {
            id: "follow-ups",
            title: "Follow-ups",
            value: countVal(openFollowUps),
            context:
              openFollowUps > 0
                ? `${String(openFollowUps)} open`
                : "No open follow-ups",
            dot: "bg-chart-2",
            icon: CalendarClock,
            href: `${base}/follow-ups`,
          },
        ],
      },
      {
        id: "history",
        title: "Health history",
        items: [
          {
            id: "condition",
            title: "Conditions",
            value: countVal(tileOf("condition")?.count ?? 0),
            context: contextForTile(
              tileOf("condition"),
              "No conditions recorded",
            ),
            dot: "bg-chart-3",
            icon: HeartPulse,
            href: `${base}/record/condition`,
          },
          {
            id: "allergy",
            title: "Allergies",
            value: countVal(tileOf("allergy")?.count ?? 0),
            context: contextForTile(tileOf("allergy"), "No allergies recorded"),
            dot: "bg-chart-6",
            icon: ShieldAlert,
            href: `${base}/record/allergy`,
          },
          {
            id: "symptom",
            title: "Symptoms",
            value: countVal(tileOf("symptom")?.count ?? 0),
            context: contextForTile(tileOf("symptom"), "No symptoms recorded"),
            dot: "bg-chart-3",
            icon: Activity,
            href: `${base}/record/symptom`,
          },
          {
            id: "care_event",
            title: "Care events",
            value: countVal(tileOf("care_event")?.count ?? 0),
            context: contextForTile(tileOf("care_event"), "No care events yet"),
            dot: "bg-chart-5",
            icon: Syringe,
            href: `${base}/record/care_event`,
          },
        ],
      },
      {
        id: "files",
        title: "Files",
        items: [
          {
            id: "documents",
            title: "Documents",
            value: countVal(docCount),
            context:
              docCount > 0
                ? plural(docCount, "document", "documents")
                : "No documents yet",
            dot: "bg-chart-1",
            icon: FileText,
            href: `${base}/documents`,
          },
          {
            id: "briefs",
            title: "Visit briefs",
            value: countVal(briefCount),
            context: latestBrief
              ? [
                  latestBrief.title,
                  printedDate(latestBrief.createdAt.slice(0, 10)),
                ].join(" · ")
              : "No visit briefs yet",
            dot: "bg-chart-4",
            icon: ClipboardList,
            href: `${base}/briefs`,
          },
        ],
      },
    ];

  const signalTiles = useMemo((): HealthTileItem[] => {
    const dev = deviceOverview.data;
    if (!dev) return [];
    const byKey = new Map(dev.metrics.map((m) => [m.key, m]));
    const signalsBase = `${base}/signals`;

    const sleepLatest = byKey.get("sleep")?.latest;
    const stepsLatest = byKey.get("steps")?.latest;
    const rhrLatest = byKey.get("resting_heart_rate")?.latest;
    const energyLatest = byKey.get("active_energy")?.latest;
    const workouts = dev.recentWorkouts;
    const latestWorkout = workouts[0];

    const populatedOther = dev.metrics.filter(
      (m) =>
        m.latest !== null &&
        m.key !== "sleep" &&
        m.key !== "steps" &&
        m.key !== "resting_heart_rate" &&
        m.key !== "active_energy",
    );

    const hasAny =
      dev.sources.length > 0 ||
      sleepLatest != null ||
      stepsLatest != null ||
      rhrLatest != null ||
      energyLatest != null ||
      populatedOther.length > 0 ||
      workouts.length > 0;
    if (!hasAny) return [];

    const when = (date: string | undefined) =>
      date === undefined
        ? "No readings yet"
        : date === dev.today
          ? "Today"
          : printedDate(date);

    const tilesList: HealthTileItem[] = [
      {
        id: "signal-sleep",
        title: "Sleep",
        value:
          sleepLatest?.value != null ? formatSleep(sleepLatest.value) : "—",
        context:
          sleepLatest?.napMin && sleepLatest.napMin > 0
            ? `${when(sleepLatest.date)} · +${String(Math.round(sleepLatest.napMin))}m nap`
            : when(sleepLatest?.date),
        dot: "bg-chart-1",
        icon: Moon,
        href: `${signalsBase}/sleep`,
      },
      {
        id: "signal-steps",
        title: "Steps",
        value:
          stepsLatest?.value != null
            ? Math.round(stepsLatest.value).toLocaleString("en-US")
            : "—",
        context: when(stepsLatest?.date),
        dot: "bg-chart-2",
        icon: Footprints,
        href: `${signalsBase}/steps`,
      },
      {
        id: "signal-rhr",
        title: "Resting HR",
        value:
          rhrLatest?.value != null
            ? `${String(Math.round(rhrLatest.value))} bpm`
            : "—",
        context: when(rhrLatest?.date),
        dot: "bg-chart-3",
        icon: HeartPulse,
        href: `${signalsBase}/resting_heart_rate`,
      },
      {
        id: "signal-energy",
        title: "Active Energy",
        value:
          energyLatest?.value != null
            ? `${Math.round(energyLatest.value).toLocaleString("en-US")} kcal`
            : "—",
        context: when(energyLatest?.date),
        dot: "bg-chart-5",
        icon: Flame,
        href: `${signalsBase}/active_energy`,
      },
      {
        id: "signal-workouts",
        title: "Workouts",
        value: workouts.length > 0 ? String(workouts.length) : undefined,
        context: latestWorkout
          ? [
              formatWorkoutLabel(latestWorkout.activity),
              `${String(Math.max(1, Math.round(latestWorkout.activeMin)))}m`,
            ].join(" · ")
          : "No recent workouts",
        dot: "bg-chart-4",
        icon: Dumbbell,
        href: `${signalsBase}/workout`,
      },
    ];

    for (const extra of populatedOther.slice(0, 1)) {
      const entry = signalCatalogFor(extra.key);
      if (!entry || !extra.latest) continue;
      const fmt = formatPreviewDisplay(extra.key, extra.latest);
      tilesList.push({
        id: `signal-${extra.key}`,
        title: entry.shortLabel,
        value: fmt.unit ? `${fmt.value} ${fmt.unit}` : fmt.value,
        context: [when(extra.latest.date), extra.latest.producer]
          .filter(Boolean)
          .join(" · "),
        dot: entry.dotClass,
        icon: Activity,
        href: `${signalsBase}/${extra.key}`,
      });
    }

    return tilesList;
  }, [deviceOverview.data, base]);

  const hasQuery = query.trim().length > 0;
  const catalogHits = useMemo(
    () => (hasQuery ? catalogMatchesFor(person.id, query) : []),
    [person.id, query, hasQuery],
  );
  const results = search.data?.items ?? [];

  return (
    <div className="@container mx-auto max-w-[880px] px-6 pt-6 pb-10">
      <div className="mb-4">
        <h1 className="text-[1.375rem] leading-tight font-bold tracking-[-0.02em]">
          My Health
        </h1>
        <p className="mt-0.5 text-xs text-muted">
          Health record, files, and synced signals
        </p>
      </div>

      <div className="mb-5 flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 focus-within:border-accent/60">
        <Search size={ICON} className="shrink-0 text-muted" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder="Search labs, medicines, briefs, documents, or signals…"
          aria-label="Search health records"
          className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-ink outline-none placeholder:text-muted"
        />
        {hasQuery ? (
          <IconButton
            label="Clear search"
            icon={X}
            onClick={() => {
              setQuery("");
            }}
          />
        ) : (
          <kbd className="rounded bg-side px-1.5 py-0.5 text-[0.6875rem] font-medium text-muted">
            ⌘K
          </kbd>
        )}
      </div>

      {hasQuery ? (
        <section aria-label="Search results" className="flex flex-col gap-3">
          {catalogHits.length > 0 && (
            <div>
              <p className="mb-1.5 px-0.5 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                Destinations & Signals
              </p>
              <ul className="rounded-xl border border-line bg-surface p-1.5">
                {catalogHits.map((hit) => (
                  <li key={hit.id}>
                    <CatalogResultRow
                      item={hit}
                      onSelect={() => {
                        void navigate({ href: hit.path });
                      }}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}

          {search.isPending ? (
            <p className="py-4 text-center text-xs text-muted">Searching…</p>
          ) : search.error ? (
            <Problem error={search.error} retry={() => void search.refetch()} />
          ) : results.length > 0 ? (
            <div>
              <p className="mb-1.5 px-0.5 text-[0.6875rem] font-semibold tracking-[0.04em] text-muted uppercase">
                Records & Files
              </p>
              <ul className="rounded-xl border border-line bg-surface p-1.5">
                {results.map((item) => (
                  <li key={`${item.kind}:${item.id}`}>
                    <SearchResultRow
                      item={item}
                      onSelect={() => {
                        void navigate({ href: item.path });
                      }}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ) : catalogHits.length === 0 ? (
            <p className="rounded-xl border border-line bg-surface px-4 py-8 text-center text-xs text-muted">
              No matches for “{debounced}”
            </p>
          ) : null}
        </section>
      ) : (
        <div className="flex flex-col gap-6">
          {overview.error && (
            <Problem
              error={overview.error}
              retry={() => void overview.refetch()}
            />
          )}

          {/* Section 1: Health Record */}
          <section id="health-record" aria-labelledby="section-health-record">
            <h2
              id="section-health-record"
              className="mb-3 text-[0.9375rem] font-bold tracking-[-0.01em]"
            >
              Health Record
            </h2>
            <div className="flex flex-col gap-4">
              {recordGroups.map((group) => (
                <div key={group.id}>
                  <h3 className="mb-2 px-0.5 text-[0.6875rem] font-semibold tracking-[0.05em] text-muted uppercase">
                    {group.title}
                  </h3>
                  <ul className="grid grid-cols-1 gap-2.5 @[460px]:grid-cols-2 @[680px]:grid-cols-3">
                    {group.items.map((item) => (
                      <li key={item.id}>
                        <HealthTile item={item} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          {/* Section 2: Signals */}
          <section id="signals" aria-labelledby="section-signals">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2
                id="section-signals"
                className="text-[0.9375rem] font-bold tracking-[-0.01em]"
              >
                Signals
              </h2>
              <Link
                to="/people/$personId/signals"
                params={{ personId: person.id }}
                className="inline-flex items-center gap-1 text-xs font-medium text-accent-ink hover:underline"
              >
                Open Signals
                <ArrowUpRight size={13} aria-hidden />
              </Link>
            </div>
            {signalTiles.length > 0 ? (
              <ul className="grid grid-cols-1 gap-2.5 @[460px]:grid-cols-2 @[680px]:grid-cols-3">
                {signalTiles.map((item) => (
                  <li key={item.id}>
                    <HealthTile item={item} />
                  </li>
                ))}
              </ul>
            ) : (
              <Link
                to="/people/$personId/signals"
                params={{ personId: person.id }}
                className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-xs transition-colors hover:bg-side"
              >
                <span className="min-w-0">
                  <span className="block font-semibold text-ink">
                    Synced device signals
                  </span>
                  <span className="mt-0.5 block text-muted">
                    Sleep, heart rate, blood pressure, steps, and workouts from
                    connected devices
                  </span>
                </span>
                <ArrowUpRight
                  size={15}
                  className="shrink-0 text-muted"
                  aria-hidden
                />
              </Link>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
